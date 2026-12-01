import { Editor } from "@tiptap/core";
import type { DecorationSet } from "@tiptap/pm/view";
import { undo } from "@tiptap/pm/history";
import { afterEach, describe, expect, it } from "vitest";
import { extractBlocks } from "@/lib/editor/blocks";
import { AiSuggestions, aiSuggestionsKey, dispatchAiAction, getAiSession, widgetPosition } from "@/lib/editor/aiSuggestions";
import {
  acceptAllSuggestions,
  acceptSuggestions,
  rejectAllSuggestions,
  rejectSuggestions,
} from "@/lib/editor/applySuggestion";
import { createEditorExtensions, serializeDocument } from "@/lib/editor/markdown";
import type { AiEdit } from "@/lib/ai/schema";

const DOC = ["# Title", "First paragraph here.", "Second paragraph here.", "- a\n- b", "Last paragraph."].join("\n\n");

const editors: Editor[] = [];
function makeEditor(md = DOC): Editor {
  const editor = new Editor({
    extensions: [...createEditorExtensions(), AiSuggestions],
    content: md,
    contentType: "markdown",
  });
  editors.push(editor);
  return editor;
}
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

/** Starts a session targeting the given block indexes and resolves it with `edits`. */
function openSession(editor: Editor, targetIdx: number[], edits: AiEdit[], id = "s1") {
  const blocks = extractBlocks(editor).filter((_, i) => targetIdx.includes(i));
  dispatchAiAction(editor, { type: "start", id, scope: "selection", instruction: "x", targets: blocks, blocks: [], insertAfter: null });
  dispatchAiAction(editor, { type: "resolved", id, summary: "done", edits });
}

const replace = (blockId: string, markdown: string): AiEdit => ({ blockId, op: "replace", markdown, reason: "r" });
const md = (e: Editor) => serializeDocument(e).trim();
const textPos = (e: Editor, text: string) => {
  let found = -1;
  e.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text!.includes(text)) found = pos + node.text!.indexOf(text);
  });
  return found;
};
const status = (e: Editor, i = 0) => getAiSession(e)!.suggestions[i].status;

describe("session lifecycle", () => {
  it("builds pending suggestions without touching the document", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "First.")]);
    expect(getAiSession(editor)!.status).toBe("ready");
    expect(status(editor)).toBe("pending");
    expect(md(editor)).toBe(DOC);
  });

  it("ignores a resolved response from an older session", () => {
    const editor = makeEditor();
    dispatchAiAction(editor, { type: "start", id: "new", scope: "selection", instruction: "x", targets: extractBlocks(editor), blocks: [], insertAfter: null });
    dispatchAiAction(editor, { type: "resolved", id: "old", summary: "", edits: [replace("b1", "X")] });
    expect(getAiSession(editor)!.status).toBe("loading");
  });

  it("drops edits for unknown targets", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b4", "X")]);
    expect(getAiSession(editor)!.suggestions).toHaveLength(0);
  });

  it("records failures", () => {
    const editor = makeEditor();
    dispatchAiAction(editor, { type: "start", id: "s", scope: "selection", instruction: "x", targets: [], blocks: [], insertAfter: null });
    dispatchAiAction(editor, { type: "failed", id: "s", error: "boom" });
    expect(getAiSession(editor)).toMatchObject({ status: "error", error: "boom" });
  });

  it("renders decorations (target highlight + card widget)", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "First.")]);
    const plugin = editor.state.plugins.find((p) => p.spec.key === aiSuggestionsKey)!;
    const set = plugin.props.decorations!.call(plugin, editor.state) as DecorationSet;
    expect(set.find()).toHaveLength(2);
  });
});

describe("anchor mapping", () => {
  const setup = () => {
    const editor = makeEditor();
    openSession(editor, [2], [replace("b2", "Second.")]);
    return editor;
  };
  const anchored = (e: Editor) => {
    const t = getAiSession(e)!.targets[0];
    return e.state.doc.textBetween(t.from, t.to, "|");
  };

  it("survives typing before the target", () => {
    const editor = setup();
    editor.commands.insertContentAt(textPos(editor, "First") + 1, "ZZZ");
    expect(anchored(editor)).toBe("Second paragraph here.");
    expect(status(editor)).toBe("pending");
  });

  it("survives typing after the target", () => {
    const editor = setup();
    editor.commands.insertContentAt(textPos(editor, "Last") + 1, "ZZZ");
    expect(anchored(editor)).toBe("Second paragraph here.");
    expect(status(editor)).toBe("pending");
  });

  it("survives a new block inserted before it", () => {
    const editor = setup();
    editor.chain().insertContentAt(extractBlocks(editor)[1].from, { type: "paragraph", content: [{ type: "text", text: "New" }] }).run();
    expect(anchored(editor)).toBe("Second paragraph here.");
    expect(status(editor)).toBe("pending");
  });

  it("goes stale when typing inside the target and recovers on undo", () => {
    const editor = setup();
    editor.commands.insertContentAt(textPos(editor, "Second") + 3, "ZZZ");
    expect(status(editor)).toBe("stale");
    expect(acceptSuggestions(editor, [getAiSession(editor)!.suggestions[0].id])).toEqual([]);
    expect(md(editor)).toContain("SecZZZond");
    editor.commands.undo();
    expect(status(editor)).toBe("pending");
  });

  it("goes stale when the target block is deleted", () => {
    const editor = setup();
    const b = extractBlocks(editor)[2];
    editor.view.dispatch(editor.state.tr.delete(b.from, b.to));
    expect(status(editor)).toBe("stale");
  });
});

describe("accepting and rejecting", () => {
  it("accept applies the replacement and closes the session when all decided", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "First **bold**.")]);
    acceptSuggestions(editor, [getAiSession(editor)!.suggestions[0].id]);
    expect(md(editor)).toBe(DOC.replace("First paragraph here.", "First **bold**."));
    expect(getAiSession(editor)).toBeNull();
  });

  it("reject keeps the document and marks the card rejected", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2], [replace("b1", "A."), replace("b2", "B.")]);
    rejectSuggestions(editor, [getAiSession(editor)!.suggestions[0].id]);
    expect(md(editor)).toBe(DOC);
    expect(status(editor, 0)).toBe("rejected");
    expect(status(editor, 1)).toBe("pending");
  });

  it("accept-all over replace + insert + delete gives the expected Markdown", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2, 3, 4], [
      replace("b1", "First, shorter."),
      { blockId: "b1", op: "insert_after", markdown: "Inserted after first.", reason: "r" },
      { blockId: "b2", op: "delete", markdown: "", reason: "r" },
      replace("b3", "- a\n- b\n- c"),
      { blockId: "b4", op: "insert_after", markdown: "## The end", reason: "r" },
    ]);
    acceptAllSuggestions(editor);
    expect(md(editor)).toBe(
      ["# Title", "First, shorter.", "Inserted after first.", "- a\n- b\n- c", "Last paragraph.", "## The end"].join("\n\n"),
    );
    expect(getAiSession(editor)).toBeNull();
  });

  it("insert at the start of the document", () => {
    const editor = makeEditor();
    openSession(editor, [], [{ blockId: "start", op: "insert_after", markdown: "Intro.", reason: "r" }]);
    acceptAllSuggestions(editor);
    expect(md(editor)).toBe(`Intro.\n\n${DOC}`);
  });

  it("accept-all skips stale cards", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2], [replace("b1", "A."), replace("b2", "B.")]);
    editor.commands.insertContentAt(textPos(editor, "Second") + 1, "Z");
    expect(acceptAllSuggestions(editor)).toHaveLength(1);
    expect(md(editor)).toContain("A.");
    expect(md(editor)).toContain("SZecond");
  });

  it("reject-all clears pending and stale cards", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2], [replace("b1", "A."), replace("b2", "B.")]);
    rejectAllSuggestions(editor);
    expect(getAiSession(editor)).toBeNull();
    expect(md(editor)).toBe(DOC);
  });

  it("later cards keep working after an earlier accept shifts positions", () => {
    const editor = makeEditor();
    openSession(editor, [1, 4], [replace("b1", "One. Two. Three."), replace("b4", "Done.")]);
    acceptSuggestions(editor, [getAiSession(editor)!.suggestions[0].id]);
    expect(status(editor, 1)).toBe("pending");
    acceptSuggestions(editor, [getAiSession(editor)!.suggestions[1].id]);
    expect(md(editor)).toContain("One. Two. Three.");
    expect(md(editor)).toContain("Done.");
  });
});

describe("undo", () => {
  it("one undo reverts one acceptance", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2], [replace("b1", "A."), replace("b2", "B.")]);
    const [s0, s1] = getAiSession(editor)!.suggestions;
    acceptSuggestions(editor, [s0.id]);
    acceptSuggestions(editor, [s1.id]);
    expect(md(editor)).toContain("A.\n\nB.");
    expect(undo(editor.state, editor.view.dispatch)).toBe(true);
    expect(md(editor)).toBe(DOC.replace("First paragraph here.", "A."));
    expect(undo(editor.state, editor.view.dispatch)).toBe(true);
    expect(md(editor)).toBe(DOC);
  });

  it("accept-all is a single undo step", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2], [replace("b1", "A."), replace("b2", "B.")]);
    acceptAllSuggestions(editor);
    editor.commands.undo();
    expect(md(editor)).toBe(DOC);
  });
});

const insertAfter = (blockId: string, markdown: string): AiEdit => ({ blockId, op: "insert_after", markdown, reason: "r" });

describe("sibling suggestions on the same block", () => {
  it("keeps insert_after pending and applicable after its sibling replace is accepted", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "First."), insertAfter("b1", "Added.")]);
    const [rep, ins] = getAiSession(editor)!.suggestions;
    acceptSuggestions(editor, [rep.id]);
    expect(status(editor, 1)).toBe("pending");
    expect(acceptSuggestions(editor, [ins.id])).toEqual([ins.id]);
    expect(md(editor)).toBe(DOC.replace("First paragraph here.", "First.\n\nAdded."));
  });

  it("keeps insert_after working when the replace expands to several blocks", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "One.\n\nTwo."), insertAfter("b1", "Added.")]);
    const [rep, ins] = getAiSession(editor)!.suggestions;
    acceptSuggestions(editor, [rep.id]);
    expect(status(editor, 1)).toBe("pending");
    acceptSuggestions(editor, [ins.id]);
    expect(md(editor)).toBe(DOC.replace("First paragraph here.", "One.\n\nTwo.\n\nAdded."));
  });

  it("keeps insert_after pending after its sibling delete is accepted", () => {
    const editor = makeEditor();
    openSession(editor, [1], [{ blockId: "b1", op: "delete", markdown: "", reason: "r" }, insertAfter("b1", "Added.")]);
    const [del, ins] = getAiSession(editor)!.suggestions;
    acceptSuggestions(editor, [del.id]);
    expect(status(editor, 1)).toBe("pending");
    acceptSuggestions(editor, [ins.id]);
    expect(md(editor)).toBe(DOC.replace("First paragraph here.\n\n", "Added.\n\n"));
  });
});

describe("widget position", () => {
  it("clamps positions inside inline content to the end of the top-level block", () => {
    const editor = makeEditor();
    const b = extractBlocks(editor)[1];
    expect(widgetPosition(editor.state.doc, b.from + 3)).toBe(b.to);
    expect(widgetPosition(editor.state.doc, b.to)).toBe(b.to);
    expect(widgetPosition(editor.state.doc, 9999)).toBe(editor.state.doc.content.size);
  });

  it("never renders a card widget inside a paragraph for a stale target", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "A.")]);
    // Deleting text across the block end leaves the anchor inside inline content.
    const b = extractBlocks(editor)[1];
    editor.view.dispatch(editor.state.tr.delete(b.from + 3, b.to + 4));
    expect(status(editor)).toBe("stale");
    const plugin = editor.state.plugins.find((p) => p.spec.key === aiSuggestionsKey)!;
    const set = plugin.props.decorations!.call(plugin, editor.state) as DecorationSet;
    for (const d of set.find()) {
      if (d.from !== d.to) continue;
      expect(editor.state.doc.resolve(d.from).depth).toBe(0);
    }
  });
});

describe("duplicate and empty edits", () => {
  it("skips duplicate (blockId, op) edits", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "A."), replace("b1", "B."), insertAfter("b1", "C.")]);
    const list = getAiSession(editor)!.suggestions;
    expect(list.map((s) => [s.op, s.newMarkdown])).toEqual([["replace", "A."], ["insert_after", "C."]]);
  });

  it("does not turn a replace that parses to no blocks into a delete", () => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", "")]);
    expect(acceptAllSuggestions(editor)).toEqual([]);
    expect(md(editor)).toBe(DOC);
    expect(getAiSession(editor)).toBeNull(); // the unusable card is rejected, session closes
  });
});

describe("undo of an accepted suggestion", () => {
  it("reverts the document but does not reopen the decided card", () => {
    const editor = makeEditor();
    openSession(editor, [1, 2], [replace("b1", "A."), replace("b2", "B.")]);
    acceptSuggestions(editor, [getAiSession(editor)!.suggestions[0].id]);
    editor.commands.undo();
    expect(md(editor)).toBe(DOC);
    expect(status(editor, 0)).toBe("accepted");
    expect(status(editor, 1)).toBe("pending");
  });
});

describe("untrusted AI Markdown", () => {
  const acceptHtml = (markdown: string) => {
    const editor = makeEditor();
    openSession(editor, [1], [replace("b1", markdown)]);
    acceptAllSuggestions(editor);
    return editor.getHTML();
  };

  it("does not produce an executable javascript: link", () => {
    const html = acceptHtml("[x](javascript:alert(1))");
    expect(html.toLowerCase()).not.toMatch(/href="\s*javascript:/);
  });

  it("does not produce raw HTML elements", () => {
    const html = acceptHtml("<img src=x onerror=alert(1)>");
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/onerror/i);
  });
});
