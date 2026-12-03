import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, it } from "vitest";
// TEMPORARY until clockgrove/clockgrove#666: the pinned engine's native world harness boots the
// world; this repository serves its own shell and static assets.
import {
  ACTOR,
  CAPABILITY,
  seedResearch,
  withResearchFixture,
} from "../../.clockgrove/apps/runtime/test/research-node-fixture.ts";
// TEMPORARY until clockgrove/clockgrove#666: the pinned engine's native world harness boots the
// world; this repository serves its own shell and static assets.
import {
  isNativeWorldOwnerChild,
  runNativeWorldOwnerProcess,
  withNativeWorldOwner,
} from "../../.clockgrove/apps/runtime/test/world-owner/native-harness.ts";
import { createServer } from "../../apps/web/node_modules/vite/dist/node/index.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
// The harness runs this file again in a child from the engine checkout, so its paths are absolute.
const FILE = fileURLToPath(import.meta.url);
process.env.CLOCKGROVE_WORLD_SHELL = path.join(
  root,
  ".clockgrove/worlds/fixture/reference/shell.json",
);
it("shows queued research, its cited answer and the turn states research reaches", async () => {
  if (!isNativeWorldOwnerChild()) {
    await withResearchFixture(() =>
      runNativeWorldOwnerProcess(FILE, "fixture/reference", {
        vitestConfig: path.join(root, "tests/ci/vitest.browser.config.ts"),
        queues: true,
        timeoutMs: 300000,
        inheritOutput: true,
      }),
    );
    return;
  }
  await withNativeWorldOwner(async (native) => {
    await seedResearch(native);
    const nativeOrigin = await native.origin();
    let browserOrigin = "";
    const server = await createServer({
      root: path.join(root, "apps/web"),
      configFile: path.join(root, "apps/web/vite.config.ts"),
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: {
          "/v1/projection": { target: await native.origin(), ws: true },
          "/v1/runtime": {
            target: nativeOrigin,
            changeOrigin: true,
            configure(proxy) {
              // The fixture proxies between two loopback ports; preserve same-origin semantics
              // for the browser's own origin while retaining foreign origins for rejection.
              proxy.on("proxyReq", (forwarded, incoming) => {
                if (incoming.headers.origin === browserOrigin)
                  forwarded.setHeader("origin", nativeOrigin);
              });
            },
          },
        },
      },
    });
    let browser;
    try {
      await server.listen();
      browserOrigin = `http://127.0.0.1:${server.httpServer.address().port}`;
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      const route = `/worlds/${Object.values(native.scope).map(encodeURIComponent).join("/")}`;
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${route}`);
      await page.getByLabel("Local session credential").fill("local-reader-session");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("button", { name: ACTOR, exact: true }).press("Enter");
      await page.getByRole("button", { name: "Talk", exact: true }).click();
      await page
        .getByLabel("Message Keeper…", { exact: true })
        .fill(`fixture:research 1 ${CAPABILITY} {"q":"hold"}`);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText("Using tool…", { exact: true }).waitFor();
      expect(
        await native.sql(
          "SELECT count(*) FROM clockgrove.effect_attempts WHERE disposition='started'",
        ),
      ).toBe("1");
      await fetch(`${process.env.NATIVE_RESEARCH_ORIGIN}/release`);
      const history = page.getByRole("list", { name: "Conversation history" });
      await history
        .getByText(/Fixture research succeeded: The fixture archive code is ORCHID-42\./u)
        .waitFor({ timeout: 60000 });
      expect(await history.textContent()).not.toContain("Unexecuted proposal text");
      const calls = await fetch(`${process.env.NATIVE_RESEARCH_ORIGIN}/count`).then((response) =>
        response.text(),
      );
      // The answer is the conversation's record: a reload shows it again without calling the tool.
      await page.reload();
      await page.getByLabel("Local session credential").fill("local-reader-session");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("button", { name: ACTOR, exact: true }).press("Enter");
      await page.getByRole("button", { name: "Talk", exact: true }).click();
      await history
        .getByText(/Fixture research succeeded: The fixture archive code is ORCHID-42\./u)
        .waitFor();
      expect(
        await fetch(`${process.env.NATIVE_RESEARCH_ORIGIN}/count`).then((response) =>
          response.text(),
        ),
      ).toBe(calls);

      // Issue 323's turn-state labels for the waits and service outcomes only research reaches.
      const turnState = page.locator("[data-turn-state]");
      const keeper = async (fields) =>
        expect(
          (
            await native.request(
              "/actor-agent",
              { scope: native.scope, actorId: ACTOR, ...fields },
              "local-reader-session",
            )
          ).status,
        ).toBe(200);
      const say = async (text) => {
        await page.getByLabel("Message Keeper…", { exact: true }).fill(text);
        await page.getByRole("button", { name: "Send", exact: true }).click();
      };
      await keeper({ op: "fault", phase: "hold:tool_waiting" });
      await say(`fixture:research 1 ${CAPABILITY} {"q":"delayed"}`);
      await expect.poll(() => turnState.textContent()).toBe("Delayed: waiting for a tool");
      await keeper({ op: "fault", phase: null });
      await keeper({ op: "release" });
      await expect.poll(() => turnState.textContent(), { timeout: 60000 }).toBe("Completed");
      await say("fixture:model-down");
      await expect
        .poll(() => turnState.textContent(), { timeout: 60000 })
        .toBe("Model unavailable");
      await say(`fixture:research 4 ${CAPABILITY} {"q":"bounded"}`);
      await expect.poll(() => turnState.textContent(), { timeout: 60000 }).toBe("Budget blocked");
      expect(
        await native.sql(
          "SELECT phase||':'||coalesce(outcome_code,'') FROM clockgrove.conversation_turn_fibers ORDER BY updated_at DESC LIMIT 1",
        ),
      ).toBe("completed:tool_calls_exhausted");
    } finally {
      await browser?.close();
      await server.close();
    }
  });
}, 360000);
