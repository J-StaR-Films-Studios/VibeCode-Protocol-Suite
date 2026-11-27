import { getCurrentSystemPrompt, type Context, type TranscriptContext } from "@earendil-works/pi-ai";

/**
 * Maps a Pi turn context (either legacy `Context` or normalized `TranscriptContext`)
 * to ACP prompt content blocks.
 *
 * The ACP session holds conversation history server-side, so repeat turns
 * send only the latest user message. The first turn on a session carries the
 * system prompt (unless already appended natively via `_meta.antigravity.systemPrompt.append`)
 * plus the transcript Pi hands us, so resumed/ephemeral sessions start with full context.
 */

export type AcpPromptBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type PiTurnContext = Context | TranscriptContext;

export const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  "image/bmp",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 50 * 1024 * 1024;

export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * Extract the effective system prompt from either a legacy `Context`
 * (`context.systemPrompt`) or a normalized `TranscriptContext` (leading and
 * mid-conversation `role: "system"` messages, including named `sections`).
 */
export function extractContextSystemPrompt(context: PiTurnContext): string | undefined {
  if ("systemPrompt" in context && typeof context.systemPrompt === "string") {
    const legacy = context.systemPrompt.trim();
    if (legacy) return legacy;
  }
  const messages = Array.isArray(context.messages) ? context.messages : [];
  if (messages.length === 0) return undefined;
  const rendered = getCurrentSystemPrompt(messages).trim();
  return rendered || undefined;
}

export function getConversationMessages(
  context: PiTurnContext,
): Array<{ role: string; content?: unknown }> {
  const messages = Array.isArray(context.messages) ? context.messages : [];
  return messages.filter((msg) => msg.role !== "system");
}

export function countNonTextParts(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  return content.filter(
    (part) =>
      part &&
      typeof part === "object" &&
      !("text" in part && typeof (part as { text: unknown }).text === "string"),
  ).length;
}

function estimateBase64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function extractImageBlocks(content: unknown): {
  images: Array<{ type: "image"; data: string; mimeType: string }>;
  omittedCount: number;
} {
  if (!Array.isArray(content)) return { images: [], omittedCount: 0 };
  const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
  let omittedCount = 0;
  let totalBytes = 0;

  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const record = part as Record<string, unknown>;
    if ("text" in record && typeof record.text === "string") continue;

    if (
      record.type === "image" &&
      typeof record.data === "string" &&
      record.data.length > 0 &&
      typeof record.mimeType === "string"
    ) {
      const mimeType = record.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      const bytes = estimateBase64Bytes(record.data);
      if (
        SUPPORTED_IMAGE_MIME_TYPES.has(mimeType) &&
        bytes <= MAX_IMAGE_BYTES &&
        totalBytes + bytes <= MAX_TOTAL_IMAGE_BYTES
      ) {
        totalBytes += bytes;
        images.push({ type: "image", data: record.data, mimeType });
        continue;
      }
    }
    omittedCount += 1;
  }

  return { images, omittedCount };
}

export type PromptMode = "full" | "delta" | { catchupFrom: number };

/**
 * Decide how much transcript a turn needs. The ACP session remembers only
 * the turns bridged through it, so when other-provider turns happened in
 * between (model switching), the gap must be caught up or the inner agent
 * answers without knowing what the other model discussed.
 */
export function decidePromptMode(
  messageCount: number,
  lastBridgedCount: number | undefined,
  turn: number,
  ephemeral: boolean,
): PromptMode {
  if (turn === 0 || ephemeral || lastBridgedCount === undefined) return "full";
  if (messageCount < lastBridgedCount) return "full"; // history rewritten (compaction)
  if (messageCount - lastBridgedCount > 2) return { catchupFrom: lastBridgedCount };
  return "delta";
}

function formatHistory(messages: Array<{ role: string; content?: unknown }>): string {
  return messages
    .map((msg) => {
      const text = extractText(msg.content).trim();
      if (!text) return "";
      const role =
        msg.role === "assistant"
          ? "ASSISTANT"
          : msg.role === "user"
            ? "USER"
            : String(msg.role).toUpperCase();
      return `[${role}]\n${text}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

export interface BuildTurnPromptOptions {
  isFirstTurn: boolean;
  catchupFrom?: number;
  /** Skip `[SYSTEM]` prefix when already passed via `session/new` `_meta.antigravity.systemPrompt.append`. */
  omitSystemPrompt?: boolean;
  /** Forward supported image parts natively when the server advertises `promptCapabilities.image`. */
  supportsImages?: boolean;
}

export function buildTurnPromptBlocks(
  context: PiTurnContext,
  options: BuildTurnPromptOptions,
): AcpPromptBlock[] {
  const { isFirstTurn, catchupFrom, omitSystemPrompt = false, supportsImages = false } = options;
  const messages = getConversationMessages(context);
  const last = messages.length > 0 ? messages[messages.length - 1] : undefined;
  const latestText = last ? extractText(last.content).trim() : "";

  const { images, omittedCount } = last && supportsImages
    ? extractImageBlocks(last.content)
    : { images: [], omittedCount: last ? countNonTextParts(last.content) : 0 };

  const attachmentNote =
    omittedCount > 0
      ? `\n\n[NOTE: ${omittedCount} non-text content part(s) were omitted; only supported text${supportsImages ? " and images are" : " is"} bridged in this version.]`
      : "";

  const latestBody = latestText || (images.length > 0 ? "" : "(empty message)");

  let promptText: string;
  if (!isFirstTurn && catchupFrom === undefined) {
    promptText = `${latestBody}${attachmentNote}`.trim();
  } else {
    const parts: string[] = [];
    const systemPrompt = isFirstTurn && !omitSystemPrompt ? extractContextSystemPrompt(context) : undefined;
    if (systemPrompt) {
      parts.push(`[SYSTEM]\n${systemPrompt}`);
    }
    const sliceFrom =
      !isFirstTurn && catchupFrom !== undefined
        ? Math.max(0, Math.min(catchupFrom, messages.length - 1))
        : 0;
    // Skip our own last bridged response on catch-up: the server already holds
    // it, and re-sending it would duplicate the most recent assistant turn.
    // (Aborted turns leave a user message at that index, which must be kept.)
    let start = sliceFrom;
    if (!isFirstTurn && messages[start]?.role === "assistant") start += 1;
    const history = formatHistory(messages.slice(start, -1));
    if (history) {
      parts.push(
        isFirstTurn
          ? `[HISTORY]\n${history}`
          : `[CATCH-UP: turns you missed while another model answered]\n${history}`,
      );
    }
    const requestSection = `${latestBody}${attachmentNote}`.trim();
    if (requestSection) {
      parts.push(`[CURRENT USER REQUEST]\n${requestSection}`);
    }
    promptText = parts.join("\n\n");
  }

  const blocks: AcpPromptBlock[] = [];
  if (promptText) blocks.push({ type: "text", text: promptText });
  blocks.push(...images);
  if (blocks.length === 0) blocks.push({ type: "text", text: "(empty message)" });
  return blocks;
}

export function buildTurnPrompt(
  context: PiTurnContext,
  isFirstTurn: boolean,
  catchupFrom?: number,
): string {
  const blocks = buildTurnPromptBlocks(context, {
    isFirstTurn,
    ...(catchupFrom !== undefined ? { catchupFrom } : {}),
    omitSystemPrompt: false,
    supportsImages: false,
  });
  return blocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}
