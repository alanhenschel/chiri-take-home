"use client";

import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { Mode, SuggestError, SuggestRequest, SuggestSuccess } from "@/lib/ai/schema";
import { MAX_DOCUMENT_MODE_CHARS } from "@/lib/ai/schema";
import { dispatchAiAction, getAiSession } from "@/lib/editor/aiSuggestions";
import { extractBlocks } from "@/lib/editor/blocks";
import { buildRefineRequest, planRequest } from "@/lib/editor/sessionRequest";

const DISCARD_PROMPT = "Discard the current suggestions?";

let idCounter = 0;

/** Session/request id; `crypto.randomUUID` only exists in secure contexts, so fall back to a counter. */
function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  idCounter += 1;
  return `${Date.now().toString(36)}-${idCounter}`;
}

/** Subscribes React to the plugin state held in the editor and runs the network calls. */
export function useAiSession(editor: Editor | null) {
  const abortRef = useRef<AbortController | null>(null);

  const subscribe = useCallback(
    (notify: () => void) => {
      editor?.on("transaction", notify);
      return () => {
        editor?.off("transaction", notify);
      };
    },
    [editor],
  );
  const session = useSyncExternalStore(
    subscribe,
    () => (editor ? getAiSession(editor) : null),
    () => null,
  );

  // Nothing is left to resolve once the session is gone (e.g. last card accepted during a refine).
  useEffect(() => {
    if (!session) abortRef.current?.abort();
  }, [session]);

  /** Aborts the previous request and returns the signal of a new one. */
  const nextSignal = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    return abortRef.current.signal;
  }, []);

  /** POSTs the body and resolves/fails the session `id`. Late or aborted responses are ignored. */
  const send = useCallback(
    async (editor: Editor, id: string, body: SuggestRequest, signal: AbortSignal) => {
      const fail = (error: string) => {
        if (!signal.aborted) dispatchAiAction(editor, { type: "failed", id, error });
      };
      try {
        const res = await fetch("/api/suggest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        });
        const data = (await res.json().catch(() => null)) as SuggestSuccess | SuggestError | null;
        if (signal.aborted) return;
        if (!res.ok || !data || "error" in data) {
          return fail((data && "error" in data && data.error.message) || "The AI request failed. Try again.");
        }
        dispatchAiAction(editor, { type: "resolved", id, summary: data.summary, edits: data.edits });
      } catch (err) {
        if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        fail("Network error. Check your connection and try again.");
      }
    },
    [],
  );

  /** Starts a new session. Asks before discarding pending suggestions (unless `force`). Returns false if declined. */
  const request = useCallback(
    (instruction: string, scope: Mode, options: { force?: boolean } = {}): boolean => {
      if (!editor) return false;
      const current = getAiSession(editor);
      const hasPending = current?.suggestions.some((s) => s.status === "pending");
      if (hasPending && !options.force && !window.confirm(DISCARD_PROMPT)) return false;

      const signal = nextSignal();
      const id = newId();
      const blocks = extractBlocks(editor);
      const plan = planRequest(blocks, scope, editor.state.selection);
      dispatchAiAction(editor, {
        type: "start",
        id,
        scope,
        instruction,
        targets: plan.targets,
        blocks: plan.blocks,
        insertAfter: plan.insertAfter,
      });
      const fail = (error: string) => dispatchAiAction(editor, { type: "failed", id, error, retryable: false });

      if (scope !== "insert" && plan.targets.length === 0) {
        fail("Place the cursor in a paragraph or select text first.");
      } else if (scope === "document" && blocks.reduce((n, b) => n + b.markdown.length, 0) > MAX_DOCUMENT_MODE_CHARS) {
        fail("The document is too long for whole-document edits. Select the part to change.");
      } else {
        void send(editor, id, { instruction, mode: scope, blocks: plan.blocks, insertAfter: plan.insertAfter, history: [] }, signal);
      }
      return true;
    },
    [editor, nextSignal, send],
  );

  /** Asks for a new version of the pending suggestions (multi-turn). */
  const refine = useCallback(
    (instruction: string) => {
      if (!editor) return;
      const current = getAiSession(editor);
      if (!current || current.status === "loading") return;
      const signal = nextSignal();
      const id = newId();
      dispatchAiAction(editor, { type: "refine", id, instruction });
      void send(editor, id, buildRefineRequest(current, instruction), signal);
    },
    [editor, nextSignal, send],
  );

  /** Re-sends the failed request (a refinement or a first request). */
  const retry = useCallback(() => {
    if (!editor) return;
    const current = getAiSession(editor);
    if (!current) return;
    if (current.refining) {
      refine(current.refining);
      return;
    }
    // First request: replay the plan kept in the session, not the current selection/document.
    const signal = nextSignal();
    const id = newId();
    dispatchAiAction(editor, { type: "retry", id });
    void send(
      editor,
      id,
      {
        instruction: current.instruction,
        mode: current.scope,
        blocks: current.baseBlocks,
        insertAfter: current.insertAfter,
        history: [],
      },
      signal,
    );
  }, [editor, refine, nextSignal, send]);

  /** Aborts the in-flight request (if any) and leaves a refinement's visible suggestions in place. */
  const cancel = useCallback(() => {
    abortRef.current?.abort();
    if (editor) dispatchAiAction(editor, { type: "cancel" });
  }, [editor]);

  /** Aborts any request and drops the whole session (e.g. when leaving the editor view). */
  const reset = useCallback(() => {
    abortRef.current?.abort();
    if (editor) dispatchAiAction(editor, { type: "clear" });
  }, [editor]);

  return { session, request, refine, retry, cancel, reset };
}
