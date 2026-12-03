import path from "node:path";
import { defineConfig } from "vitest/config";

if (process.env.CI !== "true")
  throw new Error(
    "real browser journey requires explicit CI invocation after pinned browser installation",
  );

const root = path.resolve(import.meta.dirname, "../..");
// TEMPORARY until clockgrove/clockgrove#666: the journeys boot their world with the pinned engine's
// native harness, which runs each journey again in a child process with the engine's own Vitest.
// Both processes therefore run the engine's Vitest (`pnpm test:browser`), and every `vitest` import
// here resolves to that copy, so one Vitest instance registers and runs the tests.
const engineVitest = path.join(root, ".clockgrove/node_modules/vitest/dist/index.js");

export default defineConfig({
  root,
  resolve: { alias: [{ find: /^vitest$/u, replacement: engineVitest }] },
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 30_000 } },
    setupFiles: [path.join(root, "scripts/test-file-limit.mjs")],
    environment: "node",
    // The client's browser journeys, against a world the pinned engine boots.
    include: [
      "tests/e2e/arrival-truth.journey.browser.test.mjs",
      "tests/e2e/research.journey.browser.test.mjs",
      "tests/e2e/conversation-states.journey.browser.test.mjs",
      "tests/accessibility/text-path.journey.browser.test.mjs",
      // World content drawn by the product renderer on both backends, under SwiftShader.
      "tests/ci/renderer-content.journey.browser.test.mjs",
    ],
    // Journeys run one at a time, so neither one's measured deadline shares the host with the other.
    fileParallelism: false,
  },
});
