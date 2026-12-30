// Issue 98: an inhabitant walks the route its committed movement carries, at the movement's speed,
// through every waypoint rather than straight to where it is now; a replan or an interruption takes
// effect where it stands, and a client joining mid-route draws it where its route has taken it. The
// product renderer draws committed projections, decoded by `@clockgrove/client` as the shell decodes
// them, on the renderer fixture page (worlds/fixture/renderer) under SwiftShader.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createServer } from "../../apps/web/node_modules/vite/dist/node/index.js";
import { neutralShell } from "../../apps/web/src/shell-input.ts";

const root = path.resolve(".");
let world;
let server;
let browser;
let port;

beforeAll(async () => {
  // The fixture page composed from an external world directory, as renderer-content's journey does.
  world = await mkdtemp(path.join(os.tmpdir(), "clockgrove-route-walk-"));
  const pinned = `${path.relative(world, root).split(path.sep).join("/")}/`;
  await Promise.all(
    ["index.html", "main.ts", "content.ts", "snapshot.json"].map(async (file) => {
      const source = await readFile(path.join(root, "worlds/fixture/renderer", file), "utf8");
      await writeFile(path.join(world, file), source.replaceAll("../../../", pinned));
    }),
  );
  await mkdir(path.join(world, "node_modules/@clockgrove"), { recursive: true });
  await symlink(
    path.resolve(fileURLToPath(import.meta.resolve("@clockgrove/client")), "../.."),
    path.join(world, "node_modules/@clockgrove/client"),
    "dir",
  );
  server = await createServer({
    root: world,
    define: { __WORLD_SHELL__: JSON.stringify(neutralShell) },
    configFile: path.join(root, "apps/web/vite.config.ts"),
    server: { host: "127.0.0.1", port: 0, fs: { allow: [root, world] } },
  });
  await server.listen();
  port = server.httpServer.address().port;
  browser = await chromium.launch({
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
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  if (world) await rm(world, { recursive: true, force: true });
});

const T0 = 43_200_000;
const ACTOR = "object-fixture";
/** The fixture frame counts centimetres; 100 units per second is one metre per second. */
const cm = (x, y, z = 0) => [String(x * 100), String(y * 100), String(z * 100)];
/** Around the corner: four metres east, then four metres north, each leg taking 4000 ms. */
const ROUTE = [cm(0, 0), cm(4, 0), cm(4, 4)];
/** The replan at T0 + 6000 turns back west from where the actor is. */
const REPLAN = [cm(4, 2), cm(0, 2)];
const movement = (startedAt, waypoints, ended) => ({
  objectId: ACTOR,
  startedAt: String(startedAt),
  waypoints,
  unitsPerSecond: "100",
  destination: waypoints.at(-1),
  ...(ended === undefined
    ? { status: "active" }
    : { status: "interrupted", endedAt: String(ended) }),
});

async function projections() {
  const committed = JSON.parse(
    await readFile(path.join(root, "worlds/fixture/renderer/snapshot.json"), "utf8"),
  );
  let revision = 1;
  /** A committed projection at `clock`: the actor's pose (its movement's start while it is active). */
  const projection = (clock, pose, movements) => ({
    ...committed,
    revision: String(++revision),
    simulationTime: String(clock),
    entities: committed.entities.map((entity) => ({
      ...entity,
      pose: { ...entity.pose, coordinates: pose },
    })),
    movements,
  });
  return projection;
}

const open = async (content = "none") => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  // The renderer's clock (performance.now) is held while `frozenNow` is set, so each check reads the
  // walk at an exact wall moment.
  await page.addInitScript(() => {
    const real = performance.now.bind(performance);
    globalThis.frozenNow = undefined;
    performance.now = () => globalThis.frozenNow ?? real();
  });
  await page.goto(`http://127.0.0.1:${port}/?content=${content}`);
  await page.waitForFunction(
    () => globalThis.fixtureRenderer?.adapter.metrics.firstRenderMs !== undefined,
  );
  return page;
};

it("walks a multi-waypoint route at its speed, replans and stops where it is, and a late joiner sees it mid-route", async () => {
  const projection = await projections();
  // Draws `value` (or none), lets `ms` of the renderer's clock pass and returns where the actor is
  // drawn, in metres of its frame (the inverse of the renderer's 12.5 px per metre iso mapping).
  const step = (page, value, ms = 0) =>
    page.evaluate(
      async ({ value, ms, actor }) => {
        const f = globalThis.fixtureRenderer;
        globalThis.frozenNow ??= performance.now();
        if (value) f.load(value);
        globalThis.frozenNow += ms;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const { x, y } = f.adapter.drawn.get(actor).body.position;
        const sum = x / 12.5;
        const difference = -y / 6.25;
        return [(sum + difference) / 2, (sum - difference) / 2].map(
          (metres) => Math.round(metres * 100) / 100,
        );
      },
      { value, ms, actor: ACTOR },
    );

  const page = await open();
  try {
    // The shell gives the renderer the world clock's rate: here one simulated millisecond per wall
    // millisecond, so the 1 m/s route is walked at one metre per wall second.
    await page.evaluate(() => globalThis.fixtureRenderer.setClockRate(1));
    // The walk starts at its first waypoint.
    expect(await step(page, projection(T0, ROUTE[0], [movement(T0, ROUTE)]))).toEqual([0, 0]);
    // With no further commit, it goes on at the movement's speed: one metre a second, east to the
    // corner, then north (a straight slide to anywhere would leave the route).
    expect(await step(page, undefined, 1000)).toEqual([1, 0]);
    expect(await step(page, undefined, 3000)).toEqual([4, 0]);
    expect(await step(page, undefined, 2000)).toEqual([4, 2]);
    // The commit at T0 + 6000 agrees with where it is drawn: it neither jumps nor stops.
    const walking = [movement(T0, ROUTE)];
    expect(await step(page, projection(T0 + 6000, ROUTE[0], walking))).toEqual([4, 2]);
    // A replan at T0 + 6000 starts from where the actor is: it neither jumps nor goes on north, and
    // walks back west along the new route at its speed (the old one would have it at [4, 3]).
    const replanned = [movement(T0 + 6000, REPLAN)];
    expect(await step(page, projection(T0 + 6000, REPLAN[0], replanned))).toEqual([4, 2]);
    expect(await step(page, undefined, 1000)).toEqual([3, 2]);
    expect(await step(page, projection(T0 + 7000, REPLAN[0], replanned), 1000)).toEqual([2, 2]);
    // Interrupted at T0 + 8000, it stays there however far the clock goes on.
    const stopped = [movement(T0 + 6000, REPLAN, T0 + 8000)];
    expect(await step(page, projection(T0 + 8000, cm(2, 2), stopped))).toEqual([2, 2]);
    expect(await step(page, undefined, 1000)).toEqual([2, 2]);
    expect(await step(page, projection(T0 + 9000, cm(2, 2), stopped), 1000)).toEqual([2, 2]);
  } finally {
    await page.close();
  }

  // Without a known clock rate (or with the clock paused) the drawing goes no further than the
  // committed clock: a commit six seconds on is caught up along the route, through the corner.
  const paused = await open();
  try {
    await paused.evaluate(() => globalThis.fixtureRenderer.setClockRate(0));
    expect(await step(paused, projection(T0, ROUTE[0], [movement(T0, ROUTE)]))).toEqual([0, 0]);
    expect(await step(paused, undefined, 1000)).toEqual([0, 0]);
    expect(await step(paused, projection(T0 + 6000, ROUTE[0], [movement(T0, ROUTE)]), 400)).toEqual(
      [4, 2],
    );
    expect(await step(paused, undefined, 1000)).toEqual([4, 2]);
  } finally {
    await paused.close();
  }

  // A client joining six seconds into the walk draws the actor at [4, 2] at once, not at the
  // route's start that its committed pose still names, and it walks on from there.
  const late = await open();
  try {
    await late.evaluate(
      (value) => {
        globalThis.frozenNow = performance.now();
        globalThis.fixtureRenderer.setClockRate(1);
        globalThis.fixtureRenderer.join(value);
      },
      projection(T0 + 6000, ROUTE[0], [movement(T0, ROUTE)]),
    );
    await late.waitForFunction(
      (actor) => globalThis.fixtureRenderer.adapter.drawn?.get(actor) !== undefined,
      ACTOR,
    );
    expect(await step(late)).toEqual([4, 2]);
    expect(await step(late, undefined, 1000)).toEqual([4, 3]);
    // The route ends at [4, 4]; the walker stands there until a commit says otherwise.
    expect(await step(late, undefined, 5000)).toEqual([4, 4]);
  } finally {
    await late.close();
  }
}, 60_000);

// Read the meshes after the renderer's frame at an exact wall time.
const frame = (page, ms = 0, value) =>
  page.evaluate(
    async ({ actor, ms, value }) => {
      const f = globalThis.fixtureRenderer;
      globalThis.frozenNow ??= performance.now();
      if (value) f.load(value);
      globalThis.frozenNow += ms;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { body, shadow } = f.adapter.drawn.get(actor);
      const surface = f.diagnostics.root?.getObjectByName("slope");
      // Intersect the view ray through the foot with the rotated plane.
      const behind = surface?.localToWorld(
        body.position
          .clone()
          .set(body.position.x / Math.cos(surface.rotation.y), body.position.y, 0),
      ).z;
      return { body: body.position.toArray(), shadow: shadow.position.toArray(), behind };
    },
    { actor: ACTOR, ms, value },
  );

function expectAnchor({ body, shadow }, x, elevation) {
  const depth = x * 6.25 * Math.sqrt(3) + (elevation * 12.5) / Math.sqrt(3);
  const screen = [expect.closeTo(x * 12.5, 8), expect.closeTo(elevation * 12.5 - x * 6.25, 8)];
  expect(body).toEqual([...screen, expect.closeTo(depth, 8)]);
  expect(shadow).toEqual([...screen, expect.closeTo(depth + 0.5, 8)]);
}

it("tracks-depth on slopes through arrival, late join, replan and rate change", async () => {
  const projection = await projections();
  const page = await open("fixture");
  const bottom = cm(0, 0),
    top = cm(2, 0, 2);
  const climb = [movement(T0, [bottom, top])];
  // The route length in whole centimetres is floor(sqrt(200² + 200²)).
  const duration = 2820;
  try {
    await page.waitForFunction(
      () => globalThis.fixtureRenderer.adapter.metrics.contentStatus === "ready",
    );
    await page.evaluate(() => {
      const f = globalThis.fixtureRenderer;
      f.setClockRate(1);
      const { root, sprite, model } = f.diagnostics;
      f.setContentAnchor(-10, -10);
      // A plane parallel to the path, one metre behind it in view depth.
      const slope = sprite.clone();
      slope.name = "slope";
      slope.material = model.material;
      slope.geometry = new sprite.geometry.constructor(120, 120);
      slope.rotation.y = -Math.atan(Math.sqrt(3) / 2 + 1 / Math.sqrt(3));
      slope.position.z = -12.5;
      root.add(slope);
    });
    const start = projection(T0, bottom, climb);
    let elapsed = 0;
    for (const fraction of [0, 0.1, 0.25, 0.5, 0.75, 0.99, 1]) {
      const time = duration * fraction;
      const drawn = await frame(page, time - elapsed, fraction === 0 ? start : undefined);
      expect(drawn.body[2] - drawn.behind).toBeCloseTo(12.5, 8);
      expectAnchor(drawn, 2 * fraction, 2 * fraction);
      elapsed = time;
    }
    expectAnchor(await frame(page, 0, projection(T0 + duration, top, [])), 2, 2);
    const down = projection(T0 + duration, top, [movement(T0 + duration, [top, bottom])]);
    expectAnchor(await frame(page, duration / 2, down), 1, 1);
    expectAnchor(await frame(page, duration / 2), 0, 0);

    await page.evaluate(
      (value) => globalThis.fixtureRenderer.join(value),
      projection(T0 + duration / 4, bottom, climb),
    );
    await page.waitForFunction(
      (actor) => globalThis.fixtureRenderer.adapter.drawn.has(actor),
      ACTOR,
    );
    expectAnchor(await frame(page), 0.5, 0.5);
    expectAnchor(await frame(page, duration / 4), 1, 1);

    // The new route starts half a metre higher at the same x. Over 400 ms the
    // displayed offset fades while the route continues vertically at 1 m/s.
    const now = T0 + duration / 2;
    const from = cm(1, 0, 1.5);
    const replan = projection(now, from, [movement(now, [from, cm(1, 0, 3)])]);
    expectAnchor(await frame(page, 0, replan), 1, 1);
    expectAnchor(await frame(page, 200), 1, 1.45);
    expectAnchor(await frame(page, 200), 1, 1.9);
    await page.evaluate(() => globalThis.fixtureRenderer.setClockRate(2));
    expectAnchor(await frame(page), 1, 1.9);
    expectAnchor(await frame(page, 250), 1, 2.4);
  } finally {
    await page.close();
  }
});

it("preserves-depth for level walks, snaps, reduced motion and live poses", async () => {
  const projection = await projections();
  const page = await open();
  try {
    await page.evaluate(() => globalThis.fixtureRenderer.setClockRate(1));
    expectAnchor(await frame(page, 1000, projection(T0, ROUTE[0], [movement(T0, ROUTE)])), 1, 0);
    const point = cm(2, 0, 1);
    expectAnchor(await frame(page, 0, projection(T0 + 1000, point, [])), 2, 1);
    const walk = movement(T0 + 1000, [point, cm(4, 0, 1)]);
    expectAnchor(await frame(page, 500, projection(T0 + 1000, point, [walk])), 2.5, 1);
    await page.evaluate(() => globalThis.fixtureRenderer.setReducedMotion(true));
    expectAnchor(await frame(page, 500), 2, 1);
    await page.evaluate(
      (actor) =>
        globalThis.fixtureRenderer.adapter.setLivePoses(
          new Map([[actor, { x: 3, y: 0, elevation: 2 }]]),
        ),
      ACTOR,
    );
    expectAnchor(await frame(page, 500, projection(T0 + 2000, point, [walk])), 3, 2);
    await page.evaluate(() => globalThis.fixtureRenderer.adapter.setLivePoses(new Map()));
    expectAnchor(await frame(page), 3, 1);
  } finally {
    await page.close();
  }
});
