import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { root, serveShell, withLocalWorld, worldRoute } from "../support/local-world.mjs";

// vite.config.ts reads the shell when each server loads its config, so it is set per server.
async function serveShellOf(world, shellPack, options) {
  const previous = process.env.CLOCKGROVE_WORLD_SHELL;
  process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, `worlds/${shellPack}/shell.json`);
  try {
    return await serveShell(world, options);
  } finally {
    if (previous === undefined) delete process.env.CLOCKGROVE_WORLD_SHELL;
    else process.env.CLOCKGROVE_WORLD_SHELL = previous;
  }
}

// issue 22: Wave 4 §15.2 S9, §16 F10. Arrival tells the truth about a damaged atlas: a refused
// atlas copy instead of a false scene. A local world is ready once it prints its ready line, and no
// protocol route puts it back into provisioning or failure, so S10's statuses are not reached here.
it("arrives at a ready world and refuses a hash-mismatched atlas", async () => {
  const exitCode = await withLocalWorld({ seed: "arrival-truth-reference" }, async (world) => {
    const handoff = path.join(root, "worlds/fixture/handoff/atlas");
    const atlas = await readFile(path.join(handoff, "sprites-0.png"));
    const sheet = JSON.parse(await readFile(path.join(handoff, "sprites.json"), "utf8"));
    // The expected side is the hand-off's committed checksum; one flipped byte is a corrupt copy.
    const [page] = sheet.textures;
    expect(page.image).toBe("sprites-0.png");
    expect(page.checksums[page.image]).toMatch(/^[0-9a-f]{64}$/u);
    const damaged = Buffer.from(atlas);
    damaged[damaged.length - 1] ^= 0xff;
    const shell = await serveShellOf(world, "fixture/reference", {
      plugins: [
        {
          name: "expose-client-measurements",
          transform(code, id) {
            if (id.split("?")[0] === path.join(root, "apps/web/src/measurements.ts"))
              return {
                code: `${code}\nglobalThis.hallMeasurements = clientMeasurements;`,
                map: null,
              };
          },
        },
      ],
    });
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
      const route = worldRoute(world.scope);
      // Opens the shared world route and signs in; `damagedCopies` atlas responses are corrupt.
      const open = async (damagedCopies) => {
        const page = await browser.newPage();
        let served = 0;
        // The directory may supply a display name independently of the scope's opaque id.
        await page.route("**/v1/runtime/world-directory", async (request) => {
          const response = await request.fetch();
          const directory = await response.json();
          if (Array.isArray(directory.entries))
            directory.entries = directory.entries.map((entry) => ({
              ...entry,
              worldLabel: "Fixture Hall",
            }));
          await request.fulfill({ response, json: directory });
        });
        await page.route(
          (url) => url.pathname === "/atlas/sprites-0.png",
          (request) =>
            served++ < damagedCopies
              ? request.fulfill({ status: 200, contentType: "image/png", body: damaged })
              : request.continue(),
        );
        await page.goto(`${shell.url}${route}`);
        await page.getByLabel("Local session credential").fill(world.player.credential);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        return page;
      };
      const screen = (page, name) => page.getByRole("region", { name, exact: true });
      const counts = async (page) => {
        const points = await page.evaluate(() => globalThis.hallMeasurements.points());
        const count = (key) =>
          points.filter(({ name, category }) => `${name}:${category}` === key).length;
        return ["asset_cache:failed", "asset_cache:loaded", "client_errors:asset"].map(count);
      };

      // A ready world opens the hall through the ordinary arrival.
      const arriving = await open(0);
      await arriving.getByText(/^Arrival: scene ready at revision \d+\.$/u).waitFor();
      expect(await arriving.locator("canvas").count()).toBe(1);
      expect(
        await screen(arriving, "Living scene").getByRole("heading", { level: 2 }).textContent(),
      ).toBe("Fixture Hall");
      expect(await counts(arriving)).toEqual([0, 1, 0]);
      await arriving.close();

      // S9/F10: a corrupt copy is discarded and fetched again; the verified copy is drawn.
      const recovered = await open(1);
      await recovered.getByText(/^Arrival: scene ready at revision \d+\.$/u).waitFor();
      expect(await counts(recovered)).toEqual([1, 1, 0]);
      await recovered.close();
      // A re-fetched copy that is corrupt too is refused: the text scene, never the atlas.
      const refused = await open(2);
      await refused
        .getByText(/^Arrival: text scene ready at revision \d+; assets unavailable\.$/u)
        .waitFor();
      await refused
        .getByText("Canvas unavailable. The complete scene is available below.")
        .waitFor();
      expect(await counts(refused)).toEqual([2, 0, 1]);
      await refused.close();
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exitCode).toBe(0);
}, 180_000);

it("presents the non-reference fixture pack through its own shell", async () => {
  const exitCode = await withLocalWorld(
    { seed: "arrival-truth-fixture", pack: ".clockgrove/worlds/fixture" },
    async (world) => {
      const shell = await serveShellOf(world, "fixture", {
        plugins: [
          {
            name: "fixture-renderer-proof",
            transform(code, id) {
              if (id.split("?")[0] !== path.join(root, "apps/web/src/renderer.ts")) return;
              return {
                code: `${code}
const presentFixture = ThreeWorldSceneAdapter.prototype.loadSnapshot;
ThreeWorldSceneAdapter.prototype.loadSnapshot = function (...args) {
  globalThis.fixtureAdapter = this;
  return presentFixture.apply(this, args);
};`,
                map: null,
              };
            },
          },
        ],
      });
      let browser;
      try {
        browser = await chromium.launch({
          headless: true,
          args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
        });
        const page = await browser.newPage();
        const assets = [];
        page.on("request", (request) => {
          if (/\.(png|animations\.json)$/.test(new URL(request.url()).pathname))
            assets.push(request.url());
        });
        await page.goto(`${shell.url}${worldRoute(world.scope)}`);
        expect(await page.title()).toBe("Fixture World");
        await page.getByRole("heading", { name: "Fixture World", exact: true }).waitFor();
        expect(
          await page
            .locator(".rw-shell")
            .evaluate((element) => getComputedStyle(element).getPropertyValue("--cg-v1-bg").trim()),
        ).toBe("#14181e");
        await page.getByLabel("Local session credential").fill(world.player.credential);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.getByText(/^Arrival: scene ready at revision \d+/u).waitFor();
        expect(
          await page
            .getByLabel("Fixture world", { exact: true })
            .locator("option")
            .first()
            .textContent(),
        ).toBe("Choose a fixture world");
        const entity = page.locator('button[data-focus-key="entity:beacon.lamp"]');
        await entity.waitFor({ state: "attached" });
        await page.waitForFunction(
          () =>
            globalThis.fixtureAdapter?.metrics.firstRenderMs !== undefined &&
            globalThis.fixtureAdapter.metrics.frameMs.length > 0,
        );
        // The pack's five actors: master, lamp, cistern, larder and the pilot.
        expect(await page.evaluate(() => globalThis.fixtureAdapter.metrics.entityCount)).toBe(5);
        const canvas = page.locator("canvas").first();
        const before = await canvas.screenshot();
        const point = await page.evaluate(() => {
          const adapter = globalThis.fixtureAdapter;
          const body = adapter.drawn.get("beacon.lamp").body;
          return {
            x:
              0.5 +
              ((body.position.x - adapter.camera.position.x) * adapter.camera.zoom) /
                (adapter.camera.right - adapter.camera.left),
            y:
              0.5 -
              ((body.position.y - adapter.camera.position.y) * adapter.camera.zoom) /
                (adapter.camera.top - adapter.camera.bottom),
          };
        });
        const bounds = await canvas.boundingBox();
        await canvas.click({
          position: { x: point.x * bounds.width, y: point.y * bounds.height },
        });
        expect(await entity.getAttribute("aria-pressed")).toBe("true");
        expect(await canvas.screenshot()).not.toEqual(before);
        expect(assets).toEqual([]);
      } finally {
        await browser?.close();
        await shell.close();
      }
    },
  );
  expect(exitCode).toBe(0);
}, 180_000);
