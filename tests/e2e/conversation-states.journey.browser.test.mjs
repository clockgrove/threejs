import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, it } from "vitest";
// TEMPORARY until clockgrove/clockgrove#666: the pinned engine's native world harness boots the
// world; this repository serves its own shell and static assets.
import { advanceCommand, truthOf } from "../../.clockgrove/apps/runtime/test/world-fixture.ts";
// TEMPORARY until clockgrove/clockgrove#666: the pinned engine's native world harness boots the
// world; this repository serves its own shell and static assets.
import {
  isNativeWorldOwnerChild,
  runNativeWorldOwnerProcess,
  withNativeWorldOwner,
} from "../../.clockgrove/apps/runtime/test/world-owner/native-harness.ts";
import { createServer } from "../../apps/web/node_modules/vite/dist/node/index.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
// The harness runs this file again in a child from the engine checkout, so its paths are absolute.
const FILE = fileURLToPath(import.meta.url);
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
process.env.CLOCKGROVE_WORLD_SHELL = path.join(
  root,
  ".clockgrove/worlds/fixture/reference/shell.json",
);

it("shows each turn state, cancels, retries a stale offer and continues across spaces", async () => {
  if (!isNativeWorldOwnerChild()) {
    await runNativeWorldOwnerProcess(FILE, "fixture/reference", {
      vitestConfig: path.join(root, "tests/ci/vitest.browser.config.ts"),
      timeoutMs: 300000,
      inheritOutput: true,
      prepare: async (fixture) => {
        await truthOf(fixture)(
          `UPDATE clockgrove.world_memberships
              SET grants = ARRAY(SELECT DISTINCT unnest(grants || ARRAY['runtime:world-observe', 'runtime:world-command'])),
                  persona_id = 'persona-caretaker',
                  privacy_ceiling = '{"version":1,"allowedCategories":["public_scene","conversation"]}'`,
        );
      },
    });
    return;
  }
  await withNativeWorldOwner(async (native) => {
    const keeper = async (fields) => {
      const { status } = await native.request(
        "/actor-agent",
        { scope: native.scope, actorId: "fixture.keeper", ...fields },
        "local-reader-session",
      );
      expect(status).toBe(200);
    };
    const nativeOrigin = await native.origin();
    let browserOrigin = "";
    const server = await createServer({
      root: path.join(root, "apps/web"),
      configFile: path.join(root, "apps/web/vite.config.ts"),
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: {
          "/v1/projection": { target: nativeOrigin, ws: true },
          "/v1/runtime": {
            target: nativeOrigin,
            changeOrigin: true,
            configure(proxy) {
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
      browser = await chromium.launch({ headless: true, args: ARGS });
      const page = await browser.newPage();
      const route = `/worlds/${Object.values(native.scope).map(encodeURIComponent).join("/")}`;
      const openTalk = async (entity = "fixture.keeper") => {
        await page.goto(`${browserOrigin}${route}`);
        await page.getByLabel("Local session credential").fill("local-reader-session");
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
            content: await (await import("node:fs/promises")).readFile(
              require.resolve("axe-core/axe.min.js"),
              "utf8",
            ),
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
      const sessionId = () =>
        native.sql(
          "SELECT session_id FROM clockgrove.conversation_sessions ORDER BY created_at DESC LIMIT 1",
        );
      const phase = (id) =>
        native.sql(
          `SELECT phase FROM clockgrove.conversation_turn_fibers WHERE session_id='${id}' ORDER BY updated_at DESC LIMIT 1`,
        );
      const keeperRows = async (table, id) =>
        native.sql(
          `SELECT count(*) FROM clockgrove.${table} WHERE command_id LIKE 'keeper:%:${id}:%'`,
        );

      // 1. A sent turn shows Queued until the owner accepts it; a held model turn then shows
      // Thinking while the scene stays usable, and release completes it.
      await keeper({ op: "fault", phase: "hold:model_running:streaming" });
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
      forwardTalk();
      await state("Thinking…").waitFor();
      await page.unroute("**/v1/runtime/talk");
      const actor = page.getByRole("button", { name: "fixture.keeper", exact: true });
      expect(await actor.isEnabled()).toBe(true);
      await actor.focus();
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain(
        "fixture.keeper",
      );
      await keeper({ op: "release" });
      await keeper({ op: "fault", phase: null });
      await state("Completed").waitFor();
      await history.getByText(/Scripted fixture reply/u).waitFor();
      const id = await sessionId();

      // 2. Cancelling a turn held before it validates its proposal commits nothing.
      await keeper({ op: "fault", phase: "hold:proposal_validating" });
      await send(OFFER);
      await expect.poll(() => phase(id)).toBe("proposal_validating");
      await page.getByRole("button", { name: "Cancel turn", exact: true }).click();
      await state("Cancelled").waitFor();
      await keeper({ op: "release" });
      await keeper({ op: "fault", phase: null });
      await expect
        .poll(() =>
          native.sql(
            `SELECT string_agg(status||'/'||outcome_code, ',' ORDER BY started_at) FROM clockgrove.agent_runs WHERE session_id='${id}' AND status<>'completed'`,
          ),
        )
        .toBe("cancelled/cancel_requested");
      expect(await keeperRows("command_receipts", id)).toBe("0");
      expect(await keeperRows("events", id)).toBe("0");

      // 3. A world change during a held offer refuses it as stale; Retry reaches the closed world.
      await keeper({ op: "fault", phase: "hold:proposal_validating" });
      await send(OFFER);
      await expect.poll(() => phase(id)).toBe("proposal_validating");
      const time = BigInt(
        await native.sql("SELECT simulation_time::text FROM clockgrove.partition_states"),
      );
      const advanced = await native.submit(
        advanceCommand(native.world, "journey-advance", time + 1000n, null),
      );
      expect(advanced.status).toBe(200);
      await keeper({ op: "release" });
      await keeper({ op: "fault", phase: null });
      await panel
        .getByText("The world changed while this turn ran, so nothing was changed.", {
          exact: true,
        })
        .waitFor();
      expect(await keeperRows("command_receipts", id)).toBe("0");
      await panel
        .getByRole("button", { name: "Retry against the current world", exact: true })
        .click();
      await history
        .getByText("refused: World command refused: precondition_failed", { exact: false })
        .waitFor();
      await state("Completed").waitFor();
      expect(await keeperRows("command_receipts", id)).toBe("1");

      // A turn whose conversation is archived before it commits ends failed, and shows Failed.
      await keeper({ op: "fault", phase: "hold:proposal_validating" });
      await send("archived before commit");
      await expect.poll(() => phase(id)).toBe("proposal_validating");
      await panel.getByText("Manage conversation", { exact: true }).click();
      await panel.getByRole("button", { name: "Archive", exact: true }).click();
      await expect
        .poll(() =>
          native.sql(`SELECT state FROM clockgrove.conversation_sessions WHERE session_id='${id}'`),
        )
        .toBe("archived");
      // The read the settled turn sends is answered while the conversation is archived, but reaches
      // the panel only after Unarchive: answering late must not undo the unarchive.
      let held = 0;
      let releaseReads;
      const readsHeld = new Promise((resolve) => {
        releaseReads = resolve;
      });
      const lateReads = [];
      await page.route("**/v1/runtime/conversations/read", async (request) => {
        if (releaseReads === undefined) return request.continue();
        held += 1;
        lateReads.push(request.request().response());
        const response = await request.fetch();
        await readsHeld;
        await request.fulfill({ response });
      });
      await keeper({ op: "release" });
      await keeper({ op: "fault", phase: null });
      await state("Failed").waitFor();
      expect(await phase(id)).toBe("failed");
      await expect.poll(() => held).toBeGreaterThan(0);
      const release = releaseReads;
      releaseReads = undefined;
      await panel.getByRole("button", { name: "Unarchive", exact: true }).click();
      const messageBox = page.getByLabel("Message Keeper…", { exact: true });
      await messageBox.waitFor();
      release();
      await Promise.all(lateReads);
      await page.unroute("**/v1/runtime/conversations/read");
      // Lets the panel apply the late reads before checking they changed nothing.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
      expect(await messageBox.isVisible()).toBe(true);

      // Two changes in quick succession: the server applies a rename, then an archive, but the
      // rename's answer reaches the panel last. Once both settle, the panel shows the server's
      // state: the new title, archived, without the message box.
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
      expect(
        await native.sql(
          `SELECT state||'|'||(title_artifact_id IS NOT NULL) FROM clockgrove.conversation_sessions WHERE session_id='${id}'`,
        ),
      ).toBe("archived|true");
      const picker = panel.getByRole("combobox", { name: /^Conversation/u });
      await panel.getByRole("button", { name: "Unarchive", exact: true }).waitFor();
      await expect
        .poll(() => picker.locator("option:checked").textContent())
        .toBe("Quick succession (archived)");
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
      expect(await messageBox.isVisible()).toBe(false);
      expect(await panel.getByRole("button", { name: "Unarchive", exact: true }).isVisible()).toBe(
        true,
      );
      await panel.getByRole("button", { name: "Unarchive", exact: true }).click();
      await messageBox.waitFor();

      // 4. Cross-space continuation: Keeper walks to snack-house while a reply streams. The person
      // continues the same session from where they are, then follows him and continues again.
      const continuity = () =>
        native.sql(
          `SELECT (SELECT count(*) FROM clockgrove.conversation_sessions)||'|'||s.actor_id||'|'||
             (SELECT string_agg(p.principal_id||'/'||p.persona_id, ',') FROM clockgrove.conversation_participants p WHERE p.session_id=s.session_id)
           FROM clockgrove.conversation_sessions s WHERE s.session_id='${id}'`,
        );
      const messageCount = async () =>
        Number(
          await native.sql(
            `SELECT message_count FROM clockgrove.conversation_sessions WHERE session_id='${id}'`,
          ),
        );
      const identity = await continuity();
      const counted = await messageCount();
      const places = page.getByRole("navigation", { name: "Places" });
      await keeper({ op: "fault", phase: "hold:model_running:streaming" });
      await send("walk with me");
      await state("Thinking…").waitFor();
      const before = await native.sql("SELECT revision FROM clockgrove.partition_states");
      const moved = await native.submit({
        ...advanceCommand(native.world, "journey-move", 0n, BigInt(before)),
        type: "movement.start",
        payload: {
          schemaVersion: 1,
          objectId: "fixture.keeper",
          destination: {
            kind: "pose",
            pose: { frameId: "frame-grove", frameVersion: 1, coordinates: [33000n, 13000n] },
          },
          unitsPerSecond: 1000n,
        },
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      await page.getByText(/^ Identity: fixture\.keeper;.*position: 33000, 13000$/u).waitFor();
      await keeper({ op: "release" });
      await keeper({ op: "fault", phase: null });
      await expect.poll(messageCount).toBe(counted + 2);
      await state("Completed").waitFor();
      // From where they are: the view stayed on the hall, and the same session carries on.
      await places.getByText(`Viewing: ${native.scope.spaceId}`, { exact: true }).waitFor();
      await send("are you still there?");
      await expect.poll(messageCount).toBe(counted + 4);
      await places.getByRole("button", { name: "View snack-house", exact: true }).click();
      await places
        .getByRole("status")
        .getByText("Followed fixture.keeper to snack-house.", { exact: true })
        .waitFor();
      expect(await panel.getByRole("combobox", { name: /^Conversation/u }).inputValue()).toBe(id);
      for (const line of ["walk with me", "are you still there?"])
        await history.getByText(line, { exact: true }).waitFor();
      await send("and here?");
      await history.getByText("and here?", { exact: true }).waitFor();
      await expect.poll(messageCount).toBe(counted + 6);
      await state("Completed").waitFor();
      expect(await continuity()).toBe(identity);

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
      await server.close();
    }
  });
}, 330000);
