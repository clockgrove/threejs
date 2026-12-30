import path from "node:path";

const [file, ...args] = process.argv.slice(2);
if (!file) {
  console.log("No test file supplied. No tests run.");
} else {
  await run(path.resolve(file), args);
}

async function run(file, args) {
  const relative = path.relative(process.cwd(), file).split(path.sep).join("/");
  const browser = relative.endsWith(".journey.browser.test.mjs");
  const owner = ["apps/web", "packages/asset-formats", "packages/send-media"].find((dir) =>
    relative.startsWith(`${dir}/test/`),
  );
  if (!browser && !owner) return fail(`Not a test file: ${file}`);
  if (!browser) process.chdir(owner);

  // Match the environment Vitest sets before loading a config from its CLI.
  process.env.TEST = "true";
  process.env.VITEST = "true";
  process.env.NODE_ENV ??= "test";
  const { createVitest, parseCLI } = await import("vitest/node");
  const { filter, options } = parseCLI(["vitest", "run", ...args]);
  if (filter.length) return fail("Expected one test file followed by Vitest options.");

  const vitest = await createVitest({
    ...options,
    root: process.cwd(),
    config: browser ? "tests/ci/vitest.browser.config.ts" : "vitest.config.ts",
    run: true,
    watch: false,
  });
  try {
    // Vitest CLI file filters also match substrings, even for absolute paths.
    const specs = (await vitest.globTestSpecifications()).filter(
      (spec) => path.normalize(spec.moduleId) === file,
    );
    if (!specs.length) return fail(`Not a test file: ${file}`);
    await vitest.standalone();
    const { testModules } = await vitest.runTestSpecifications(specs);
    if (
      !process.exitCode &&
      testModules.every((mod) => mod.children.allTests("passed").next().done)
    ) {
      fail(`No tests matched ${options.testNamePattern ?? ""} in ${file}`);
    }
  } finally {
    await vitest.close();
  }
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}
