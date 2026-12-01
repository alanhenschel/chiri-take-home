import { OpenRouterError } from "@/lib/ai/openrouter";
import {
  MAX_DOCUMENT_MODE_CHARS,
  MAX_TOTAL_MARKDOWN_CHARS,
  START_BLOCK_ID,
  SuggestRequestSchema,
  type SuggestError,
  type SuggestErrorCode,
  type SuggestRequest,
} from "@/lib/ai/schema";
import { suggestEdits } from "@/lib/ai/suggest";

export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

/** Hard cap on the raw body before parsing (JSON overhead on top of 40k chars of Markdown). */
const MAX_BODY_CHARS = 200_000;
/** Same cap for the content-length header (bytes; UTF-8 can be up to 4 bytes per char). */
const MAX_BODY_BYTES = MAX_BODY_CHARS * 4;

function errorResponse(code: SuggestErrorCode, status: number, message: string): Response {
  const body: SuggestError = { error: { code, message } };
  return Response.json(body, { status });
}

/** Cross-field checks that zod alone does not express. Returns an error response or null. */
function checkRequest(req: SuggestRequest): Response | null {
  const total = req.blocks.reduce((n, b) => n + b.markdown.length, 0);
  if (total > MAX_TOTAL_MARKDOWN_CHARS) {
    return errorResponse("too_large", 413, "The document is too large. Select a smaller part.");
  }
  if (req.mode === "document" && total > MAX_DOCUMENT_MODE_CHARS) {
    return errorResponse("too_large", 413, "The document is too large for whole-document edits. Select a part of it.");
  }
  if (req.mode === "insert") {
    const ok = req.insertAfter === START_BLOCK_ID || req.blocks.some((b) => b.id === req.insertAfter);
    if (!ok) return errorResponse("invalid_request", 400, "Invalid insertion point.");
  } else if (!req.blocks.some((b) => b.editable)) {
    return errorResponse("invalid_request", 400, "Nothing is selected to edit.");
  }
  return null;
}

/** Rejects cross-origin browser requests: an Origin header, when present, must match the host. */
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) {
    return errorResponse("invalid_request", 403, "Cross-origin requests are not allowed.");
  }

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return errorResponse("too_large", 413, "The request is too large.");
  }
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) {
    return errorResponse("too_large", 413, "The request is too large.");
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return errorResponse("invalid_request", 400, "The request is not valid JSON.");
  }

  const parsed = SuggestRequestSchema.safeParse(json);
  if (!parsed.success) {
    return errorResponse("invalid_request", 400, "The request is invalid.");
  }
  const rejection = checkRequest(parsed.data);
  if (rejection) return rejection;

  try {
    return Response.json(await suggestEdits(parsed.data, request.signal));
  } catch (err) {
    // Client went away: nobody is listening, so send an empty 499.
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (err instanceof OpenRouterError) return errorResponse(err.code, err.status, err.message);
    console.error("[ai] unexpected error:", err instanceof Error ? err.name : "unknown");
    return errorResponse("server_error", 500, "Something went wrong. Try again.");
  }
}
