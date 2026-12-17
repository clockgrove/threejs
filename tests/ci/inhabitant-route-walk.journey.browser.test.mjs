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
const cm = (x, y) => [String(x * 100), String(y * 100), "0"];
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

it("walks a multi-waypoint route at its speed, replans and stops where it is, and a late joiner sees it mid-route", async () => {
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
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    // The renderer's clock (performance.now) is held while `frozenNow` is set, so each check reads the
    // walk at an exact moment of its 400 ms catch-up.
    await page.addInitScript(() => {
      const real = performance.now.bind(performance);
      globalThis.frozenNow = undefined;
      performance.now = () => globalThis.frozenNow ?? real();
    });
    await page.goto(`http://127.0.0.1:${port}/?content=none`);
    await page.waitForFunction(
      () => globalThis.fixtureRenderer?.adapter.metrics.firstRenderMs !== undefined,
    );
    return page;
  };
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
    // The walk starts at its first waypoint.
    expect(await step(page, projection(T0, ROUTE[0], [movement(T0, ROUTE)]))).toEqual([0, 0]);
    // Six seconds on, the committed pose is still the route's start; the actor has walked four
    // metres east and turned north for two. Halfway through catching up it is three metres along
    // the first leg (a straight slide would have it at [2, 1]), and then it stands at [4, 2].
    expect(await step(page, projection(T0 + 6000, ROUTE[0], [movement(T0, ROUTE)]), 200)).toEqual([
      3, 0,
    ]);
    expect(await step(page, undefined, 200)).toEqual([4, 2]);
    // A replan at T0 + 6000 starts from where the actor is: it neither jumps nor goes on north.
    const replanned = [movement(T0 + 6000, REPLAN)];
    expect(await step(page, projection(T0 + 6000, REPLAN[0], replanned), 400)).toEqual([4, 2]);
    // Two seconds on, it has walked two metres back west along the new route (the old one would
    // have it at [4, 4]).
    expect(await step(page, projection(T0 + 8000, REPLAN[0], replanned), 200)).toEqual([3, 2]);
    expect(await step(page, undefined, 200)).toEqual([2, 2]);
    // Interrupted at T0 + 8000, it stays there however far the clock goes on.
    const stopped = [movement(T0 + 6000, REPLAN, T0 + 8000)];
    expect(await step(page, projection(T0 + 9000, cm(2, 2), stopped), 400)).toEqual([2, 2]);
  } finally {
    await page.close();
  }

  // A client joining six seconds into the walk draws the actor at [4, 2] at once, not at the
  // route's start that its committed pose still names.
  const late = await open();
  try {
    await late.evaluate(
      (value) => globalThis.fixtureRenderer.join(value),
      projection(T0 + 6000, ROUTE[0], [movement(T0, ROUTE)]),
    );
    await late.waitForFunction(
      (actor) => globalThis.fixtureRenderer.adapter.drawn?.get(actor) !== undefined,
      ACTOR,
    );
    expect(await late.evaluate(() => globalThis.fixtureRenderer.adapter.motions.size)).toBe(0);
    expect(await step(late)).toEqual([4, 2]);
  } finally {
    await late.close();
  }
}, 60_000);
