# AI Co-author Markdown Editor

A single-page Markdown editor where an AI agent works alongside you instead of in a chat sidebar. You write in a WYSIWYG editor (Tiptap 3, with a raw Markdown toggle). The AI proposes small, targeted edits to the blocks you point at. Each edit shows up as a word-level diff right under the block it changes. You stay in control: nothing touches your document until you accept it.

Built with Next.js 16 (App Router), strict TypeScript, Tiptap/ProseMirror, and OpenRouter.

## The core interaction

1. **Ask.** Select text and use the bubble menu (`Improve`, `Shorten`, `More formal`, `Fix grammar`, or `Ask AI…` for a free-form instruction). Or press **⌘K / Ctrl+K** anywhere. With a selection, the AI may edit those blocks. On an empty line, it writes new content there. A `Whole document` chip lets it touch any block, capped at 8 edits.
2. **Review.** Each proposed change appears as an inline diff card under its block (red strikethrough = removed, green = added, plus a one-line reason). The original block is highlighted.
3. **Decide.** `Accept` or `Reject` per card, or `Accept all` (⌘Enter) / `Reject all` (Esc) from the session bar.
4. **Refine.** In the same composer, type a follow-up ("shorter", "keep the first sentence") or click a chip (`Shorter`, `More formal`, `Add an example`, `Simpler`). Pending cards are replaced by a new version. Cards you already accepted or rejected stay as they are.

If you edit a block while its suggestion is pending, the card is marked stale and Accept is disabled.

## Run it

```bash
cp .env.example .env.local     # then set OPENROUTER_API_KEY in .env.local
npm install
npm run dev                    # http://localhost:3000
```

Optional overrides in `.env.local`: `OPENROUTER_MODEL`, `OPENROUTER_FALLBACK_MODEL`.

The key is read only on the server (`process.env.OPENROUTER_API_KEY` in a `server-only` module). It never reaches the client bundle.

Tests:

```bash
npm test                              # Vitest unit tests
npx playwright install chromium       # once
npm run test:e2e                      # Playwright, /api/suggest is mocked: no API spend
npm run lint && npm run typecheck
```

## Architecture

```
src/app/api/suggest/route.ts      only place that talks to OpenRouter (same-origin check, size caps)
src/lib/ai/
  schema.ts                       zod schemas: request, response, errors (shared client/server)
  prompt.ts                       system prompt + message builder (pure)
  openrouter.ts                   fetch wrapper: shared deadline, model fallback (server-only)
  suggest.ts                      orchestration: call, validate, one retry on invalid JSON
  parseResponse.ts                validate and sanitize edits (unknown/non-editable ids, no-ops, dupes)
src/lib/editor/
  markdown.ts                     adapter over @tiptap/markdown (all Markdown I/O goes through it)
  blocks.ts                       top-level block extraction with positions
  aiSuggestionsState.ts           pure reducer for the AI session (stale detection, late-response guard)
  aiSuggestions.ts                Tiptap extension / ProseMirror plugin: decorations only
  applySuggestion.ts              transaction builders for accept / accept all
  aiShortcuts.ts                  editor keymap for Esc / Cmd+Enter while reviewing
  sessionRequest.ts               builds requests, incl. refinement history (max 3 turns)
  wordDiff.ts                     word-level diff (jsdiff)
src/components/                   DocumentWorkspace, Toolbar, MarkdownSource
src/components/editor/            RichEditor, SelectionBubble, AiComposer, SuggestionCard
src/hooks/                        useAiSession (network + session), useAutosave (localStorage)
tests/unit, tests/e2e             Vitest and Playwright
docs/PLAN.md                      the full design this was built from
scripts/export-sessions.sh        exports the AI session files into ai-sessions/ with keys masked
```

### Model and cost

- Primary: `anthropic/claude-haiku-5.5` ($0.10 / $0.50 per 1M tokens in/out). Fallback: `openai/gpt-6-luna`, same price, sent through OpenRouter's `models` list.
- Structured output (`json_schema`, strict) with `require_parameters`, reasoning set to minimal, `max_tokens: 1500`.
- Typical call costs about $0.0001 to $0.0006. One measured real call: 835 tokens in, 109 out, **$0.000138**. The $5 cap covers thousands of calls. E2E tests never call the API.

## Key decisions and trade-offs

- **Cards under blocks, not inline tracked changes.** A card below the block gives a clear word diff, and per-block accept/reject comes for free. Mapping word diffs onto ProseMirror marks and formatting is much more work and easier to get wrong.
- **Per-block granularity.** One top-level block (paragraph, heading, list, code, quote) is the unit of suggestion. It is coarse enough for coherent AI edits and fine enough for partial acceptance.
- **No streaming.** The response is short, structured JSON, and diffs are computed on whole blocks, so partial output has nothing useful to render. A loading shimmer and a Cancel button are enough.
- **No slash menu.** The bubble menu and ⌘K cover the same intent with less code.
- **Suggestions are display-only plugin state until accepted.** They are decorations, so the document stays valid, autosave never stores half-applied AI text, and rejecting costs nothing.
- **One undo step per accept.** Each accept is one transaction, so ⌘Z reverts exactly one acceptance. Accept all is a single transaction as well.
- **One active AI session at a time.** A new request aborts the previous one, and late responses are ignored by session id. This removes overlapping-diff races.
- **Server-side guardrails.** The server only accepts edits to blocks marked editable, drops no-ops and duplicates, and caps edits at 8. AI Markdown is parsed into the editor schema and never injected as HTML.

## Known limitations

- Undo after accepting does not put the card back to pending. Decided cards stay final.
- The composer is a sticky bottom bar, not floating under the block.
- Accepting an insert on an empty line leaves the empty paragraph in place.
- The discard guard ("Discard current suggestions?") uses `window.confirm`.
- No rate limiting. `/api/suggest` only does a same-origin check. This is a local demo and the key has a $5 cap, but do not deploy it publicly as is.
- In Markdown view, edits are applied to the editor debounced (300 ms), and entering that view clears any pending AI session.
- Pending suggestions are not persisted across reloads. Only the document is (localStorage).
- Desktop Chromium only for E2E. No mobile polish.
- Without `OPENROUTER_API_KEY` in `.env.local`, AI requests fail with a generic error in the UI; the server logs that the key is missing.

## What I would do with more time

- Render suggestions as inline tracked changes inside the text.
- Hunk-level accept/reject inside a block.
- Stream responses, with partial-card rendering.
- Replace `window.confirm` with an inline confirmation.
- Version history showing how the document evolved with AI help.
- More tests around stale suggestions and request races, and a real rate limit before any public deployment.

## How AI was used

The whole project was built with Claude Code using a multi-agent workflow, orchestrated from a main Claude Code session:

- **arquiteto** (Opus) wrote `docs/PLAN.md` (architecture, API contract, phases, risks). I validated it before any code was written.
- **frontend** (Sonnet) implemented the phases in order.
- **review** (Sonnet) acted as a gate after phases 2 and 3, reviewed phases 4-5 and the whole diff, and did a last submission-readiness pass. It reports only. Its blocking findings went back to frontend (for example the shared request deadline, the same-origin check, and anchor handling for sibling inserts).
- **qa** (Sonnet) wrote Vitest and Playwright tests with OpenRouter mocked, to save the budget.

Where to look:

- `.claude/agents/` has the agent definitions.
- `docs/PLAN.md` has the plan the agents followed.
- `work.log` records decisions, deviations from the plan, review outcomes, and what was verified.
- `ai-sessions/` has the raw Claude Code session `.jsonl` files (main session and subagent transcripts), unedited except that OpenRouter keys are masked. Generated by `scripts/export-sessions.sh`.
