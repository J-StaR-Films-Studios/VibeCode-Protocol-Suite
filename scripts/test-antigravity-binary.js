import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  executableNames,
  resolveAntigravityBinary,
  takomiManagedDir,
} from "../.pi/extensions/antigravity-provider/binary.ts";

console.log("🧪 Running Antigravity Binary Resolver Tests...");

const names = executableNames();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-binary-test-"));

function writeManagedFixture(baseDir, releaseId, version, layout) {
  const managedRoot = path.join(
    baseDir,
    "tools",
    "antigravity-acp",
    `${process.platform}-${process.arch}`,
  );
  const versionDir = path.join(managedRoot, "versions", releaseId);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(managedRoot, "active.json"), JSON.stringify({ releaseId }));
  if (layout === "cli") {
    const executablePath = path.join(versionDir, names.cli);
    fs.writeFileSync(executablePath, "fake-agy-cli");
    fs.writeFileSync(
      path.join(versionDir, ".install-complete.json"),
      JSON.stringify({ version, executable: { name: names.cli } }),
    );
    return { executablePath };
  }
  const executablePath = path.join(versionDir, names.executable);
  const harnessPath = path.join(versionDir, names.harness);
  fs.writeFileSync(executablePath, "fake-server");
  fs.writeFileSync(harnessPath, "fake-harness");
  fs.writeFileSync(
    path.join(versionDir, ".install-complete.json"),
    JSON.stringify({ version }),
  );
  return { executablePath, harnessPath };
}

try {
  const emptyDir = path.join(tmpRoot, "empty");
  const fakeTakomiCodeDir = path.join(tmpRoot, "takomi-code");
  const fakeT3CliDir = path.join(tmpRoot, "t3-cli");
  const fakeT3LegacyDir = path.join(tmpRoot, "t3-legacy");
  const fakeTakomiDir = path.join(tmpRoot, "takomi");

  const takomiCodeCli = writeManagedFixture(fakeTakomiCodeDir, "rel-cli-1", "1.5.18", "cli");
  const t3Cli = writeManagedFixture(fakeT3CliDir, "rel-cli-2", "1.5.17", "cli");
  const t3Legacy = writeManagedFixture(fakeT3LegacyDir, "rel-legacy-1", "agy_acp_server_1.1.1", "legacy");

  // Test 1: Takomi Code-managed single-binary agy resolves with `acp` subcommand and no harness.
  {
    const res = resolveAntigravityBinary({
      takomiCodeDir: fakeTakomiCodeDir,
      t3Dir: fakeT3CliDir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(res.source, "takomi-code-managed", `Expected takomi-code-managed, got ${res.source}: ${res.detail}`);
    assert.strictEqual(res.executablePath, takomiCodeCli.executablePath);
    assert.strictEqual(res.harnessPath, undefined, "Modern agy CLI needs no separate harness");
    assert.deepStrictEqual(res.args, ["acp"]);
    assert.strictEqual(res.version, "1.5.18");
    console.log(`✅ Test 1 Passed: Takomi Code-managed single-binary reuse (${res.executablePath})`);
  }

  // Test 2: T3-managed single-binary agy resolves when Takomi Code dir is absent.
  {
    const res = resolveAntigravityBinary({
      takomiCodeDir: emptyDir,
      t3Dir: fakeT3CliDir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(res.source, "t3-managed", `Expected t3-managed, got ${res.source}: ${res.detail}`);
    assert.strictEqual(res.executablePath, t3Cli.executablePath);
    assert.strictEqual(res.harnessPath, undefined);
    assert.deepStrictEqual(res.args, ["acp"]);
    assert.strictEqual(res.version, "1.5.17");
    console.log("✅ Test 2 Passed: T3-managed single-binary reuse");
  }

  // Test 3: Legacy T3-managed agy_acp_server + localharness_external still resolves.
  {
    const res = resolveAntigravityBinary({
      takomiCodeDir: emptyDir,
      t3Dir: fakeT3LegacyDir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(res.source, "t3-managed", `Expected t3-managed, got ${res.source}: ${res.detail}`);
    assert.strictEqual(res.executablePath, t3Legacy.executablePath);
    assert.strictEqual(res.harnessPath, t3Legacy.harnessPath);
    assert.deepStrictEqual(res.args, process.platform === "linux" ? ["--uid="] : []);
    assert.strictEqual(res.version, "agy_acp_server_1.1.1");
    console.log("✅ Test 3 Passed: legacy agy_acp_server + sibling harness reuse");
  }

  // Test 4: Explicit link wins over managed for both modern agy and legacy server.
  {
    const modern = resolveAntigravityBinary({
      binaryPath: t3Cli.executablePath,
      takomiCodeDir: fakeTakomiCodeDir,
      t3Dir: fakeT3LegacyDir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(modern.source, "linked");
    assert.strictEqual(modern.executablePath, t3Cli.executablePath);
    assert.strictEqual(modern.harnessPath, undefined);
    assert.deepStrictEqual(modern.args, ["acp"]);

    const legacy = resolveAntigravityBinary({
      binaryPath: t3Legacy.executablePath,
      takomiCodeDir: fakeTakomiCodeDir,
      t3Dir: fakeT3CliDir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(legacy.source, "linked");
    assert.strictEqual(legacy.executablePath, t3Legacy.executablePath);
    assert.strictEqual(legacy.harnessPath, t3Legacy.harnessPath);
    console.log("✅ Test 4 Passed: explicit links for modern and legacy binaries");
  }

  // Test 5: Explicit link to a missing file reports missing (never falls through silently).
  {
    const res = resolveAntigravityBinary({
      binaryPath: path.join(tmpRoot, `no-such-${names.cli}`),
      takomiCodeDir: fakeTakomiCodeDir,
      t3Dir: fakeT3CliDir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(res.source, "missing");
    assert.ok(res.detail.includes("not found"));
    console.log("✅ Test 5 Passed: missing link is explicit");
  }

  // Test 6: Linked legacy server without a harness reports missing with guidance.
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "agy-link-"));
    const fake = path.join(dir, names.executable);
    fs.writeFileSync(fake, "fake");
    const res = resolveAntigravityBinary({ binaryPath: fake });
    assert.strictEqual(res.source, "missing");
    assert.ok(res.detail.includes("harness"), "Should point at the missing harness helper");
    console.log("✅ Test 6 Passed: harness validation on legacy linked servers");
  }

  // Test 7: Takomi-managed dir mirrors Takomi Code / T3 layout and never points into ~/.gemini.
  {
    const dir = takomiManagedDir();
    assert.ok(!dir.includes(".gemini"), "Takomi tool installs must not live in ~/.gemini");
    assert.ok(dir.includes("antigravity-acp"), "Should mirror the managed tools layout");
    console.log(`✅ Test 7 Passed: takomi-managed root is ${dir}`);
  }

  console.log("🎉 All Antigravity Binary Resolver Tests Passed!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
