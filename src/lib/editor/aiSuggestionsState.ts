import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { AiEdit, EditOp, Mode, RequestBlock } from "@/lib/ai/schema";
import { MAX_HISTORY_TURNS } from "@/lib/ai/schema";
import type { BlockSnapshot } from "./blocks";

/**
 * Pure state model of an AI session: types, reducer and position mapping.
 * The ProseMirror plugin (aiSuggestions.ts) only wires this into the editor.
 */

export const START_TARGET_ID = "start";

export type SuggestionStatus = "pending" | "accepted" | "rejected" | "stale";

export type Suggestion = {
  id: string;
  blockId: string;
  op: EditOp;
  oldMarkdown: string;
  newMarkdown: string;
  reason: string;
  status: SuggestionStatus;
};

/** A finished version of the proposal, kept as conversation history for refinement. */
export type Turn = {
  instruction: string;
  summary: string;
  edits: { blockId: string; op: EditOp; markdown: string }[];
};

export type AiSession = {
  id: string;
  status: "loading" | "ready" | "error";
  scope: Mode;
  instruction: string;
  summary: string;
  /** Blocks sent as editable, with positions kept in sync with the document. */
  targets: BlockSnapshot[];
  suggestions: Suggestion[];
  /** Blocks exactly as sent in the first request (the "original" refinements are computed against). */
  baseBlocks: RequestBlock[];
  /** Insertion point for scope "insert" (block id or "start"). */
  insertAfter: string | null;
  /** Earlier versions of the proposal (oldest first, at most MAX_HISTORY_TURNS). */
  turns: Turn[];
  /** Version number of the visible proposal (1 = first answer); keeps counting past the history cap. */
  revision: number;
  /** Instruction of an in-flight (or failed) refinement; `instruction`/`summary` keep describing the visible version. */
  refining?: string;
  error?: string;
  /** False when the error came from client-side validation: resending the same request cannot succeed. */
  retryable?: boolean;
};

export type AiAction =
  | {
      type: "start";
      id: string;
      scope: Mode;
      instruction: string;
      targets: BlockSnapshot[];
      blocks: RequestBlock[];
      insertAfter: string | null;
    }
  | { type: "refine"; id: string; instruction: string }
  /** Re-runs a failed first request with the plan kept in the session. */
  | { type: "retry"; id: string }
  /** Aborts an in-flight request: keeps the visible suggestions of a refinement, otherwise closes the session. */
  | { type: "cancel" }
  | { type: "resolved"; id: string; summary: string; edits: AiEdit[] }
  | { type: "failed"; id: string; error: string; retryable?: boolean }
  | { type: "accepted"; ids: string[] }
  | { type: "reject"; ids: string[] }
  | { type: "clear" };

export type AiSessionState = AiSession | null;

/** Serializes a top-level node to Markdown (injected so this module stays pure). */
export type SerializeNode = (node: PMNode) => string;

export function findTarget(session: AiSession, blockId: string): BlockSnapshot | undefined {
  return session.targets.find((t) => t.blockId === blockId);
}

/** Document position where an accepted suggestion starts changing the document. */
export function suggestionPosition(session: AiSession, s: Suggestion): number | undefined {
  const target = findTarget(session, s.blockId);
  if (!target) return undefined;
  return s.op === "insert_after" ? target.to : target.from;
}

export const isDecided = (s: Suggestion) => s.status === "accepted" || s.status === "rejected";

/** The visible version of the proposal as a history turn. */
export function toTurn(session: AiSession): Turn {
  return {
    instruction: session.instruction,
    summary: session.summary,
    edits: session.suggestions.map((s) => ({ blockId: s.blockId, op: s.op, markdown: s.newMarkdown })),
  };
}

function reduce(session: AiSessionState, action: AiAction): AiSessionState {
  switch (action.type) {
    case "start":
      return {
        id: action.id,
        status: "loading",
        scope: action.scope,
        instruction: action.instruction,
        summary: "",
        targets: [...action.targets, { blockId: START_TARGET_ID, from: 0, to: 0, markdown: "" }],
        suggestions: [],
        baseBlocks: action.blocks,
        insertAfter: action.insertAfter,
        turns: [],
        revision: 0,
      };
    case "refine":
      if (!session) return session;
      return { ...session, id: action.id, status: "loading", refining: action.instruction, error: undefined };
    case "retry":
      if (!session) return session;
      return { ...session, id: action.id, status: "loading", error: undefined };
    case "cancel":
      if (!session) return session;
      // Keep the session only while there is still something to review.
      return session.suggestions.some((s) => s.status === "pending" || s.status === "stale")
        ? { ...session, status: "ready", refining: undefined, error: undefined }
        : null;
    case "resolved": {
      if (!session || session.id !== action.id) return session; // late response: ignore
      // Refinement: decided cards stay, only pending/stale ones are replaced.
      const kept = session.refining ? session.suggestions.filter(isDecided) : [];
      const decidedBlocks = new Set(kept.filter((s) => s.op !== "insert_after").map((s) => s.blockId));
      const suggestions: Suggestion[] = [...kept];
      const seen = new Set<string>(kept.map((s) => `${s.blockId}:${s.op}`)); // the model may repeat an edit: keep the first per (block, op)
      action.edits.forEach((edit, i) => {
        const target = findTarget(session, edit.blockId);
        if (!target) return;
        const key = `${edit.blockId}:${edit.op}`;
        if (seen.has(key)) return;
        seen.add(key);
        if (edit.op !== "insert_after" && decidedBlocks.has(edit.blockId)) return;
        suggestions.push({
          id: `${session.id}:${i}`,
          blockId: edit.blockId,
          op: edit.op,
          oldMarkdown: edit.op === "insert_after" ? "" : target.markdown,
          newMarkdown: edit.op === "delete" ? "" : edit.markdown,
          reason: edit.reason,
          status: "pending",
        });
      });
      const turns = session.refining
        ? [...session.turns, toTurn(session)].slice(-MAX_HISTORY_TURNS)
        : session.turns;
      return {
        ...session,
        status: "ready",
        instruction: session.refining ?? session.instruction,
        refining: undefined,
        summary: action.summary,
        suggestions,
        turns,
        revision: session.revision + 1,
      };
    }
    case "failed":
      if (!session || session.id !== action.id) return session;
      return { ...session, status: "error", error: action.error, retryable: action.retryable ?? true };
    case "accepted":
    case "reject": {
      if (!session) return session;
      const status: SuggestionStatus = action.type === "accepted" ? "accepted" : "rejected";
      const suggestions = session.suggestions.map((s) =>
        action.ids.includes(s.id) && (s.status === "pending" || (status === "rejected" && s.status === "stale"))
          ? { ...s, status }
          : s,
      );
      const next = { ...session, suggestions };
      // The session closes once every card has been decided.
      const allDecided =
        suggestions.length > 0 && suggestions.every((s) => s.status === "accepted" || s.status === "rejected");
      return allDecided ? null : next;
    }
    case "clear":
      return null;
  }
}

/**
 * Keeps target anchors aligned with the document after a transaction.
 * Blocks in `replacedBlocks` were just replaced/deleted by an accepted suggestion:
 * their range grows to cover the new content (from stays, to moves past it),
 * so sibling suggestions on the same block (insert_after) keep a valid anchor.
 */
function mapTargets(session: AiSession, tr: Transaction, replacedBlocks: Set<string>): AiSession {
  const targets = session.targets.map((t) => {
    if (t.blockId === START_TARGET_ID) return t;
    if (replacedBlocks.has(t.blockId)) {
      return { ...t, from: tr.mapping.map(t.from, -1), to: tr.mapping.map(t.to, 1) };
    }
    return { ...t, from: tr.mapping.map(t.from, 1), to: tr.mapping.map(t.to, -1) };
  });
  return { ...session, targets };
}

/** Ranges (in final-document coordinates) changed by a transaction. */
function changedRanges(tr: Transaction): [number, number][] {
  const ranges: [number, number][] = [];
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((_os, _oe, newStart, newEnd) => {
      ranges.push([rest.map(newStart, -1), rest.map(newEnd, 1)]);
    });
  });
  return ranges;
}

/** True when the anchor still ends on a top-level boundary (an insert_after can land there). */
function isBoundary(doc: PMNode, from: number, to: number): boolean {
  return from <= to && to <= doc.content.size && doc.resolve(to).depth === 0;
}

/** A target is intact when it still spans exactly one top-level node (or is a valid gap). */
function targetNode(doc: PMNode, from: number, to: number): PMNode | null | "gap" {
  if (from > to || to > doc.content.size) return null;
  if (from === to) return doc.resolve(from).depth === 0 ? "gap" : null;
  const $from = doc.resolve(from);
  const node = $from.depth === 0 ? $from.nodeAfter : null;
  return node && node.nodeSize === to - from ? node : null;
}

/**
 * Flips suggestions between pending and stale depending on whether the target
 * block still matches the Markdown the AI saw. Undoing a user edit makes the card
 * pending again. Decided cards are final: undoing an accepted suggestion reverts
 * the document but does not reopen its card.
 * With `touched`, only targets intersecting those ranges are rechecked.
 */
function refreshStaleness(
  session: AiSession,
  doc: PMNode,
  serialize: SerializeNode,
  touched?: [number, number][],
): AiSession {
  let changed = false;
  const suggestions = session.suggestions.map((s) => {
    if (s.status !== "pending" && s.status !== "stale") return s;
    const target = findTarget(session, s.blockId);
    if (touched && target && !touched.some(([a, b]) => a <= target.to && b >= target.from)) return s;
    let intact = false;
    if (target) {
      const node = s.op === "insert_after" ? null : targetNode(doc, target.from, target.to);
      if (s.op === "insert_after") intact = isBoundary(doc, target.from, target.to);
      else intact = node !== null && node !== "gap" && serialize(node) === s.oldMarkdown;
    }
    const status = intact ? "pending" : "stale";
    if (status === s.status) return s;
    changed = true;
    return { ...s, status } as Suggestion;
  });
  return changed ? { ...session, suggestions } : session;
}

/** Plugin `apply`: map positions, run the action, then re-check staleness. */
export function applyTransaction(
  session: AiSessionState,
  tr: Transaction,
  action: AiAction | undefined,
  doc: PMNode,
  serialize: SerializeNode,
): AiSessionState {
  let next = session;
  if (next && tr.docChanged) {
    const replaced = new Set<string>();
    if (action?.type === "accepted") {
      for (const s of next.suggestions) {
        if (action.ids.includes(s.id) && s.status === "pending" && s.op !== "insert_after") replaced.add(s.blockId);
      }
    }
    next = mapTargets(next, tr, replaced);
  }
  if (action) next = reduce(next, action);
  if (next && next.status === "ready" && (tr.docChanged || action?.type === "resolved")) {
    next = refreshStaleness(next, doc, serialize, action ? undefined : changedRanges(tr));
  }
  return next;
}
