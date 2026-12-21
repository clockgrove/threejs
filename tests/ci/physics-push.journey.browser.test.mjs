// Issue 96: the client simulates the objects a scene declares physical, live and at frame rate; a
// participant pushes one, it tumbles into another, and when both come to rest the client submits
// their settled poses through the engine's command. The local world starts with
// `--grant-player-move-object`, so its player holds `runtime:world-move-object` and its owner does
// not. The owner's push is refused with `runtime-grant-missing`: the owner is shown the refusal and
// both objects return to the world's pose, which the player's client never left. The player's push
// is committed: the world records each settled pose, and the owner's client shows both objects there.
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decodeLivingScene } from "@clockgrove/client";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  examplePack,
  root,
  runtimeRequest,
  serveShell,
  withLocalWorld,
} from "../support/local-world.mjs";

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

const PHYSICS = { type: "clockgrove.physics", version: 1 };
const DECLARED = {
  "fixture.food-source-kind": {
    movable: true,
    mass: 20_000,
    material: "granite",
    shape: "sphere",
    breakable: false,
  },
  "fixture.water-source-kind": {
    movable: true,
    mass: 5000,
    material: "wood",
    shape: "box",
    breakable: true,
  },
  "fixture.cedar-kind": {
    movable: false,
    mass: 900_000,
    material: "wood",
    shape: "capsule",
    breakable: false,
  },
};

// The friction and restitution the scene carries for each declared material: "wood" is one of the
// engine's material classes; "granite" is free text, and a local world has no decision model to
// classify it, so it takes the engine's generic class.
const SURFACE = {
  granite: { friction: 0.5, restitution: 0.2 },
  wood: { friction: 0.5, restitution: 0.3 },
};

/** The physics the scene carries for an archetype: its declared state and its material's numbers. */
const scenePhysics = (id) => ({ ...DECLARED[id], ...SURFACE[DECLARED[id].material] });

/** The `clockgrove` package's bundled reference pack, copied to `dir` with the archetypes above declared physical. */
async function physicalPack(dir) {
  await cp(examplePack("reference"), dir, { recursive: true });
  const manifestPath = path.join(dir, "manifest.json");
  const manifestText = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  // Re-serialising the untouched files reproduces their bytes, so the rewrite changes only physics.
  expect(canonicalJson(manifest)).toBe(manifestText);
  for (const [id, state] of Object.entries(DECLARED)) {
    const entry = manifest.archetypes.find((archetype) => archetype.id === id);
    const file = path.join(dir, "resources", entry.path);
    const text = await readFile(file, "utf8");
    const archetype = JSON.parse(text);
    expect(canonicalJson(archetype)).toBe(text);
    archetype.components[PHYSICS.type] = { ...PHYSICS, state };
    const rewritten = canonicalJson(archetype);
    await writeFile(file, rewritten);
    entry.sha256 = createHash("sha256").update(rewritten).digest("hex");
  }
  // The world started with --seed recomputes the pack's expected seed projection itself.
  manifest.components = [...manifest.components, PHYSICS];
  await writeFile(manifestPath, canonicalJson(manifest));
}

const regExpText = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const at = (entity, x, y) =>
  entity.pose.coordinates[0] === String(x) && entity.pose.coordinates[1] === String(y);

it("pushes a movable object into another, refuses an ungranted settle, commits a granted one and agrees on the world's pose", async () => {
  const pack = await mkdtemp(path.join(os.tmpdir(), "clockgrove-physics-push-"));
  try {
    await physicalPack(pack);
    const exitCode = await withLocalWorld(
      { seed: "physics-push", pack, grantPlayerMoveObject: true },
      async (world) => {
        const { scope } = world;
        const scene = async () => {
          const { status, body } = await runtimeRequest(
            world,
            "/v1/runtime/scene",
            { version: 1, ...scope },
            world.owner.credential,
          );
          expect(status, JSON.stringify(body)).toBe(200);
          return decodeLivingScene(body);
        };
        const first = await scene();
        // The scene names an archetype with its version, as genesis records it: `<id>@<version>`.
        const find = (archetypeId, x, y) => {
          const found = first.entities.filter(
            (entity) => entity.archetypeId === `${archetypeId}@1` && at(entity, x, y),
          );
          expect(found, `${archetypeId} at ${x}, ${y}`).toHaveLength(1);
          return found[0];
        };
        const trashCan = find("fixture.food-source-kind", 15_000, 8000);
        const waterBowl = find("fixture.water-source-kind", 22_000, 8000);
        const cedar = find("fixture.cedar-kind", 22_000, 20_000);
        const keeper = find("fixture.resident-kind", 15_000, 8000);
        expect(trashCan.physics).toEqual(scenePhysics("fixture.food-source-kind"));
        expect(waterBowl.physics).toEqual(scenePhysics("fixture.water-source-kind"));
        expect(cedar.physics).toEqual(scenePhysics("fixture.cedar-kind"));
        expect(keeper.physics).toBeUndefined();
        const can = trashCan.presentation.label;
        const bowl = waterBowl.presentation.label;

        process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
        const shell = await serveShell(world, {
          plugins: [
            {
              name: "expose-live-physics",
              transform(code, id) {
                if (id.split("?")[0] === path.join(root, "apps/web/src/live-physics.ts"))
                  return {
                    code: `${code}\nconst observe = LivePhysics.prototype.observe;\nLivePhysics.prototype.observe = function (...args) { globalThis.livePhysics = this; return observe.apply(this, args); };`,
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
          const open = async (credential) => {
            const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
            const page = await context.newPage();
            await page.goto(`${shell.url}/`);
            await page.getByLabel("Local session credential").fill(credential);
            await page.getByRole("button", { name: "Sign in", exact: true }).click();
            await page
              .getByLabel("World", { exact: true })
              .selectOption({ label: `${scope.worldId} / ${scope.spaceId}` });
            await page.getByText(/^Arrival: scene ready at revision /u).waitFor();
            return page;
          };
          // The owner holds no settle grant; the player does (--grant-player-move-object).
          const owner = await open(world.owner.credential);
          const player = await open(world.player.credential);
          const poses = (page) =>
            page.evaluate(() => Object.fromEntries(globalThis.livePhysics?.poses() ?? new Map()));
          // Each physical object's place in metres, as the world holds it now.
          const origin = {
            [trashCan.objectId]: [15, 8],
            [waterBowl.objectId]: [22, 8],
            [cedar.objectId]: [22, 20],
          };
          const worldPoses = (live, places = origin) => {
            for (const entity of [trashCan, waterBowl, cedar]) {
              const [x, y] = places[entity.objectId];
              const pose = live[entity.objectId];
              expect(pose, entity.objectId).toBeDefined();
              expect(pose.x).toBeCloseTo(x, 1);
              expect(pose.y).toBeCloseTo(y, 1);
              expect(pose.elevation).toBeCloseTo(0, 1);
            }
            // An object the scene does not declare physical is not simulated.
            expect(live[keeper.objectId]).toBeUndefined();
            return true;
          };
          const atWorldPoses = async (page, places) => {
            try {
              return worldPoses(await poses(page), places);
            } catch {
              return false;
            }
          };
          const panel = (page) => page.getByRole("region", { name: "Live physics" });
          const item = (page, entity) =>
            panel(page).locator(`li[data-physics-object="${entity.objectId}"]`);
          const resting = async (page, entity, label, x, y) => {
            await expect
              .poll(() => item(page, entity).getAttribute("data-physics-state"))
              .toBe("resting");
            expect(await item(page, entity).getByRole("status").textContent()).toBe(
              `${label} rests at ${x}, ${y}.`,
            );
            expect(await item(page, entity).getAttribute("data-physics-settled")).toBeNull();
          };

          for (const page of [owner, player]) {
            await expect.poll(() => atWorldPoses(page), { timeout: 20_000 }).toBe(true);
            await resting(page, trashCan, can, 15_000, 8000);
            await resting(page, waterBowl, bowl, 22_000, 8000);
            expect(await item(page, cedar).getAttribute("data-physics-state")).toBe("fixed");
            expect(await item(page, cedar).textContent()).toBe(
              `${cedar.presentation.label} is fixed in place.`,
            );
            expect(await item(page, cedar).getByRole("button").count()).toBe(0);
            expect(await item(page, keeper).count()).toBe(0);
          }

          // The pusher records every state its panel shows; the watcher, every frame's live poses.
          const recordStates = (page) =>
            page.evaluate(() => {
              const states = {};
              globalThis.physicsStates = states;
              const record = () => {
                for (const li of document.querySelectorAll("li[data-physics-object]")) {
                  const seen = (states[li.dataset.physicsObject] ??= []);
                  if (seen.at(-1) !== li.dataset.physicsState) seen.push(li.dataset.physicsState);
                }
              };
              record();
              globalThis.physicsObserver?.disconnect();
              globalThis.physicsObserver = new MutationObserver(record);
              globalThis.physicsObserver.observe(document.body, {
                subtree: true,
                childList: true,
                attributes: true,
                attributeFilter: ["data-physics-state"],
              });
            });
          const recordDrift = (page) =>
            page.evaluate(
              ({ ids }) => {
                const drift = {};
                globalThis.physicsDrift = drift;
                const start = Object.fromEntries(globalThis.livePhysics.poses());
                const sample = () => {
                  const live = globalThis.livePhysics.poses();
                  for (const id of ids) {
                    const pose = live.get(id);
                    const moved = pose
                      ? Math.hypot(pose.x - start[id].x, pose.y - start[id].y)
                      : Number.POSITIVE_INFINITY;
                    drift[id] = Math.max(drift[id] ?? 0, moved);
                  }
                  if (globalThis.physicsDrift === drift) requestAnimationFrame(sample);
                };
                requestAnimationFrame(sample);
              },
              { ids: [trashCan.objectId, waterBowl.objectId] },
            );
          /** Pushes the trash can east from `pusher` and waits until both objects end `finalState`. */
          const pushTrashCan = async (pusher, watcher, finalState) => {
            await recordStates(pusher);
            await recordDrift(watcher);
            await item(pusher, trashCan)
              .getByRole("button", { name: `Push ${can} east`, exact: true })
              .click();
            // The push moves the trash can at frame rate in the pusher's client alone.
            await expect
              .poll(async () => (await poses(pusher))[trashCan.objectId].x, { timeout: 5000 })
              .toBeGreaterThan(15.5);
            expect((await poses(watcher))[trashCan.objectId].x).toBeCloseTo(15, 1);
            for (const entity of [trashCan, waterBowl])
              await expect
                .poll(() => item(pusher, entity).getAttribute("data-physics-state"), {
                  timeout: 30_000,
                })
                .toBe(finalState);
            const states = await pusher.evaluate(() => globalThis.physicsStates);
            for (const entity of [trashCan, waterBowl]) {
              const seen = states[entity.objectId];
              expect(seen, entity.objectId).toContain("moving");
              expect(seen.indexOf("submitted")).toBeGreaterThan(seen.indexOf("moving"));
              expect(seen.at(-1)).toBe(finalState);
            }
            const settled = async (entity) =>
              (await item(pusher, entity).getAttribute("data-physics-settled"))
                .split(",")
                .map(Number);
            const canAt = await settled(trashCan);
            const bowlAt = await settled(waterBowl);
            // The trash can was pushed east, and it knocked the water bowl east: the tumble.
            expect(canAt[0]).toBeGreaterThan(15_000);
            expect(bowlAt[0]).toBeGreaterThan(22_000);
            return { canAt, bowlAt };
          };

          // The owner's push: both come to rest and are sent to the world, which refuses each.
          await pushTrashCan(owner, player, "refused");
          expect(await item(owner, trashCan).getByRole("status").textContent()).toBe(
            `Move refused: runtime-grant-missing. ${can} returned to the world's place at 15000, 8000.`,
          );
          expect(await item(owner, waterBowl).getByRole("status").textContent()).toBe(
            `Move refused: runtime-grant-missing. ${bowl} returned to the world's place at 22000, 8000.`,
          );
          // The agreed resting place is the world's pose: both clients show it, and the world kept it.
          await expect.poll(() => atWorldPoses(owner), { timeout: 10_000 }).toBe(true);
          expect(await atWorldPoses(player)).toBe(true);
          const drift = await player.evaluate(() => globalThis.physicsDrift);
          expect(drift[trashCan.objectId]).toBeLessThan(0.05);
          expect(drift[waterBowl.objectId]).toBeLessThan(0.05);
          await resting(player, trashCan, can, 15_000, 8000);
          await resting(player, waterBowl, bowl, 22_000, 8000);
          expect(await player.locator("#rw-observation-status").textContent()).toContain(
            `${can}, ${trashCan.objectId}, position 15000, 8000`,
          );
          const refused = await scene();
          const now = (current, entity) =>
            current.entities.find((candidate) => candidate.objectId === entity.objectId);
          expect(now(refused, trashCan).pose.coordinates.slice(0, 2)).toEqual(["15000", "8000"]);
          expect(now(refused, waterBowl).pose.coordinates.slice(0, 2)).toEqual(["22000", "8000"]);

          // The player's push: the world commits both settled poses.
          const { canAt, bowlAt } = await pushTrashCan(player, owner, "committed");
          for (const [entity, label, [x, y]] of [
            [trashCan, can, canAt],
            [waterBowl, bowl, bowlAt],
          ])
            expect(await item(player, entity).getByRole("status").textContent()).toMatch(
              new RegExp(
                `^${regExpText(label)} rests at ${x}, ${y}, recorded at revision \\d+\\.$`,
                "u",
              ),
            );
          // The world holds the settled poses, and the owner's client, which watched, shows them.
          const committed = await scene();
          expect(now(committed, trashCan).pose.coordinates.slice(0, 2)).toEqual(canAt.map(String));
          expect(now(committed, waterBowl).pose.coordinates.slice(0, 2)).toEqual(
            bowlAt.map(String),
          );
          expect(now(committed, cedar).pose.coordinates.slice(0, 2)).toEqual(["22000", "20000"]);
          expect(now(committed, keeper).pose).toEqual(keeper.pose);
          const places = {
            ...origin,
            [trashCan.objectId]: canAt.map((value) => value / 1000),
            [waterBowl.objectId]: bowlAt.map((value) => value / 1000),
          };
          await expect.poll(() => atWorldPoses(owner, places), { timeout: 10_000 }).toBe(true);
          await expect.poll(() => atWorldPoses(player, places), { timeout: 10_000 }).toBe(true);
          await resting(owner, trashCan, can, canAt[0], canAt[1]);
          await resting(owner, waterBowl, bowl, bowlAt[0], bowlAt[1]);
          await expect
            .poll(() => owner.locator("#rw-observation-status").textContent(), { timeout: 10_000 })
            .toContain(`${can}, ${trashCan.objectId}, position ${canAt[0]}, ${canAt[1]}`);
        } finally {
          await browser.close();
          await shell.close();
        }
      },
    );
    expect(exitCode).toBe(0);
  } finally {
    await rm(pack, { recursive: true, force: true });
  }
}, 180_000);
