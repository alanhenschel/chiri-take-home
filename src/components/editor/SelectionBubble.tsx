"use client";

import type { Editor } from "@tiptap/core";
import { BubbleMenu } from "@tiptap/react/menus";

const QUICK_ACTIONS = [
  { label: "Improve", instruction: "Improve the writing: clearer and more fluent, same meaning." },
  { label: "Shorten", instruction: "Make it more concise without losing key information." },
  { label: "More formal", instruction: "Rewrite in a more formal tone." },
  { label: "Fix grammar", instruction: "Fix grammar, spelling and punctuation only." },
] as const;

type Props = {
  editor: Editor;
  onQuickAction: (instruction: string) => void;
  onAsk: () => void;
};

const button =
  "rounded px-2 py-1 text-sm text-stone-100 hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-white";

/** Floating menu over a text selection: one-click edits plus a free-form "Ask AI…". */
export function SelectionBubble({ editor, onQuickAction, onAsk }: Props) {
  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: "top" }}
      shouldShow={({ state, element, view }) =>
        !state.selection.empty && (view.hasFocus() || element.contains(document.activeElement))
      }
    >
      <div role="toolbar" aria-label="Ask AI about the selection" className="flex items-center gap-1 rounded-md bg-stone-900 p-1 shadow-lg">
        {QUICK_ACTIONS.map((a) => (
          <button key={a.label} type="button" className={button} onClick={() => onQuickAction(a.instruction)}>
            {a.label}
          </button>
        ))}
        <span aria-hidden className="mx-1 h-4 w-px bg-stone-600" />
        <button type="button" className={`${button} font-medium`} onClick={onAsk}>
          Ask AI…
        </button>
      </div>
    </BubbleMenu>
  );
}
