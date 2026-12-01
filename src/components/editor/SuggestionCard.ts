import type { RenderCard } from "@/lib/editor/aiSuggestions";
import { wordDiff } from "@/lib/editor/wordDiff";

const OP_LABEL = { replace: "Edit", insert_after: "Add", delete: "Remove this block" } as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, className: string, onClick: () => void, disabled = false) {
  const b = el("button", className, label);
  b.type = "button";
  b.disabled = disabled;
  b.addEventListener("click", onClick);
  return b;
}

/** Word diff as DOM text nodes only (AI text is never injected as HTML). */
function renderDiff(oldText: string, newText: string): HTMLElement {
  const body = el("div", "ai-diff whitespace-pre-wrap break-words font-mono text-sm leading-relaxed");
  for (const part of wordDiff(oldText, newText)) {
    if (part.type === "same") body.append(document.createTextNode(part.text));
    else if (part.type === "removed") body.append(el("del", "bg-red-100 text-red-800 line-through", part.text));
    else body.append(el("ins", "bg-green-100 text-green-800 no-underline", part.text));
  }
  return body;
}

/** Card shown under a target block: word diff, reason, Accept / Reject. */
export const createSuggestionCard: RenderCard = (suggestion, actions) => {
  const stale = suggestion.status === "stale";
  const card = el("div", "ai-card not-prose my-3 rounded-md border border-stone-300 bg-white p-3 text-stone-800 shadow-sm");
  card.contentEditable = "false";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", `AI suggestion: ${OP_LABEL[suggestion.op]}`);
  card.dataset.suggestionId = suggestion.id;

  const header = el("div", "mb-2 flex items-baseline gap-2 text-xs");
  header.append(el("span", "font-semibold uppercase tracking-wide text-stone-500", OP_LABEL[suggestion.op]));
  if (suggestion.reason) header.append(el("span", "text-stone-600", suggestion.reason));
  card.append(header);

  if (stale) {
    card.append(el("p", "mb-2 text-sm text-amber-700", "This paragraph changed since the suggestion was made."));
  } else {
    card.append(renderDiff(suggestion.oldMarkdown, suggestion.newMarkdown));
  }

  const buttons = el("div", "mt-3 flex gap-2");
  const base = "rounded px-3 py-1 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900";
  buttons.append(
    button("✓ Accept", `${base} bg-green-700 text-white hover:bg-green-800 disabled:opacity-40`, () => actions.accept(suggestion.id), stale),
    button(stale ? "Dismiss" : "✗ Reject", `${base} border border-stone-300 hover:bg-stone-100`, () => actions.reject(suggestion.id)),
  );
  card.append(buttons);
  return card;
};
