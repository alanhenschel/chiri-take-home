"use client";

type Props = {
  value: string;
  onChange: (value: string) => void;
};

export function MarkdownSource({ value, onChange }: Props) {
  return (
    <textarea
      aria-label="Markdown source"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      spellCheck={false}
      className="min-h-[60vh] w-full resize-y rounded border border-stone-300 bg-white p-3 font-mono text-sm focus:outline-2 focus:outline-indigo-500"
    />
  );
}
