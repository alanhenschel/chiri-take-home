import { describe, expect, it } from "vitest";
import { InvalidAiOutputError, parseAiContent, sanitizeEdits } from "@/lib/ai/parseResponse";
import { SuggestRequestSchema, type AiResponse } from "@/lib/ai/schema";

const req = SuggestRequestSchema.parse({
  instruction: "Shorten",
  mode: "selection",
  blocks: [
    { id: "b0", markdown: "# Title", editable: false },
    { id: "b1", markdown: "Long paragraph.", editable: true },
    { id: "b2", markdown: "Other paragraph.", editable: true },
  ],
});

const resp = (edits: AiResponse["edits"]): AiResponse => ({ summary: "ok", edits });
const e = (blockId: string, op: "replace" | "insert_after" | "delete", markdown: string) => ({
  blockId,
  op,
  markdown,
  reason: "r",
});

describe("parseAiContent", () => {
  it("accepts valid JSON", () => {
    expect(parseAiContent(JSON.stringify(resp([])))).toEqual(resp([]));
  });
  it("rejects malformed JSON and wrong shapes", () => {
    expect(() => parseAiContent("{nope")).toThrow(InvalidAiOutputError);
    expect(() => parseAiContent(JSON.stringify({ summary: 1 }))).toThrow(InvalidAiOutputError);
  });
});

describe("sanitizeEdits", () => {
  it("filters unknown and non-editable blocks", () => {
    const out = sanitizeEdits(req, resp([e("b0", "replace", "# X"), e("b9", "replace", "x"), e("b1", "replace", "Short.")]));
    expect(out.edits.map((x) => x.blockId)).toEqual(["b1"]);
  });
  it("drops no-ops", () => {
    expect(sanitizeEdits(req, resp([e("b1", "replace", "  Long paragraph.\n")])).edits).toEqual([]);
  });
  it("keeps the last replace per block and concatenates inserts", () => {
    const out = sanitizeEdits(
      req,
      resp([e("b1", "replace", "A"), e("b1", "replace", "B"), e("b2", "insert_after", "n1"), e("b2", "insert_after", "n2")]),
    );
    expect(out.edits).toEqual([
      { blockId: "b1", op: "replace", markdown: "B", reason: "r" },
      { blockId: "b2", op: "insert_after", markdown: "n1\n\nn2", reason: "r" },
    ]);
  });
  it("forces empty markdown on delete", () => {
    expect(sanitizeEdits(req, resp([e("b1", "delete", "junk")])).edits[0].markdown).toBe("");
  });
  it("caps edits at 8 and truncates long text", () => {
    const many = Array.from({ length: 12 }, (_, i) => e("b1", "insert_after", `n${i}`));
    expect(sanitizeEdits(req, resp(many)).edits).toHaveLength(1);
    const big = { ...resp([{ ...e("b1", "replace", "X"), reason: "r".repeat(500) }]), summary: "s".repeat(500) };
    const out = sanitizeEdits(req, big);
    expect(out.edits[0].reason.length).toBeLessThanOrEqual(120);
    expect(out.summary.length).toBeLessThanOrEqual(200);
  });
  it("in insert mode only allows insert_after on the insertion point", () => {
    const insertReq = SuggestRequestSchema.parse({
      instruction: "Write intro",
      mode: "insert",
      insertAfter: "b0",
      blocks: [{ id: "b0", markdown: "# Title", editable: false }],
    });
    const out = sanitizeEdits(
      insertReq,
      resp([e("b0", "replace", "# Hacked"), e("b1", "insert_after", "x"), e("b0", "insert_after", "Intro")]),
    );
    expect(out.edits).toEqual([{ blockId: "b0", op: "insert_after", markdown: "Intro", reason: "r" }]);
  });
  it("allows insert at the document start", () => {
    const insertReq = SuggestRequestSchema.parse({ instruction: "Write", mode: "insert", insertAfter: "start", blocks: [] });
    expect(sanitizeEdits(insertReq, resp([e("start", "insert_after", "Hi")])).edits).toHaveLength(1);
  });

  it("does not duplicate a block in the order after replace, no-op replace, replace", () => {
    const { edits } = sanitizeEdits(
      req,
      resp([e("b1", "replace", "One."), e("b1", "replace", "Long paragraph."), e("b1", "replace", "Two.")]),
    );
    expect(edits).toEqual([{ blockId: "b1", op: "replace", markdown: "Two.", reason: "r" }]);
  });
});
