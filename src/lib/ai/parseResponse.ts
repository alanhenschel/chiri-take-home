import {
  AiResponseSchema,
  MAX_EDITS,
  MAX_REASON_CHARS,
  MAX_SUMMARY_CHARS,
  START_BLOCK_ID,
  type AiEdit,
  type AiResponse,
  type SuggestRequest,
} from "./schema";

export class InvalidAiOutputError extends Error {}

/** Parses and validates the raw model content. Throws InvalidAiOutputError. */
export function parseAiContent(content: string): AiResponse {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new InvalidAiOutputError("The output is not valid JSON.");
  }
  const result = AiResponseSchema.safeParse(json);
  if (!result.success) {
    throw new InvalidAiOutputError(result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  return result.data;
}

const normalize = (s: string) => s.trim();
const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * Enforces scope on the model output: unknown/non-editable blocks, disallowed
 * ops and no-ops are dropped; duplicates are merged; the count is capped.
 */
export function sanitizeEdits(req: SuggestRequest, response: AiResponse): { summary: string; edits: AiEdit[] } {
  const blocks = new Map(req.blocks.map((b) => [b.id, b]));
  const isInsert = req.mode === "insert";

  // blockId -> final replace/delete, blockId -> concatenated insert_after
  const changes = new Map<string, AiEdit>();
  const inserts = new Map<string, AiEdit>();
  const orderedChanges = new Set<string>(); // blocks already present in `order`
  const order: Array<{ kind: "change" | "insert"; blockId: string }> = [];

  for (const edit of response.edits) {
    const reason = truncate(edit.reason.trim(), MAX_REASON_CHARS);

    if (isInsert) {
      if (edit.op !== "insert_after" || edit.blockId !== req.insertAfter) continue;
      if (edit.blockId !== START_BLOCK_ID && !blocks.has(edit.blockId)) continue;
    } else {
      const block = blocks.get(edit.blockId);
      if (!block || !block.editable) continue;
    }

    if (edit.op === "insert_after") {
      const md = normalize(edit.markdown);
      if (!md) continue;
      const prev = inserts.get(edit.blockId);
      if (prev) {
        prev.markdown = `${prev.markdown}\n\n${md}`;
      } else {
        inserts.set(edit.blockId, { blockId: edit.blockId, op: "insert_after", markdown: md, reason });
        order.push({ kind: "insert", blockId: edit.blockId });
      }
      continue;
    }

    const block = blocks.get(edit.blockId)!;
    const next: AiEdit =
      edit.op === "delete"
        ? { blockId: edit.blockId, op: "delete", markdown: "", reason }
        : { blockId: edit.blockId, op: "replace", markdown: normalize(edit.markdown), reason };

    if (next.op === "replace" && (next.markdown === "" || next.markdown === normalize(block.markdown))) {
      // No-op (or empty replacement): it also cancels an earlier edit of the same block.
      changes.delete(edit.blockId);
      continue;
    }
    changes.set(edit.blockId, next);
    if (!orderedChanges.has(edit.blockId)) {
      orderedChanges.add(edit.blockId);
      order.push({ kind: "change", blockId: edit.blockId });
    }
  }

  const edits = order
    .map(({ kind, blockId }) => (kind === "change" ? changes.get(blockId) : inserts.get(blockId)))
    .filter((e): e is AiEdit => e !== undefined)
    .slice(0, MAX_EDITS);

  return { summary: truncate(response.summary.trim(), MAX_SUMMARY_CHARS), edits };
}
