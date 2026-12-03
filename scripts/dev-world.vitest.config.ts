import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "..");

// The session of `pnpm dev:world` (scripts/dev-world.mjs) is interactive, not a test. Vitest runs it
// only because the browser-journey harness it reuses is TypeScript and asserts with Vitest's
// `expect`. One session lasts at most 4 hours (issue 1002 decision: covers a pilot session; restart for
// more) or CLOCKGROVE_DEV_WORLD_HOURS, plus the harness's own 60 s parent margin and 60 s for teardown.
export default defineConfig({
  root,
  // TEMPORARY until clockgrove/clockgrove#666: the engine's native harness runs the session again in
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
    testTimeout: Number(process.env.CLOCKGROVE_DEV_WORLD_HOURS ?? 4) * 60 * 60_000 + 120_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 30_000 } },
    environment: "node",
    include: ["scripts/dev-world.session.mjs"],
    disableConsoleIntercept: true,
    reporters: ["dot"],
  },
});
