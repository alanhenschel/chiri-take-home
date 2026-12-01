import type { Editor, Extensions, JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";

/**
 * Single adapter over `@tiptap/markdown` (early release). Every other module
 * goes through these helpers, so the library can be swapped in one place.
 */

export function createEditorExtensions(): Extensions {
  return [StarterKit, Markdown];
}

/** Serializes the whole document to Markdown. */
export function serializeDocument(editor: Editor): string {
  return editor.getMarkdown();
}

/** Serializes one top-level node to Markdown (no trailing newline). */
export function serializeNode(editor: Editor, node: PMNode): string {
  const doc: JSONContent = { type: "doc", content: [node.toJSON() as JSONContent] };
  return editor.markdown!.serialize(doc).trim();
}

/** Parses Markdown into ProseMirror block nodes using the editor schema. */
export function markdownToNodes(editor: Editor, markdown: string): PMNode[] {
  const json = editor.markdown!.parse(markdown);
  const doc = editor.schema.nodeFromJSON(json);
  const nodes: PMNode[] = [];
  doc.forEach((node) => nodes.push(node));
  return nodes;
}

/** Replaces the editor content with Markdown. Emits an update (autosave). */
export function setEditorMarkdown(editor: Editor, markdown: string): void {
  editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: true });
}
