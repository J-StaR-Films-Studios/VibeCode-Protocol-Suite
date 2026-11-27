import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cliExecutableNames,
  executableNames,
  isAntigravityCliName,
  isCompatibleAntigravityVersion,
  parseAntigravityVersion,
  resolveAntigravityBinary,
  takomiManagedDir,
} from "../.pi/extensions/antigravity-provider/binary.ts";

console.log("🧪 Running Antigravity Binary Resolver Tests...");

const legacyNames = executableNames();
const cliPrimary = cliExecutableNames()[0];
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-binary-test-"));
const savedEnvBin = process.env.ANTIGRAVITY_ACP_BIN;
const savedEnvHarness = process.env.ANTIGRAVITY_ACP_HARNESS;
delete process.env.ANTIGRAVITY_ACP_BIN;
delete process.env.ANTIGRAVITY_ACP_HARNESS;

function writeManagedCliFixture(baseDir, releaseId, version, exeName = cliPrimary) {
  const managedRoot = path.join(
    baseDir,
    "tools",
    "antigravity-acp",
    `${process.platform}-${process.arch}`,
  );
  const versionDir = path.join(managedRoot, "versions", releaseId);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(managedRoot, "active.json"), JSON.stringify({ releaseId }));
  fs.writeFileSync(path.join(versionDir, exeName), "fake-agy-cli");
  fs.writeFileSync(
    path.join(versionDir, ".install-complete.json"),
    JSON.stringify({ releaseId, version, executable: { name: exeName, bytes: 12 } }),
  );
  return { executablePath: path.join(versionDir, exeName) };
}

function writeManagedLegacyFixture(baseDir, releaseId, version) {
  const managedRoot = path.join(
    baseDir,
    "tools",
    "antigravity-acp",
    `${process.platform}-${process.arch}`,
  );
  const versionDir = path.join(managedRoot, "versions", releaseId);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(managedRoot, "active.json"), JSON.stringify({ releaseId }));
  fs.writeFileSync(path.join(versionDir, legacyNames.executable), "fake-server");
  fs.writeFileSync(path.join(versionDir, legacyNames.harness), "fake-harness");
  fs.writeFileSync(
    path.join(versionDir, ".install-complete.json"),
    JSON.stringify({ version }),
  );
  return {
    executablePath: path.join(versionDir, legacyNames.executable),
    harnessPath: path.join(versionDir, legacyNames.harness),
  };
}

try {
  const emptyDir = path.join(tmpRoot, "empty");
  const fakeTakomiCodeDir = path.join(tmpRoot, "takomi-code");
  const fakeT3Dir = path.join(tmpRoot, "t3");
  const fakeTakomiDir = path.join(tmpRoot, "takomi");
  const fakePathDir = path.join(tmpRoot, "bin");
  fs.mkdirSync(fakePathDir, { recursive: true });

  // Test 1: Modern Takomi Code managed single-binary CLI resolves without a harness.
  {
    const fixture = writeManagedCliFixture(fakeTakomiCodeDir, "rel-cli-1", "1.5.18");
    const res = resolveAntigravityBinary({
      takomiCodeDir: fakeTakomiCodeDir,
      t3Dir: emptyDir,
      takomiDir: emptyDir,
      pathEnv: "",
    });
    assert.strictEqual(res.source, "takomi-code-managed");
    assert.strictEqual(res.kind, "cli");
    assert.strictEqual(res.executablePath, fixture.executablePath);
    assert.strictEqual(res.harnessPath, undefined, "Modern CLI must not require a harness helper");
    assert.strictEqual(res.version, "1.5.18");
    console.log(`✅ Test 1 Passed: Takomi Code-managed agy CLI (${res.executablePath})`);
  }

  // Test 2: T3-managed modern CLI resolves when Takomi Code dir is absent.
  {
    const fixture = writeManagedCliFixture(fakeT3Dir, "rel-t3-cli", "1.5.17");
    const res = resolveAntigravityBinary({
      takomiCodeDir: emptyDir,
      t3Dir: fakeT3Dir,
      takomiDir: emptyDir,
      pathEnv: "",
    });
    assert.strictEqual(res.source, "t3-managed");
    assert.strictEqual(res.kind, "cli");
    assert.strictEqual(res.executablePath, fixture.executablePath);
    assert.strictEqual(res.version, "1.5.17");
    console.log("✅ Test 2 Passed: T3-managed modern CLI reuse");
  }

  // Test 3: Modern CLI on PATH beats a stale legacy managed agy_acp_server pair.
  {
    const legacyT3Dir = path.join(tmpRoot, "t3-legacy");
    writeManagedLegacyFixture(legacyT3Dir, "rel-old-1", "agy_acp_server_1.1.1");
    const pathCli = path.join(fakePathDir, cliPrimary);
    fs.writeFileSync(pathCli, "fake-path-agy");
    const res = resolveAntigravityBinary({
      takomiCodeDir: emptyDir,
      t3Dir: legacyT3Dir,
      takomiDir: emptyDir,
      pathEnv: fakePathDir,
    });
    assert.strictEqual(res.source, "path");
    assert.strictEqual(res.kind, "cli");
    assert.strictEqual(res.executablePath, pathCli);
    console.log("✅ Test 3 Passed: PATH agy CLI wins over stale legacy managed server");
  }

  // Test 4: Legacy managed runtime still resolves as a fallback when no modern CLI exists.
  {
    const legacyT3Dir = path.join(tmpRoot, "t3-legacy-only");
    const legacy = writeManagedLegacyFixture(legacyT3Dir, "rel-legacy-1", "agy_acp_server_1.1.1");
    const res = resolveAntigravityBinary({
      takomiCodeDir: emptyDir,
      t3Dir: legacyT3Dir,
      takomiDir: fakeTakomiDir,
      pathEnv: "",
    });
    assert.strictEqual(res.source, "t3-managed");
    assert.strictEqual(res.kind, "legacy");
    assert.strictEqual(res.executablePath, legacy.executablePath);
    assert.strictEqual(res.harnessPath, legacy.harnessPath);
    assert.strictEqual(res.version, "agy_acp_server_1.1.1");
    console.log("✅ Test 4 Passed: legacy managed fallback still works");
  }

  // Test 5: Explicit link to agy CLI needs no harness; explicit link to legacy server checks harness.
  {
    const cliFile = path.join(fakePathDir, cliPrimary);
    const cliRes = resolveAntigravityBinary({ binaryPath: cliFile });
    assert.strictEqual(cliRes.source, "linked");
    assert.strictEqual(cliRes.kind, "cli");
    assert.strictEqual(cliRes.executablePath, cliFile);
    assert.strictEqual(cliRes.harnessPath, undefined);

    const legacyDir = fs.mkdtempSync(path.join(tmpRoot, "agy-link-"));
    const fakeLegacy = path.join(legacyDir, legacyNames.executable);
    fs.writeFileSync(fakeLegacy, "fake");
    const missingHarness = resolveAntigravityBinary({ binaryPath: fakeLegacy });
    assert.strictEqual(missingHarness.source, "missing");
    assert.ok(missingHarness.detail.includes("harness"));

    const fakeHarness = path.join(legacyDir, legacyNames.harness);
    fs.writeFileSync(fakeHarness, "fake-harness");
    const okLegacy = resolveAntigravityBinary({ binaryPath: fakeLegacy });
    assert.strictEqual(okLegacy.source, "linked");
    assert.strictEqual(okLegacy.kind, "legacy");
    assert.strictEqual(okLegacy.harnessPath, fakeHarness);
    console.log("✅ Test 5 Passed: explicit link handles both modern CLI and legacy server");
  }

  // Test 6: Explicit link to a missing file reports missing explicitly.
  {
    const res = resolveAntigravityBinary({
      binaryPath: path.join(tmpRoot, `no-such-${cliPrimary}`),
      takomiCodeDir: fakeTakomiCodeDir,
      t3Dir: fakeT3Dir,
    });
    assert.strictEqual(res.source, "missing");
    assert.ok(res.detail.includes("not found"));
    console.log("✅ Test 6 Passed: missing explicit link is reported cleanly");
  }

  // Test 7: Version parsing, CLI name matching, and 1.5.1+ compatibility check.
  {
    assert.strictEqual(isAntigravityCliName("/usr/local/bin/agy"), true);
    assert.strictEqual(isAntigravityCliName("C:\\Users\\x\\agy.exe"), true);
    assert.strictEqual(isAntigravityCliName("/opt/antigravity"), true);
    assert.strictEqual(isAntigravityCliName("agy_acp_server.exe"), false);

    assert.deepStrictEqual(parseAntigravityVersion("1.5.18"), [1, 5, 18]);
    assert.deepStrictEqual(parseAntigravityVersion("v1.5.1"), [1, 5, 1]);
    assert.deepStrictEqual(parseAntigravityVersion("agy_acp_server_1.1.1"), [1, 1, 1]);
    assert.strictEqual(isCompatibleAntigravityVersion("1.5.0"), false, "1.5.0 predates open model access");
    assert.strictEqual(isCompatibleAntigravityVersion("1.5.1"), true, "1.5.1+ is compatible");
    assert.strictEqual(isCompatibleAntigravityVersion("1.5.18"), true);
    assert.strictEqual(isCompatibleAntigravityVersion(undefined), true, "unversioned passes");
    console.log("✅ Test 7 Passed: CLI naming and 1.5.1+ compatibility checks");
  }

  // Test 8: Outdated (< 1.5.1) managed CLI must not shadow a newer PATH CLI.
  {
    const outdatedManagedDir = path.join(tmpRoot, "takomi-code-150");
    writeManagedCliFixture(outdatedManagedDir, "rel-150", "1.5.0");
    const pathCli = path.join(fakePathDir, cliPrimary);
    const res = resolveAntigravityBinary({
      takomiCodeDir: outdatedManagedDir,
      t3Dir: emptyDir,
      takomiDir: emptyDir,
      pathEnv: fakePathDir,
    });
    assert.strictEqual(res.source, "path");
    assert.strictEqual(res.executablePath, pathCli);
    console.log("✅ Test 8 Passed: outdated < 1.5.1 managed CLI does not shadow PATH CLI");
  }

  // Test 9: Takomi-managed dir mirrors T3 layout and never points into ~/.gemini.
  {
    const dir = takomiManagedDir();
    assert.ok(!dir.includes(".gemini"), "Takomi tool installs must not live in ~/.gemini");
    assert.ok(dir.includes("antigravity-acp"), "Should mirror the T3 tools layout");
    console.log(`✅ Test 9 Passed: takomi-managed root is ${dir}`);
  }

  console.log("🎉 All Antigravity Binary Resolver Tests Passed!");
} finally {
  if (savedEnvBin === undefined) delete process.env.ANTIGRAVITY_ACP_BIN;
  else process.env.ANTIGRAVITY_ACP_BIN = savedEnvBin;
  if (savedEnvHarness === undefined) delete process.env.ANTIGRAVITY_ACP_HARNESS;
  else process.env.ANTIGRAVITY_ACP_HARNESS = savedEnvHarness;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
