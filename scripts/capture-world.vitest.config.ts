import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "..");

// The capture tool (issue 619): `scripts/capture-world.mjs` (`pnpm capture:world`) and the fixture
// caller in tests/visual/README.md draw the golden states through this config, by hand, to produce
// pictures a person approves. No CI test run uses it, so the per-file limit does not apply. It needs
// the pinned Playwright Chromium.
export default defineConfig({
  root,
  // TEMPORARY until clockgrove/clockgrove#666: the engine's native harness runs the capture again in
  // a child with the engine's Vitest; every `vitest` import resolves to that one copy.
  resolve: {
    alias: [
      {
        find: /^vitest$/u,
        replacement: path.join(root, ".clockgrove/node_modules/vitest/dist/index.js"),
      },
    ],
  },
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 30_000 } },
    environment: "node",
    include: ["tests/visual/golden-states.journey.browser.test.mjs"],
    fileParallelism: false,
  },
});
