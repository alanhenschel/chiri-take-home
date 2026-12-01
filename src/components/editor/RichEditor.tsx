"use client";

import { EditorContent, type Editor } from "@tiptap/react";

export function RichEditor({ editor }: { editor: Editor | null }) {
  return (
    <EditorContent
      editor={editor}
      className="prose prose-stone max-w-none"
      aria-label="Document editor"
    />
  );
}
