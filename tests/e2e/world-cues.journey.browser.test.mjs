import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { poseMetres } from "../../apps/web/src/world-scene-adapter.ts";
import {
  canonicalNode,
  root,
  runtimeRequest,
  serveShell,
  withLocalWorld,
  worldRoute,
} from "../support/local-world.mjs";

// The particles are drawn on the canvas: one run under SwiftShader. Both renderer backends are
// proven by the renderer-content journey.
const ARGS = [
  "--enable-unsafe-webgpu",
  "--enable-unsafe-swiftshader",
  "--use-webgpu-adapter=swiftshader",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
  "--use-vulkan=swiftshader",
];

// Records, before the shell loads, every transient cue the scene socket receives and every buffer
// source the page starts, with the panner it plays through as positioned at its start.
function instrument() {
  globalThis.receivedCues = [];
  globalThis.startedSources = [];
  const NativeSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") return;
        try {
          const message = JSON.parse(data);
          if (message?.lane === "transient" && message.type === "cue")
            globalThis.receivedCues.push(message.payload);
        } catch {}
      });
    }
  };
  const pannerOf = new WeakMap();
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (destination, ...rest) {
    if (destination instanceof PannerNode) pannerOf.set(this, destination);
    return connect.call(this, destination, ...rest);
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const panner = pannerOf.get(this);
    globalThis.startedSources.push({
      loop: this.loop,
      panner: panner && {
        x: panner.positionX.value,
        y: panner.positionY.value,
        z: panner.positionZ.value,
      },
    });
    return start.apply(this, args);
  };
}

// Vary only the presentation the client receives. The fixture normally also plays eat on arrival.
function cuePresentation(mode) {
  const records = JSON.parse(
    readFileSync(path.join(root, "worlds/fixture/reference/presentations.json"), "utf8"),
  );
  const { presentation } = records.presentations[0];
  if (mode === "with footsteps") {
    presentation.audio.events = presentation.audio.events.filter(({ event }) => event !== "eat");
  } else {
    delete presentation.audio;
    presentation.cues = presentation.cues.filter(
      ({ cue, sound }) => !sound || (mode === "cue alone" && cue === "sound"),
    );
  }
  return {
    name: "cue-presentation",
    config: () => ({ define: { __WORLD_PRESENTATION__: JSON.stringify(records) } }),
  };
}

it.each([
  ["shows Mute sound for a cue alone", "cue alone", 1],
  ["omits Mute sound for a silent presentation", "silent", 0],
])("%s", async (_, mode, count) => {
  const exitCode = await withLocalWorld({ seed: "cue-control" }, async (world) => {
    const shell = await serveShell(world, { plugins: [cuePresentation(mode)] });
    let browser;
    try {
      browser = await chromium.launch({ headless: true, args: ARGS });
      const page = await browser.newPage();
      const manifests = [];
      page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.endsWith("/audio.json")) manifests.push(pathname);
      });
      await page.goto(`${shell.url}${worldRoute(world.scope)}`);
      await page.getByLabel("Local session credential").fill(world.player.credential);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByText(/^Arrival: scene ready at revision \d+\.$/u).waitFor();
      const button = page.getByRole("button", { name: "Mute sound", exact: true });
      if (count) await button.waitFor();
      expect(await button.count()).toBe(count);
      expect([...new Set(manifests)]).toEqual(count ? ["/manifests/fixture-eat/audio.json"] : []);
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exitCode).toBe(0);
});

// Acceptance 3: a weather change the owner commits with a declared sound effect reaches the player's
// scene as a particle cue and a sound cue at the same pose; the renderer draws the pack's rain
// particles there and the audio plays the pack's bound clip through a panner placed there.
it("draws a particle cue and plays a positioned sound cue from a local world", async () => {
  const exitCode = await withLocalWorld({ seed: "world-cues" }, async (world) => {
    const previousShell = process.env.CLOCKGROVE_WORLD_SHELL;
    process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
    let shell;
    try {
      shell = await serveShell(world, {
        plugins: [
          cuePresentation("with footsteps"),
          {
            name: "expose-scene-adapter",
            transform(code, id) {
              if (id.split("?")[0] !== path.join(root, "apps/web/src/renderer.ts")) return;
              return {
                code: `${code}
const presentCues = ThreeWorldSceneAdapter.prototype.loadSnapshot;
ThreeWorldSceneAdapter.prototype.loadSnapshot = function (...args) {
  globalThis.cueAdapter = this;
  return presentCues.apply(this, args);
};`,
                map: null,
              };
            },
          },
        ],
      });
    } finally {
      if (previousShell === undefined) delete process.env.CLOCKGROVE_WORLD_SHELL;
      else process.env.CLOCKGROVE_WORLD_SHELL = previousShell;
    }
    let browser;
    try {
      browser = await chromium.launch({ headless: true, args: ARGS });
      const page = await browser.newPage();
      await page.addInitScript(instrument);
      await page.goto(`${shell.url}${worldRoute(world.scope)}`);
      await page.getByLabel("Local session credential").fill(world.player.credential);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByText(/^Arrival: scene ready at revision \d+\.$/u).waitFor();
      await page.waitForFunction(
        () =>
          globalThis.cueAdapter?.metrics.firstRenderMs !== undefined &&
          globalThis.cueAdapter.metrics.frameMs.length > 0,
      );
      // The first gesture starts the audio; a cue's clip still decoding would be skipped, and the
      // soundtrack starts once the budgeted clips are decoded.
      await page
        .getByRole("region", { name: "Living scene", exact: true })
        .getByRole("heading", { level: 2 })
        .click();
      await page.waitForFunction(() => globalThis.startedSources.some(({ loop }) => loop));
      const startedBefore = await page.evaluate(() => globalThis.startedSources.length);

      const scene = await runtimeRequest(
        world,
        "/v1/runtime/scene",
        { version: 1, ...world.scope },
        world.owner.credential,
      );
      expect(scene.status, JSON.stringify(scene.body)).toBe(200);
      const { tenantId, worldId, timelineId } = world.scope;
      const rain = await runtimeRequest(
        world,
        "/v1/runtime/commands",
        {
          schemaVersion: 1,
          ...world.scope,
          routingEpoch: "1",
          authorityEpoch: "1",
          effect: "sound",
          command: canonicalNode({
            schemaVersion: 1,
            commandId: "journey-rain",
            type: "world.weather.set",
            target: { version: 1, tenantId, worldId, timelineId, kind: "world", id: worldId },
            expected: { partitionRevision: BigInt(scene.body.revision) },
            issuedAt: new Date().toISOString(),
            context: { version: 1, correlationId: "correlation-journey-rain", requestId: "rain" },
            attribution: {
              effectiveActorId: "world-cues-journey",
              causalRootActionId: "action-journey-rain",
            },
            payload: { schemaVersion: 2, rainIntensity: 7000 },
          }),
        },
        world.owner.credential,
      );
      expect(rain.status, JSON.stringify(rain.body)).toBe(200);

      const weatherCues = () =>
        page.evaluate(() =>
          globalThis.receivedCues.filter(({ reference }) => reference === "weather.changed"),
        );
      await expect
        .poll(async () => (await weatherCues()).map(({ kind }) => kind).sort())
        .toEqual(["particle", "sound"]);
      const cues = await weatherCues();
      const particle = cues.find(({ kind }) => kind === "particle");
      const sound = cues.find(({ kind }) => kind === "sound");
      const frames = new Map(scene.body.frames.map((frame) => [frame.frameId, frame]));
      const metres = (pose) => {
        const at = poseMetres(frames, pose);
        expect(at, JSON.stringify(pose)).toBeDefined();
        return { x: at.x, y: at.y, elevation: at.elevation };
      };

      // The rain particles are drawn at the particle cue's pose; the sound cue binds no effect.
      const keys = cues.map(({ dedupeKey }) => dedupeKey);
      await expect
        .poll(() =>
          page.evaluate(
            (wanted) =>
              globalThis.cueAdapter.diagnostics.cues.filter(({ dedupeKey }) =>
                wanted.includes(dedupeKey),
              ),
            keys,
          ),
        )
        .toEqual([
          {
            dedupeKey: particle.dedupeKey,
            kind: "particle",
            assetId: "rain",
            at: metres(particle.pose),
          },
        ]);

      // The bound clip plays once, as a one-shot through a panner at the sound cue's pose. An
      // AudioParam holds a single-precision float, so the expected position is rounded as it is.
      const at = metres(sound.pose);
      const position = {
        x: Math.fround(at.x),
        y: Math.fround(at.elevation),
        z: Math.fround(-at.y),
      };
      await expect
        .poll(() =>
          page.evaluate(
            ([from, wanted]) =>
              globalThis.startedSources
                .slice(from)
                .filter(
                  ({ loop, panner }) =>
                    !loop &&
                    panner?.x === wanted.x &&
                    panner.y === wanted.y &&
                    panner.z === wanted.z,
                ),
            [startedBefore, position],
          ),
        )
        .toEqual([{ loop: false, panner: position }]);
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exitCode).toBe(0);
}, 60_000);
