import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { serializeNode } from "./markdown";
import {
  applyTransaction,
  findTarget,
  type AiAction,
  type AiSession,
  type AiSessionState,
  type Suggestion,
} from "./aiSuggestionsState";

export const aiSuggestionsKey = new PluginKey<AiSessionState>("aiSuggestions");

export type SuggestionActions = {
  accept: (id: string) => void;
  reject: (id: string) => void;
};

/** Builds the DOM of a suggestion card. Provided by the UI layer. */
export type RenderCard = (suggestion: Suggestion, actions: SuggestionActions) => HTMLElement;

type Options = {
  renderCard: RenderCard;
  onAccept: (editor: Editor, id: string) => void;
  onReject: (editor: Editor, id: string) => void;
};

/** Current AI session of an editor (null when there is none). */
export function getAiSession(editor: Editor): AiSessionState {
  return aiSuggestionsKey.getState(editor.state) ?? null;
}

/** Sends an action to the plugin reducer. Does not touch the document. */
export function dispatchAiAction(editor: Editor, action: AiAction): void {
  editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, action));
}

/** Cards must sit between top-level blocks; stale anchors may point inside inline content. */
export function widgetPosition(doc: PMNode, pos: number): number {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  return $pos.depth ? $pos.after(1) : clamped;
}

function buildDecorations(session: AiSession, doc: PMNode, make: (s: Suggestion) => HTMLElement) {
  const decorations: Decoration[] = [];
  if (session.status === "loading") {
    for (const t of session.targets) {
      if (t.to > t.from) decorations.push(Decoration.node(t.from, t.to, { class: "ai-target ai-loading" }));
    }
  }
  session.suggestions.forEach((s, index) => {
    if (s.status !== "pending" && s.status !== "stale") return;
    const target = findTarget(session, s.blockId);
    if (!target) return;
    if (s.op !== "insert_after" && target.to > target.from) {
      const classes = ["ai-target", s.op === "delete" ? "ai-target-delete" : "", s.status === "stale" ? "ai-target-stale" : ""];
      decorations.push(Decoration.node(target.from, target.to, { class: classes.filter(Boolean).join(" ") }));
    }
    decorations.push(
      Decoration.widget(widgetPosition(doc, target.to), () => make(s), {
        side: index + 1,
        key: `${s.id}:${s.status}`,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * Owns the AI session as ProseMirror plugin state: anchors are mapped through
 * every transaction, staleness is re-checked on document changes, and
 * suggestions are shown as decorations (the document is never mutated here).
 */
export const AiSuggestions = Extension.create<Options>({
  name: "aiSuggestions",

  addOptions() {
    return {
      renderCard: (s) => {
        const el = document.createElement("div");
        el.textContent = s.newMarkdown;
        return el;
      },
      onAccept: () => {},
      onReject: () => {},
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const { renderCard, onAccept, onReject } = this.options;
    const actions: SuggestionActions = {
      accept: (id) => onAccept(editor, id),
      reject: (id) => onReject(editor, id),
    };
    return [
      new Plugin<AiSessionState>({
        key: aiSuggestionsKey,
        state: {
          init: () => null,
          apply: (tr, prev, _old, newState) =>
            applyTransaction(prev, tr, tr.getMeta(aiSuggestionsKey) as AiAction | undefined, newState.doc, (node) =>
              serializeNode(editor, node),
            ),
        },
        props: {
          decorations(state) {
            const session = aiSuggestionsKey.getState(state);
            if (!session) return DecorationSet.empty;
            return buildDecorations(session, state.doc, (s) => renderCard(s, actions));
          },
        },
      }),
    ];
  },
});
