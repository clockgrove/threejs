// The app as a chat app shows it: the built file in the MCP Apps reference host, in a real browser.

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { examplePack, startLocalWorld } from "../../../tests/support/local-world.mjs";
import { canonicalJson } from "../../../tests/support/pack-json.mjs";
import { appHost } from "./app-host.mjs";
import { connectPlayer } from "./player.mjs";
import { serveReferenceHost } from "./reference-host.mjs";

const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
export const PHOTO = {
  name: "kite.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
    "base64",
  ),
};
const PHONE = { width: 390, height: 844 };
export const YES = "Yes, send this photo";
export const BRING = "Yes, bring it into the world";

export const BUDGET = "This world has used up its budget for files, so nothing was kept.";
// No credentials and no spending. The world refuses files before checking them.
export const env = {
  ...process.env,
  PLAYER_MEDIA: JSON.stringify({
    providers: { judge: {} },
    allowanceMicrousd: 0,
    limitMicrousd: 1,
  }),
};

export async function join(connection, name) {
  const answer = await connection.callTool({ name: "play_join", arguments: { name } });
  expect(answer.isError).toBeFalsy();
  return { token: answer.structuredContent.token };
}

export function mediaApp(chromium) {
  let pack;
  let guest = 0;
  let player;
  let local;
  let client;
  let world;
  let host;
  /** Its camera and microphone are fakes, and its user always lets a page use them. */
  let willing;
  /** The same devices, and nobody who answers the browser's question. */
  let unwilling;

  beforeAll(async () => {
    await build({ root: `${import.meta.dirname}/..`, logLevel: "error" });
    pack = await mkdtemp(path.join(tmpdir(), "send-media-"));
    await cp(examplePack("fixture"), pack, { recursive: true });
    const file = path.join(pack, "resources/policies/visitors.json");
    const policy = JSON.parse(await readFile(file, "utf8"));
    policy.sharedGuests = true;
    policy.bringing = {
      level: "full",
      photograph: { becomes: "a photo", needsLight: false, perVisitor: 20, worldTotal: 40 },
      recording: { becomes: "a recording", needsPlayer: false, perVisitor: 20, worldTotal: 40 },
    };
    await writeFile(file, canonicalJson(policy));
    local = await startLocalWorld({ seed: "send-media", pack, env });
    client = await connectPlayer(local);
    world = await appHost(client);
    const fake = "--use-fake-device-for-media-stream";
    [host, willing, unwilling] = await Promise.all([
      serveReferenceHost(world.url),
      chromium.launch({ args: [fake, "--use-fake-ui-for-media-stream"] }),
      chromium.launch({ args: [fake] }),
    ]);
  }, 60_000);
  beforeEach(async () => {
    world.reset();
    player = await join(client, `Visitor ${++guest}`);
  });
  afterAll(async () => {
    await Promise.all([willing?.close(), unwilling?.close()]);
    await host?.close();
    await world?.close();
    await client?.close();
    if (pack) await rm(pack, { recursive: true, force: true });
    if (local) expect(await local.stop()).toBe(0);
  });

  /** Calls `tool` in the reference host as `player`, and gives the app it shows. */
  async function open(
    tool,
    player,
    { browser = willing, colorScheme = "light", viewport = PHONE, query = "" } = {},
  ) {
    const context = await browser.newContext({ colorScheme, viewport });
    // Shorter than a test's own limit, so that a failure names what never came.
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    // Each frame keeps what its inner frame says: for the host's sandbox, that is all the app says.
    await page.addInitScript(() => {
      globalThis.heard = [];
      addEventListener("message", ({ source, data }) => {
        if (source !== parent) globalThis.heard.push(data);
      });
    });
    const requests = [];
    page.on("request", (request) => requests.push(request));
    await page.goto(`${host.url}?tool=${tool}${query}`);
    // The host writes the input itself once it knows the server's tools; until then it can't call.
    await page.locator("button:enabled", { hasText: "Call Tool" }).waitFor();
    await page.getByLabel("Input").fill(JSON.stringify(player));
    await page.getByRole("button", { name: "Call Tool" }).click();
    const app = page.frameLocator("iframe").frameLocator("iframe");
    const button = (name) => app.getByRole("button", { name, exact: true });
    return {
      page,
      app,
      button,
      /** The step called `name`, once the host has finished growing the app's frame around it. */
      async title(name) {
        await app.getByRole("heading", { level: 1, name, exact: true }).waitFor();
        await page.evaluate(async () => {
          for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
          await Promise.allSettled(document.getAnimations().map(({ finished }) => finished));
        });
      },
      said: (words) => app.getByRole("status").getByText(words).waitFor(),
      /** Every message the app has sent out of its frame. */
      heard: () =>
        page
          .frames()
          .at(-2)
          .evaluate(() => globalThis.heard),
      /** Hands the app a message, as the chat app does. */
      tell: (message) =>
        page
          .frames()
          .at(-2)
          .evaluate(
            (data) => document.querySelector("iframe").contentWindow.postMessage(data, "*"),
            {
              jsonrpc: "2.0",
              ...message,
            },
          ),
      picker: app.getByLabel("Choose a photo or recording"),
      /** No accessibility rule broken, and nothing wider than the phone. */
      async sound() {
        const frame = page.frames().at(-1);
        await frame.evaluate(axe);
        const { violations } = await frame.evaluate(() => globalThis.axe.run(document));
        expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
        expect(
          await frame.evaluate(() => {
            const { scrollWidth, clientWidth } = document.documentElement;
            return scrollWidth - clientWidth;
          }),
        ).toBeLessThanOrEqual(0);
      },
      /** Where the browser went, `data:` and `blob:` addresses aside: they are the page itself. */
      origins: () =>
        new Set(
          requests
            .map((request) => new URL(request.url()))
            .filter(({ protocol }) => protocol.startsWith("http"))
            .map(({ origin }) => origin),
        ),
      fromApp: () =>
        requests
          .filter((request) => /^http/u.test(request.url()) && !request.isNavigationRequest())
          .filter((request) => request.frame() !== page.mainFrame())
          .map((request) => request.url()),
      close: () => context.close(),
    };
  }

  return () => ({ player, local, client, world, host, unwilling, open });
}
