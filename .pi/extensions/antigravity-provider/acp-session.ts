import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpClient, AcpError } from "./acp-client.ts";
import {
  isCompatibleAntigravityVersion,
  OPEN_MODEL_ACCESS_RELEASE,
  resolveAntigravityBinary,
  type AntigravityBinaryConfig,
} from "./binary.ts";
import type { AcpPromptBlock } from "./prompt-mapper.ts";
import type { AntigravityBinaryLinkConfig } from "./types.ts";

/**
 * Phase timing log for slow-turn diagnosis. Off by default; enable with
 * ANTIGRAVITY_DEBUG=1. Appends to ~/.takomi/antigravity-debug.log.
 */
export function debugTiming(phase: string, startedAt: number): void {
  if (process.env.ANTIGRAVITY_DEBUG !== "1") return;
  try {
    const elapsed = Date.now() - startedAt;
    const line = `${new Date().toISOString()} ${phase} +${elapsed}ms\n`;
    const file = path.join(os.homedir(), ".takomi", "antigravity-debug.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line, "utf8");
  } catch {
    // Diagnosis must never break turns.
  }
}

/**
 * Owns one ACP process (`agy acp` or legacy server) and the sessions multiplexed over it.
 *
 * Tool policy is unlimited (explicit user decision): permission requests are
 * answered with the agent-preferred allow option (except on cancelled sessions,
 * which answer cancelled), and the client advertises no fs/terminal mediation
 * so the agent uses its own tools directly.
 */

export interface AcpSelectOption {
  value: string;
  name?: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: unknown;
  options?: Array<AcpSelectOption | { options: AcpSelectOption[] }>;
}

export interface AcpPromptCapabilities {
  image?: boolean;
  audio?: boolean;
  embeddedContext?: boolean;
}

export interface AcpPromptUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  thoughtTokens?: number;
  totalTokens: number;
}

export interface AcpPromptResult {
  stopReason: string;
  usage?: AcpPromptUsage;
}

export interface AcpSessionInfo {
  sessionId: string;
  modelConfigId: string;
  currentModel?: string;
  configOptions: AcpConfigOption[];
  availableModels: Array<{ modelId: string; name: string }>;
  thoughtLevelConfigId?: string;
  currentThoughtLevel?: string;
  availableThoughtLevels?: Array<{ value: string; name: string }>;
  hasSeparateThoughtLevel?: boolean;
  agentVersion?: string;
  promptCapabilities?: AcpPromptCapabilities;
  supportsSystemPromptAppend?: boolean;
  systemPromptAppended?: boolean;
  contextWindow?: number;
}

interface SessionUpdateNotification {
  sessionId: string;
  update: { sessionUpdate: string; content?: unknown; [key: string]: unknown };
}

export type SessionTextHandler = (sessionId: string, text: string) => void;
export type SessionThoughtHandler = (sessionId: string, text: string) => void;
export type SessionActivityHandler = (sessionId: string, message: string) => void;
export type SessionConfigHandler = (sessionId: string, session: AcpSessionInfo) => void;

const SIGN_IN_HINT =
  "Sign in to Antigravity first (run `agy acp --login` or `agy login`, or sign in via Takomi Code / T3 Code Settings > Providers > Antigravity) and retry.";
const NATIVE_CLI_NO_BROWSER_PREFIX = "No browser is available here";
const ACTIVITY_TEXT_LIMIT = 140;

export function isSignInError(error: unknown): boolean {
  if (!(error instanceof AcpError)) return false;
  return (
    error.code === -32000 ||
    (error.code === -32603 && error.message.includes(NATIVE_CLI_NO_BROWSER_PREFIX)) ||
    /sign.?in|auth|login/i.test(error.message)
  );
}

/**
 * Prefer `terminal-login` when advertised: it reuses stored credentials without
 * popping open a host browser on missing/expired tokens and returns -32000 cleanly.
 */
export function selectAuthMethodId(
  authMethods: ReadonlyArray<{ id?: string }> | undefined,
): string {
  if (authMethods?.some((method) => method?.id === "terminal-login")) {
    return "terminal-login";
  }
  return "oauth-personal";
}

export const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function splitEffort(modelId: string): { base: string; effort?: string } {
  const match = modelId.match(/-(off|minimal|low|medium|high|xhigh|max)$/i);
  if (!match) return { base: modelId };
  return { base: modelId.slice(0, -match[0].length), effort: match[1].toLowerCase() };
}

/** True when a model list encodes effort levels as sibling IDs (`foo-low`, `foo-high`). */
export function hasEffortSuffixedSiblings(modelIds: ReadonlyArray<string>): boolean {
  const bases = new Map<string, number>();
  for (const id of modelIds) {
    const { base, effort } = splitEffort(id);
    if (!effort) continue;
    const key = base.toLowerCase();
    const count = (bases.get(key) ?? 0) + 1;
    if (count >= 2) return true;
    bases.set(key, count);
  }
  return false;
}

function pickVariant(
  candidates: string[],
  base: string,
  effort: string | undefined,
): string | undefined {
  if (candidates.length === 0) return undefined;
  if (!effort || effort === "off") {
    const exactBase = candidates.find((c) => c.toLowerCase() === base.toLowerCase());
    if (exactBase) return exactBase;
    const noEffort = candidates.find((c) => !splitEffort(c).effort);
    return noEffort ?? candidates[0];
  }
  const want = effort.toLowerCase();
  const exact = candidates.find((c) => splitEffort(c).effort === want);
  if (exact) return exact;
  const wantIdx = EFFORT_ORDER.indexOf(want as (typeof EFFORT_ORDER)[number]);
  if (wantIdx === -1) return candidates[0];
  const ranked = [...candidates].sort((a, b) => {
    const ai = EFFORT_ORDER.indexOf((splitEffort(a).effort ?? "medium") as (typeof EFFORT_ORDER)[number]);
    const bi = EFFORT_ORDER.indexOf((splitEffort(b).effort ?? "medium") as (typeof EFFORT_ORDER)[number]);
    return Math.abs(ai - wantIdx) - Math.abs(bi - wantIdx);
  });
  return ranked[0];
}

/** Map a requested Pi thinking level onto the closest available ACP `thought_level` option. */
export function pickThoughtLevel(
  available: ReadonlyArray<{ value: string }>,
  effort: string | undefined,
): string | undefined {
  if (!effort || available.length === 0) return undefined;
  const want = effort.toLowerCase();
  const exact = available.find((o) => o.value.toLowerCase() === want);
  if (exact) return exact.value;
  const wantIdx = EFFORT_ORDER.indexOf(want as (typeof EFFORT_ORDER)[number]);
  if (wantIdx === -1) return undefined;
  const ranked = [...available].sort((a, b) => {
    const ai = EFFORT_ORDER.indexOf(a.value.toLowerCase() as (typeof EFFORT_ORDER)[number]);
    const bi = EFFORT_ORDER.indexOf(b.value.toLowerCase() as (typeof EFFORT_ORDER)[number]);
    const ad = ai === -1 ? Number.MAX_SAFE_INTEGER : Math.abs(ai - wantIdx);
    const bd = bi === -1 ? Number.MAX_SAFE_INTEGER : Math.abs(bi - wantIdx);
    return ad - bd;
  });
  return ranked[0]?.value;
}

/** Prefer the stickiest allow option the agent offers. */
export function selectAllowOptionId(
  options: Array<{ optionId?: string; kind?: string }>,
): string | undefined {
  const valid = options.filter((o) => o.optionId?.trim());
  return (
    valid.find((o) => o.kind === "allow_always")?.optionId?.trim() ||
    valid.find((o) => o.kind === "allow_once")?.optionId?.trim() ||
    valid[0]?.optionId?.trim()
  );
}

function flattenConfigSelectOptions(
  raw: AcpConfigOption["options"],
): Array<{ value: string; name: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ value: string; name: string }> = [];
  for (const entry of raw as Array<Record<string, unknown>>) {
    if (typeof entry.value === "string") {
      out.push({ value: entry.value, name: typeof entry.name === "string" ? entry.name : entry.value });
    } else if (Array.isArray(entry.options)) {
      for (const nested of entry.options as Array<Record<string, unknown>>) {
        if (typeof nested.value === "string") {
          out.push({ value: nested.value, name: typeof nested.name === "string" ? nested.name : nested.value });
        }
      }
    }
  }
  return out;
}

export function extractModelConfig(configOptions: AcpConfigOption[]): {
  id: string;
  currentValue?: string;
  options: Array<{ value: string; name: string }>;
} | undefined {
  const option = configOptions.find(
    (o) => (o.id === "model" || o.category === "model") && (o.type === undefined || o.type === "select"),
  );
  if (!option) return undefined;
  return {
    id: option.id,
    ...(typeof option.currentValue === "string" ? { currentValue: option.currentValue } : {}),
    options: flattenConfigSelectOptions(option.options),
  };
}

/** Runtime 1.4/1.5+ reports thinking level as its own `thought_level` select option. */
export function extractThoughtLevelConfig(configOptions: AcpConfigOption[]): {
  id: string;
  currentValue?: string;
  options: Array<{ value: string; name: string }>;
} | undefined {
  const option = configOptions.find(
    (o) =>
      (o.category === "thought_level" ||
        o.id === "thought_level" ||
        (o.category === "thinking" && o.type === "select")) &&
      (o.type === undefined || o.type === "select"),
  );
  if (!option) return undefined;
  return {
    id: option.id,
    ...(typeof option.currentValue === "string" ? { currentValue: option.currentValue } : {}),
    options: flattenConfigSelectOptions(option.options),
  };
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/** Parse per-turn usage from `session/prompt` result (Antigravity 1.5+). */
export function normalizeAcpPromptUsage(raw: unknown): AcpPromptUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const inputTokens = nonNegativeInt(record.inputTokens ?? record.input_tokens);
  const outputTokens = nonNegativeInt(record.outputTokens ?? record.output_tokens);
  const cachedReadTokens = nonNegativeInt(record.cachedReadTokens ?? record.cached_read_tokens) ?? 0;
  const cachedWriteTokens = nonNegativeInt(record.cachedWriteTokens ?? record.cached_write_tokens) ?? 0;
  const thoughtTokens = nonNegativeInt(record.thoughtTokens ?? record.thought_tokens);
  const reportedTotal = nonNegativeInt(record.totalTokens ?? record.total_tokens);
  if (inputTokens === undefined && outputTokens === undefined && reportedTotal === undefined) {
    return undefined;
  }
  const input = inputTokens ?? 0;
  const output = outputTokens ?? 0;
  const componentSum = input + output + cachedReadTokens + cachedWriteTokens;
  const totalTokens = reportedTotal !== undefined ? Math.max(reportedTotal, componentSum) : componentSum;
  return {
    inputTokens: input,
    outputTokens: output,
    cachedReadTokens,
    cachedWriteTokens,
    ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
    totalTokens,
  };
}

/** Truncate safely without splitting a UTF-16 surrogate pair. */
function boundUnicode(text: string, limit: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= limit) return compact;
  const head = compact.slice(0, Math.max(1, limit - 1)).replace(/[\uD800-\uDBFF]$/u, "");
  return `${head}…`;
}

/**
 * `agy` 1.5 reports its checklist as `Run update_steps` tool calls rather than
 * native ACP `plan` updates. Convert those to plan activity, ignoring failed
 * calls and omitting `skipped` steps.
 */
function formatUpdateStepsPlan(
  record: Record<string, unknown>,
  knownUpdateStepsCall = false,
): string | null | undefined {
  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (title !== "Run update_steps" && !knownUpdateStepsCall) return undefined;
  if (record.status === "failed") return null;
  const rawInput = record.rawInput;
  if (!rawInput || typeof rawInput !== "object") return null;
  const steps = (rawInput as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;
  const activeSteps = steps.filter(
    (s): s is { title: string; status?: string } =>
      Boolean(s) &&
      typeof s === "object" &&
      typeof (s as { title?: unknown }).title === "string" &&
      (s as { status?: unknown }).status !== "skipped",
  );
  if (activeSteps.length === 0) return null;
  const inProgress = activeSteps.find((s) => s.status === "in_progress");
  if (inProgress) return `plan: ${boundUnicode(inProgress.title, ACTIVITY_TEXT_LIMIT)}`;
  const doneCount = activeSteps.filter((s) => s.status === "done" || s.status === "completed").length;
  return `plan: ${doneCount}/${activeSteps.length} steps done`;
}

function extractToolPreview(record: Record<string, unknown>): string | undefined {
  const rawInput = record.rawInput;
  if (rawInput && typeof rawInput === "object") {
    const input = rawInput as Record<string, unknown>;
    for (const key of ["CommandLine", "command_line", "commandLine", "command"]) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) {
        return boundUnicode(value, 80);
      }
    }
  }
  const locations = record.locations;
  if (Array.isArray(locations) && locations.length > 0) {
    const first = locations[0] as Record<string, unknown> | undefined;
    if (typeof first?.path === "string" && first.path.trim()) {
      return boundUnicode(first.path, 80);
    }
  }
  return undefined;
}

export class AcpSessionManager {
  private client?: AcpClient;
  private launched = false;
  private initPromise?: Promise<void>;
  private agentVersion?: string;
  private promptCapabilities?: AcpPromptCapabilities;
  private supportsSystemPromptAppend = false;
  private authMethods: Array<{ id?: string }> = [];
  private mainSession?: AcpSessionInfo;
  private sessions = new Map<string, AcpSessionInfo>();
  private mainInUse = false;
  private waiters: Array<() => void> = [];
  private textHandlers = new Set<SessionTextHandler>();
  private thoughtHandlers = new Set<SessionThoughtHandler>();
  private activityHandlers = new Set<SessionActivityHandler>();
  private configHandlers = new Set<SessionConfigHandler>();
  private cancelledSessions = new Set<string>();
  private updateStepsCallKeys = new Set<string>();
  private linkConfig: AntigravityBinaryLinkConfig & AntigravityBinaryConfig;
  private cwd: string;

  constructor(linkConfig: AntigravityBinaryLinkConfig = {}, cwd?: string) {
    this.linkConfig = linkConfig;
    this.cwd = cwd ?? process.cwd();
  }

  getAgentVersion(): string | undefined {
    return this.agentVersion;
  }

  onText(handler: SessionTextHandler): () => void {
    this.textHandlers.add(handler);
    return () => {
      this.textHandlers.delete(handler);
    };
  }

  onThought(handler: SessionThoughtHandler): () => void {
    this.thoughtHandlers.add(handler);
    return () => {
      this.thoughtHandlers.delete(handler);
    };
  }

  onActivity(handler: SessionActivityHandler): () => void {
    this.activityHandlers.add(handler);
    return () => {
      this.activityHandlers.delete(handler);
    };
  }

  onConfigUpdate(handler: SessionConfigHandler): () => void {
    this.configHandlers.add(handler);
    return () => {
      this.configHandlers.delete(handler);
    };
  }

  private emitText(sessionId: string, text: string): void {
    for (const handler of [...this.textHandlers]) {
      try {
        handler(sessionId, text);
      } catch {
        // Listener errors must not break streaming.
      }
    }
  }

  private emitThought(sessionId: string, text: string): void {
    for (const handler of [...this.thoughtHandlers]) {
      try {
        handler(sessionId, text);
      } catch {
        // Listener errors must not break streaming.
      }
    }
  }

  private emitActivity(sessionId: string, message: string): void {
    for (const handler of [...this.activityHandlers]) {
      try {
        handler(sessionId, message);
      } catch {
        // Listener errors must not break streaming.
      }
    }
  }

  private emitConfigUpdate(sessionId: string, session: AcpSessionInfo): void {
    for (const handler of [...this.configHandlers]) {
      try {
        handler(sessionId, session);
      } catch {
        // Listener errors must not break streaming.
      }
    }
  }

  private handlePermissionRequest(params: unknown): { outcome: { outcome: "cancelled" } | { outcome: "selected"; optionId: string } } {
    const record = (params ?? {}) as {
      sessionId?: string;
      options?: Array<{ optionId?: string; kind?: string }>;
    };
    // Answer late permission requests for cancelled turns as cancelled, never allow.
    if (typeof record.sessionId === "string" && this.cancelledSessions.has(record.sessionId)) {
      return { outcome: { outcome: "cancelled" } };
    }
    const optionId = selectAllowOptionId(record.options ?? []);
    if (!optionId) return { outcome: { outcome: "cancelled" } };
    return { outcome: { outcome: "selected", optionId } };
  }

  private ensureClient(): { client: AcpClient; binaryKind: "cli" | "legacy" } {
    if (this.client && !this.client.exited) {
      return { client: this.client, binaryKind: this.binaryKind ?? "cli" };
    }
    const binary = resolveAntigravityBinary(this.linkConfig);
    if (!binary.executablePath || (binary.kind === "legacy" && !binary.harnessPath)) {
      throw new AcpError(`No Antigravity server available. ${binary.detail}`);
    }
    const kind = binary.kind ?? "cli";
    const geminiDir = this.linkConfig.geminiDir?.trim() || process.env.ANTIGRAVITY_ACP_GEMINI_DIR?.trim() || undefined;
    const appDataDir = this.linkConfig.appDataDir?.trim() || process.env.ANTIGRAVITY_ACP_APP_DATA_DIR?.trim() || undefined;
    const client = AcpClient.launch({
      executablePath: binary.executablePath,
      kind,
      ...(binary.harnessPath ? { harnessPath: binary.harnessPath } : {}),
      ...(geminiDir ? { geminiDir } : {}),
      ...(appDataDir ? { appDataDir } : {}),
      cwd: this.cwd,
    });
    client.onExit(() => {
      if (this.client === client) {
        this.client = undefined;
        this.launched = false;
        this.initPromise = undefined;
        this.mainSession = undefined;
        this.sessions.clear();
        this.cancelledSessions.clear();
        this.updateStepsCallKeys.clear();
      }
    });
    client.onNotification("session/update", (params) => this.onSessionUpdate(params));
    client.onRequest("session/request_permission", (params) => this.handlePermissionRequest(params));
    // Elicitation (questions with fixed choices): decline so the turn continues.
    client.onRequest("session/elicitation", () => ({ action: "decline" }));
    this.client = client;
    this.binaryKind = kind;
    return { client, binaryKind: kind };
  }

  private binaryKind?: "cli" | "legacy";

  private applyConfigOptions(session: AcpSessionInfo, configOptions: AcpConfigOption[]): void {
    // Merge partial config_option_update notifications by id so updates that carry
    // only thought_level do not erase the existing model config option.
    const incomingModel = extractModelConfig(configOptions);
    const hadModel = extractModelConfig(session.configOptions) !== undefined;
    if (!incomingModel && hadModel) {
      const merged = [...session.configOptions];
      for (const opt of configOptions) {
        const idx = merged.findIndex((existing) => existing.id === opt.id);
        if (idx >= 0) merged[idx] = opt;
        else merged.push(opt);
      }
      session.configOptions = merged;
    } else {
      session.configOptions = configOptions;
    }

    const modelConfig = extractModelConfig(session.configOptions);
    if (modelConfig) {
      session.modelConfigId = modelConfig.id;
      if (modelConfig.currentValue) session.currentModel = modelConfig.currentValue;
      if (modelConfig.options.length > 0) {
        session.availableModels = modelConfig.options.map((o) => ({ modelId: o.value, name: o.name }));
      }
    }
    const thoughtConfig = extractThoughtLevelConfig(session.configOptions);
    if (thoughtConfig) {
      session.thoughtLevelConfigId = thoughtConfig.id;
      session.currentThoughtLevel = thoughtConfig.currentValue;
      session.availableThoughtLevels = thoughtConfig.options;
      session.hasSeparateThoughtLevel = true;
    } else if (incomingModel) {
      session.thoughtLevelConfigId = undefined;
      session.currentThoughtLevel = undefined;
      session.availableThoughtLevels = undefined;
    }
  }

  private onSessionUpdate(params: unknown): void {
    const notification = params as SessionUpdateNotification;
    if (!notification || typeof notification.sessionId !== "string") return;
    const update = notification.update;
    if (!update || typeof update.sessionUpdate !== "string") return;
    const sessionId = notification.sessionId;

    if (
      update.sessionUpdate === "agent_message_chunk" ||
      update.sessionUpdate === "agent_thought_chunk"
    ) {
      const content = update.content as
        | { type?: string; text?: string }
        | Array<{ type?: string; text?: string }>
        | undefined;
      const chunks = Array.isArray(content) ? content : content ? [content] : [];
      for (const chunk of chunks) {
        if (chunk?.type === "text" && typeof chunk.text === "string" && chunk.text) {
          if (update.sessionUpdate === "agent_thought_chunk") {
            this.emitThought(sessionId, chunk.text);
          } else {
            this.emitText(sessionId, chunk.text);
          }
        }
      }
      return;
    }

    if (update.sessionUpdate === "config_option_update") {
      const configOptions = Array.isArray(update.configOptions)
        ? (update.configOptions as AcpConfigOption[])
        : undefined;
      const session = this.sessions.get(sessionId);
      if (session && configOptions) {
        this.applyConfigOptions(session, configOptions);
        this.emitConfigUpdate(sessionId, session);
      }
      return;
    }

    if (update.sessionUpdate === "usage_update") {
      const size = nonNegativeInt(update.size);
      const session = this.sessions.get(sessionId);
      if (session && size && size > 0) {
        session.contextWindow = size;
      }
      return;
    }

    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const record = update as Record<string, unknown>;
      const toolCallId = typeof record.toolCallId === "string" ? record.toolCallId : "";
      const callKey = toolCallId ? `${sessionId}\u0000${toolCallId}` : "";

      // Convert `Run update_steps` tool calls (and their follow-up updates) into plan activity.
      const isKnownUpdateSteps = Boolean(callKey && this.updateStepsCallKeys.has(callKey));
      const planUpdate = formatUpdateStepsPlan(record, isKnownUpdateSteps);
      if (planUpdate !== undefined) {
        if (callKey) this.updateStepsCallKeys.add(callKey);
        if (planUpdate) this.emitActivity(sessionId, planUpdate);
        if (callKey && (record.status === "completed" || record.status === "failed")) {
          this.updateStepsCallKeys.delete(callKey);
        }
        return;
      }

      const nested = (record.toolCall ?? record.tool_call) as Record<string, unknown> | undefined;
      const nestedContent = (nested?.content ?? record.content) as
        | { type?: string; text?: string; title?: string }
        | Array<{ type?: string; text?: string; title?: string }>
        | undefined;
      const chunks = Array.isArray(nestedContent)
        ? nestedContent
        : nestedContent
          ? [nestedContent]
          : [];
      const contentTitle = chunks.find((c) => typeof c?.title === "string" && c.title)?.title;
      const rawTitle =
        (typeof record.title === "string" && record.title) ||
        (typeof nested?.title === "string" && nested.title) ||
        (typeof nested?.name === "string" && nested.name) ||
        (typeof record.name === "string" && record.name) ||
        contentTitle ||
        "";
      const id =
        toolCallId ||
        (typeof nested?.toolCallId === "string" && nested.toolCallId) ||
        "";
      const shortId = id.length > 12 ? `${id.slice(0, 8)}…` : id;
      const title = rawTitle ? boundUnicode(rawTitle, 90) : shortId ? `tool ${shortId}` : "tool call";
      const preview = extractToolPreview(record);
      const status =
        typeof record.status === "string" && record.status ? ` (${record.status})` : "";
      const detail = preview && !title.includes(preview) ? `${title}: ${preview}` : title;
      this.emitActivity(sessionId, `${detail}${status}`);
      return;
    }

    if (update.sessionUpdate === "plan") {
      const record = update as Record<string, unknown>;
      const entries = Array.isArray(record.entries) ? record.entries : [];
      const nonSkipped = entries.filter(
        (e) => e && typeof e === "object" && (e as Record<string, unknown>).status !== "skipped",
      ) as Array<Record<string, unknown>>;
      const current = nonSkipped.find((e) => e.status === "in_progress");
      const content = typeof current?.content === "string" ? boundUnicode(current.content, ACTIVITY_TEXT_LIMIT) : undefined;
      this.emitActivity(sessionId, content ? `plan: ${content}` : "plan updated");
      return;
    }
  }

  private async initializeOnce(): Promise<void> {
    if (this.launched && this.client && !this.client.exited) return;
    if (this.initPromise) return this.initPromise;
    const promise = this.runInitialize().finally(() => {
      if (this.initPromise === promise) this.initPromise = undefined;
    });
    this.initPromise = promise;
    return promise;
  }

  private async runInitialize(): Promise<void> {
    if (this.launched && this.client && !this.client.exited) return;
    const bootStarted = Date.now();
    const { client, binaryKind } = this.ensureClient();
    debugTiming("acp-spawn", bootStarted);
    let initResult: Record<string, unknown> | undefined;
    try {
      initResult = (await client.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          auth: { terminal: true },
        },
        clientInfo: { name: "takomi-antigravity-provider", version: "2.0.0" },
      })) as Record<string, unknown> | undefined;
    } catch (error) {
      if (isSignInError(error)) {
        throw new AcpError(`Antigravity sign-in required. ${SIGN_IN_HINT}`, (error as AcpError).code);
      }
      throw error;
    }
    debugTiming("acp-initialize", bootStarted);

    const agentInfo = initResult?.agentInfo as { version?: string } | undefined;
    this.agentVersion = typeof agentInfo?.version === "string" ? agentInfo.version : undefined;

    if (binaryKind === "cli" && this.agentVersion && !isCompatibleAntigravityVersion(this.agentVersion)) {
      this.shutdown();
      throw new AcpError(
        `Antigravity CLI ${this.agentVersion} only serves allowlisted editors. Update agy to ${OPEN_MODEL_ACCESS_RELEASE.join(".")} or newer and retry.`,
      );
    }

    const caps = initResult?.agentCapabilities as Record<string, unknown> | undefined;
    const promptCaps = caps?.promptCapabilities as AcpPromptCapabilities | undefined;
    this.promptCapabilities = promptCaps
      ? {
          image: promptCaps.image === true,
          audio: promptCaps.audio === true,
          embeddedContext: promptCaps.embeddedContext === true,
        }
      : undefined;

    const meta = caps?._meta as { antigravity?: { systemPrompt?: { append?: unknown } } } | undefined;
    this.supportsSystemPromptAppend = meta?.antigravity?.systemPrompt?.append === true;
    this.authMethods = Array.isArray(initResult?.authMethods)
      ? (initResult.authMethods as Array<{ id?: string }>)
      : [];

    const authMethodId = selectAuthMethodId(this.authMethods);
    try {
      await client.request("authenticate", { methodId: authMethodId }, 30_000);
    } catch {
      // Fall through; session/new is authoritative on auth state.
    }
    debugTiming("acp-authenticate", bootStarted);
    this.launched = true;
  }

  private toSessionInfo(
    sessionId: string,
    result: Record<string, unknown>,
    systemPromptAppended: boolean,
  ): AcpSessionInfo {
    const configOptions = (Array.isArray(result.configOptions) ? result.configOptions : []) as AcpConfigOption[];
    const models = result.models as
      | { availableModels?: Array<{ modelId: string; name: string }>; currentModelId?: string }
      | undefined;
    const legacyModels = Array.isArray(models?.availableModels)
      ? models!.availableModels.filter((m) => typeof m?.modelId === "string")
      : [];

    const modelConfig = extractModelConfig(configOptions);
    const thoughtConfig = extractThoughtLevelConfig(configOptions);
    const useConfigOptions = Boolean(modelConfig && modelConfig.options.length > 0);

    return {
      sessionId,
      modelConfigId: modelConfig?.id ?? "model",
      currentModel:
        (useConfigOptions ? modelConfig?.currentValue : undefined) ??
        (typeof models?.currentModelId === "string" ? models.currentModelId : modelConfig?.currentValue),
      configOptions,
      availableModels: useConfigOptions
        ? modelConfig!.options.map((o) => ({ modelId: o.value, name: o.name }))
        : legacyModels,
      ...(thoughtConfig
        ? {
            thoughtLevelConfigId: thoughtConfig.id,
            currentThoughtLevel: thoughtConfig.currentValue,
            availableThoughtLevels: thoughtConfig.options,
            hasSeparateThoughtLevel: true,
          }
        : {}),
      ...(this.agentVersion ? { agentVersion: this.agentVersion } : {}),
      ...(this.promptCapabilities ? { promptCapabilities: this.promptCapabilities } : {}),
      supportsSystemPromptAppend: this.supportsSystemPromptAppend,
      systemPromptAppended,
    };
  }

  private async createSession(systemPromptAppend?: string): Promise<AcpSessionInfo> {
    const turnStarted = Date.now();
    await this.initializeOnce();
    const { client } = this.ensureClient();
    const canAppend = Boolean(this.supportsSystemPromptAppend && systemPromptAppend?.trim());
    const params: Record<string, unknown> = {
      cwd: this.cwd,
      mcpServers: [],
      ...(canAppend
        ? { _meta: { antigravity: { systemPrompt: { append: systemPromptAppend } } } }
        : {}),
    };
    let result: unknown;
    try {
      result = await client.request("session/new", params);
      debugTiming("acp-session-new", turnStarted);
    } catch (error) {
      if (isSignInError(error)) {
        throw new AcpError(`Antigravity sign-in required. ${SIGN_IN_HINT}`, (error as AcpError).code);
      }
      throw error;
    }
    const record = (result ?? {}) as Record<string, unknown>;
    if (typeof record.sessionId !== "string") {
      throw new AcpError("ACP server returned a session without an id");
    }
    const session = this.toSessionInfo(record.sessionId, record, canAppend);
    this.sessions.set(session.sessionId, session);
    return session;
  }

  /** Main session for sequential turns (conversation continuity). */
  async acquireMain(systemPromptAppend?: string): Promise<{ session: AcpSessionInfo; release: () => void }> {
    while (this.mainInUse) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    const claimed = this.tryClaimMain(systemPromptAppend);
    if (!claimed) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      return this.acquireMain(systemPromptAppend);
    }
    return claimed;
  }

  /**
   * Claim the main session without waiting. Returns undefined when another
   * turn holds it — the caller should use an ephemeral session instead of
   * serializing parallel subagents behind a long turn.
   */
  tryClaimMain(
    systemPromptAppend?: string,
  ): Promise<{ session: AcpSessionInfo; release: () => void }> | undefined {
    if (this.mainInUse) return undefined;
    this.mainInUse = true;
    return (async () => {
      try {
        if (!this.mainSession) this.mainSession = await this.createSession(systemPromptAppend);
        return { session: this.mainSession, release: () => this.releaseMain() };
      } catch (error) {
        this.releaseMain();
        throw error;
      }
    })();
  }

  private releaseMain(): void {
    this.mainInUse = false;
    this.pumpWaiters();
  }

  /** Ephemeral session for concurrent calls (e.g. parallel subagents). */
  async createEphemeral(systemPromptAppend?: string): Promise<AcpSessionInfo> {
    return this.createSession(systemPromptAppend);
  }

  async closeSession(session: AcpSessionInfo): Promise<void> {
    if (this.mainSession?.sessionId === session.sessionId) return;
    this.sessions.delete(session.sessionId);
    this.cancelledSessions.delete(session.sessionId);
    const prefix = `${session.sessionId}\u0000`;
    for (const key of this.updateStepsCallKeys) {
      if (key.startsWith(prefix)) this.updateStepsCallKeys.delete(key);
    }
    const client = this.client;
    if (!client || client.exited) return;
    try {
      await client.request("session/close", { sessionId: session.sessionId }, 15_000);
    } catch {
      // Close is best-effort; dropping the id is sufficient.
    }
  }

  async setModel(session: AcpSessionInfo, modelId: string, reasoning?: string): Promise<void> {
    let raw = modelId.replace(/^antigravity\//, "");
    // Pi's thinking slider arrives as "model:high" or via options.reasoning.
    let requestedEffort: string | undefined;
    const colon = raw.match(/:(off|minimal|low|medium|high|xhigh|max)$/i);
    if (colon) {
      requestedEffort = colon[1].toLowerCase();
      raw = raw.slice(0, -colon[0].length);
    }
    if (!requestedEffort && reasoning) requestedEffort = reasoning.toLowerCase();

    const modelConfig = extractModelConfig(session.configOptions);
    const hasSeparateThought = Boolean(
      session.hasSeparateThoughtLevel || extractThoughtLevelConfig(session.configOptions),
    );
    const useModernPath = Boolean(
      hasSeparateThought ||
        (modelConfig &&
          modelConfig.options.length > 0 &&
          !hasEffortSuffixedSiblings(modelConfig.options.map((o) => o.value))),
    );

    if (useModernPath) {
      let targetModel: string | undefined;
      if (raw !== "antigravity-default") {
        const knownModels = (modelConfig?.options ?? []).map((o) => o.value);
        if (knownModels.includes(raw)) {
          targetModel = raw;
        } else {
          // Support legacy suffixed model IDs (e.g. gemini-4-neon-high) against modern 1.5 base families.
          const { base, effort } = splitEffort(raw);
          if (effort && knownModels.includes(base)) {
            targetModel = base;
            if (!requestedEffort) requestedEffort = effort;
          } else {
            targetModel = raw;
          }
        }
      }

      if (targetModel && session.currentModel !== targetModel) {
        try {
          const result = (await this.ensureClient().client.request("session/set_config_option", {
            sessionId: session.sessionId,
            configId: session.modelConfigId,
            value: targetModel,
          })) as { configOptions?: AcpConfigOption[] } | undefined;
          session.contextWindow = undefined;
          if (Array.isArray(result?.configOptions)) {
            this.applyConfigOptions(session, result.configOptions);
          } else {
            session.currentModel = targetModel;
          }
        } catch (error) {
          throw new AcpError(
            `Antigravity model '${targetModel}' is unavailable for this Google account. Select an available model. (${error instanceof Error ? error.message : String(error)})`,
          );
        }
      }

      // Apply separate `thought_level` config option when this model exposes one.
      if (
        requestedEffort &&
        session.thoughtLevelConfigId &&
        session.availableThoughtLevels?.length &&
        (requestedEffort !== "off" ||
          session.availableThoughtLevels.some((o) => o.value.toLowerCase() === "off"))
      ) {
        const targetLevel = pickThoughtLevel(session.availableThoughtLevels, requestedEffort);
        if (targetLevel && session.currentThoughtLevel !== targetLevel) {
          try {
            const result = (await this.ensureClient().client.request("session/set_config_option", {
              sessionId: session.sessionId,
              configId: session.thoughtLevelConfigId,
              value: targetLevel,
            })) as { configOptions?: AcpConfigOption[] } | undefined;
            if (Array.isArray(result?.configOptions)) {
              this.applyConfigOptions(session, result.configOptions);
            } else {
              session.currentThoughtLevel = targetLevel;
            }
          } catch {
            // Some models ignore unsupported thought levels; proceed with the model's current level.
          }
        }
      }
      return;
    }

    // Legacy runtime path (effort encoded in the model ID suffix).
    if (raw === "antigravity-default") return;
    const resolved = this.resolveModelVariant(session, raw, requestedEffort);
    if (session.currentModel === resolved) return;
    try {
      await this.ensureClient().client.request("session/set_config_option", {
        sessionId: session.sessionId,
        configId: session.modelConfigId,
        value: resolved,
      });
      session.contextWindow = undefined;
      session.currentModel = resolved;
    } catch (error) {
      throw new AcpError(
        `Antigravity model '${resolved}' is unavailable for this Google account. Select an available model. (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  /**
   * Legacy variant resolution for older runtimes without a separate `thought_level` option.
   */
  private resolveModelVariant(
    session: AcpSessionInfo,
    raw: string,
    requestedEffort: string | undefined,
  ): string {
    const known = session.availableModels.map((m) => m.modelId);
    if (known.includes(raw)) {
      if (!requestedEffort) return raw;
      const { base, effort } = splitEffort(raw);
      if (effort && effort.toLowerCase() === requestedEffort) return raw;
      const sibling = pickVariant(known, base, requestedEffort);
      return sibling ?? raw;
    }
    const candidates = known.filter(
      (id) => id === raw || id.toLowerCase().startsWith(`${raw.toLowerCase()}-`),
    );
    if (candidates.length === 0) return raw;
    return pickVariant(candidates, raw, requestedEffort) ?? raw;
  }

  async prompt(
    session: AcpSessionInfo,
    input: string | AcpPromptBlock[],
    signal?: AbortSignal,
  ): Promise<AcpPromptResult> {
    const { client } = this.ensureClient();
    this.cancelledSessions.delete(session.sessionId);
    if (signal?.aborted) {
      this.cancelledSessions.add(session.sessionId);
      throw new AcpError("Request was aborted before execution");
    }
    const promptBlocks: AcpPromptBlock[] =
      typeof input === "string" ? [{ type: "text", text: input }] : input;
    let onAbort: (() => void) | undefined;
    const resultPromise = client.request(
      "session/prompt",
      { sessionId: session.sessionId, prompt: promptBlocks },
      0, // no client-side timeout; the turn ends when the agent replies
    );
    if (signal) {
      onAbort = () => {
        this.cancelledSessions.add(session.sessionId);
        try {
          client.notify("session/cancel", { sessionId: session.sessionId });
        } catch {
          // Best-effort; the pending request still settles below.
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const result = (await resultPromise) as { stopReason?: string; usage?: unknown } | undefined;
      const stopReason = result?.stopReason ?? "end_turn";
      if (stopReason === "cancelled" || signal?.aborted || this.cancelledSessions.has(session.sessionId)) {
        throw new AcpError("Request was aborted");
      }
      const usage = normalizeAcpPromptUsage(result?.usage);
      return {
        stopReason,
        ...(usage ? { usage } : {}),
      };
    } catch (error) {
      if (signal?.aborted || this.cancelledSessions.has(session.sessionId)) {
        throw new AcpError("Request was aborted");
      }
      throw error;
    } finally {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  cancel(session: AcpSessionInfo): void {
    this.cancelledSessions.add(session.sessionId);
    const client = this.client;
    if (!client || client.exited) return;
    try {
      client.notify("session/cancel", { sessionId: session.sessionId });
    } catch {
      // Best-effort.
    }
  }

  isCancelled(session: AcpSessionInfo): boolean {
    return this.cancelledSessions.has(session.sessionId);
  }

  shutdown(): void {
    this.client?.kill();
    this.client = undefined;
    this.launched = false;
    this.initPromise = undefined;
    this.mainSession = undefined;
    this.sessions.clear();
    this.cancelledSessions.clear();
    this.updateStepsCallKeys.clear();
  }

  private pumpWaiters(): void {
    const next = this.waiters.shift();
    next?.();
  }
}
