import { diffWordsWithSpace } from "diff";

export type DiffPart = { type: "same" | "added" | "removed"; text: string };

/** Word-level diff of two Markdown strings (Markdown syntax is diffed as plain text). */
export function wordDiff(oldText: string, newText: string): DiffPart[] {
  return diffWordsWithSpace(oldText, newText).map((part) => ({
    type: part.added ? "added" : part.removed ? "removed" : "same",
    text: part.value,
  }));
}
