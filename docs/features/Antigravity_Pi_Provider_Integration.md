# Antigravity Pi Provider Integration

## Summary

Takomi integrates Google Antigravity into Pi as a native model provider extension under `.pi/extensions/antigravity-provider/`. It speaks Agent Client Protocol (ACP) over stdio to Google's official `agy acp` CLI (1.5.1+) rather than the retired `agy -p` print wrapper or the legacy two-binary `agy_acp_server` + `localharness_external` bundle.

```mermaid
flowchart TD
    UI[T3 / Takomi Code / Terminal Pi] -->|Pi Model Provider| Ext[antigravity-provider]
    Ext -->|JSON-RPC 2.0 ND-JSON over stdio| AGY[agy acp 1.5.1+]
    AGY -->|session/update + PromptResponse.usage| Ext
    Ext -->|Thinking, text, activity, real token usage| UI
```

## Binary resolution

`resolveAntigravityBinary` in `.pi/extensions/antigravity-provider/binary.ts` resolves the single-binary Antigravity CLI (`agy.exe` on Windows, `antigravity` or `agy` on macOS and Linux) in this order:

1. Explicit link via `.pi/antigravity.json` (`binaryPath`) or `ANTIGRAVITY_ACP_BIN`.
2. Takomi Code managed runtime (`~/.takomi-code/tools/antigravity-acp/<platform>-<arch>`).
3. T3 Code managed runtime (`~/.t3/tools/antigravity-acp/<platform>-<arch>`).
4. `agy` or `antigravity` on `PATH`.
5. Takomi managed runtime (`~/.takomi/tools/antigravity-acp/<platform>-<arch>`).
6. Legacy fallback (`agy_acp_server` + `localharness_external`) only when no modern CLI binary is installed anywhere.

Takomi reads `.install-complete.json` (`executable.name` and `version`) from managed installs and checks `initialize.agentInfo.version >= 1.5.1` at handshake. Older 1.4/1.5.0 CLI builds only served allowlisted editors and are rejected with an update message.

## Spawn hygiene and authentication

`buildAntigravitySpawnEnv` in `.pi/extensions/antigravity-provider/acp-client.ts` strips host-leaked variables before spawning `agy acp`:

- Strips `T3_ACP_*`, `T3CODE_*`, `ANTIGRAVITY_AGENTAPI_EXE`, `ANTIGRAVITY_APP_DATA_DIR`, `ANTIGRAVITY_SOURCE_METADATA`, `CHROME_CRASHPAD_PIPE_NAME`, `ELECTRON_RUN_AS_NODE`, `BROWSER`, and fake loopback `SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0` (preserving genuine remote `SSH_CONNECTION` values).
- Strips inherited private `GEMINI_HOME` paths pointing inside a host's `providers/antigravity/` directory unless `geminiDir` or `ANTIGRAVITY_ACP_GEMINI_DIR` is explicitly configured.
- Sets `AGY_CLI_DISABLE_AUTO_UPDATE=true` so the CLI does not self-update mid-session.
- When an explicit `geminiDir` is configured, passes `--gemini-dir <absPath>` (and optional relative `--app-data-dir` via `appDataDir` / `ANTIGRAVITY_ACP_APP_DATA_DIR`) and sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` so Antigravity 1.5.16+ stores tokens in that profile instead of colliding with the global OS keyring.

During handshake, the client declares `clientCapabilities.auth.terminal = true` and selects `terminal-login` when advertised (falling back to `oauth-personal` on older runtimes). Stored credentials authenticate without popping open a browser; missing or expired sign-in surfaces a `-32000` error pointing to `agy acp --login` or `agy login`.

## Protocol capabilities

- **Model and `thought_level` options.** Reads `configOptions` (`model` and `thought_level`) on `session/new`, `session/set_config_option`, and `config_option_update` notifications. Pi's thinking slider maps onto the active model's `thought_level` options (with legacy suffix fallback for pre-1.4 servers).
- **Native system prompt append.** When `agentCapabilities._meta.antigravity.systemPrompt.append` is `true`, passes the Pi system prompt via `session/new`'s `_meta.antigravity.systemPrompt.append` instead of prepending `[SYSTEM]` to the first user message.
- **Native image prompts.** When `promptCapabilities.image` is `true`, forwards supported image blocks (`image/png`, `image/jpeg`, `image/webp`, `image/bmp`, up to 10 MiB each and 50 MiB total) directly in `session/prompt`.
- **Real per-turn usage.** Uses `PromptResponse.usage` (`inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`, `thoughtTokens`, `totalTokens`) and `usage_update.size` (context window), falling back to `chars / 4` estimation only when a server omits usage.
- **Checklist, activity, and cancellations.** Converts `agy` 1.5's `Run update_steps` tool calls into `plan` status lines (ignoring failed calls and `skipped` steps), answers late `session/request_permission` calls on cancelled sessions with `cancelled`, treats `stopReason === "refusal"` as quota exhaustion, and shuts down the ACP child on `session_shutdown`.

## Verification

- `node scripts/test-antigravity-binary.js`
- `node scripts/test-antigravity-acp.js`
- `node scripts/smoke-antigravity-live.js --prompt` (live `agy acp` check against a signed-in local CLI)
