export interface AntigravityModelConfig {
  id: string;
  name: string;
  reasoning: boolean;
  input: Array<"text" | "image">;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  contextWindow: number;
  maxTokens: number;
  compat?: Record<string, unknown>;
}

export interface AntigravityOptions {
  executablePath?: string;
  timeoutSeconds?: number;
  logFilePath?: string;
  modelId?: string;
  effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}

export type AntigravityUiEventPhase =
  | "start"
  | "streaming"
  | "thinking"
  | "tool_activity"
  | "plan"
  | "success"
  | "error";

export interface AntigravityUiEvent {
  phase: AntigravityUiEventPhase;
  modelId?: string;
  message?: string;
}

export type AntigravityUiReporter = (event: AntigravityUiEvent) => void;

export interface AntigravityBinaryLinkConfig {
  /** Explicit link to an existing agy CLI or legacy server binary (or ANTIGRAVITY_ACP_BIN). */
  binaryPath?: string;
  /** Legacy harness helper path (or ANTIGRAVITY_ACP_HARNESS). Only used for legacy agy_acp_server binaries. */
  harnessPath?: string;
  /** Optional isolated GEMINI_HOME directory (or ANTIGRAVITY_ACP_GEMINI_DIR) passed via --gemini-dir. */
  geminiDir?: string;
  /** Optional relative subdirectory beneath geminiDir (or ANTIGRAVITY_ACP_APP_DATA_DIR) passed via --app-data-dir. */
  appDataDir?: string;
}

/**
 * Subagent/tool policy: unlimited. The ACP permission handler auto-selects
 * the agent-preferred allow option so main-agent turns and spawned subagents
 * can execute tools without blocking on approval prompts.
 * This is an explicit user decision — do not add a deny gate here.
 */
export const ANTIGRAVITY_TOOL_POLICY = "unlimited" as const;
