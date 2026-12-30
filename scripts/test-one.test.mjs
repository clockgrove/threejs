import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

function run(...args) {
  const result = spawnSync("pnpm", ["--silent", "test:one", ...args], {
    encoding: "utf8",
    env: { ...process.env, CI: "true", NO_COLOR: "1" },
  });
  assert.ifError(result.error);
  return result;
}

function passes(file, ...options) {
  using dir = mkdtempDisposableSync(path.join(tmpdir(), "test-one-"));
  const output = path.join(dir.path, "result.json");
  const { status, stdout, stderr } = run(
    file,
    ...options,
    "--reporter=json",
    "--outputFile",
    output,
  );
  assert.equal(status, 0, stdout + stderr);
  const report = JSON.parse(readFileSync(output, "utf8"));
  assert.deepEqual(
    report.testResults.map((result) => result.name),
    [path.resolve(file)],
  );
  assert.equal(report.numPassedTests, 1);
}

test("selection runs only the requested file across packages and browser roots", () => {
  passes("apps/web/test/query-state.journey.contract.test.ts", "-t", "drops the token");
  passes(
    "packages/asset-formats/test/handoff-manifests.contract.test.ts",
    "--testNamePattern",
    "malformed environment",
  );
  passes("packages/send-media/test/package.contract.test.ts");
  passes("packages/send-media/test/send-media.journey.browser.test.mjs", "-t", "takes a photo");
  passes("tests/accessibility/text-path.journey.browser.test.mjs");
});

test("failure identifies invalid paths and unmatched names", () => {
  for (const file of [
    "apps/web/test/boundaries",
    "apps/web/vitest.config.ts",
    "tests/visual/golden-states.journey.browser.test.mjs",
  ]) {
    const result = run(file);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`Not a test file: ${path.resolve(file)}`), result.stderr);
  }
  const result = run("apps/web/test/boundaries.test.mjs", "-t", "absent test name");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No tests matched .*absent test name/);
});

test("empty invocation reports that nothing ran", () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), "No test file supplied. No tests run.");
});

test("example in AGENTS.md runs one named test", () => {
  const [, file, name] = readFileSync("AGENTS.md", "utf8").match(
    /`pnpm test:one (\S+) -t "([^"]+)"`/u,
  );
  passes(file, "-t", name);
});
