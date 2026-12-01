import "server-only";
import { OpenRouterError, TOTAL_BUDGET_MS, createCompletion } from "./openrouter";
import { InvalidAiOutputError, parseAiContent, sanitizeEdits } from "./parseResponse";
import { buildMessages, buildRetryMessages } from "./prompt";
import type { SuggestRequest, SuggestSuccess } from "./schema";

/** A retry needs at least this much of the shared budget left to be worth trying. */
const MIN_RETRY_BUDGET_MS = 8_000;

/** Runs the model with one retry on invalid output, then sanitizes the edits. */
export async function suggestEdits(req: SuggestRequest, signal?: AbortSignal): Promise<SuggestSuccess> {
  const messages = buildMessages(req);
  const deadline = Date.now() + TOTAL_BUDGET_MS;

  let completion = await createCompletion(messages, signal, deadline);
  let parsed;
  try {
    parsed = parseAiContent(completion.content);
  } catch (err) {
    if (!(err instanceof InvalidAiOutputError)) throw err;
    if (deadline - Date.now() < MIN_RETRY_BUDGET_MS) {
      throw new OpenRouterError("timeout", 504, "The AI took too long to respond. Try again.");
    }
    completion = await createCompletion(
      buildRetryMessages(messages, completion.content, err.message),
      signal,
      deadline,
    );
    try {
      parsed = parseAiContent(completion.content);
    } catch (err2) {
      if (!(err2 instanceof InvalidAiOutputError)) throw err2;
      throw new OpenRouterError("ai_invalid_response", 502, "The AI returned an invalid answer twice. Try again.");
    }
  }

  const { summary, edits } = sanitizeEdits(req, parsed);
  return { summary, edits, model: completion.model };
}
