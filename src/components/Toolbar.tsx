"use client";

import { useState } from "react";
import type { SaveStatus } from "@/hooks/useAutosave";

export type ViewMode = "editor" | "markdown";

type Props = {
  mode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  onCopy: () => Promise<boolean>;
  saveStatus: SaveStatus;
};

const SAVE_LABEL: Record<SaveStatus, string> = {
  saved: "Saved",
  saving: "Saving…",
  error: "Could not save (storage unavailable)",
};

export function Toolbar({ mode, onModeChange, onCopy, saveStatus }: Props) {
  const [copyLabel, setCopyLabel] = useState("Copy Markdown");

  const handleCopy = async () => {
    const ok = await onCopy();
    setCopyLabel(ok ? "Copied" : "Copy failed");
    setTimeout(() => setCopyLabel("Copy Markdown"), 1500);
  };

  const tab = (value: ViewMode, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      onClick={() => onModeChange(value)}
      className={`px-3 py-1 text-sm ${
        mode === value ? "bg-stone-900 text-white" : "bg-white text-stone-700 hover:bg-stone-100"
      }`}
    >
      {label}
    </button>
  );

  return (
    <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-stone-200 bg-background/95 px-4 py-2 backdrop-blur">
      <h1 className="text-sm font-semibold">AI Co-author</h1>
      <div className="flex items-center gap-3">
        <span
          role="status"
          aria-live="polite"
          className={`text-xs ${saveStatus === "error" ? "text-red-700" : "text-stone-500"}`}
        >
          {SAVE_LABEL[saveStatus]}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="rounded border border-stone-300 bg-white px-3 py-1 text-sm hover:bg-stone-100"
        >
          {copyLabel}
        </button>
        <div
          role="tablist"
          aria-label="View mode"
          className="flex overflow-hidden rounded border border-stone-300"
        >
          {tab("editor", "Editor")}
          {tab("markdown", "Markdown")}
        </div>
      </div>
    </header>
  );
}
