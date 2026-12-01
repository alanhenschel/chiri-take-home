import { z } from "zod";

/** Shared between client and server: request/response contracts of /api/suggest. */

export const MAX_INSTRUCTION_CHARS = 500;
export const MAX_BLOCKS = 200;
export const MAX_TOTAL_MARKDOWN_CHARS = 40_000;
/** Document mode needs the whole text as context; larger docs require a selection. */
export const MAX_DOCUMENT_MODE_CHARS = 12_000;
export const MAX_EDITS = 8;
export const MAX_HISTORY_TURNS = 3;
export const MAX_REASON_CHARS = 120;
export const MAX_SUMMARY_CHARS = 200;

export const EditOpSchema = z.enum(["replace", "insert_after", "delete"]);
export type EditOp = z.infer<typeof EditOpSchema>;

export const ModeSchema = z.enum(["selection", "document", "insert"]);
export type Mode = z.infer<typeof ModeSchema>;

/** Id used by `insertAfter` / edits to insert before the first block. */
export const START_BLOCK_ID = "start";

const RequestBlockSchema = z.object({
  id: z.string().regex(/^b\d+$/).max(20),
  markdown: z.string(),
  editable: z.boolean(),
});
export type RequestBlock = z.infer<typeof RequestBlockSchema>;

const HistoryTurnSchema = z.object({
  instruction: z.string().max(MAX_INSTRUCTION_CHARS),
  summary: z.string().max(1000),
  edits: z.array(z.object({ blockId: z.string(), op: EditOpSchema, markdown: z.string() })).max(MAX_EDITS),
});

export const SuggestRequestSchema = z.object({
  instruction: z.string().trim().min(1).max(MAX_INSTRUCTION_CHARS),
  mode: ModeSchema,
  blocks: z.array(RequestBlockSchema).max(MAX_BLOCKS),
  insertAfter: z.string().nullable().default(null),
  history: z.array(HistoryTurnSchema).max(MAX_HISTORY_TURNS).default([]),
});
export type SuggestRequest = z.infer<typeof SuggestRequestSchema>;

/**
 * Shape the model must return. Length limits are NOT in the schema because
 * strict structured-output providers reject some keywords; they are enforced
 * (by truncation) in parseResponse.ts instead.
 */
export const AiEditSchema = z.object({
  blockId: z.string(),
  op: EditOpSchema,
  markdown: z.string(),
  reason: z.string(),
});
export const AiResponseSchema = z.object({
  summary: z.string(),
  edits: z.array(AiEditSchema),
});
export type AiResponse = z.infer<typeof AiResponseSchema>;
export type AiEdit = z.infer<typeof AiEditSchema>;

export type SuggestSuccess = {
  summary: string;
  edits: AiEdit[];
  model: string;
};

export type SuggestErrorCode =
  | "invalid_request"
  | "too_large"
  | "rate_limited"
  | "ai_invalid_response"
  | "upstream_error"
  | "timeout"
  | "server_error";

export type SuggestError = { error: { code: SuggestErrorCode; message: string } };
