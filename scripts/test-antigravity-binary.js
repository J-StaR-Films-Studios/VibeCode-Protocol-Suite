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

function writeManagedFixture(baseDir, releaseId, version) {
  const managedRoot = path.join(
    baseDir,
    "tools",
    "antigravity-acp",
    `${process.platform}-${process.arch}`,
  );
  const versionDir = path.join(managedRoot, "versions", releaseId);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(managedRoot, "active.json"), JSON.stringify({ releaseId }));
  fs.writeFileSync(path.join(versionDir, names.executable), "fake-server");
  fs.writeFileSync(path.join(versionDir, names.harness), "fake-harness");
  fs.writeFileSync(
    path.join(versionDir, ".install-complete.json"),
    JSON.stringify({ version }),
  );
  return {
    executablePath: path.join(versionDir, names.executable),
    harnessPath: path.join(versionDir, names.harness),
  };
}

try {
  const fakeT3Dir = path.join(tmpRoot, "t3");
  const fakeTakomiDir = path.join(tmpRoot, "takomi");
  const fixture = writeManagedFixture(fakeT3Dir, "rel-test-1", "agy_acp_server_1.1.1");

  // Test 1: T3-managed runtime resolves from active.json + versions/<releaseId> (read-only reuse).
  {
    const res = resolveAntigravityBinary({ t3Dir: fakeT3Dir, takomiDir: fakeTakomiDir });
    assert.strictEqual(res.source, "t3-managed", `Expected t3-managed, got ${res.source}: ${res.detail}`);
    assert.strictEqual(res.executablePath, fixture.executablePath, "Should resolve the server exe");
    assert.strictEqual(res.harnessPath, fixture.harnessPath, "Should resolve the sibling harness");
    assert.strictEqual(res.version, "agy_acp_server_1.1.1", "Should read version from .install-complete.json");
    console.log(`✅ Test 1 Passed: T3-managed reuse (${res.executablePath})`);
  }

  // Test 2: Explicit link wins over managed, harness defaults to sibling.
  {
    const res = resolveAntigravityBinary({
      binaryPath: fixture.executablePath,
      t3Dir: fakeT3Dir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(res.source, "linked", `Expected linked, got ${res.source}`);
    assert.strictEqual(res.executablePath, fixture.executablePath);
    assert.strictEqual(res.harnessPath, fixture.harnessPath, "Sibling harness must resolve");
    console.log("✅ Test 2 Passed: explicit link + sibling harness");
  }

  // Test 3: Explicit link to a missing file reports missing (never falls through silently).
  {
    const res = resolveAntigravityBinary({
      binaryPath: path.join(tmpRoot, `no-such-${names.executable}`),
      t3Dir: fakeT3Dir,
      takomiDir: fakeTakomiDir,
    });
    assert.strictEqual(res.source, "missing");
    assert.ok(res.detail.includes("not found"));
    console.log("✅ Test 3 Passed: missing link is explicit");
  }

  // Test 4: Linked server without a harness reports missing with guidance.
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "agy-link-"));
    const fake = path.join(dir, names.executable);
    fs.writeFileSync(fake, "fake");
    const res = resolveAntigravityBinary({ binaryPath: fake });
    assert.strictEqual(res.source, "missing");
    assert.ok(res.detail.includes("harness"), "Should point at the missing harness helper");
    console.log("✅ Test 4 Passed: harness validation on linked servers");
  }

  // Test 5: Takomi-managed dir mirrors T3 layout and never points into ~/.gemini.
  {
    const dir = takomiManagedDir();
    assert.ok(!dir.includes(".gemini"), "Takomi tool installs must not live in ~/.gemini");
    assert.ok(dir.includes("antigravity-acp"), "Should mirror the T3 tools layout");
    console.log(`✅ Test 5 Passed: takomi-managed root is ${dir}`);
  }

  console.log("🎉 All Antigravity Binary Resolver Tests Passed!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
