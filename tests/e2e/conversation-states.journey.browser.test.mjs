import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  canonicalNode,
  root,
  runtimeRequest,
  serveShell,
  withLocalWorld,
  worldRoute,
} from "../support/local-world.mjs";

const require = createRequire(import.meta.url);
const OFFER = "fixture:offer fixture.water-bowl water";
// The panel is DOM, not canvas: one run under SwiftShader. Both renderer backends are proven by the
// living-hall, golden-state and renderer-content journeys.
const ARGS = [
  "--enable-unsafe-webgpu",
  "--enable-unsafe-swiftshader",
  "--use-webgpu-adapter=swiftshader",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
  "--use-vulkan=swiftshader",
];

it("shows each turn state, refuses an unbacked offer and continues across spaces", async () => {
  const exitCode = await withLocalWorld({ seed: "conversation-states" }, async (world) => {
    const previousShell = process.env.CLOCKGROVE_WORLD_SHELL;
    process.env.CLOCKGROVE_WORLD_SHELL = path.join(
      root,
      ".clockgrove/worlds/fixture/reference/shell.json",
    );
    let shell;
    try {
      shell = await serveShell(world);
    } finally {
      if (previousShell === undefined) delete process.env.CLOCKGROVE_WORLD_SHELL;
      else process.env.CLOCKGROVE_WORLD_SHELL = previousShell;
    }
    const player = (route, fields) =>
      runtimeRequest(
        world,
        route,
        { version: 1, ...world.scope, ...fields },
        world.player.credential,
      );
    let browser;
    try {
      browser = await chromium.launch({ headless: true, args: ARGS });
      const page = await browser.newPage();
      const openTalk = async (entity = "fixture.keeper") => {
        await page.goto(`${shell.url}${worldRoute(world.scope)}`);
        await page.getByLabel("Local session credential").fill(world.player.credential);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.getByRole("button", { name: entity, exact: true }).press("Enter");
        await page.getByRole("button", { name: "Talk", exact: true }).click();
      };
      await openTalk();
      await page.getByRole("button", { name: "New conversation", exact: true }).click();
      const panel = page.getByRole("region", { name: "Private conversation" });
      const history = page.getByRole("list", { name: "Conversation history" });
      const send = async (text) => {
        await page.getByLabel("Message Keeper…", { exact: true }).fill(text);
        await page.getByRole("button", { name: "Send", exact: true }).click();
      };
      const scanAxe = async (label) => {
        if (!(await page.evaluate(() => Boolean(globalThis.axe))))
          await page.addScriptTag({
            content: await readFile(require.resolve("axe-core/axe.min.js"), "utf8"),
          });
        return page.evaluate(
          async (name) =>
            (
              await globalThis.axe.run(document.querySelector(`[aria-label="${name}"]`))
            ).violations.map((violation) => violation.id),
          label,
        );
      };
      const state = (label) => panel.getByText(label, { exact: true });
      const conversation = async (sessionId) => {
        const { status, body } = await player("/v1/runtime/conversations/read", { sessionId });
        expect(status, JSON.stringify(body)).toBe(200);
        return body.session;
      };

      // 1. A sent turn shows Queued until the world accepts it, while the scene stays usable; the
      // local world's scripted model then completes it.
      let forwardTalk;
      const talkHeld = new Promise((resolve) => {
        forwardTalk = resolve;
      });
      await page.route("**/v1/runtime/talk", async (request) => {
        await talkHeld;
        await request.continue();
      });
      await send("hello");
      await state("Queued").waitFor();
      const actor = page.getByRole("button", { name: "fixture.keeper", exact: true });
      expect(await actor.isEnabled()).toBe(true);
      await actor.focus();
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain(
        "fixture.keeper",
      );
      forwardTalk();
      await state("Completed").waitFor();
      await page.unroute("**/v1/runtime/talk");
      await history.getByText(/Scripted fixture reply/u).waitFor();
      const listed = await player("/v1/runtime/conversations/list", { actorId: "fixture.keeper" });
      expect(listed.status).toBe(200);
      expect(listed.body.sessions).toHaveLength(1);
      const id = listed.body.sessions[0].sessionId;

      // 2. Keeper's offer without a physical donor is refused by the world, and the turn completes.
      await send(OFFER);
      await history
        .getByText("refused: World command refused: precondition_failed", { exact: false })
        .waitFor();
      await state("Completed").waitFor();

      // 3. Two changes in quick succession: the server applies a rename, then an archive, but the
      // rename's answer reaches the panel last. Once both settle, the panel shows the server's
      // state: the new title, archived, without the message box.
      const messageBox = page.getByLabel("Message Keeper…", { exact: true });
      await panel.getByText("Manage conversation", { exact: true }).click();
      let renamed;
      const renameApplied = new Promise((resolve) => {
        renamed = resolve;
      });
      let archived;
      const archiveAnswered = new Promise((resolve) => {
        archived = resolve;
      });
      let lateRename;
      await page.route("**/v1/runtime/conversations/title", async (request) => {
        lateRename = request.request().response();
        const response = await request.fetch();
        renamed();
        await archiveAnswered;
        await request.fulfill({ response });
      });
      await page.route("**/v1/runtime/conversations/archive", async (request) => {
        const response = await request.fetch();
        await request.fulfill({ response });
        archived();
      });
      await panel.getByLabel("Title", { exact: true }).fill("Quick succession");
      await panel.getByRole("button", { name: "Rename", exact: true }).click();
      await renameApplied;
      await panel.getByRole("button", { name: "Archive", exact: true }).click();
      await lateRename;
      await page.unroute("**/v1/runtime/conversations/title");
      await page.unroute("**/v1/runtime/conversations/archive");
      expect(await conversation(id)).toMatchObject({
        state: "archived",
        title: "Quick succession",
      });
      const picker = panel.getByRole("combobox", { name: /^Conversation/u });
      await panel.getByRole("button", { name: "Unarchive", exact: true }).waitFor();
      await expect
        .poll(() => picker.locator("option:checked").textContent())
        .toBe("Quick succession (archived)");
      // Lets the panel apply the late answer before checking it changed nothing.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
      expect(await messageBox.isVisible()).toBe(false);
      expect(await panel.getByRole("button", { name: "Unarchive", exact: true }).isVisible()).toBe(
        true,
      );
      await panel.getByRole("button", { name: "Unarchive", exact: true }).click();
      await messageBox.waitFor();

      // 4. Cross-space continuation: Keeper walks to snack-house after a turn. The person continues
      // the same session from where they are, then follows him and continues again.
      const continuity = async () => {
        const all = await player("/v1/runtime/conversations/list", {});
        expect(all.status).toBe(200);
        const session = await conversation(id);
        return [all.body.sessions.length, session.actorId, session.participants];
      };
      const messageCount = async () => (await conversation(id)).messageCount;
      const identity = await continuity();
      const counted = await messageCount();
      const places = page.getByRole("navigation", { name: "Places" });
      await send("walk with me");
      await state("Completed").waitFor();
      await expect.poll(messageCount).toBe(counted + 2);
      const scene = await runtimeRequest(
        world,
        "/v1/runtime/scene",
        { version: 1, ...world.scope },
        world.owner.credential,
      );
      expect(scene.status).toBe(200);
      const { tenantId, worldId, timelineId } = world.scope;
      const moved = await runtimeRequest(
        world,
        "/v1/runtime/commands",
        {
          schemaVersion: 1,
          ...world.scope,
          routingEpoch: "1",
          authorityEpoch: "1",
          command: canonicalNode({
            schemaVersion: 1,
            commandId: "journey-move",
            type: "movement.start",
            target: { version: 1, tenantId, worldId, timelineId, kind: "world", id: worldId },
            expected: { partitionRevision: BigInt(scene.body.revision) },
            issuedAt: new Date().toISOString(),
            context: { version: 1, correlationId: "correlation-journey-move", requestId: "move" },
            attribution: {
              effectiveActorId: "conversation-journey",
              causalRootActionId: "action-journey-move",
            },
            payload: {
              schemaVersion: 1,
              objectId: "fixture.keeper",
              destination: {
                kind: "pose",
                pose: { frameId: "frame-grove", frameVersion: 1, coordinates: [33000n, 13000n] },
              },
              unitsPerSecond: 1000n,
            },
          }),
        },
        world.owner.credential,
      );
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      await page.getByText(/^ Identity: fixture\.keeper;.*position: 33000, 13000$/u).waitFor();
      // From where they are: the view stayed on the hall, and the same session carries on.
      await places.getByText(`Viewing: ${world.scope.spaceId}`, { exact: true }).waitFor();
      await send("are you still there?");
      await expect.poll(messageCount).toBe(counted + 4);
      await places.getByRole("button", { name: "View snack-house", exact: true }).click();
      await places
        .getByRole("status")
        .getByText("Followed fixture.keeper to snack-house.", { exact: true })
        .waitFor();
      expect(await picker.inputValue()).toBe(id);
      for (const line of ["walk with me", "are you still there?"])
        await history.getByText(line, { exact: true }).waitFor();
      await send("and here?");
      await history.getByText("and here?", { exact: true }).waitFor();
      await expect.poll(messageCount).toBe(counted + 6);
      await state("Completed").waitFor();
      expect(await continuity()).toEqual(identity);

      // 5. The open conversation panel has no accessibility violations.
      expect(await scanAxe("Private conversation")).toEqual([]);

      // Each voice mode's disclosure shows in the browser: Keeper cognitive, the cedar interpreted, the gate canonical.
      const disclosures = {};
      for (const entity of ["fixture.keeper", "fixture.cedar", "fixture.fence-gate"]) {
        await openTalk(entity);
        await page.getByRole("button", { name: "New conversation", exact: true }).click();
        await panel.getByText("Manage conversation", { exact: true }).click();
        disclosures[entity] = await panel.locator("details .rw-disclosure").textContent();
      }
      expect(disclosures).toEqual({
        "fixture.keeper": "Actor's subjective communication",
        "fixture.cedar": "Narrated interpretation of modeled state; the object is not sentient",
        "fixture.fence-gate": "Authorized explanation from world evidence",
      });
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exitCode).toBe(0);
}, 240_000);
