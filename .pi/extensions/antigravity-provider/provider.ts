import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type ThinkingContent,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AcpError } from "./acp-client.ts";
import {
  AcpSessionManager,
  debugTiming,
  type AcpPromptResult,
  type AcpPromptUsage,
  type AcpSessionInfo,
} from "./acp-session.ts";
import {
  persistCatalog,
  startupCatalog,
  toCatalogEntries,
  toPiModels,
  type CatalogEntry,
} from "./catalog.ts";
import {
  buildTurnPromptBlocks,
  decidePromptMode,
  extractContextSystemPrompt,
  getConversationMessages,
  type PiTurnContext,
} from "./prompt-mapper.ts";
import type { AntigravityBinaryLinkConfig, AntigravityUiReporter } from "./types.ts";

type StreamContentBlock = TextContent | ThinkingContent;

function mapStopReason(acpStopReason: string): "stop" | "length" {
  switch (acpStopReason) {
    case "max_tokens":
    case "max_turn_requests":
      return "length";
    default:
      return "stop";
  }
}

function isAbortLike(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /abort/i.test(message);
}

/**
 * Fallback token estimate when a legacy ACP server reports no usage.
 * Matches Pi's convention for usage-less providers (chars / 4).
 */
export function estimateTurnUsage(promptText: string, outputText: string): {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
} {
  const input = Math.ceil(promptText.length / 4);
  const output = Math.ceil(outputText.length / 4);
  return { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output };
}

function toPiUsage(
  realUsage: AcpPromptUsage | undefined,
  promptText: string,
  outputText: string,
): {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  totalTokens: number;
} {
  if (!realUsage) {
    return estimateTurnUsage(promptText, outputText);
  }
  // Pi's Usage contract specifies `reasoning` as a subset of `output` (`reasoning <= output`).
  const reasoning = realUsage.thoughtTokens;
  const output =
    reasoning !== undefined && reasoning > realUsage.outputTokens
      ? realUsage.outputTokens + reasoning
      : realUsage.outputTokens;
  const componentSum =
    realUsage.inputTokens + output + realUsage.cachedReadTokens + realUsage.cachedWriteTokens;
  return {
    input: realUsage.inputTokens,
    output,
    cacheRead: realUsage.cachedReadTokens,
    cacheWrite: realUsage.cachedWriteTokens,
    ...(reasoning !== undefined ? { reasoning } : {}),
    totalTokens: Math.max(realUsage.totalTokens, componentSum),
  };
}

export class AntigravityProviderRuntime {
  private uiReporter?: AntigravityUiReporter;
  private manager: AcpSessionManager;
  private entries: CatalogEntry[];
  private turnCounts = new Map<string, number>();
  private lastBridgedCounts = new Map<string, number>();
  private readonly onCatalogChanged?: () => void;

  constructor(
    linkConfig: AntigravityBinaryLinkConfig = {},
    cwd?: string,
    onCatalogChanged?: () => void,
  ) {
    this.manager = new AcpSessionManager(linkConfig, cwd);
    this.entries = startupCatalog();
    this.onCatalogChanged = onCatalogChanged;
  }

  setUiReporter(reporter?: AntigravityUiReporter) {
    this.uiReporter = reporter;
  }

  private emitUi(event: Parameters<AntigravityUiReporter>[0]) {
    try {
      this.uiReporter?.(event);
    } catch {
      // Ignore UI callback errors
    }
  }

  getModels(): Model<Api>[] {
    return toPiModels(this.entries);
  }

  getCatalogEntries(): CatalogEntry[] {
    return [...this.entries];
  }

  getAgentVersion(): string | undefined {
    return this.manager.getAgentVersion();
  }

  /** Replace the catalog; returns true when ids, display names, or context windows changed. */
  refreshCatalog(entries: CatalogEntry[], catalogFile?: string): boolean {
    if (entries.length === 0) return false;
    const fingerprint = (list: CatalogEntry[]) =>
      list.map((e) => `${e.id}\u0000${e.name}\u0000${e.contextWindow ?? ""}`).join("\n");
    if (fingerprint(this.entries) === fingerprint(entries)) return false;
    this.entries = entries;
    persistCatalog(entries, catalogFile);
    return true;
  }

  stream(
    model: Model<Api>,
    context: PiTurnContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();

    (async () => {
      this.emitUi({ phase: "start", modelId: model.id });
      // The agent loop only forwards deltas to chat after a "start" event.
      // Push first so "Working" streams immediately, even while the server cold-starts.
      stream.push({ type: "start", partial: this.partialMessage(model, "") });
      let session: AcpSessionInfo | undefined;
      let releaseMain: (() => void) | undefined;
      let ephemeral = false;

      try {
        const systemPrompt = extractContextSystemPrompt(context);
        // Prefer the conversational main session; concurrent calls (parallel
        // subagents) get their own ephemeral session on the same process.
        const claim = this.manager.tryClaimMain(systemPrompt);
        if (claim) {
          const acquired = await claim;
          session = acquired.session;
          releaseMain = acquired.release;
        } else {
          session = await this.manager.createEphemeral(systemPrompt);
          ephemeral = true;
        }

        // The first session supplies the live catalog without a second ACP
        // session or any work during Pi startup.
        try {
          if (this.refreshCatalog(toCatalogEntries(session))) this.onCatalogChanged?.();
        } catch {
          // Catalog persistence and picker updates must not block the turn.
        }

        // Pi thinking slider (options.reasoning) sets `thought_level` (1.4/1.5+) or effort variant (legacy).
        await this.manager.setModel(session, model.id, options?.reasoning);

        const turn = this.turnCounts.get(session.sessionId) ?? 0;
        const messageCount = getConversationMessages(context).length;
        const mode = ephemeral
          ? "full"
          : decidePromptMode(messageCount, this.lastBridgedCounts.get(session.sessionId), turn, false);
        const promptBlocks = buildTurnPromptBlocks(context, {
          isFirstTurn: mode === "full",
          ...(typeof mode === "object" ? { catchupFrom: mode.catchupFrom } : {}),
          omitSystemPrompt: Boolean(session.systemPromptAppended),
          supportsImages: Boolean(session.promptCapabilities?.image),
        });
        const promptTextForFallback = promptBlocks
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text)
          .join("\n");

        // Append-only block state so interleaved text / thinking / tool activity
        // always keeps monotonic contentIndex values and never emits deltas after *_end.
        const contentBlocks: StreamContentBlock[] = [];
        let activeBlockIndex = -1;
        let activeBlockKind: "thinking" | "text" | null = null;
        const snapshotBlocks = (): StreamContentBlock[] =>
          contentBlocks.map((block) => ({ ...block }));
        const partialFromBlocks = () => this.partialMessageFromBlocks(model, snapshotBlocks());

        const closeActiveBlock = () => {
          if (activeBlockKind === null || activeBlockIndex < 0) return;
          const block = contentBlocks[activeBlockIndex];
          if (activeBlockKind === "thinking" && block?.type === "thinking") {
            stream.push({
              type: "thinking_end",
              contentIndex: activeBlockIndex,
              content: block.thinking,
              partial: partialFromBlocks(),
            });
          } else if (activeBlockKind === "text" && block?.type === "text") {
            stream.push({
              type: "text_end",
              contentIndex: activeBlockIndex,
              content: block.text,
              partial: partialFromBlocks(),
            });
          }
          activeBlockKind = null;
          activeBlockIndex = -1;
        };

        const appendBlock = (kind: "thinking" | "text", delta: string) => {
          if (activeBlockKind !== kind) {
            closeActiveBlock();
            contentBlocks.push(
              kind === "thinking" ? { type: "thinking", thinking: "" } : { type: "text", text: "" },
            );
            activeBlockIndex = contentBlocks.length - 1;
            activeBlockKind = kind;
            stream.push({
              type: kind === "thinking" ? "thinking_start" : "text_start",
              contentIndex: activeBlockIndex,
              partial: partialFromBlocks(),
            });
          }
          const current = contentBlocks[activeBlockIndex];
          if (kind === "thinking" && current?.type === "thinking") {
            current.thinking += delta;
            stream.push({
              type: "thinking_delta",
              contentIndex: activeBlockIndex,
              delta,
              partial: partialFromBlocks(),
            });
          } else if (kind === "text" && current?.type === "text") {
            current.text += delta;
            stream.push({
              type: "text_delta",
              contentIndex: activeBlockIndex,
              delta,
              partial: partialFromBlocks(),
            });
          }
        };

        const turnStarted = Date.now();
        let firstEventLogged = false;
        const logFirstEvent = (kind: string) => {
          if (firstEventLogged) return;
          firstEventLogged = true;
          debugTiming(`acp-first-${kind}`, turnStarted);
        };
        const unsubscribeText = this.manager.onText((sessionId, text) => {
          if (sessionId !== session!.sessionId) return;
          logFirstEvent("text");
          this.emitUi({ phase: "streaming", modelId: model.id });
          appendBlock("text", text);
        });
        const unsubscribeThought = this.manager.onThought((sessionId, text) => {
          if (sessionId !== session!.sessionId) return;
          logFirstEvent("thought");
          this.emitUi({ phase: "thinking", modelId: model.id, message: text.slice(0, 120) });
          appendBlock("thinking", text);
        });
        const unsubscribeActivity = this.manager.onActivity((sessionId, message) => {
          if (sessionId !== session!.sessionId) return;
          logFirstEvent("activity");
          const phase = message.startsWith("plan") ? "plan" : "tool_activity";
          this.emitUi({ phase, modelId: model.id, message });
          appendBlock("thinking", `\n[${phase === "plan" ? "plan" : "tool"}] ${message}`);
        });

        try {
          const rawPromptResult = (await this.manager.prompt(
            session,
            promptBlocks,
            options?.signal,
          )) as AcpPromptResult | string;
          const stopReason =
            typeof rawPromptResult === "string"
              ? rawPromptResult
              : rawPromptResult?.stopReason ?? "end_turn";
          const realUsage =
            typeof rawPromptResult === "string" ? undefined : rawPromptResult?.usage;

          if (stopReason === "cancelled") {
            throw new AcpError("Request was aborted");
          }
          // Antigravity 1.5 maps QUOTA_EXHAUSTED directly to stopReason === "refusal".
          if (stopReason === "refusal") {
            throw new AcpError("You have reached your Antigravity quota for this period.");
          }

          // Advance bridged turn bookkeeping only after the prompt completes cleanly,
          // so a failed initial turn still sends full history on retry.
          if (!ephemeral) {
            this.turnCounts.set(session.sessionId, turn + 1);
            this.lastBridgedCounts.set(session.sessionId, messageCount);
          }

          closeActiveBlock();
          const finalBlocks: StreamContentBlock[] =
            contentBlocks.length > 0 ? snapshotBlocks() : [{ type: "text", text: "" }];
          const outputTextForFallback = finalBlocks
            .map((b) => (b.type === "thinking" ? b.thinking : b.text))
            .join("");
          const reason = mapStopReason(stopReason);

          stream.push({
            type: "done",
            reason,
            message: this.doneMessageFromBlocks(
              model,
              finalBlocks,
              reason,
              promptTextForFallback,
              outputTextForFallback,
              realUsage,
              session.currentThoughtLevel,
              stopReason,
            ),
          });
          this.emitUi({ phase: "success", modelId: model.id });
        } finally {
          unsubscribeText();
          unsubscribeThought();
          unsubscribeActivity();
        }
        stream.end();
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        const aborted = isAbortLike(error, options?.signal);
        this.emitUi({ phase: "error", modelId: model.id, message: aborted ? "Request was aborted" : err.message });
        stream.push({
          type: "error",
          reason: aborted ? "aborted" : "error",
          error: this.errorMessage(model, aborted ? "Request was aborted" : err.message, aborted ? "aborted" : "error"),
        });
        stream.end();
      } finally {
        if (releaseMain) {
          releaseMain();
        } else if (session && ephemeral) {
          await this.manager.closeSession(session);
        }
      }
    })();

    return stream;
  }

  private baseMessage(
    model: Model<Api>,
    usage?: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      reasoning?: number;
      totalTokens: number;
    },
  ): Omit<AssistantMessage, "content" | "stopReason"> {
    return {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: usage?.input ?? 0,
        output: usage?.output ?? 0,
        cacheRead: usage?.cacheRead ?? 0,
        cacheWrite: usage?.cacheWrite ?? 0,
        ...(usage?.reasoning !== undefined ? { reasoning: usage.reasoning } : {}),
        totalTokens: usage?.totalTokens ?? 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: Date.now(),
    };
  }

  private partialMessage(model: Model<Api>, fullText: string, thinking?: string): AssistantMessage {
    return {
      ...this.baseMessage(model),
      content: [
        ...(thinking !== undefined ? [{ type: "thinking", thinking } as const] : []),
        { type: "text", text: fullText },
      ],
      stopReason: "stop",
    };
  }

  private partialMessageFromBlocks(
    model: Model<Api>,
    content: StreamContentBlock[],
  ): AssistantMessage {
    return {
      ...this.baseMessage(model),
      content,
      stopReason: "stop",
    };
  }

  private doneMessageFromBlocks(
    model: Model<Api>,
    content: StreamContentBlock[],
    reason: "stop" | "length",
    promptText: string,
    outputText: string,
    realUsage?: AcpPromptUsage,
    providerThinkingLevel?: string,
    rawStopReason?: string,
  ): AssistantMessage {
    const usage = toPiUsage(realUsage, promptText, outputText);
    return {
      ...this.baseMessage(model, usage),
      content,
      stopReason: reason,
      ...(providerThinkingLevel ? { providerThinkingLevel } : {}),
      ...(rawStopReason ? { rawStopReason } : {}),
    };
  }

  private errorMessage(model: Model<Api>, message: string, stopReason: "error" | "aborted"): AssistantMessage {
    return {
      ...this.baseMessage(model),
      content: [],
      stopReason,
      errorMessage: message,
    };
  }

  shutdown(): void {
    this.manager.shutdown();
    this.turnCounts.clear();
    this.lastBridgedCounts.clear();
  }
}

export function registerAntigravityProvider(pi: ExtensionAPI, runtime: AntigravityProviderRuntime) {
  pi.registerProvider("antigravity", {
    baseUrl: "acp://antigravity",
    apiKey: "antigravity-acp",
    api: "antigravity-acp" as Api,
    models: runtime.getModels(),
    streamSimple: (model, context, options) => runtime.stream(model, context, options),
  });
}

export { AcpError };
