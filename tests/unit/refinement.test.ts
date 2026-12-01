import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import type { AiEdit } from "@/lib/ai/schema";
import { AiSuggestions, dispatchAiAction, getAiSession } from "@/lib/editor/aiSuggestions";
import { acceptSuggestions, rejectSuggestions } from "@/lib/editor/applySuggestion";
import { extractBlocks } from "@/lib/editor/blocks";
import { createEditorExtensions, serializeDocument } from "@/lib/editor/markdown";
import { buildRefineRequest, planRequest } from "@/lib/editor/sessionRequest";

const DOC = ["# Title", "First paragraph here.", "Second paragraph here.", "Third paragraph here."].join("\n\n");

const editors: Editor[] = [];
function makeEditor(md = DOC): Editor {
  const editor = new Editor({ extensions: [...createEditorExtensions(), AiSuggestions], content: md, contentType: "markdown" });
  editors.push(editor);
  return editor;
}
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

const replace = (blockId: string, markdown: string): AiEdit => ({ blockId, op: "replace", markdown, reason: "r" });
const session = (e: Editor) => getAiSession(e)!;

/** Opens a selection session over blocks 1..3 and resolves it. */
function open(editor: Editor, edits: AiEdit[]) {
  const blocks = extractBlocks(editor);
  const plan = planRequest(blocks, "selection", { from: blocks[1].from, to: blocks[3].to });
  dispatchAiAction(editor, { type: "start", id: "t0", scope: "selection", instruction: "tighten", targets: plan.targets, blocks: plan.blocks, insertAfter: plan.insertAfter });
  dispatchAiAction(editor, { type: "resolved", id: "t0", summary: "v1", edits });
}

function refineTo(editor: Editor, id: string, instruction: string, edits: AiEdit[], summary: string) {
  dispatchAiAction(editor, { type: "refine", id, instruction });
  dispatchAiAction(editor, { type: "resolved", id, summary, edits });
}

describe("planRequest", () => {
  it("marks only selected blocks editable", () => {
    const blocks = extractBlocks(makeEditor());
    const plan = planRequest(blocks, "selection", { from: blocks[1].from + 1, to: blocks[1].from + 3 });
    expect(plan.blocks.map((b) => b.editable)).toEqual([false, true, false, false]);
    expect(plan.insertAfter).toBeNull();
  });

  it("insert mode anchors after the previous block (or start) and edits nothing", () => {
    const blocks = extractBlocks(makeEditor());
    const mid = planRequest(blocks, "insert", { from: blocks[2].from + 1, to: blocks[2].from + 1 });
    expect(mid.insertAfter).toBe("b1");
    expect(mid.targets.map((t) => t.blockId)).toEqual(["b1"]);
    expect(mid.blocks.every((b) => !b.editable)).toBe(true);
    expect(planRequest(blocks, "insert", { from: 1, to: 1 }).insertAfter).toBe("start");
  });
});

describe("refinement", () => {
  it("replaces pending suggestions and keeps decided ones", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "First."), replace("b2", "Second."), replace("b3", "Third.")]);
    acceptSuggestions(editor, [session(editor).suggestions[0].id]);
    rejectSuggestions(editor, [session(editor).suggestions[1].id]);

    refineTo(editor, "t1", "shorter", [replace("b3", "3rd."), replace("b1", "SHOULD BE IGNORED")], "v2");

    const s = session(editor);
    expect(s.status).toBe("ready");
    expect(s.suggestions.map((x) => [x.blockId, x.status, x.newMarkdown])).toEqual([
      ["b1", "accepted", "First."],
      ["b2", "rejected", "Second."],
      ["b3", "pending", "3rd."],
    ]);
    expect(s.instruction).toBe("shorter");
    expect(s.summary).toBe("v2");
    expect(serializeDocument(editor)).toContain("First.");
  });

  it("three consecutive refinements each replace the pending cards and cap history at 3", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "v1")]);
    refineTo(editor, "t1", "r1", [replace("b1", "v2")], "s2");
    refineTo(editor, "t2", "r2", [replace("b1", "v3")], "s3");
    refineTo(editor, "t3", "r3", [replace("b1", "v4")], "s4");
    const s = session(editor);
    expect(s.suggestions.map((x) => x.newMarkdown)).toEqual(["v4"]);
    expect(s.turns.map((t) => t.instruction)).toEqual(["tighten", "r1", "r2"]);

    const body = buildRefineRequest(s, "r4");
    expect(body.history).toHaveLength(3);
    expect(body.history.map((t) => t.instruction)).toEqual(["r1", "r2", "r3"]);
    expect(body.instruction).toBe("r4");
  });

  it("builds the request against original blocks with decided blocks read-only", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "First."), replace("b2", "Second.")]);
    acceptSuggestions(editor, [session(editor).suggestions[0].id]);
    dispatchAiAction(editor, { type: "refine", id: "t1", instruction: "shorter" });
    const body = buildRefineRequest(session(editor), "shorter");
    expect(body.mode).toBe("selection");
    expect(body.blocks.find((b) => b.id === "b1")).toMatchObject({ markdown: "First.", editable: false });
    expect(body.blocks.find((b) => b.id === "b2")).toMatchObject({ markdown: "Second paragraph here.", editable: true });
    expect(body.blocks.find((b) => b.id === "b3")?.editable).toBe(true);
    expect(body.history).toHaveLength(1);
    expect(body.history[0].edits).toHaveLength(2);
  });

  it("ignores a late response of a superseded refinement", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "v1")]);
    dispatchAiAction(editor, { type: "refine", id: "t1", instruction: "a" });
    dispatchAiAction(editor, { type: "refine", id: "t2", instruction: "b" });
    dispatchAiAction(editor, { type: "resolved", id: "t1", summary: "late", edits: [replace("b1", "late")] });
    expect(session(editor).status).toBe("loading");
    expect(session(editor).suggestions[0].newMarkdown).toBe("v1");
  });

  it("keeps the visible suggestions when a refinement fails or is cancelled", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "v1")]);
    dispatchAiAction(editor, { type: "refine", id: "t1", instruction: "a" });
    dispatchAiAction(editor, { type: "failed", id: "t1", error: "boom" });
    expect(session(editor)).toMatchObject({ status: "error", refining: "a" });
    dispatchAiAction(editor, { type: "cancel" });
    expect(session(editor)).toMatchObject({ status: "ready", refining: undefined, turns: [] });
    expect(session(editor).suggestions).toHaveLength(1);
  });

  it("does not duplicate an insert_after next to a decided one on refine", () => {
    const editor = makeEditor();
    const ins = (md: string): AiEdit => ({ blockId: "b1", op: "insert_after", markdown: md, reason: "r" });
    open(editor, [ins("Added."), replace("b2", "Y")]);
    const id = session(editor).suggestions[0].id;
    acceptSuggestions(editor, [id]);
    expect(session(editor)).not.toBeNull();
    refineTo(editor, "t1", "again", [ins("Added again."), replace("b2", "Z")], "v2");
    expect(session(editor).suggestions.filter((x) => x.op === "insert_after")).toHaveLength(1);
  });

  it("retry keeps the plan and re-enters loading", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "X")]);
    dispatchAiAction(editor, { type: "failed", id: "t0", error: "boom" });
    const before = session(editor).baseBlocks;
    dispatchAiAction(editor, { type: "retry", id: "t9" });
    expect(session(editor)).toMatchObject({ status: "loading", id: "t9", error: undefined });
    expect(session(editor).baseBlocks).toBe(before);
  });

  it("cancel on a first request closes the session", () => {
    const editor = makeEditor();
    const blocks = extractBlocks(editor);
    dispatchAiAction(editor, { type: "start", id: "t0", scope: "selection", instruction: "x", targets: blocks, blocks: [], insertAfter: null });
    dispatchAiAction(editor, { type: "cancel" });
    expect(getAiSession(editor)).toBeNull();
  });

  it("marks client-side validation failures as not retryable", () => {
    const editor = makeEditor();
    open(editor, [replace("b1", "v1")]);
    dispatchAiAction(editor, { type: "failed", id: "t0", error: "local", retryable: false });
    expect(session(editor).retryable).toBe(false);
    dispatchAiAction(editor, { type: "retry", id: "t1" });
    dispatchAiAction(editor, { type: "failed", id: "t1", error: "network" });
    expect(session(editor).retryable).toBe(true);
  });
});
