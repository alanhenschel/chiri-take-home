import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { SAMPLE_DOCUMENT } from "@/content/sampleDocument";
import { extractBlocks } from "@/lib/editor/blocks";
import {
  createEditorExtensions,
  markdownToNodes,
  serializeDocument,
  setEditorMarkdown,
} from "@/lib/editor/markdown";

const editors: Editor[] = [];
function makeEditor(markdown = ""): Editor {
  const editor = new Editor({
    extensions: createEditorExtensions(),
    content: markdown,
    contentType: "markdown",
  });
  editors.push(editor);
  return editor;
}
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

const roundTrip = (md: string) => serializeDocument(makeEditor(md)).trim();

describe("markdown adapter round-trip", () => {
  const cases: Record<string, string> = {
    heading: "## Title",
    paragraph: "Just a paragraph.",
    "bold/italic/code": "Some **bold**, *italic* and `code` text.",
    link: "A [link](https://example.com) here.",
    "bullet list": "- one\n- two\n- three",
    "nested list": "- one\n  - nested a\n  - nested b\n- two",
    "ordered list": "1. first\n2. second",
    "code block": "```ts\nconst a = 1;\n```",
    quote: "> quoted text",
  };

  for (const [name, md] of Object.entries(cases)) {
    it(`is stable for ${name}`, () => {
      const once = roundTrip(md);
      expect(once).toBe(md);
      expect(roundTrip(once)).toBe(once);
    });
  }

  it("is stable for the sample document", () => {
    const once = roundTrip(SAMPLE_DOCUMENT);
    expect(roundTrip(once)).toBe(once);
  });

  it("replaces content from Markdown", () => {
    const editor = makeEditor("old");
    setEditorMarkdown(editor, "# New");
    expect(serializeDocument(editor).trim()).toBe("# New");
  });

  it("parses Markdown into block nodes", () => {
    const nodes = markdownToNodes(makeEditor(), "# H\n\ntext");
    expect(nodes.map((n) => n.type.name)).toEqual(["heading", "paragraph"]);
  });
});

describe("extractBlocks", () => {
  it("lists top-level blocks with ids, positions and Markdown", () => {
    const editor = makeEditor("# Title\n\nParagraph one.\n\n- a\n- b");
    const blocks = extractBlocks(editor);
    expect(blocks.map((b) => b.blockId)).toEqual(["b0", "b1", "b2"]);
    expect(blocks.map((b) => b.markdown)).toEqual(["# Title", "Paragraph one.", "- a\n- b"]);
    expect(blocks[0].from).toBe(0);
    expect(blocks[1].from).toBe(blocks[0].to);
    expect(blocks[2].to).toBe(editor.state.doc.content.size);
  });
});
