import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AntigravityBinaryKind } from "./binary.ts";

/**
 * Minimal ND-JSON JSON-RPC 2.0 client for ACP agents (`agy acp` and legacy servers).
 *
 * Uses one JSON object per line on stdio: `{ jsonrpc: "2.0", id, method, params }`
 * out, `{ jsonrpc: "2.0", id, result | error }` back, plus inbound requests
 * (e.g. `session/request_permission`) and notifications (`session/update`).
 */

export interface AcpSpawnOptions {
  executablePath: string;
  kind?: AntigravityBinaryKind;
  harnessPath?: string;
  geminiDir?: string;
  appDataDir?: string;
  extraArgs?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

export type AcpNotificationHandler = (params: unknown) => void;
export type AcpRequestHandler = (params: unknown) => unknown | Promise<unknown>;

const REQUEST_TIMEOUT_MS = 120_000;
const MAX_STDERR_BYTES = 64 * 1024;
/** Fake loopback SSH_CONNECTION injected by older T3 / Takomi Code hosts. */
const FAKE_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

const STRIPPED_ENV_KEYS = new Set([
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "ANTIGRAVITY_AGENTAPI_EXE",
  "ANTIGRAVITY_APP_DATA_DIR",
  "ANTIGRAVITY_SOURCE_METADATA",
  "BROWSER",
  "ELECTRON_RUN_AS_NODE",
  // An inherited Crashpad pipe whose owner exited makes Electron-as-Node spam stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

function isHostInjectedGeminiHome(value: string): boolean {
  const normalized = value.replaceAll("\\", "/").toLowerCase();
  return normalized.includes("/providers/antigravity/");
}

/**
 * Build a clean environment for spawning `agy acp` (or a legacy ACP server).
 *
 * Strips host-leaked T3/Takomi Code variables (`T3_ACP_*`, `T3CODE_*`, fake
 * loopback `SSH_CONNECTION`, inherited private `GEMINI_HOME`, Electron crashpad
 * pipes, parent `ANTIGRAVITY_*` metadata) that break nested `agy acp` sessions.
 * Disables CLI auto-update with `"true"` (not `"1"`, which `agy` ignores).
 */
export function buildAntigravitySpawnEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: Pick<AcpSpawnOptions, "kind" | "harnessPath" | "geminiDir"> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const explicitGeminiDir = options.geminiDir?.trim();

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (STRIPPED_ENV_KEYS.has(upper)) continue;
    if (upper.startsWith("T3_ACP_") || upper.startsWith("T3CODE_")) continue;
    if (upper === "SSH_CONNECTION" && value.trim() === FAKE_SSH_CONNECTION) continue;
    if (upper === "GEMINI_HOME" && (explicitGeminiDir || isHostInjectedGeminiHome(value))) continue;
    env[key] = value;
  }

  // `agy`'s docs require `"true"` (not `"1"`) to disable self-updates.
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";

  if (explicitGeminiDir) {
    const resolvedDir = path.resolve(explicitGeminiDir);
    env.GEMINI_HOME = resolvedDir;
    // Antigravity 1.5.16+ stores Google sign-ins in the global OS keyring unless
    // file token storage is forced for isolated profiles.
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
    env.AGY_ACP_FORCE_FILE_STORAGE = "1";
  }

  if (options.kind === "legacy" && options.harnessPath) {
    env.ANTIGRAVITY_HARNESS_PATH = options.harnessPath;
  }

  return env;
}

export function buildAntigravitySpawnArgs(
  options: Pick<AcpSpawnOptions, "kind" | "geminiDir" | "appDataDir" | "extraArgs">,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const kind = options.kind ?? "cli";
  if (kind === "legacy") {
    return [...(platform === "linux" ? ["--uid="] : []), ...(options.extraArgs ?? [])];
  }
  const args = ["acp"];
  const geminiDir = options.geminiDir?.trim();
  if (geminiDir) {
    args.push("--gemini-dir", path.resolve(geminiDir));
  }
  const appDataDir = options.appDataDir?.trim();
  if (appDataDir) {
    args.push("--app-data-dir", appDataDir);
  }
  if (options.extraArgs?.length) {
    args.push(...options.extraArgs);
  }
  return args;
}

function quoteCmdToken(value: string): string {
  // Double-quote for cmd.exe /d /s /c with windowsVerbatimArguments: true.
  const escaped = value.replace(/"/g, '""');
  return /[\s&|<>^()!%"]/.test(value) || value.length === 0 ? `"${escaped}"` : escaped;
}

/**
 * Resolve spawn command + args safely across platforms.
 * On Windows, Node 20+/24 rejects direct `spawn()` of `.cmd`/`.bat` with
 * `shell: false` (EINVAL, CVE-2024-27980). Invoke `cmd.exe /d /s /c` explicitly
 * with `windowsVerbatimArguments: true` to avoid DEP0190 and handle paths with spaces.
 */
export function resolveSpawnCommand(
  executablePath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comspec?: string,
): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (platform === "win32" && /\.(?:cmd|bat)$/i.test(executablePath)) {
    const commandLine = `"${[executablePath, ...args].map(quoteCmdToken).join(" ")}"`;
    return {
      command: comspec || process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", commandLine],
      windowsVerbatimArguments: true,
    };
  }
  return { command: executablePath, args, windowsVerbatimArguments: false };
}

export class AcpError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "AcpError";
    this.code = code;
  }
}

export class AcpClient {
  private child: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private notificationHandlers = new Map<string, Set<AcpNotificationHandler>>();
  private requestHandlers = new Map<string, AcpRequestHandler>();
  private stdoutDecoder = new StringDecoder("utf8");
  private stdoutBuffer = "";
  private stderrTail = "";
  private stderrBytes = 0;
  private killed = false;
  private hasExited = false;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private exitListeners = new Set<(code: number | null) => void>();

  private constructor(child: ChildProcess) {
    this.child = child;
    child.stdin?.on("error", () => {
      // Suppress uncaught EPIPE so the process exit listener reports the real failure.
    });
    child.stdout?.on("data", (data: Buffer) => this.onStdout(data));
    child.stdout?.on("end", () => this.flushStdout());
    child.stderr?.on("data", (data: Buffer) => this.onStderr(data));
    child.on("error", (err) => {
      this.markExited(null, null);
      this.failAllPending(new AcpError(`ACP process error: ${err.message}`));
    });
    child.on("exit", (code, signal) => {
      this.markExited(code, signal);
      if (!this.killed) {
        const detail = signal ? `signal ${signal}` : `code ${code}`;
        this.failAllPending(
          new AcpError(
            `ACP server exited with ${detail}. Stderr: ${this.stderrTail.slice(-300) || "none"}`,
          ),
        );
      }
    });
  }

  private markExited(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.hasExited) return;
    this.hasExited = true;
    this.exitCode = code;
    this.exitSignal = signal;
    for (const listener of [...this.exitListeners]) {
      try {
        listener(code);
      } catch {
        // Exit listener errors must not break teardown.
      }
    }
  }

  static launch(options: AcpSpawnOptions): AcpClient {
    const kind: AntigravityBinaryKind =
      options.kind ?? (options.harnessPath ? "legacy" : "cli");
    const rawArgs = buildAntigravitySpawnArgs({
      kind,
      ...(options.geminiDir ? { geminiDir: options.geminiDir } : {}),
      ...(options.appDataDir ? { appDataDir: options.appDataDir } : {}),
      ...(options.extraArgs ? { extraArgs: options.extraArgs } : {}),
    });
    const env = buildAntigravitySpawnEnv(options.env ?? process.env, {
      kind,
      ...(options.harnessPath ? { harnessPath: options.harnessPath } : {}),
      ...(options.geminiDir ? { geminiDir: options.geminiDir } : {}),
    });
    const resolved = resolveSpawnCommand(options.executablePath, rawArgs);
    const child = spawn(resolved.command, resolved.args, {
      shell: false,
      ...(resolved.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      stdio: ["pipe", "pipe", "pipe"],
      cwd: options.cwd ?? process.cwd(),
      env,
    });
    return new AcpClient(child);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get exited(): boolean {
    return this.hasExited;
  }

  onExit(listener: (code: number | null) => void): () => void {
    this.exitListeners.add(listener);
    if (this.hasExited) listener(this.exitCode);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  onNotification(method: string, handler: AcpNotificationHandler): () => void {
    let set = this.notificationHandlers.get(method);
    if (!set) {
      set = new Set();
      this.notificationHandlers.set(method, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  /** Handle inbound requests from the agent (permission prompts, elicitation). */
  onRequest(method: string, handler: AcpRequestHandler): () => void {
    this.requestHandlers.set(method, handler);
    return () => {
      if (this.requestHandlers.get(method) === handler) this.requestHandlers.delete(method);
    };
  }

  request(method: string, params?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // timeoutMs <= 0 means no client-side timeout (long agent turns).
      let timer: NodeJS.Timeout | undefined;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new AcpError(`ACP request '${method}' timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        // Avoid leaking the timer past process lifetime.
        timer.unref?.();
      }
      this.pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      try {
        this.write({ jsonrpc: "2.0", id, method, params: params ?? {} });
      } catch (error) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(error);
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, params: params ?? {} });
  }

  kill(): void {
    this.killed = true;
    this.hasExited = true;
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new AcpError("ACP client shut down"));
    }
    this.pending.clear();
    try {
      this.child.stdin?.destroy();
      this.child.stdout?.destroy();
      this.child.stderr?.destroy();
    } catch {
      // Best-effort teardown.
    }
    try {
      this.child.kill();
    } catch {
      // Already exited.
    }
    this.child.unref?.();
  }

  private write(message: unknown): void {
    if (this.hasExited) {
      const detail = this.exitSignal ? `signal ${this.exitSignal}` : `code ${this.exitCode}`;
      throw new AcpError(
        `ACP server already exited (${detail}). Stderr: ${this.stderrTail.slice(-300) || "none"}`,
      );
    }
    if (!this.child.stdin?.writable) {
      throw new AcpError("ACP server stdin is not writable (process may have exited)");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private processLine(rawLine: string): void {
    const line = rawLine.trim();
    if (!line) return;
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // Non-JSON stdout (e.g. a Google sign-in URL prefix). Skip so it cannot break JSON-RPC framing.
      return;
    }
    if (message && typeof message === "object") {
      this.dispatch(message);
    }
  }

  private onStdout(data: Buffer): void {
    if (!this.stdoutDecoder) this.stdoutDecoder = new StringDecoder("utf8");
    this.stdoutBuffer += this.stdoutDecoder.write(data);
    let start = 0;
    let newline: number;
    while ((newline = this.stdoutBuffer.indexOf("\n", start)) !== -1) {
      this.processLine(this.stdoutBuffer.slice(start, newline));
      start = newline + 1;
    }
    if (start > 0) {
      this.stdoutBuffer = this.stdoutBuffer.slice(start);
    }
  }

  private flushStdout(): void {
    if (!this.stdoutDecoder) return;
    const tail = this.stdoutDecoder.end();
    if (tail) this.stdoutBuffer += tail;
    if (this.stdoutBuffer.trim()) {
      this.processLine(this.stdoutBuffer);
    }
    this.stdoutBuffer = "";
  }

  private onStderr(data: Buffer): void {
    const text = data.toString("utf8");
    this.stderrTail += text;
    this.stderrBytes += text.length;
    if (this.stderrBytes > MAX_STDERR_BYTES) {
      this.stderrTail = this.stderrTail.slice(-MAX_STDERR_BYTES);
      this.stderrBytes = this.stderrTail.length;
    }
  }

  private dispatch(message: Record<string, unknown>): void {
    // Response to our request.
    if ((typeof message.id === "number" || typeof message.id === "string") && ("result" in message || "error" in message)) {
      const pending = this.pending.get(message.id as number);
      if (!pending) return;
      this.pending.delete(message.id as number);
      if (pending.timer) clearTimeout(pending.timer);
      if ("error" in message && message.error !== undefined) {
        const err = message.error as { code?: number; message?: string };
        pending.reject(
          new AcpError(`ACP error: ${err.message ?? "unknown"}`, err.code),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    // Inbound request from the agent.
    if (typeof message.method === "string" && "id" in message && message.id !== undefined) {
      const handler = this.requestHandlers.get(message.method);
      if (!handler) {
        try {
          this.write({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: `Method not found: ${message.method}` },
          });
        } catch {
          // Ignore write failures if the process already exited.
        }
        return;
      }
      void Promise.resolve()
        .then(() => handler(message.params))
        .then(
          (result) => {
            try {
              this.write({ jsonrpc: "2.0", id: message.id, result: result ?? {} });
            } catch {
              // Ignore write failures if the process already exited.
            }
          },
          (error) => {
            try {
              this.write({
                jsonrpc: "2.0",
                id: message.id,
                error: {
                  code: -32603,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            } catch {
              // Ignore write failures if the process already exited.
            }
          },
        );
      return;
    }
    // Notification from the agent.
    if (typeof message.method === "string") {
      const handlers = this.notificationHandlers.get(message.method);
      if (handlers) {
        for (const handler of [...handlers]) {
          try {
            handler(message.params);
          } catch {
            // Handler errors must not break the dispatch loop.
          }
        }
      }
    }
  }

  private failAllPending(error: Error): void {
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
