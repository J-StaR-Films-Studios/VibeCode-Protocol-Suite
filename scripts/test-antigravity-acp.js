import assert from "node:assert";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeContext } from "@earendil-works/pi-ai";
import registerExtension from "../.pi/extensions/antigravity-provider/index.ts";
import {
  AcpClient,
  AcpError,
  buildAntigravitySpawnArgs,
  buildAntigravitySpawnEnv,
  resolveSpawnCommand,
} from "../.pi/extensions/antigravity-provider/acp-client.ts";
import {
  AcpSessionManager,
  extractModelConfig,
  extractThoughtLevelConfig,
  hasEffortSuffixedSiblings,
  isSignInError,
  normalizeAcpPromptUsage,
  pickThoughtLevel,
  selectAllowOptionId,
  selectAuthMethodId,
} from "../.pi/extensions/antigravity-provider/acp-session.ts";
import {
  loadPersistedCatalog,
  parseEffort,
  persistCatalog,
  resolveEffortVariant,
  startupCatalog,
  toCatalogEntries,
  toPiModels,
} from "../.pi/extensions/antigravity-provider/catalog.ts";
import {
  buildTurnPrompt,
  buildTurnPromptBlocks,
  countNonTextParts,
  decidePromptMode,
  extractContextSystemPrompt,
  extractText,
} from "../.pi/extensions/antigravity-provider/prompt-mapper.ts";
import {
  AntigravityProviderRuntime,
  estimateTurnUsage,
} from "../.pi/extensions/antigravity-provider/provider.ts";

console.log("🧪 Running Antigravity ACP Tests...");

// --- Starting a Pi session must not launch ACP, and session_shutdown cleans up ---
{
  const handlers = new Map();
  let launches = 0;
  const launch = AcpClient.launch;
  AcpClient.launch = () => {
    launches++;
    throw new Error("ACP started during Pi startup");
  };
  try {
    registerExtension({
      registerProvider: () => {},
      registerCommand: () => {},
      on: (event, handler) => handlers.set(event, handler),
    });
    await handlers.get("session_start")({}, { hasUI: false });
    await new Promise((resolve) => setTimeout(resolve, 1600));
    assert.strictEqual(launches, 0, "Pi startup must not launch ACP");
    assert.strictEqual(typeof handlers.get("session_shutdown"), "function", "session_shutdown registered");
    await handlers.get("session_shutdown")({}, { hasUI: false });
  } finally {
    AcpClient.launch = launch;
  }
  console.log("✅ Startup & shutdown: no ACP server on session_start, shutdown hook registered");
}

// --- Spawn args & env sanitization (PR #43728 / #42545) ---
{
  const cliArgs = buildAntigravitySpawnArgs({
    kind: "cli",
    geminiDir: "/tmp/agy-profile",
    appDataDir: "antigravity-acp",
  });
  assert.strictEqual(cliArgs[0], "acp");
  assert.strictEqual(cliArgs[1], "--gemini-dir");
  assert.ok(cliArgs[2].endsWith("agy-profile"));
  assert.deepStrictEqual(cliArgs.slice(3), ["--app-data-dir", "antigravity-acp"]);

  const legacyArgs = buildAntigravitySpawnArgs({ kind: "legacy" }, "linux");
  assert.deepStrictEqual(legacyArgs, ["--uid="]);

  const env = buildAntigravitySpawnEnv(
    {
      PATH: "/usr/bin",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      GEMINI_HOME: "C:\\Users\\x\\.takomi-code\\userdata\\providers\\antigravity\\abc123",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "1",
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:3773/mcp",
      T3CODE_THREAD_ID: "thread-1",
      ANTIGRAVITY_APP_DATA_DIR: "C:/Users/x/.takomi-code/userdata/providers/antigravity/abc/antigravity-acp",
      ANTIGRAVITY_AGENTAPI_EXE: "C:/Users/x/agy.exe",
      ANTIGRAVITY_SOURCE_METADATA: "{\"tool\":{}}",
      CHROME_CRASHPAD_PIPE_NAME: "\\\\.\\pipe\\crashpad",
      ELECTRON_RUN_AS_NODE: "1",
      BROWSER: "'/node' -e '...'",
    },
    { kind: "cli" },
  );
  assert.strictEqual(env.AGY_CLI_DISABLE_AUTO_UPDATE, "true", "auto-update disabled with string 'true'");
  assert.strictEqual(env.SSH_CONNECTION, undefined, "fake loopback SSH_CONNECTION stripped");
  assert.strictEqual(env.GEMINI_HOME, undefined, "host-injected private GEMINI_HOME stripped");
  assert.strictEqual(env.T3_ACP_MCP_ENDPOINT, undefined, "T3_ACP_* stripped");
  assert.strictEqual(env.T3CODE_THREAD_ID, undefined, "T3CODE_* stripped");
  assert.strictEqual(env.ANTIGRAVITY_APP_DATA_DIR, undefined, "parent ANTIGRAVITY_APP_DATA_DIR stripped");
  assert.strictEqual(env.ANTIGRAVITY_AGENTAPI_EXE, undefined, "parent ANTIGRAVITY_AGENTAPI_EXE stripped");
  assert.strictEqual(env.ANTIGRAVITY_SOURCE_METADATA, undefined, "parent ANTIGRAVITY_SOURCE_METADATA stripped");
  assert.strictEqual(env.CHROME_CRASHPAD_PIPE_NAME, undefined, "Crashpad pipe stripped");
  assert.strictEqual(env.ELECTRON_RUN_AS_NODE, undefined, "ELECTRON_RUN_AS_NODE stripped");
  assert.strictEqual(env.BROWSER, undefined, "host BROWSER helper stripped");

  const realSshEnv = buildAntigravitySpawnEnv(
    { SSH_CONNECTION: "10.0.0.5 54321 10.0.0.1 22" },
    { kind: "cli" },
  );
  assert.strictEqual(realSshEnv.SSH_CONNECTION, "10.0.0.5 54321 10.0.0.1 22", "genuine SSH preserved");

  const isolatedEnv = buildAntigravitySpawnEnv({}, { kind: "cli", geminiDir: "/tmp/custom-gemini" });
  assert.strictEqual(isolatedEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1", "isolated profile forces file tokens");
  assert.ok(isolatedEnv.GEMINI_HOME.endsWith("custom-gemini"));
  console.log("✅ Spawn env & args: clean agy acp launch, host leaks stripped, auto-update='true'");
}

// --- ND-JSON framing: split lines, multi-byte UTF-8 chunks, skip garbage, route responses ---
{
  const received = [];
  const proto = AcpClient.prototype;
  const client = Object.create(proto);
  client.stdoutBuffer = "";
  client.pending = new Map();
  client.notificationHandlers = new Map();
  client.requestHandlers = new Map();
  client.stderrTail = "";
  client.stderrBytes = 0;

  client.pending.set(1, {
    resolve: (r) => received.push(r),
    reject: () => assert.fail("should not reject"),
  });
  client.notificationHandlers.set("session/update", new Set([(p) => received.push(p)]));

  const onStdout = (buf) => proto.onStdout.call(client, buf);
  onStdout(Buffer.from("Open the following link to authenticate: https://x\n"));
  onStdout(Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"sessionId":"s1"}}\n'));
  // Split a 4-byte emoji across two raw TCP/pipe chunks.
  const utf8Frame = Buffer.from('{"jsonrpc":"2.0","method":"session/update","params":{"emoji":"🚀"}}\n', "utf8");
  const emojiOffset = utf8Frame.indexOf(0xf0);
  onStdout(utf8Frame.subarray(0, emojiOffset + 2));
  onStdout(utf8Frame.subarray(emojiOffset + 2));
  assert.deepStrictEqual(received[0], { sessionId: "s1" });
  assert.deepStrictEqual(received[1], { emoji: "🚀" }, "split multi-byte UTF-8 decoded cleanly");
  assert.ok(client.pending.size === 0, "pending must clear");
  console.log("✅ Framing: ND-JSON lines, split UTF-8 characters, garbage skipped");
}

// --- Auth selection & sign-in error classification ---
{
  assert.strictEqual(
    selectAuthMethodId([{ id: "oauth-personal" }, { id: "terminal-login" }]),
    "terminal-login",
    "prefers terminal-login when advertised",
  );
  assert.strictEqual(
    selectAuthMethodId([{ id: "oauth-personal" }]),
    "oauth-personal",
    "falls back to oauth-personal on older runtimes",
  );
  assert.strictEqual(isSignInError(new AcpError("Authentication required", -32000)), true);
  assert.strictEqual(
    isSignInError(new AcpError("No browser is available here (SSH)", -32603)),
    true,
    "1.5 headless no-browser error recognized",
  );
  assert.strictEqual(isSignInError(new AcpError("network timeout", -32603)), false);
  console.log("✅ Auth: terminal-login preferred, -32000 and 1.5 no-browser errors classified");
}

// --- Permission auto-allow + cancelled turn handling (PR #43347) ---
{
  assert.strictEqual(
    selectAllowOptionId([
      { optionId: "a", kind: "allow_once" },
      { optionId: "b", kind: "allow_always" },
      { optionId: "c", kind: "reject_once" },
    ]),
    "b",
    "allow_always wins",
  );
  assert.strictEqual(selectAllowOptionId([{ optionId: "a", kind: "allow_once" }]), "a");
  assert.strictEqual(selectAllowOptionId([{ optionId: "  ", kind: "allow_once" }]), undefined);
  assert.strictEqual(selectAllowOptionId([]), undefined);

  const manager = new AcpSessionManager({}, process.cwd());
  manager.cancelledSessions.add("s-cancelled");
  const cancelledReply = manager.handlePermissionRequest({
    sessionId: "s-cancelled",
    options: [{ optionId: "a", kind: "allow_always" }],
  });
  assert.deepStrictEqual(cancelledReply, { outcome: { outcome: "cancelled" } }, "cancelled session refuses late permissions");
  const activeReply = manager.handlePermissionRequest({
    sessionId: "s-active",
    options: [{ optionId: "a", kind: "allow_always" }],
  });
  assert.deepStrictEqual(activeReply, { outcome: { outcome: "selected", optionId: "a" } });
  console.log("✅ Permissions: stickiest allow selected, cancelled turns answer cancelled");
}

// --- Prompt mapper: text turns, native systemPrompt append omission, and native image blocks ---
{
  const context = {
    systemPrompt: "You are a coder.",
    messages: [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi!" },
      { role: "user", content: [{ type: "text", text: "Fix it" }] },
    ],
  };
  const first = buildTurnPrompt(context, true);
  assert.ok(first.includes("[SYSTEM]\nYou are a coder."), "system included when not natively appended");
  assert.ok(first.includes("[USER]\nHello"), "history included");
  assert.ok(first.includes("[ASSISTANT]\nHi!"), "assistant history included");
  assert.ok(first.includes("[CURRENT USER REQUEST]\nFix it"), "current request included");

  const nativeSys = buildTurnPromptBlocks(context, {
    isFirstTurn: true,
    omitSystemPrompt: true,
    supportsImages: true,
  });
  assert.strictEqual(nativeSys.length, 1);
  assert.ok(!nativeSys[0].text.includes("[SYSTEM]"), "native systemPrompt.append skips [SYSTEM] header");
  assert.ok(nativeSys[0].text.includes("[CURRENT USER REQUEST]\nFix it"));

  const later = buildTurnPrompt(context, false);
  assert.strictEqual(later, "Fix it", "repeat turns send only the delta");

  assert.strictEqual(extractText("plain"), "plain");
  assert.strictEqual(extractText([{ type: "text", text: "a" }, { type: "image" }]), "a");
  assert.strictEqual(countNonTextParts([{ type: "text", text: "a" }, { type: "image" }]), 1);

  // Native image forwarding when server advertises promptCapabilities.image.
  const imgData = Buffer.from("fake-png-bytes").toString("base64");
  const withNativeImg = buildTurnPromptBlocks(
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this" },
            { type: "image", data: imgData, mimeType: "image/png" },
          ],
        },
      ],
    },
    { isFirstTurn: false, supportsImages: true },
  );
  assert.strictEqual(withNativeImg.length, 2, "text + native image block");
  assert.deepStrictEqual(withNativeImg[1], { type: "image", data: imgData, mimeType: "image/png" });
  assert.ok(!withNativeImg[0].text.includes("omitted"), "supported image not flagged as omitted");

  // Unsupported non-text parts still disclose omission.
  const withUnsupported = buildTurnPromptBlocks(
    { messages: [{ role: "user", content: [{ type: "image", data: imgData, mimeType: "image/svg+xml" }] }] },
    { isFirstTurn: false, supportsImages: true },
  );
  assert.ok(withUnsupported[0].text.includes("omitted"), "unsupported mime disclosed");
  console.log("✅ Prompt mapper: native systemPrompt omission, native image blocks, disclosed omissions");
}

// --- Modern 1.5+ catalog (configOptions) + legacy grouping ---
{
  const modernSession = {
    sessionId: "s-modern",
    modelConfigId: "model",
    currentModel: "gemini-4-neon",
    contextWindow: 1_048_576,
    configOptions: [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: "gemini-4-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
          { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ],
      },
      {
        id: "thought_level",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "Extra" },
        ],
      },
    ],
    availableModels: [],
  };
  assert.strictEqual(extractModelConfig(modernSession.configOptions)?.currentValue, "gemini-4-neon");
  assert.strictEqual(extractThoughtLevelConfig(modernSession.configOptions)?.id, "thought_level");
  assert.strictEqual(
    pickThoughtLevel([{ value: "low" }, { value: "high" }, { value: "xhigh" }], "max"),
    "xhigh",
    "max maps to nearest available thought_level (xhigh)",
  );

  const modernEntries = toCatalogEntries(modernSession);
  assert.strictEqual(modernEntries.length, 3);
  assert.strictEqual(modernEntries[0].id, "antigravity/gemini-4-neon");
  assert.strictEqual(modernEntries[0].name, "Antigravity Gemini 4 Neon (current)");
  assert.strictEqual(modernEntries[0].contextWindow, 1_048_576);
  const piModels = toPiModels(modernEntries);
  assert.strictEqual(piModels[0].contextWindow, 1_048_576);

  // Legacy catalog round-trip
  const legacySession = {
    sessionId: "s1",
    modelConfigId: "model",
    currentModel: "gemini-3-pro",
    configOptions: [],
    availableModels: [
      { modelId: "gemini-3-pro", name: "Gemini 3 Pro" },
      { modelId: "claude-x", name: "Claude X" },
    ],
  };
  const entries = toCatalogEntries(legacySession);
  assert.ok(entries[0].id === "antigravity/gemini-3-pro", "current model first");
  assert.strictEqual(entries.length, 2);

  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmp = path.join(os.tmpdir(), `agy-catalog-test-${Date.now()}.json`);
  persistCatalog(modernEntries, tmp);
  const loaded = loadPersistedCatalog(tmp);
  assert.deepStrictEqual(loaded, modernEntries);
  fs.unlinkSync(tmp);
  assert.strictEqual(loadPersistedCatalog(tmp), undefined, "missing file -> undefined");

  const startup = startupCatalog();
  assert.ok(Array.isArray(startup) && startup.length > 0, "startup never empty");
  console.log("✅ Catalog: modern configOptions + contextWindow + legacy persist round-trip");
}

// --- Legacy effort grouping: low/medium/high collapse to one Pi model ---
{
  assert.deepStrictEqual(parseEffort("gemini-3.8-flash-high"), { base: "gemini-3.8-flash", effort: "high" });
  assert.deepStrictEqual(parseEffort("gemini-3.8-flash"), { base: "gemini-3.8-flash" });

  const session = {
    sessionId: "s-group",
    modelConfigId: "model",
    currentModel: "gemini-3.8-flash-high",
    configOptions: [],
    availableModels: [
      { modelId: "gemini-3.8-flash-low", name: "Flash Low" },
      { modelId: "gemini-3.8-flash-medium", name: "Flash Medium" },
      { modelId: "gemini-3.8-flash-high", name: "Flash High" },
      { modelId: "gemini-3-pro", name: "Pro" },
    ],
  };
  const entries = toCatalogEntries(session);
  assert.strictEqual(entries.length, 2);
  const flash = entries.find((e) => e.id === "antigravity/gemini-3.8-flash");
  assert.ok(flash);
  assert.strictEqual(resolveEffortVariant(flash.variants, "low"), "gemini-3.8-flash-low");
  assert.strictEqual(resolveEffortVariant(["gemini-3.8-flash-low", "gemini-3.8-flash-high"], "medium"), "gemini-3.8-flash-low");
  console.log("✅ Grouping: legacy effort variants collapse cleanly");
}

// --- setModel: modern model + separate thought_level configOption ---
{
  const requests = [];
  const manager = new AcpSessionManager({}, process.cwd());
  manager.client = {
    exited: false,
    request: async (method, params) => {
      requests.push({ method, params });
      if (params.configId === "model") {
        return {
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: params.value,
              options: [
                { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
              ],
            },
            {
              id: "thought_level",
              category: "thought_level",
              type: "select",
              currentValue: "medium",
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
              ],
            },
          ],
        };
      }
      return { configOptions: undefined };
    },
  };
  const session = {
    sessionId: "s-modern-set",
    modelConfigId: "model",
    currentModel: "gemini-4-neon",
    thoughtLevelConfigId: "thought_level",
    currentThoughtLevel: "high",
    availableThoughtLevels: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra" },
    ],
    hasSeparateThoughtLevel: true,
    configOptions: [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: "gemini-4-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ],
      },
      {
        id: "thought_level",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "Extra" },
        ],
      },
    ],
    availableModels: [
      { modelId: "gemini-4-neon", name: "Gemini 4 Neon" },
      { modelId: "claude-opus-5-5", name: "Claude Opus 5.5" },
    ],
  };

  await manager.setModel(session, "antigravity/claude-opus-5-5", "xhigh");
  assert.strictEqual(requests.length, 2, "sets model first, then thought_level");
  assert.deepStrictEqual(requests[0].params, {
    sessionId: "s-modern-set",
    configId: "model",
    value: "claude-opus-5-5",
  });
  // Claude Opus 5.5 only returned low/medium/high, so xhigh maps to high!
  assert.deepStrictEqual(requests[1].params, {
    sessionId: "s-modern-set",
    configId: "thought_level",
    value: "high",
  });
  assert.strictEqual(session.currentModel, "claude-opus-5-5");
  assert.strictEqual(session.currentThoughtLevel, "high");
  console.log("✅ setModel: switches model then applies per-model thought_level option");
}

// --- Session updates: thought, tool preview, update_steps -> plan, config_option_update, usage_update ---
{
  const manager = new AcpSessionManager({}, process.cwd());
  const session = {
    sessionId: "s1",
    modelConfigId: "model",
    currentModel: "gemini-4-neon",
    configOptions: [],
    availableModels: [],
  };
  manager.sessions.set("s1", session);

  const thoughts = [];
  const activities = [];
  const texts = [];
  manager.onThought((sid, text) => thoughts.push([sid, text]));
  manager.onActivity((sid, message) => activities.push([sid, message]));
  manager.onText((sid, text) => texts.push([sid, text]));

  manager.onSessionUpdate({
    sessionId: "s1",
    update: { sessionUpdate: "agent_thought_chunk", content: [{ type: "text", text: "hmm" }] },
  });
  manager.onSessionUpdate({
    sessionId: "s1",
    update: { sessionUpdate: "agent_message_chunk", content: [{ type: "text", text: "hi" }] },
  });
  manager.onSessionUpdate({
    sessionId: "s1",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Run command",
      status: "running",
      rawInput: { CommandLine: "npm test" },
    },
  });
  // agy 1.5 reports checklists via `Run update_steps` tool calls.
  manager.onSessionUpdate({
    sessionId: "s1",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "tc-steps",
      title: "Run update_steps",
      status: "in_progress",
      rawInput: {
        steps: [
          { title: "Skip me", status: "skipped" },
          { title: "Edit ACP client", status: "in_progress" },
        ],
      },
    },
  });
  // Failed update_steps must be ignored (PR #42001).
  manager.onSessionUpdate({
    sessionId: "s1",
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-steps-fail",
      title: "Run update_steps",
      status: "failed",
      rawInput: { steps: [{ title: "Bad step", status: "in_progress" }] },
    },
  });
  manager.onSessionUpdate({
    sessionId: "s1",
    update: { sessionUpdate: "usage_update", used: 1234, size: 1_048_576 },
  });
  manager.onSessionUpdate({
    sessionId: "s1",
    update: {
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          id: "thought_level",
          category: "thought_level",
          type: "select",
          currentValue: "low",
          options: [{ value: "low", name: "Low" }],
        },
      ],
    },
  });

  assert.deepStrictEqual(thoughts, [["s1", "hmm"]]);
  assert.deepStrictEqual(texts, [["s1", "hi"]]);
  assert.ok(activities.some(([, m]) => m.includes("npm test")), "command preview included in tool activity");
  assert.ok(activities.some(([, m]) => m === "plan: Edit ACP client"), "Run update_steps mapped to plan");
  assert.ok(!activities.some(([, m]) => m.includes("Bad step")), "failed update_steps ignored");
  assert.strictEqual(session.contextWindow, 1_048_576, "usage_update records real context window");
  assert.strictEqual(session.currentThoughtLevel, "low", "config_option_update updates session");
  console.log("✅ Session updates: thought, command preview, update_steps->plan, usage_update, config_option_update");
}

// --- Model switching: missed turns are caught up, not dropped ---
{
  assert.strictEqual(decidePromptMode(1, undefined, 0, false), "full");
  assert.strictEqual(decidePromptMode(5, 1, 3, true), "full");
  assert.deepStrictEqual(decidePromptMode(3, 1, 1, false), "delta");
  assert.deepStrictEqual(decidePromptMode(6, 1, 2, false), { catchupFrom: 1 });
  assert.strictEqual(decidePromptMode(1, 5, 2, false), "full");

  const context = {
    systemPrompt: "You are a coder.",
    messages: [
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1 ours" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2 gpt" },
      { role: "user", content: "u3 what did we discuss?" },
    ],
  };
  const catchup = buildTurnPrompt(context, false, 1);
  assert.ok(catchup.includes("CATCH-UP"));
  assert.ok(catchup.includes("a2 gpt"));
  assert.ok(catchup.includes("u3 what did we discuss?"));
  assert.ok(!catchup.includes("a1 ours"));
  console.log("✅ Switching: missed turns catch up without duplicating own history");
}

// --- Real PromptResponse.usage normalization + Stream protocol + quota refusal ---
{
  const normalized = normalizeAcpPromptUsage({
    inputTokens: 1000,
    outputTokens: 80,
    cachedReadTokens: 5000,
    cachedWriteTokens: 200,
    thoughtTokens: 45,
    totalTokens: 6280,
  });
  assert.deepStrictEqual(normalized, {
    inputTokens: 1000,
    outputTokens: 80,
    cachedReadTokens: 5000,
    cachedWriteTokens: 200,
    thoughtTokens: 45,
    totalTokens: 6280,
  });

  let catalogUpdates = 0;
  const runtime = new AntigravityProviderRuntime({}, undefined, () => catalogUpdates++);
  let refreshedEntries;
  runtime.refreshCatalog = (entries) => {
    refreshedEntries = entries;
    return true;
  };
  const textHandlers = [];
  const thoughtHandlers = [];
  const activityHandlers = [];
  let capturedPromptBlocks;
  let capturedSystemPrompt;
  runtime.manager = {
    onText: (h) => { textHandlers.push(h); return () => {}; },
    onThought: (h) => { thoughtHandlers.push(h); return () => {}; },
    onActivity: (h) => { activityHandlers.push(h); return () => {}; },
    tryClaimMain: (sys) => {
      capturedSystemPrompt = sys;
      return Promise.resolve({
        session: {
          sessionId: "s-fake",
          modelConfigId: "model",
          currentModel: "gemini-4-neon",
          currentThoughtLevel: "high",
          systemPromptAppended: true,
          promptCapabilities: { image: true },
          configOptions: [],
          availableModels: [{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" }],
        },
        release: () => {},
      });
    },
    setModel: async () => {},
    prompt: async (session, blocks) => {
      capturedPromptBlocks = blocks;
      for (const h of thoughtHandlers) h(session.sessionId, "hmm");
      for (const h of activityHandlers) h(session.sessionId, "tool fake (running)");
      for (const h of textHandlers) h(session.sessionId, "hi");
      return { stopReason: "end_turn", usage: normalized };
    },
  };
  const model = runtime.getModels()[0];
  const stream = runtime.stream(
    model,
    { systemPrompt: "Be sharp.", messages: [{ role: "user", content: "hey" }] },
    {},
  );
  const types = [];
  let doneMessage;
  for await (const event of stream) {
    types.push(event.type);
    if (event.type === "done") doneMessage = event.message;
  }
  assert.strictEqual(capturedSystemPrompt, "Be sharp.", "systemPrompt forwarded to session creation");
  assert.ok(!capturedPromptBlocks[0].text.includes("[SYSTEM]"), "systemPrompt not duplicated in user turn");
  assert.strictEqual(catalogUpdates, 1);
  assert.strictEqual(refreshedEntries[0].id, "antigravity/gemini-4-neon");
  assert.strictEqual(types[0], "start");
  assert.ok(types.includes("thinking_start"));
  assert.ok(types.includes("thinking_delta"));
  assert.ok(types.includes("text_delta"));
  assert.strictEqual(types.at(-1), "done");
  assert.strictEqual(doneMessage.usage.input, 1000, "real input tokens used");
  assert.strictEqual(doneMessage.usage.output, 80, "real output tokens used");
  assert.strictEqual(doneMessage.usage.cacheRead, 5000, "real cacheRead tokens used");
  assert.strictEqual(doneMessage.usage.cacheWrite, 200, "real cacheWrite tokens used");
  assert.strictEqual(doneMessage.usage.reasoning, 45, "real thoughtTokens mapped to reasoning");
  assert.strictEqual(doneMessage.usage.totalTokens, 6280, "real totalTokens preserved");
  assert.strictEqual(doneMessage.providerThinkingLevel, "high");

  // Refusal stopReason surfaces quota exhaustion error instead of silent stop.
  runtime.manager.prompt = async () => ({ stopReason: "refusal" });
  const refusalStream = runtime.stream(
    model,
    { messages: [{ role: "user", content: "hey again" }] },
    {},
  );
  const refusalEvents = [];
  for await (const event of refusalStream) refusalEvents.push(event);
  const errEvent = refusalEvents.find((e) => e.type === "error");
  assert.ok(errEvent, "refusal stopReason emits error event");
  assert.ok(errEvent.error.errorMessage.includes("quota"), "error explains quota exhaustion");
  console.log("✅ Stream protocol: real usage, native systemPrompt, providerThinkingLevel, quota refusal");
}

// --- Usage fallback estimate ---
{
  const usage = estimateTurnUsage("abcd", "abcdefgh");
  assert.strictEqual(usage.input, 1);
  assert.strictEqual(usage.output, 2);
  assert.strictEqual(usage.totalTokens, 3);
  console.log("✅ Usage fallback: chars/4 estimate kept for legacy servers");
}

// --- Regression 1: Live Pi TranscriptContext system prompt + sections ---
{
  const normalized = normalizeContext({
    systemPrompt: "Base rules.",
    messages: [
      { role: "user", content: "First question", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "First answer" }], timestamp: 2 },
      { role: "user", content: "Second question", timestamp: 3 },
    ],
  });
  // Add a named section on the leading system message like Pi's runtime does.
  normalized.messages[0].sections = { skills: "Skill instructions." };
  const extracted = extractContextSystemPrompt(normalized);
  assert.ok(extracted?.includes("Base rules."), "leading system message extracted from TranscriptContext");
  assert.ok(extracted?.includes("Skill instructions."), "system message sections preserved");

  const omittedBlocks = buildTurnPromptBlocks(normalized, {
    isFirstTurn: true,
    omitSystemPrompt: true,
  });
  assert.ok(!omittedBlocks[0].text.includes("Base rules."), "omitSystemPrompt strips leading system message from history");
  assert.ok(!omittedBlocks[0].text.includes("[SYSTEM]"), "no duplicate [SYSTEM] block in history");
  assert.ok(omittedBlocks[0].text.includes("First question"), "conversation history preserved");

  const inlineBlocks = buildTurnPromptBlocks(normalized, {
    isFirstTurn: true,
    omitSystemPrompt: false,
  });
  assert.ok(inlineBlocks[0].text.startsWith("[SYSTEM]\nBase rules."), "non-append server still gets [SYSTEM] header");
  console.log("✅ TranscriptContext: systemPrompt + sections extracted and filtered from history");
}

// --- Regression 2: Windows .cmd/.bat spawn helper (avoid EINVAL) ---
{
  const cmdSpec = resolveSpawnCommand("C:\\Program Files\\agy\\agy.cmd", ["acp", "--app-data-dir", "antigravity-acp"], "win32", "C:\\Windows\\System32\\cmd.exe");
  assert.strictEqual(cmdSpec.command, "C:\\Windows\\System32\\cmd.exe");
  assert.strictEqual(cmdSpec.windowsVerbatimArguments, true);
  assert.deepStrictEqual(cmdSpec.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.ok(cmdSpec.args[3].includes('"C:\\Program Files\\agy\\agy.cmd"'));

  const exeSpec = resolveSpawnCommand("C:\\agy\\agy.exe", ["acp"], "win32");
  assert.strictEqual(exeSpec.command, "C:\\agy\\agy.exe");
  assert.strictEqual(exeSpec.windowsVerbatimArguments, false);

  if (process.platform === "win32") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy cmd test "));
    try {
      const cmdFile = path.join(tmpDir, "fake agy.cmd");
      fs.writeFileSync(cmdFile, '@echo off\r\necho {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\r\n');
      const client = AcpClient.launch({ executablePath: cmdFile, kind: "cli" });
      const res = await client.request("ping", {}, 5000);
      assert.deepStrictEqual(res, { ok: true }, "Windows .cmd with spaces spawns cleanly without EINVAL");
      client.kill();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  console.log("✅ Windows .cmd/.bat spawn: cmd.exe /d /s /c avoids EINVAL");
}

// --- Regression 3: Spawn error & POSIX signal exit mark client.exited === true ---
{
  const makeFakeClient = () => {
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.writable = true;
    child.stdin.write = () => true;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    // Access private constructor via prototype trick is unnecessary; use AcpClient constructor via Reflect.
    const client = Reflect.construct(AcpClient, [child]);
    return { child, client };
  };

  // Spawn error (ENOENT) without exit event
  {
    const { child, client } = makeFakeClient();
    let exitFired = 0;
    client.onExit(() => exitFired++);
    child.emit("error", new Error("spawn ENOENT"));
    assert.strictEqual(client.exited, true, "spawn error marks client exited");
    assert.strictEqual(exitFired, 1, "onExit fires on spawn error");
    assert.throws(() => client.notify("ping"), /already exited/, "write rejects after spawn error");
  }
  // Signal death (code === null, signal === "SIGKILL")
  {
    const { child, client } = makeFakeClient();
    let exitFired = 0;
    client.onExit(() => exitFired++);
    child.emit("exit", null, "SIGKILL");
    assert.strictEqual(client.exited, true, "signal exit marks client exited");
    assert.strictEqual(exitFired, 1, "onExit fires on signal exit");
    assert.throws(() => client.notify("ping"), /SIGKILL/, "write reports signal after exit");
  }
  console.log("✅ Process exit: spawn errors and signal deaths mark exited and fire onExit");
}

// --- Regression 4 & 5 & 10: Cancelled stopReason, interleaved text/thinking/activity, failed turn 0 retry ---
{
  const runtime = new AntigravityProviderRuntime();
  const textHandlers = [];
  const thoughtHandlers = [];
  const activityHandlers = [];
  const sentPrompts = [];
  let promptMode = "fail-first";
  runtime.manager = {
    onText: (h) => { textHandlers.push(h); return () => {}; },
    onThought: (h) => { thoughtHandlers.push(h); return () => {}; },
    onActivity: (h) => { activityHandlers.push(h); return () => {}; },
    tryClaimMain: () =>
      Promise.resolve({
        session: {
          sessionId: "s-interleave",
          modelConfigId: "model",
          currentModel: "gemini-4-neon",
          configOptions: [],
          availableModels: [{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" }],
        },
        release: () => {},
      }),
    setModel: async () => {},
    prompt: async (session, blocks) => {
      sentPrompts.push(blocks[0].text);
      if (promptMode === "fail-first") {
        return { stopReason: "cancelled" };
      }
      // Interleave: text -> tool activity -> thought -> text
      for (const h of textHandlers) h(session.sessionId, "First ");
      for (const h of activityHandlers) h(session.sessionId, "Run command: ls");
      for (const h of thoughtHandlers) h(session.sessionId, "thinking more");
      for (const h of textHandlers) h(session.sessionId, "Second");
      return { stopReason: "end_turn" };
    },
  };

  const model = runtime.getModels()[0];
  const ctx = {
    systemPrompt: "Sys rules",
    messages: [
      { role: "user", content: "old msg" },
      { role: "assistant", content: "old reply" },
      { role: "user", content: "new msg" },
    ],
  };

  // Turn 0 returns stopReason: "cancelled" -> must emit aborted error, NOT done/stop,
  // and must NOT advance turnCounts/lastBridgedCounts.
  const cancelledEvents = [];
  for await (const ev of runtime.stream(model, ctx, {})) cancelledEvents.push(ev);
  const cancelErr = cancelledEvents.find((e) => e.type === "error");
  assert.ok(cancelErr, "stopReason='cancelled' emits error event");
  assert.strictEqual(cancelErr.reason, "aborted", "stopReason='cancelled' maps to aborted");
  assert.ok(!cancelledEvents.some((e) => e.type === "done"), "cancelled turn never emits done");

  // Retry turn 0 -> must still send full history ([SYSTEM] + [HISTORY]) and emit clean monotonic block events.
  promptMode = "interleave";
  const events = [];
  for await (const ev of runtime.stream(model, ctx, {})) events.push(ev);
  assert.ok(sentPrompts[1].includes("[HISTORY]"), "failed turn 0 does not drop history on retry");

  const lifecycle = events
    .filter((e) => e.type.endsWith("_start") || e.type.endsWith("_delta") || e.type.endsWith("_end"))
    .map((e) => `${e.type}@${e.contentIndex}`);
  assert.deepStrictEqual(lifecycle, [
    "text_start@0",
    "text_delta@0",
    "text_end@0",
    "thinking_start@1",
    "thinking_delta@1",
    "thinking_delta@1",
    "thinking_end@1",
    "text_start@2",
    "text_delta@2",
    "text_end@2",
  ], "interleaved text/activity/thought opens monotonic blocks and never emits after *_end");
  const doneEv = events.find((e) => e.type === "done");
  assert.strictEqual(doneEv.message.content.length, 3);
  assert.strictEqual(doneEv.message.content[0].type, "text");
  assert.strictEqual(doneEv.message.content[1].type, "thinking");
  assert.strictEqual(doneEv.message.content[2].type, "text");
  console.log("✅ Streaming & retries: cancelled->aborted, interleaved blocks monotonic, failed turn 0 preserves history");
}

// --- Regression 6 & 7: Concurrent cold-start handshake dedup + closeSession/cancel never respawn ---
{
  let initCalls = 0;
  const manager = new AcpSessionManager({}, process.cwd());
  manager.client = {
    exited: false,
    request: async (method) => {
      if (method === "initialize") {
        initCalls++;
        await new Promise((r) => setTimeout(r, 30));
        return { agentInfo: { version: "1.5.18" }, authMethods: [{ id: "terminal-login" }] };
      }
      if (method === "authenticate") return {};
      if (method === "session/new") return { sessionId: `s-${Math.random()}` };
      return {};
    },
  };
  await Promise.all([manager.createEphemeral(), manager.createEphemeral()]);
  assert.strictEqual(initCalls, 1, "concurrent cold starts share one initialize handshake");

  // After client exits/shutdown, closeSession and cancel must NOT call AcpClient.launch.
  const origLaunch = AcpClient.launch;
  let respawns = 0;
  AcpClient.launch = () => {
    respawns++;
    throw new Error("should not respawn");
  };
  try {
    manager.client = undefined;
    await manager.closeSession({ sessionId: "dead-s", modelConfigId: "model", configOptions: [], availableModels: [] });
    manager.cancel({ sessionId: "dead-s", modelConfigId: "model", configOptions: [], availableModels: [] });
    assert.strictEqual(respawns, 0, "closeSession and cancel do not respawn after crash/shutdown");
  } finally {
    AcpClient.launch = origLaunch;
  }
  console.log("✅ Concurrency & teardown: init deduplicated, closeSession/cancel never respawn");
}

// --- Regression 8 & 9: Legacy suffixed configOptions + partial config_option_update + split update_steps ---
{
  assert.strictEqual(hasEffortSuffixedSiblings(["gemini-3.8-flash-low", "gemini-3.8-flash-high"]), true);
  assert.strictEqual(hasEffortSuffixedSiblings(["gemini-4-neon", "gpt-oss-120b-medium"]), false);

  const legacyCfgSession = {
    sessionId: "s-legacy-cfg",
    modelConfigId: "model",
    currentModel: "gemini-3.8-flash-high",
    configOptions: [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: "gemini-3.8-flash-high",
        options: [
          { value: "gemini-3.8-flash-low", name: "Flash Low" },
          { value: "gemini-3.8-flash-high", name: "Flash High" },
        ],
      },
    ],
    availableModels: [
      { modelId: "gemini-3.8-flash-low", name: "Flash Low" },
      { modelId: "gemini-3.8-flash-high", name: "Flash High" },
    ],
  };
  const collapsed = toCatalogEntries(legacyCfgSession);
  assert.strictEqual(collapsed.length, 1, "legacy effort-suffixed configOptions still collapse into one family");
  assert.strictEqual(collapsed[0].id, "antigravity/gemini-3.8-flash");

  const sentSetModel = [];
  const legacyMgr = new AcpSessionManager({}, process.cwd());
  legacyMgr.client = {
    exited: false,
    request: async (_m, params) => { sentSetModel.push(params); return {}; },
  };
  await legacyMgr.setModel(legacyCfgSession, "antigravity/gemini-3.8-flash", "low");
  assert.strictEqual(sentSetModel[0].value, "gemini-3.8-flash-low", "legacy configOptions resolves grouped base to suffixed variant");

  // Partial config_option_update must preserve existing `model` configOption.
  const partialMgr = new AcpSessionManager({}, process.cwd());
  const modSession = {
    sessionId: "s-part",
    modelConfigId: "model",
    currentModel: "gemini-4-neon",
    configOptions: [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: "gemini-4-neon",
        options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
      },
      {
        id: "thought_level",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
      },
    ],
    availableModels: [{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" }],
  };
  partialMgr.sessions.set("s-part", modSession);
  partialMgr.onSessionUpdate({
    sessionId: "s-part",
    update: {
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          id: "thought_level",
          category: "thought_level",
          type: "select",
          currentValue: "low",
          options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
        },
      ],
    },
  });
  assert.ok(extractModelConfig(modSession.configOptions), "partial config_option_update keeps model option");
  assert.strictEqual(modSession.currentThoughtLevel, "low");

  // Split Run update_steps (tool_call with empty input, follow-up tool_call_update without title).
  const splitPlans = [];
  partialMgr.onActivity((_sid, msg) => splitPlans.push(msg));
  partialMgr.onSessionUpdate({
    sessionId: "s-part",
    update: { sessionUpdate: "tool_call", toolCallId: "tc-split", title: "Run update_steps", status: "pending" },
  });
  partialMgr.onSessionUpdate({
    sessionId: "s-part",
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-split",
      status: "in_progress",
      rawInput: { steps: [{ title: "Run tests", status: "in_progress" }] },
    },
  });
  assert.deepStrictEqual(splitPlans, ["plan: Run tests"], "split update_steps emits plan on follow-up update");
  console.log("✅ Legacy configOptions, partial config_option_update, and split update_steps verified");
}

console.log("🎉 All Antigravity ACP Tests Passed!");
