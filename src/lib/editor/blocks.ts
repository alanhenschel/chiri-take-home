import type { Editor } from "@tiptap/core";
import { serializeNode } from "./markdown";

export type BlockSnapshot = {
  /** Positional id, only stable for one request: "b0", "b1", ... */
  blockId: string;
  /** Document position before the node. */
  from: number;
  /** Document position after the node. */
  to: number;
  markdown: string;
};

/** Lists the top-level blocks of the document with positions and Markdown. */
export function extractBlocks(editor: Editor): BlockSnapshot[] {
  const blocks: BlockSnapshot[] = [];
  editor.state.doc.forEach((node, offset, index) => {
    blocks.push({
      blockId: `b${index}`,
      from: offset,
      to: offset + node.nodeSize,
      markdown: serializeNode(editor, node),
    });
  });
  return blocks;
}
