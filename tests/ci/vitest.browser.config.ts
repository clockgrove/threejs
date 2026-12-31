import path from "node:path";
import { defineConfig } from "vitest/config";

if (process.env.CI !== "true")
  throw new Error(
    "real browser journey requires explicit CI invocation after pinned browser installation",
  );

const root = path.resolve(import.meta.dirname, "../..");
export default defineConfig({
  root,
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 30_000 } },
    setupFiles: [path.join(root, "scripts/test-file-limit.mjs")],
    environment: "node",
    // The client's browser journeys, each against a local world the pinned engine's own command
    // starts as a process (tests/support/local-world.mjs).
    include: [
      "tests/e2e/arrival-truth.journey.browser.test.mjs",
      "tests/e2e/conversation-reopen.journey.browser.test.mjs",
      "tests/e2e/conversation-selection.journey.browser.test.mjs",
      "tests/e2e/conversation-states.journey.browser.test.mjs",
      "tests/e2e/event-status.journey.browser.test.mjs",
      "tests/e2e/research.journey.browser.test.mjs",
      "tests/e2e/turn-media.journey.browser.test.mjs",
      "tests/e2e/why-history.journey.browser.test.mjs",
      "tests/e2e/world-cues.journey.browser.test.mjs",
      // A scripted event reaches the captions, the live region and speech as a perception (issue 100).
      "tests/e2e/perception-captions.journey.browser.test.mjs",
      "tests/accessibility/text-path.journey.browser.test.mjs",
      // World content drawn by the product renderer on both backends, under SwiftShader.
      "tests/ci/renderer-content.journey.browser.test.mjs",
      // A short-day copy of the fixture pack, drawn through its phases, light bands and rain.
      "tests/ci/day-cycle.journey.browser.test.mjs",
      // Inhabitants walk their committed routes, replan and stop where they are (issue 98).
      "tests/ci/inhabitant-route-walk.journey.browser.test.mjs",
      // A pushed object tumbles into another, and the refused settle returns both (issue 96).
      "tests/ci/physics-push.journey.browser.test.mjs",
      // The MCP App that sends a photo or recording, in the MCP Apps reference host (issue 173).
      "packages/send-media/test/media-devices.journey.browser.test.mjs",
      "packages/send-media/test/send-media.journey.browser.test.mjs",
    ],
    // Journeys run one at a time, so neither one's measured deadline shares the host with the other.
    fileParallelism: false,
  },
});
