import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decodeLivingScene } from "@clockgrove/client";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  canonicalNode,
  examplePack,
  root,
  runtimeRequest,
  serveShell,
  withLocalWorld,
} from "../support/local-world.mjs";

const DAY = 24_000n;
const big = (value) => ({ $bigint: String(value) });
/** A pack file's canonical JSON: compact, record keys sorted, bigints already `{"$bigint"}` records. */
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
};

/** The `clockgrove` package's bundled reference pack, copied to `dir` with a 24-second day and two 12-second weathers. */
async function shortDayPack(dir) {
  await cp(examplePack("reference"), dir, { recursive: true });
  const behaviorPath = path.join(dir, "resources/policies/behavior.json");
  const manifestPath = path.join(dir, "manifest.json");
  const behaviorText = await readFile(behaviorPath, "utf8");
  const manifestText = await readFile(manifestPath, "utf8");
  const behavior = JSON.parse(behaviorText);
  const manifest = JSON.parse(manifestText);
  // Re-serialising the untouched files reproduces their bytes, so the rewrite changes only the policy.
  expect(canonicalJson(behavior)).toBe(behaviorText);
  expect(canonicalJson(manifest)).toBe(manifestText);
  behavior.policy.environment = {
    ...behavior.policy.environment,
    dayLengthMs: big(DAY),
    phases: [
      { lightBand: "dark", name: "night", startMs: big(0) },
      { lightBand: "bright", name: "day", startMs: big(6000) },
      { lightBand: "dim", name: "dusk", startMs: big(18_000) },
    ],
    weatherSegments: [
      { durationMs: big(12_000), rainIntensity: 0, temperatureBand: "mild" },
      { durationMs: big(12_000), rainIntensity: 9000, temperatureBand: "cool" },
    ],
  };
  const rewritten = canonicalJson(behavior);
  await writeFile(behaviorPath, rewritten);
  const entry = manifest.policies.find((policy) => policy.path === "policies/behavior.json");
  entry.sha256 = createHash("sha256").update(rewritten).digest("hex");
  await writeFile(manifestPath, canonicalJson(manifest));
}

/** A `world.advance` to `targetTime` at partition revision `expected`, keyed by `key`. */
function advanceCommand(scope, key, targetTime, expected) {
  const { tenantId, worldId, timelineId } = scope;
  return {
    schemaVersion: 1,
    commandId: key,
    type: "world.advance",
    target: { version: 1, tenantId, worldId, timelineId, kind: "world", id: worldId },
    expected: { partitionRevision: expected },
    issuedAt: new Date().toISOString(),
    context: { version: 1, correlationId: `correlation-${key}`, requestId: key },
    attribution: { effectiveActorId: "integration-test", causalRootActionId: `action-${key}` },
    payload: { schemaVersion: 1, targetTime, maxInputs: 1024, maxEvents: 4096 },
  };
}

// Issue 97: the client draws the pack's own day, light bands and weather, on the pack's schedule.
it("draws a short-day world's phases, light and rain as its clock advances", async () => {
  const pack = await mkdtemp(path.join(os.tmpdir(), "clockgrove-day-cycle-"));
  try {
    await shortDayPack(pack);
    const exitCode = await withLocalWorld({ seed: "day-cycle", pack }, async (world) => {
      const { scope } = world;
      const credential = world.owner.credential;
      const scene = async () => {
        const { status, body } = await runtimeRequest(
          world,
          "/v1/runtime/scene",
          { version: 1, ...scope },
          credential,
        );
        expect(status, JSON.stringify(body)).toBe(200);
        return decodeLivingScene(body);
      };
      const commit = async (command) => {
        const { status, body } = await runtimeRequest(
          world,
          "/v1/runtime/commands",
          {
            schemaVersion: 1,
            ...scope,
            routingEpoch: "1",
            authorityEpoch: "1",
            command: canonicalNode(command),
          },
          credential,
        );
        expect(status, JSON.stringify(body)).toBe(200);
      };
      process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
      const shell = await serveShell(world, {
        plugins: [
          {
            name: "expose-hall-adapter",
            transform(code, id) {
              if (id.split("?")[0] === path.join(root, "apps/web/src/renderer.ts"))
                return {
                  code: `${code}\nconst load = ThreeWorldSceneAdapter.prototype.loadSnapshot;\nThreeWorldSceneAdapter.prototype.loadSnapshot = function (...args) { globalThis.hallAdapter = this; return load.apply(this, args); };`,
                  map: null,
                };
            },
          },
        ],
      });
      const browser = await chromium.launch({
        headless: true,
        args: [
          "--enable-unsafe-webgpu",
          "--enable-unsafe-swiftshader",
          "--use-webgpu-adapter=swiftshader",
          "--use-angle=swiftshader",
          "--enable-features=Vulkan",
          "--use-vulkan=swiftshader",
        ],
      });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        await page.goto(`${shell.url}/`);
        await page.getByLabel("Local session credential").fill(credential);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page
          .getByLabel("World", { exact: true })
          .selectOption({ label: `${scope.worldId} / ${scope.spaceId}` });
        await page.getByText(/^Arrival: scene ready at revision /u).waitFor();
        expect(await page.evaluate(() => globalThis.hallAdapter.tier)).toBe("low");

        const look = () =>
          page.evaluate(() => {
            const adapter = globalThis.hallAdapter;
            const { weather, lighting } = adapter.projection;
            return {
              weather,
              gradingKey: lighting.gradingKey,
              daylight: lighting.environment.daylight,
              temperatureTint: lighting.environment.temperatureTint,
              gradeColour: lighting.environment.gradeColour,
              sun: [...lighting.directional[0].direction],
              sceneGradingKey: adapter.scene.userData.gradingKey,
              grade: adapter.environmentGrade.value.getHexString(),
            };
          });
        const start = BigInt((await scene()).simulationTime);
        const day = start - (start % DAY);
        // The world starts in the first day's night and its dry segment.
        expect(start - day).toBeLessThan(6000n);
        const steps = [
          { at: start - day, phase: "night", lightBand: "dark", daylight: 0, rain: 0 },
          { at: 6000n, phase: "day", lightBand: "bright", daylight: 1, rain: 0 },
          { at: 18_000n, phase: "dusk", lightBand: "dim", daylight: 0.35, rain: 9000 },
          { at: DAY, phase: "night", lightBand: "dark", daylight: 0, rain: 0 },
        ];
        for (const [index, step] of steps.entries()) {
          const target = day + step.at;
          const now = BigInt((await scene()).simulationTime);
          if (target > now)
            await commit(
              advanceCommand(scope, `day-cycle-${index}`, target, BigInt((await scene()).revision)),
            );
          const timeOfDayMs = String(target % DAY);
          const temperatureBand = step.rain > 0 ? "cool" : "mild";
          await expect
            .poll(() =>
              page.evaluate(
                () => globalThis.hallAdapter.projection.weather.environment?.timeOfDayMs,
              ),
            )
            .toBe(timeOfDayMs);
          const environment = {
            phase: step.phase,
            lightBand: step.lightBand,
            temperatureBand,
            dayLengthMs: String(DAY),
            timeOfDayMs,
          };
          const read = await scene();
          expect(BigInt(read.simulationTime)).toBe(target);
          expect(read.weather).toEqual({ rainIntensity: step.rain, environment });
          const drawn = await look();
          expect(drawn.weather).toEqual(read.weather);
          expect(drawn.gradingKey).toBe(step.phase);
          expect(drawn.daylight).toBe(step.daylight);
          expect(drawn.temperatureTint).toBe(step.rain > 0 ? "#dde8ff" : "#ffffff");
          const angle = (Number(target % DAY) / Number(DAY)) * 2 * Math.PI - Math.PI / 2;
          expect(drawn.sun[0]).toBeCloseTo(Math.cos(angle));
          expect(drawn.sun[1]).toBeCloseTo(0);
          expect(drawn.sun[2]).toBeCloseTo(-Math.sin(angle));
          await expect
            .poll(() => page.evaluate(() => globalThis.hallAdapter.scene.userData.gradingKey))
            .toBe(step.phase);
          await expect
            .poll(() =>
              page.evaluate(() => globalThis.hallAdapter.environmentGrade.value.getHexString()),
            )
            .toBe(drawn.gradeColour.slice(1).toLowerCase());
          // Rain draws round(192 × intensity / 10000) drops at the high tier: 173 at 9000.
          await page.evaluate(() => globalThis.hallAdapter.setQuality("high"));
          await expect
            .poll(() =>
              page.evaluate(() => ({
                tier: globalThis.hallAdapter.tier,
                rainDrops: globalThis.hallAdapter.metrics.rainDrops,
              })),
            )
            .toEqual({ tier: "high", rainDrops: Math.round((192 * step.rain) / 10_000) });
        }
      } finally {
        await browser.close();
        await shell.close();
      }
    });
    expect(exitCode).toBe(0);
  } finally {
    await rm(pack, { recursive: true, force: true });
  }
}, 180_000);
