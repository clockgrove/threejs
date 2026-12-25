import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    setupFiles: [`${import.meta.dirname}/../../scripts/test-file-limit.mjs`],
    environment: "node",
    // The browser journey beside it runs in tests/ci/vitest.browser.config.ts.
    include: ["test/**/*.contract.test.ts"],
  },
});
