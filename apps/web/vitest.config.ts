import { defineConfig } from "vitest/config";
import { rapierWasm } from "./rapier-wasm.js";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [rapierWasm()],
  // The package names its entry only in `module`, which Vite does not read outside the browser.
  resolve: {
    alias: [{ find: /^@dimforge\/rapier3d$/u, replacement: "@dimforge/rapier3d/rapier.js" }],
  },
  test: {
    // Rapier runs through Vite, with the reduced WebAssembly the client ships (rapier-wasm.ts).
    server: { deps: { inline: ["@dimforge/rapier3d", /\/physics-rapier\.wasm$/u] } },
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 30_000 } },
    setupFiles: [`${import.meta.dirname}/../../scripts/test-file-limit.mjs`],
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.test.tsx", "test/**/*.test.mjs"],
  },
});
