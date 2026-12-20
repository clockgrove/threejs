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

const ARGS = [
  "--enable-unsafe-webgpu",
  "--enable-unsafe-swiftshader",
  "--use-webgpu-adapter=swiftshader",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
  "--use-vulkan=swiftshader",
];

// Records, before the shell loads, every perception the scene socket receives and every utterance
// the page asks the speech synthesizer to speak, without speaking it.
function instrument() {
  globalThis.receivedPerceptions = [];
  globalThis.spoken = [];
  const NativeSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") return;
        try {
          const message = JSON.parse(data);
          if (message?.lane === undefined && message?.type === "perception")
            globalThis.receivedPerceptions.push(message);
        } catch {}
      });
    }
  };
  const record = (utterance) => globalThis.spoken.push(utterance.text);
  if (globalThis.speechSynthesis) {
    Object.defineProperty(globalThis.speechSynthesis, "speak", {
      configurable: true,
      value: record,
    });
  } else {
    globalThis.speechSynthesis = {
      speak: record,
      cancel() {},
      pause() {},
      resume() {},
      getVoices: () => [],
      speaking: false,
      pending: false,
      paused: false,
    };
  }
  if (!globalThis.SpeechSynthesisUtterance)
    globalThis.SpeechSynthesisUtterance = class {
      constructor(text = "") {
        this.text = text;
      }
    };
}

// Acceptance 5 (and 1): an inhabitant the owner sets walking reaches the player as a perception
// through the client SDK; the shell shows it as a caption, announces it in the "Perceptions" live region
// and, with speech turned on in the Accessibility settings, asks the synthesizer to speak it.
it("captions, announces and speaks a perception from a local world", async () => {
  const exitCode = await withLocalWorld({ seed: "perception-captions" }, async (world) => {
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
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") pageErrors.push(message.text());
      });
      await page.addInitScript(instrument);
      await page.goto(`${shell.url}${worldRoute(world.scope)}`);
      await page.getByLabel("Local session credential").fill(world.player.credential);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByText(/^Arrival: scene ready at revision \d+\.$/u).waitFor();

      // Captions are on and speech off by default; speech is turned on through the settings.
      await page.locator("summary", { hasText: "Accessibility" }).click();
      const captions = page.getByLabel("Captions", { exact: true });
      const speech = page.getByLabel("Speak perceptions", { exact: true });
      await expect.poll(() => captions.isChecked()).toBe(true);
      await expect.poll(() => speech.isChecked()).toBe(false);
      await speech.check();
      await expect.poll(() => speech.isChecked()).toBe(true);

      // Only what the scripted walk makes perceived counts.
      await page.evaluate(() => {
        globalThis.receivedPerceptions = [];
      });
      const scene = await runtimeRequest(
        world,
        "/v1/runtime/scene",
        { version: 1, ...world.scope },
        world.owner.credential,
      );
      expect(scene.status, JSON.stringify(scene.body)).toBe(200);
      const entities = scene.body.entities;
      const walker = entities.find(({ objectId }) => objectId === "fixture.keeper") ?? entities[0];
      expect(walker, JSON.stringify(entities)).toBeDefined();
      const { frameId, frameVersion, coordinates } = walker.pose;
      const [x, y, ...rest] = coordinates.map((value) => BigInt(value));
      const { tenantId, worldId, timelineId } = world.scope;
      const walk = await runtimeRequest(
        world,
        "/v1/runtime/commands",
        {
          schemaVersion: 1,
          ...world.scope,
          routingEpoch: "1",
          authorityEpoch: "1",
          command: canonicalNode({
            schemaVersion: 1,
            commandId: "journey-walk",
            type: "movement.start",
            target: { version: 1, tenantId, worldId, timelineId, kind: "world", id: worldId },
            expected: { partitionRevision: BigInt(scene.body.revision) },
            issuedAt: new Date().toISOString(),
            context: { version: 1, correlationId: "correlation-journey-walk", requestId: "walk" },
            attribution: {
              effectiveActorId: "perception-captions-journey",
              causalRootActionId: "action-journey-walk",
            },
            payload: {
              schemaVersion: 1,
              objectId: walker.objectId,
              destination: {
                kind: "pose",
                pose: { frameId, frameVersion, coordinates: [x + 100n, y, ...rest] },
              },
              unitsPerSecond: 1000n,
            },
          }),
        },
        world.owner.credential,
      );
      expect(walk.status, JSON.stringify(walk.body)).toBe(200);

      // Each of what the walk makes perceived: captions keep only the newest lines and the live
      // region reads the newest few, so a burst may push the first record out before it is looked at;
      // the journey asks for any received record, as the page shows it at that moment.
      const shown = () =>
        page.evaluate(() => {
          const said = (text) => text.trim().replace(/[.\s]+$/u, "");
          return {
            received: globalThis.receivedPerceptions.map(({ description }) => said(description)),
            captions: [...document.querySelectorAll(".rw-captions .rw-caption")].map(
              (caption) => caption.textContent ?? "",
            ),
            live:
              [...document.querySelectorAll('[role="status"]')].find(
                (region) => region.getAttribute("aria-label") === "Perceptions",
              )?.textContent ?? "",
            spoken: [...globalThis.spoken],
          };
        });
      const seen = (check) => async () => {
        const now = await shown();
        return now.received.some((description) => description !== "" && check(now, description));
      };
      const why = async () => JSON.stringify({ ...(await shown()), errors: pageErrors });

      await expect
        .poll(() => page.evaluate(() => globalThis.receivedPerceptions.length))
        .toBeGreaterThan(0);
      await expect
        .poll(seen(({ captions }, wanted) => captions.some((text) => text.startsWith(wanted))))
        .toBe(true)
        .catch(async (error) => {
          throw new Error(`no received perception shown as a caption: ${await why()}`, {
            cause: error,
          });
        });
      await expect
        .poll(seen(({ live }, wanted) => live.includes(wanted)))
        .toBe(true)
        .catch(async (error) => {
          throw new Error(`no received perception in the live region: ${await why()}`, {
            cause: error,
          });
        });
      await expect
        .poll(seen(({ spoken }, wanted) => spoken.some((text) => text.includes(wanted))))
        .toBe(true)
        .catch(async (error) => {
          throw new Error(`no received perception spoken: ${await why()}`, { cause: error });
        });
      expect(await page.getByRole("status", { name: "Perceptions" }).count()).toBe(1);

      // The settings are kept for the next visit.
      expect(
        await page.evaluate(() =>
          JSON.parse(localStorage.getItem("clockgrove.perception.settings") ?? "null"),
        ),
      ).toEqual({ captions: true, speech: true });
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exitCode).toBe(0);
}, 60_000);
