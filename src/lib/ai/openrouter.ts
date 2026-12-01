import "server-only";
import { z } from "zod";
import type { ChatMessage } from "./prompt";
import { AiResponseSchema, type SuggestErrorCode } from "./schema";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
/** Total time budget for one /api/suggest call (all attempts); the route allows 30 s. */
export const TOTAL_BUDGET_MS = 28_000;
const MAX_TOKENS = 1500;
export const DEFAULT_MODEL = "anthropic/claude-haiku-5.5";
export const DEFAULT_FALLBACK_MODEL = "openai/gpt-6-luna";

/** Error whose message is always safe to show to the user. */
export class OpenRouterError extends Error {
  constructor(
    readonly code: SuggestErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type CompletionResult = { content: string; model: string };

type OpenRouterBody = {
  model?: string;
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

const jsonSchema = () => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(AiResponseSchema);
  void _ignored;
  return schema;
};

const timeoutError = () => new OpenRouterError("timeout", 504, "The AI took too long to respond. Try again.");

/**
 * Calls OpenRouter once. `signal` is the caller's (client disconnect) signal;
 * `deadline` is an absolute `Date.now()` timestamp shared by all attempts.
 */
export async function createCompletion(
  messages: ChatMessage[],
  signal?: AbortSignal,
  deadline: number = Date.now() + TOTAL_BUDGET_MS,
): Promise<CompletionResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    console.error("[ai] OPENROUTER_API_KEY is not set");
    throw new OpenRouterError("server_error", 500, "The AI service is not configured.");
  }

  const primary = process.env.OPENROUTER_MODEL || DEFAULT_MODEL;
  const fallback = process.env.OPENROUTER_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL;

  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutError();

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), remaining);
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;

  try {
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        signal: combined,
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          models: [primary, fallback],
          messages,
          max_tokens: MAX_TOKENS,
          // Both default models list `reasoning` in supported_parameters (checked on /api/v1/models).
          reasoning: { effort: "minimal" },
          response_format: {
            type: "json_schema",
            json_schema: { name: "doc_edits", strict: true, schema: jsonSchema() },
          },
          provider: { require_parameters: true },
          usage: { include: true },
        }),
      });
    } catch (err) {
      if (timeout.signal.aborted) throw timeoutError();
      if (signal?.aborted) throw err;
      console.error("[ai] network error calling OpenRouter:", err instanceof Error ? err.name : "unknown");
      throw new OpenRouterError("upstream_error", 502, "Could not reach the AI service. Try again.");
    }

    if (!res.ok) {
      // Never forward the upstream body: log only the status.
      console.error(`[ai] OpenRouter responded ${res.status}`);
      if (res.status === 429) {
        throw new OpenRouterError("rate_limited", 429, "The AI service is busy. Wait a moment and try again.");
      }
      throw new OpenRouterError("upstream_error", 502, "The AI service returned an error. Try again.");
    }

    let body: OpenRouterBody;
    try {
      body = (await res.json()) as OpenRouterBody;
    } catch (err) {
      if (timeout.signal.aborted) throw timeoutError();
      if (signal?.aborted) throw err;
      throw new OpenRouterError("upstream_error", 502, "The AI service returned an unreadable response.");
    }

    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content === "") {
      throw new OpenRouterError("ai_invalid_response", 502, "The AI returned an empty response. Try again.");
    }

    const model = body.model ?? primary;
    const u = body.usage;
    console.info(
      `[ai] model=${model} prompt_tokens=${u?.prompt_tokens ?? "?"} completion_tokens=${u?.completion_tokens ?? "?"} cost_usd=${u?.cost ?? "?"}`,
    );
    return { content, model };
  } finally {
    clearTimeout(timer);
  }
}
