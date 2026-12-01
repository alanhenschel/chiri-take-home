import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";
import { aiSuggestionsKey, getAiSession } from "./aiSuggestions";
import { findTarget, suggestionPosition, type AiSession, type Suggestion } from "./aiSuggestionsState";
import { markdownToNodes } from "./markdown";

/**
 * Adds the document change of one suggestion to `tr` (positions refer to the pre-transaction doc).
 * Returns false when there is nothing to apply (e.g. the Markdown parses to no blocks):
 * a replace/insert with empty content must never turn into a delete.
 */
function addSuggestionStep(tr: Transaction, editor: Editor, session: AiSession, s: Suggestion): boolean {
  const target = findTarget(session, s.blockId);
  if (!target) return false;
  if (s.op === "delete") {
    tr.delete(target.from, target.to);
    return true;
  }
  const nodes = markdownToNodes(editor, s.newMarkdown);
  if (nodes.length === 0) return false;
  if (s.op === "insert_after") tr.insert(target.to, nodes);
  else tr.replaceWith(target.from, target.to, nodes);
  return true;
}

/**
 * Accepts the given pending suggestions in ONE transaction (one undo step).
 * Steps are applied from the end of the document backwards, so earlier
 * positions stay valid without remapping. At equal positions a replace/delete
 * runs before an insert, so the insert is not swallowed by the range.
 * Suggestions that cannot produce content are rejected instead of applied.
 * Returns the ids that were applied.
 */
export function acceptSuggestions(editor: Editor, ids: string[]): string[] {
  const session = getAiSession(editor);
  if (!session) return [];
  const chosen = session.suggestions
    .filter((s) => ids.includes(s.id) && s.status === "pending")
    .map((s) => ({ s, pos: suggestionPosition(session, s) ?? -1 }))
    .filter((x) => x.pos >= 0)
    .sort((a, b) => b.pos - a.pos || Number(a.s.op === "insert_after") - Number(b.s.op === "insert_after"));
  if (chosen.length === 0) return [];

  // closeHistory: each acceptance is its own undo step, even when clicked in quick succession.
  const tr = closeHistory(editor.state.tr);
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const { s } of chosen) (addSuggestionStep(tr, editor, session, s) ? applied : skipped).push(s.id);
  if (applied.length > 0) {
    tr.setMeta(aiSuggestionsKey, { type: "accepted", ids: applied });
    editor.view.dispatch(tr.scrollIntoView());
  }
  if (skipped.length > 0) rejectSuggestions(editor, skipped);
  return applied;
}

export function acceptAllSuggestions(editor: Editor): string[] {
  const session = getAiSession(editor);
  if (!session) return [];
  return acceptSuggestions(editor, session.suggestions.filter((s) => s.status === "pending").map((s) => s.id));
}

/** Rejecting never changes the document. */
export function rejectSuggestions(editor: Editor, ids: string[]): void {
  editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { type: "reject", ids }));
}

export function rejectAllSuggestions(editor: Editor): void {
  const session = getAiSession(editor);
  if (!session) return;
  rejectSuggestions(
    editor,
    session.suggestions.filter((s) => s.status === "pending" || s.status === "stale").map((s) => s.id),
  );
}
