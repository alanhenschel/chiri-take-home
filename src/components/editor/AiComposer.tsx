"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { MAX_EDITS, MAX_INSTRUCTION_CHARS, type Mode } from "@/lib/ai/schema";
import type { AiSession } from "@/lib/editor/aiSuggestionsState";

const REFINE_CHIPS = ["Shorter", "More formal", "Add an example", "Simpler"] as const;

/** Open state of the "new request" form. */
export type ComposerState = { scope: Exclude<Mode, "document"> };

type Props = {
  session: AiSession | null;
  composer: ComposerState | null;
  /** Bumped by the parent to move focus to the refine field (⌘K during review). */
  refineFocusToken: number;
  onSubmit: (instruction: string, scope: Mode) => void;
  onCloseComposer: () => void;
  onRefine: (instruction: string) => void;
  onRetry: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
};

const btn =
  "rounded border border-stone-300 bg-white px-3 py-1 text-sm hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-stone-900 disabled:opacity-40";
const chip =
  "rounded-full border border-stone-300 bg-white px-3 py-0.5 text-xs hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-stone-900 aria-pressed:border-stone-900 aria-pressed:bg-stone-900 aria-pressed:text-white";
const input =
  "min-w-0 flex-1 rounded border border-stone-300 px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-stone-900";

/**
 * The single place where the user talks to the AI: new request form, loading,
 * error, and review/refine bar. Keyboard handling is scoped to this element
 * (React onKeyDown), so it cannot collide with editor shortcuts.
 */
export function AiComposer(props: Props) {
  const { session, composer } = props;
  if (!composer && !session) return null;
  return (
    <section
      aria-label="AI co-author"
      className="sticky bottom-4 z-20 mt-6 rounded-lg border border-stone-300 bg-white p-3 shadow-lg"
    >
      {composer ? <NewRequestForm {...props} composer={composer} /> : <SessionBar {...props} session={session!} />}
    </section>
  );
}

function NewRequestForm({ composer, onSubmit, onCloseComposer }: Props & { composer: ComposerState }) {
  const [text, setText] = useState("");
  const [wholeDoc, setWholeDoc] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const insert = composer.scope === "insert" && !wholeDoc;
  const submit = () => text.trim() && onSubmit(text.trim(), wholeDoc ? "document" : composer.scope);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCloseComposer();
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-2"
    >
      <div className="flex items-center gap-2 text-xs text-stone-600">
        <span>{wholeDoc ? "AI may edit any block, up to " + MAX_EDITS + " edits" : insert ? "AI will write new content at the cursor" : "AI will edit the selected text"}</span>
        <button type="button" className={chip} aria-pressed={wholeDoc} onClick={() => setWholeDoc((v) => !v)}>
          Whole document
        </button>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor="ai-instruction" className="sr-only">
          Instruction for the AI
        </label>
        <input
          id="ai-instruction"
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_INSTRUCTION_CHARS}
          placeholder={insert ? "What should I write here?" : "How should I change it? e.g. make it more concise"}
          className={input}
        />
        <button type="submit" className={btn} disabled={!text.trim()}>
          Ask AI
        </button>
        <button type="button" className={btn} onClick={onCloseComposer}>
          Close (Esc)
        </button>
      </div>
    </form>
  );
}

function SessionBar(props: Props & { session: AiSession }) {
  const { session, onRetry, onCancel, onDismiss, onAcceptAll, onRejectAll, onRefine, refineFocusToken } = props;
  const [text, setText] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refineFocusToken > 0) ref.current?.focus();
  }, [refineFocusToken]);

  const pending = session.suggestions.filter((s) => s.status === "pending").length;
  const empty = session.suggestions.length === 0;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (session.status === "loading") onCancel();
      else if (session.status === "error") onDismiss();
      else if (text) setText("");
      else if (empty) onDismiss();
      else onRejectAll();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && session.status === "ready" && pending > 0) {
      e.preventDefault();
      onAcceptAll();
    }
  };

  const refine = (instruction: string) => {
    if (!instruction.trim()) return;
    setText("");
    onRefine(instruction.trim());
  };

  return (
    <div onKeyDown={onKeyDown} className="flex flex-col gap-2 text-sm">
      <div role="status" aria-live="polite">
        {session.status === "loading" && (
          <div className="flex items-center gap-3">
            <span className="ai-shimmer-text text-stone-600">
              {session.refining ? `Revising: “${session.refining}”…` : "Asking the AI…"}
            </span>
            <button type="button" className={btn} onClick={onCancel}>
              Cancel (Esc)
            </button>
          </div>
        )}
        {session.status === "error" && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-red-700">
            <span>{session.error}</span>
            {session.retryable !== false && (
              <button type="button" className={btn} onClick={onRetry}>
                Retry
              </button>
            )}
            <button type="button" className={btn} onClick={onDismiss}>
              Dismiss (Esc)
            </button>
          </div>
        )}
        {session.status === "ready" && empty && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-stone-700">No changes suggested. {session.summary}</span>
            <button type="button" className={btn} onClick={onDismiss}>
              Dismiss
            </button>
          </div>
        )}
        {session.status === "ready" && !empty && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-stone-800">
              {session.summary || "Suggestions ready."}{" "}
              <span className="text-stone-500">
                {pending} pending{session.revision > 1 ? ` · revision ${session.revision}` : ""}
              </span>
            </span>
            <button type="button" className={btn} disabled={pending === 0} onClick={onAcceptAll}>
              Accept all (⌘Enter)
            </button>
            <button type="button" className={btn} onClick={onRejectAll}>
              Reject all (Esc)
            </button>
          </div>
        )}
      </div>

      {session.status === "ready" && !empty && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            refine(text);
          }}
        >
          <label htmlFor="ai-refine" className="sr-only">
            Refine the suggestions
          </label>
          <input
            id="ai-refine"
            ref={ref}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX_INSTRUCTION_CHARS}
            placeholder="Refine: e.g. keep the first sentence"
            className={input}
          />
          <button type="submit" className={btn} disabled={!text.trim() || pending === 0}>
            Refine
          </button>
          <div role="group" aria-label="Quick refinements" className="flex flex-wrap gap-1">
            {REFINE_CHIPS.map((c) => (
              <button key={c} type="button" className={chip} disabled={pending === 0} onClick={() => refine(c)}>
                {c}
              </button>
            ))}
          </div>
        </form>
      )}
    </div>
  );
}
