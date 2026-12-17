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
const STALE_OFFER = "fixture:stale-offer fixture.water-bowl water";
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

it("shows deferred and stale turns, each turn state, an unbacked offer and cross-space talk", async () => {
  const scenario = { seed: "conversation-states", scenario: "conversations" };
  const exitCode = await withLocalWorld(scenario, async (world) => {
    const previousShell = process.env.CLOCKGROVE_WORLD_SHELL;
    process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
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
    const owner = (route, fields) =>
      runtimeRequest(
        world,
        route,
        { version: 1, ...world.scope, ...fields },
        world.owner.credential,
      );
    let browser;
    try {
      browser = await chromium.launch({ headless: true, args: ARGS });
      const select = async (page, credential, entity) => {
        await page.goto(`${shell.url}${worldRoute(world.scope)}`);
        await page.getByLabel("Local session credential").fill(credential);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.getByRole("button", { name: entity, exact: true }).press("Enter");
      };
      const openTalk = async (page, credential, entity = "fixture.keeper") => {
        await select(page, credential, entity);
        await page.getByRole("button", { name: "Talk", exact: true }).click();
      };

      // 1. The owner's conversation from the scenario opens with its deferred activation turn, as
      // the world's activation inspection reports it.
      const ownerPage = await browser.newPage();
      await openTalk(ownerPage, world.owner.credential);
      const ownerPanel = ownerPage.getByRole("region", { name: "Private conversation" });
      const ownerHistory = ownerPage.getByRole("list", { name: "Conversation history" });
      const owned = await owner("/v1/runtime/conversations/list", { actorId: "fixture.keeper" });
      expect(owned.status, JSON.stringify(owned.body)).toBe(200);
      expect(owned.body.sessions).toHaveLength(1);
      const ownedId = owned.body.sessions[0].sessionId;
      const inspected = await runtimeRequest(
        world,
        "/v1/runtime/activations/inspect",
        { version: 1, scope: world.scope, actorId: "fixture.keeper" },
        world.owner.credential,
      );
      expect(inspected.status, JSON.stringify(inspected.body)).toBe(200);
      const deferred = inspected.body.activations.filter(
        (activation) => activation.status === "deferred" && activation.sessionId === ownedId,
      );
      expect(deferred.map((activation) => activation.causalRoot)).toEqual(["conversations-wake-1"]);
      const deferredList = ownerPanel.getByRole("list", { name: "Deferred activations" });
      await deferredList.waitFor();
      await expect
        .poll(() => deferredList.getByRole("listitem").allTextContents())
        .toEqual(deferred.map((activation) => `Deferred activation: ${activation.outcome}`));

      // 2. The stale offer the world refused because it changed meanwhile, with its retry.
      await ownerHistory.getByText(STALE_OFFER, { exact: true }).waitFor();
      await ownerHistory
        .getByText("refused: World command refused: revision_conflict", { exact: false })
        .waitFor();
      await ownerHistory
        .getByText("The world changed while this turn ran, so nothing was changed.", {
          exact: true,
        })
        .waitFor();
      const retry = ownerHistory.getByRole("button", {
        name: "Retry against the current world",
        exact: true,
      });
      expect(await retry.isVisible()).toBe(true);

      // 3. Retrying sends the original offer again, and the world decides it against the current
      // world; the panel shows the outcome the world recorded.
      let retried;
      // The local world's scripted model marks a stale offer by its text and always proposes it
      // against the previous revision, where a real model re-perceives the world on a retry. The
      // panel's request must carry the original text; it reaches the world in the script's form for
      // the same offer against the current world.
      await ownerPage.route("**/v1/runtime/talk", async (route) => {
        const body = route.request().postDataJSON();
        retried = body.text;
        await route.continue({ postData: JSON.stringify({ ...body, text: OFFER }) });
      });
      await retry.click();
      await ownerPanel.getByText("Completed", { exact: true }).waitFor();
      await ownerPage.unroute("**/v1/runtime/talk");
      expect(retried).toBe(STALE_OFFER);
      const ownedRead = await owner("/v1/runtime/conversations/read", { sessionId: ownedId });
      expect(ownedRead.status, JSON.stringify(ownedRead.body)).toBe(200);
      const reply = ownedRead.body.messages.at(-1);
      expect(reply.role).toBe("actor");
      expect(reply.command.commandId).not.toBeNull();
      expect(reply.command.code).not.toBe("revision_conflict");
      const outcome =
        reply.command.status === "committed"
          ? "Keeper's proposal committed"
          : `refused: ${reply.command.summary}`;
      const outcomeLine = ownerHistory.locator(".rw-outcome", { hasText: outcome });
      await outcomeLine.getByText(outcome, { exact: false }).waitFor();
      await outcomeLine.getByRole("button", { name: "Why?", exact: true }).waitFor();
      await ownerPage.close();

      const page = await browser.newPage();
      await openTalk(page, world.player.credential);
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

      // 4. A sent turn shows Queued until the world accepts it, while the scene stays usable; the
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

      // 5. Keeper's offer without a physical donor is refused by the world, and the turn completes.
      await send(OFFER);
      await history
        .getByText("refused: World command refused: precondition_failed", { exact: false })
        .waitFor();
      await state("Completed").waitFor();

      // 6. Two changes in quick succession: the server applies a rename, then an archive, but the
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

      // 7. Cross-space continuation: Keeper walks to snack-house after a turn. The person continues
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

      // 8. The open conversation panel has no accessibility violations.
      expect(await scanAxe("Private conversation")).toEqual([]);

      // 9. Each voice mode's disclosure shows in the browser: Keeper cognitive and the cedar
      // interpreted in their conversations. The gate is canonical: the engine offers it Why, never
      // Talk, so its card discloses the canonical voice.
      const disclosures = {};
      for (const entity of ["fixture.keeper", "fixture.cedar"]) {
        await openTalk(page, world.player.credential, entity);
        await page.getByRole("button", { name: "New conversation", exact: true }).click();
        await panel.getByText("Manage conversation", { exact: true }).click();
        disclosures[entity] = await panel.locator("details .rw-disclosure").textContent();
      }
      expect(disclosures).toEqual({
        "fixture.keeper": "Actor's subjective communication",
        "fixture.cedar": "Narrated interpretation of modeled state; the object is not sentient",
      });
      await select(page, world.player.credential, "fixture.fence-gate");
      const gateCard = page.getByRole("region", { name: "Interactions", exact: true });
      await gateCard
        .locator(":scope > .rw-disclosure")
        .getByText("Authorized explanation from world evidence", { exact: true })
        .waitFor();
      await gateCard.getByRole("button", { name: "Why", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Talk", exact: true }).count()).toBe(0);
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exitCode).toBe(0);
}, 240_000);
