import { AcpSessionManager } from "../.pi/extensions/antigravity-provider/acp-session.ts";
import { resolveAntigravityBinary } from "../.pi/extensions/antigravity-provider/binary.ts";
import { toCatalogEntries } from "../.pi/extensions/antigravity-provider/catalog.ts";

// One-off live smoke test (NOT in regressions: needs the real agy CLI + login).
// Usage: node scripts/smoke-antigravity-live.js [--prompt]
const doPrompt = process.argv.includes("--prompt");

const binary = resolveAntigravityBinary();
console.log("binary:", binary.source, `[${binary.kind ?? "unknown"}]`, binary.executablePath ?? "missing", binary.version ?? "");

const manager = new AcpSessionManager({}, process.cwd());
try {
  const { session, release } = await manager.acquireMain("Always be brief.");
  console.log("agentVersion:", session.agentVersion ?? "unknown");
  console.log("sessionId:", session.sessionId);
  console.log("modelConfigId:", session.modelConfigId);
  console.log("currentModel:", session.currentModel);
  console.log(
    "thoughtLevel:",
    session.currentThoughtLevel ?? "none",
    session.availableThoughtLevels?.map((o) => o.value) ?? [],
  );
  console.log("systemPromptAppended:", Boolean(session.systemPromptAppended));
  console.log("promptCapabilities:", JSON.stringify(session.promptCapabilities ?? {}));

  const entries = toCatalogEntries(session);
  console.log(`catalog: ${entries.length} models`);
  for (const e of entries.slice(0, 15)) console.log(" -", e.id, "|", e.name);
  if (entries.length > 15) console.log(` ... and ${entries.length - 15} more`);
  release();

  if (doPrompt) {
    const claimed = await manager.acquireMain();
    const texts = [];
    const off = manager.onText((sid, text) => {
      if (sid === claimed.session.sessionId) texts.push(text);
    });
    await manager.setModel(claimed.session, claimed.session.currentModel ?? "antigravity-default", "low");
    const result = await manager.prompt(
      claimed.session,
      "Do not use tools. Return exactly AGY_OK and nothing else.",
    );
    off();
    claimed.release();
    console.log("stopReason:", result.stopReason);
    console.log("usage:", JSON.stringify(result.usage ?? null));
    console.log("text:", JSON.stringify(texts.join("")));
  }
  console.log("SMOKE OK");
} catch (error) {
  console.error("SMOKE FAIL:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  manager.shutdown();
}
