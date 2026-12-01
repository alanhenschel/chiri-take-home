"use client";

import { useEditor } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SAMPLE_DOCUMENT } from "@/content/sampleDocument";
import { loadSavedMarkdown, useAutosave } from "@/hooks/useAutosave";
import { useAiSession } from "@/hooks/useAiSession";
import type { Mode } from "@/lib/ai/schema";
import { AiShortcuts } from "@/lib/editor/aiShortcuts";
import { AiSuggestions } from "@/lib/editor/aiSuggestions";
import { acceptAllSuggestions, acceptSuggestions, rejectAllSuggestions, rejectSuggestions } from "@/lib/editor/applySuggestion";
import { createEditorExtensions, serializeDocument, setEditorMarkdown } from "@/lib/editor/markdown";
import { defaultScope } from "@/lib/editor/sessionRequest";
import { AiComposer, type ComposerState } from "./editor/AiComposer";
import { RichEditor } from "./editor/RichEditor";
import { SelectionBubble } from "./editor/SelectionBubble";
import { createSuggestionCard } from "./editor/SuggestionCard";
import { MarkdownSource } from "./MarkdownSource";
import { Toolbar, type ViewMode } from "./Toolbar";

const SOURCE_APPLY_DELAY_MS = 300;

const subscribeNothing = () => () => {};
const isMacPlatform = () => /Mac|iPhone|iPad/.test(navigator.platform);

type ShortcutHandlers = { onEscape: () => boolean; onAcceptAll: () => boolean };

/** Lets editor extensions (created once) call the latest React handlers. */
function createShortcutBridge() {
  return {
    handlers: { onEscape: () => false, onAcceptAll: () => false } as ShortcutHandlers,
    set(handlers: ShortcutHandlers) {
      this.handlers = handlers;
    },
  };
}

export function DocumentWorkspace() {
  const [mode, setMode] = useState<ViewMode>("editor");
  const [source, setSource] = useState("");
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [refineFocusToken, setRefineFocusToken] = useState(0);
  const isMac = useSyncExternalStore(subscribeNothing, isMacPlatform, () => false);
  const modKey = isMac ? "⌘K" : "Ctrl+K";

  // Editor-level shortcuts are created once; they call the latest handlers through this holder.
  const [shortcuts] = useState(createShortcutBridge);

  const [initialContent] = useState(() =>
    typeof window === "undefined" ? "" : (loadSavedMarkdown() ?? SAMPLE_DOCUMENT),
  );
  const editor = useEditor({
    extensions: [
      ...createEditorExtensions(),
      AiSuggestions.configure({
        renderCard: createSuggestionCard,
        // Card buttons vanish after a decision: hand focus back so the keyboard (and ⌘Z) keep working.
        onAccept: (ed, id) => {
          acceptSuggestions(ed, [id]);
          ed.commands.focus();
        },
        onReject: (ed, id) => {
          rejectSuggestions(ed, [id]);
          ed.commands.focus();
        },
      }),
      AiShortcuts.configure({
        onEscape: () => shortcuts.handlers.onEscape(),
        onAcceptAll: () => shortcuts.handlers.onAcceptAll(),
      }),
    ],
    content: initialContent,
    contentType: "markdown",
    immediatelyRender: false,
    editorProps: { attributes: { "aria-label": "Document", role: "textbox", "aria-multiline": "true" } },
  });
  const saveStatus = useAutosave(editor);
  const { session, request, refine, retry, cancel, reset } = useAiSession(editor);

  const pending = session?.suggestions.filter((s) => s.status === "pending").length ?? 0;
  const unresolved = session?.suggestions.filter((s) => s.status === "pending" || s.status === "stale").length ?? 0;

  const acceptAll = useCallback(() => {
    if (!editor || session?.status !== "ready" || pending === 0) return false;
    acceptAllSuggestions(editor);
    return true;
  }, [editor, session?.status, pending]);

  const rejectAll = useCallback(() => {
    if (editor) rejectAllSuggestions(editor);
  }, [editor]);

  /** Escape inside the document: close the composer, abort a request, or reject pending cards. */
  const escape = useCallback(() => {
    if (composer) {
      setComposer(null);
      return true;
    }
    if (!session) return false;
    if (session.status === "ready" && unresolved > 0) rejectAll();
    else cancel(); // loading: abort; error / empty result: dismiss
    return true;
  }, [composer, session, unresolved, rejectAll, cancel]);

  useEffect(() => {
    shortcuts.set({ onEscape: escape, onAcceptAll: acceptAll });
  }, [shortcuts, escape, acceptAll]);

  /** ⌘K / Ctrl+K: ask about the selection, write at an empty line, or refine while reviewing. */
  const openComposer = useCallback(() => {
    if (!editor || session?.status === "loading") return;
    if (session?.status === "ready" && session.suggestions.length > 0 && editor.state.selection.empty) {
      setComposer(null);
      setRefineFocusToken((n) => n + 1);
      return;
    }
    setComposer({ scope: defaultScope(editor) });
  }, [editor, session]);

  useEffect(() => {
    if (mode !== "editor") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openComposer();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, openComposer]);

  const submitComposer = (instruction: string, scope: Mode) => {
    if (request(instruction, scope)) setComposer(null);
  };
  const quickAction = (instruction: string) => {
    if (request(instruction, "selection")) setComposer(null);
  };

  // Markdown source edits reach the editor debounced (and on leaving the view), not per keystroke.
  const sourceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceRef = useRef(source);
  const flushSource = useCallback(() => {
    if (sourceTimer.current === null || !editor) return;
    clearTimeout(sourceTimer.current);
    sourceTimer.current = null;
    if (sourceRef.current !== serializeDocument(editor)) setEditorMarkdown(editor, sourceRef.current);
  }, [editor]);

  useEffect(() => {
    window.addEventListener("pagehide", flushSource);
    return () => {
      window.removeEventListener("pagehide", flushSource);
      flushSource();
    };
  }, [flushSource]);

  const changeMode = (next: ViewMode) => {
    if (!editor || next === mode) return;
    if (next === "markdown") {
      reset(); // suggestions are anchored to the rich document; drop them and abort any request
      setComposer(null);
      sourceRef.current = serializeDocument(editor);
      setSource(sourceRef.current);
    } else {
      flushSource();
    }
    setMode(next);
  };

  const handleSourceChange = (value: string) => {
    setSource(value);
    sourceRef.current = value;
    if (sourceTimer.current) clearTimeout(sourceTimer.current);
    sourceTimer.current = setTimeout(flushSource, SOURCE_APPLY_DELAY_MS);
  };

  const copyMarkdown = async () => {
    if (!editor) return false;
    try {
      await navigator.clipboard.writeText(serializeDocument(editor));
      return true;
    } catch {
      return false;
    }
  };

  const showHint = !session && !composer;

  return (
    <div className="flex min-h-screen flex-col">
      <Toolbar mode={mode} onModeChange={changeMode} onCopy={copyMarkdown} saveStatus={saveStatus} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
        {mode === "editor" ? (
          <>
            <p className={`mb-4 flex items-center gap-2 text-sm text-stone-500 ${showHint ? "" : "invisible"}`} aria-hidden={!showHint}>
              <span>Select text or press</span>
              <kbd className="rounded border border-stone-300 bg-white px-1.5 text-xs">{modKey}</kbd>
              <span>to ask AI.</span>
              <button
                type="button"
                onClick={openComposer}
                tabIndex={showHint ? 0 : -1}
                className="rounded border border-stone-300 bg-white px-2 py-0.5 text-xs text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-stone-900"
              >
                Ask AI
              </button>
            </p>
            <RichEditor editor={editor} />
            {editor && session?.status !== "loading" && !composer && (
              <SelectionBubble editor={editor} onQuickAction={quickAction} onAsk={() => setComposer({ scope: "selection" })} />
            )}
            <AiComposer
              session={session}
              composer={composer}
              refineFocusToken={refineFocusToken}
              onSubmit={submitComposer}
              onCloseComposer={() => setComposer(null)}
              onRefine={refine}
              onRetry={retry}
              onCancel={cancel}
              onDismiss={cancel}
              onAcceptAll={acceptAll}
              onRejectAll={rejectAll}
            />
          </>
        ) : (
          <MarkdownSource value={source} onChange={handleSourceChange} />
        )}
      </main>
    </div>
  );
}
