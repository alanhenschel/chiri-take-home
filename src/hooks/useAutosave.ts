"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useRef, useState } from "react";
import { serializeDocument } from "@/lib/editor/markdown";

export const STORAGE_KEY = "chiri-doc";
const DEBOUNCE_MS = 500;

export type SaveStatus = "saved" | "saving" | "error";

export function loadSavedMarkdown(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Debounced autosave of the editor Markdown into localStorage. */
export function useAutosave(editor: Editor | null): SaveStatus {
  const [status, setStatus] = useState<SaveStatus>("saved");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!editor) return;

    const save = () => {
      timer.current = null;
      try {
        window.localStorage.setItem(STORAGE_KEY, serializeDocument(editor));
        setStatus("saved");
      } catch {
        setStatus("error");
      }
    };
    const onUpdate = () => {
      setStatus("saving");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(save, DEBOUNCE_MS);
    };

    // A reload inside the debounce window must not lose the last edits.
    const flush = () => {
      if (timer.current) {
        clearTimeout(timer.current);
        save();
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };

    editor.on("update", onUpdate);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      editor.off("update", onUpdate);
      if (timer.current) {
        clearTimeout(timer.current);
        if (!editor.isDestroyed) save();
      }
    };
  }, [editor]);

  return status;
}
