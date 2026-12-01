import type { Editor } from "@tiptap/core";
import { MAX_HISTORY_TURNS, START_BLOCK_ID, type Mode, type RequestBlock, type SuggestRequest } from "@/lib/ai/schema";
import type { BlockSnapshot } from "./blocks";
import { isDecided, toTurn, type AiSession } from "./aiSuggestionsState";

/** Pure builders for /api/suggest request bodies (first request and refinements). */

export type RequestPlan = {
  /** Blocks the session anchors suggestions to. */
  targets: BlockSnapshot[];
  blocks: RequestBlock[];
  insertAfter: string | null;
};

/** Index of the top-level block containing `pos`, or -1. */
function blockIndexAt(blocks: BlockSnapshot[], pos: number): number {
  return blocks.findIndex((b) => pos >= b.from && pos <= b.to);
}

/** Blocks overlapped by the selection (the cursor's block when collapsed). */
export function selectedBlocks(blocks: BlockSnapshot[], from: number, to: number): BlockSnapshot[] {
  return blocks.filter((b) => b.from < Math.max(to, from + 1) && b.to > from);
}

/** True when the cursor sits in an empty paragraph: ⌘K there means "write here". */
export function isOnEmptyLine(editor: Editor): boolean {
  const { selection } = editor.state;
  const { $from } = selection;
  return selection.empty && $from.depth === 1 && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0;
}

/** Scope ⌘K / the bubble implies for the current selection. */
export function defaultScope(editor: Editor): Exclude<Mode, "document"> {
  return isOnEmptyLine(editor) ? "insert" : "selection";
}

/** Decides targets, editable flags and insertion point for a first request. */
export function planRequest(blocks: BlockSnapshot[], scope: Mode, selection: { from: number; to: number }): RequestPlan {
  const toBlock = (b: BlockSnapshot, editable: boolean): RequestBlock => ({ id: b.blockId, markdown: b.markdown, editable });

  if (scope === "insert") {
    const index = blockIndexAt(blocks, selection.from);
    const before = index > 0 ? blocks[index - 1] : undefined;
    return {
      targets: before ? [before] : [],
      blocks: blocks.map((b) => toBlock(b, false)),
      insertAfter: before ? before.blockId : START_BLOCK_ID,
    };
  }
  const targets = scope === "document" ? blocks : selectedBlocks(blocks, selection.from, selection.to);
  const editable = new Set(targets.map((t) => t.blockId));
  return { targets, blocks: blocks.map((b) => toBlock(b, editable.has(b.blockId))), insertAfter: null };
}

/**
 * Refinement request: computed against the ORIGINAL blocks of the session.
 * Blocks whose card was accepted show their new text and, like rejected ones,
 * are read-only; only undecided blocks stay editable. History holds the last
 * MAX_HISTORY_TURNS versions including the one currently on screen.
 */
export function buildRefineRequest(session: AiSession, instruction: string): SuggestRequest {
  const decided = new Map(session.suggestions.filter((s) => isDecided(s) && s.op !== "insert_after").map((s) => [s.blockId, s]));
  const blocks = session.baseBlocks.flatMap<RequestBlock>((b) => {
    const d = decided.get(b.id);
    if (d?.status === "accepted" && d.op === "delete") return [];
    const markdown = d?.status === "accepted" ? d.newMarkdown : b.markdown;
    return [{ id: b.id, markdown, editable: b.editable && !d }];
  });
  return {
    instruction,
    mode: session.scope,
    blocks,
    insertAfter: session.insertAfter,
    history: [...session.turns, toTurn(session)].slice(-MAX_HISTORY_TURNS),
  };
}
