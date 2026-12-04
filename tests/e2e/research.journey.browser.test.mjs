import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  root,
  runtimeRequest,
  serveShell,
  withLocalWorld,
  worldRoute,
} from "../support/local-world.mjs";

// The panel is DOM, not canvas: one run under SwiftShader, as the conversation journey does.
const ARGS = [
  "--enable-unsafe-webgpu",
  "--enable-unsafe-swiftshader",
  "--use-webgpu-adapter=swiftshader",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
  "--use-vulkan=swiftshader",
];
const ACTOR = "fixture.keeper";

// Queued research: in the local world's `research` scenario the keeper's proactive turn called the
// world's MCP lookup tool as a read, and the world holds its external effects, so the call stays
// queued and the turn waits for it (`tool_waiting`). The owner signs in with the ready line's token,
// sees the waiting turn in the keeper's conversation, and sees it again after a reload, which drops
// the token kept in memory only, so the shell asks for it again; signing out, and the world refusing
// the token, sign the owner out.
it("shows queued research waiting for its tool, signed in with a token from the ready line", async () => {
  const exitCode = await withLocalWorld(
    { seed: "research", scenario: "research" },
    async (world) => {
      expect(world.scenario).toBe("research");
      const owner = (route, fields) =>
        runtimeRequest(
          world,
          route,
          { version: 1, ...world.scope, ...fields },
          world.owner.credential,
        );
      // The world's own record of the queued call: the pending activation and its waiting turn.
      const inspected = await runtimeRequest(
        world,
        "/v1/runtime/activations/inspect",
        { version: 1, scope: world.scope, actorId: ACTOR },
        world.owner.credential,
      );
      expect(inspected.status, JSON.stringify(inspected.body)).toBe(200);
      const pending = inspected.body.activations.filter(
        (activation) => activation.status === "pending",
      );
      expect(pending).toHaveLength(1);
      const [{ sessionId, messageId }] = pending;
      const turnStatus = async () => {
        const answer = await owner("/v1/runtime/turns/status", { sessionId, messageId });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        return answer.body;
      };
      const queued = await turnStatus();
      expect(queued.phase).toBe("tool_waiting");
      expect(queued.toolCallId).toEqual(expect.any(String));

      const previousShell = process.env.CLOCKGROVE_WORLD_SHELL;
      process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
      let shell;
      try {
        shell = await serveShell(world);
      } finally {
        if (previousShell === undefined) delete process.env.CLOCKGROVE_WORLD_SHELL;
        else process.env.CLOCKGROVE_WORLD_SHELL = previousShell;
      }
      let browser;
      try {
        browser = await chromium.launch({ headless: true, args: ARGS });
        const page = await browser.newPage();
        await page.addInitScript(() => {
          globalThis.WebSocket = class extends WebSocket {
            constructor(...args) {
              super(...args);
              if (new URL(this.url).pathname === "/v1/projection")
                globalThis.hallSceneSocket = this;
            }
          };
        });
        // The shell is served from its own origin and reaches the world directly, with a token as a
        // bearer: no cookie, and no token in any URL.
        const sent = [];
        page.on("request", (request) => sent.push(request));
        // WebSocket upgrades are not reported as requests: their URLs are collected on their own.
        const sockets = [];
        page.on("websocket", (socket) => sockets.push(socket.url()));
        const tokenField = page.getByLabel("Local session credential");
        const openResearch = async () => {
          await page.goto(`${shell.url}${worldRoute(world.scope)}`);
          await tokenField.fill(world.owner.credential);
          await page.getByRole("button", { name: "Sign in", exact: true }).click();
          await page.getByRole("button", { name: ACTOR, exact: true }).press("Enter");
          await page.getByRole("button", { name: "Talk", exact: true }).click();
          const picker = page
            .getByRole("region", { name: "Private conversation" })
            .getByRole("combobox", { name: /^Conversation/u });
          await expect.poll(() => picker.inputValue()).toBe(sessionId);
        };
        const turnState = page.locator("[data-turn-state]");

        // 1. The keeper's queued research turn shows as waiting for its tool.
        await openResearch();
        await expect.poll(() => turnState.textContent()).toBe("Delayed: waiting for a tool");
        expect(await turnState.getAttribute("data-turn-state")).toBe("delayed");
        // The world still holds the call: nothing the shell did ran it.
        expect((await turnStatus()).phase).toBe("tool_waiting");

        // 2. A reload drops the token, which was kept in memory only: the shell asks for it again,
        // and the waiting turn shows again from the world's record once signed in.
        await page.reload();
        await tokenField.waitFor();
        expect(await page.getByRole("button", { name: "Sign out", exact: true }).count()).toBe(0);
        await openResearch();
        await expect.poll(() => turnState.textContent()).toBe("Delayed: waiting for a tool");

        // 3. Signing out drops the token and the scene: the shell asks for a token again.
        await page.getByRole("button", { name: "Sign out", exact: true }).click();
        await tokenField.waitFor();
        expect(await page.getByRole("button", { name: ACTOR, exact: true }).count()).toBe(0);

        // 4. The world refusing the token signs the player out too: here it refuses the connection
        // ticket of the scene's next connection, which the SDK reports as authorization_lost, and
        // the shell asks for a token again with no stale scene.
        await openResearch();
        await page.route("**/v1/connection-tickets", (route) =>
          route.fulfill({ status: 403, json: { error: "authorization_refused" } }),
        );
        await page.evaluate(() => globalThis.hallSceneSocket.close());
        await tokenField.waitFor();
        expect(await page.getByRole("button", { name: ACTOR, exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "Sign out", exact: true }).count()).toBe(0);
        await page.unroute("**/v1/connection-tickets");

        const toWorld = sent.filter((request) => new URL(request.url()).origin === world.origin);
        expect(toWorld.length).toBeGreaterThan(0);
        for (const request of sent) expect(request.url()).not.toContain(world.owner.credential);
        expect(sockets.some((url) => new URL(url).pathname === "/v1/projection")).toBe(true);
        for (const url of sockets) expect(url).not.toContain(world.owner.credential);
        expect(
          toWorld
            .filter(
              (request) => request.headers().authorization === `Bearer ${world.owner.credential}`,
            )
            .map((request) => new URL(request.url()).pathname),
        ).toContain("/v1/runtime/world-directory");
        // No cookie was ever set, for the shell's origin or the world's, so none can be sent.
        expect(await page.context().cookies([shell.url, world.origin])).toEqual([]);
      } finally {
        await browser?.close();
        await shell?.close();
      }
    },
  );
  expect(exitCode).toBe(0);
}, 120_000);
