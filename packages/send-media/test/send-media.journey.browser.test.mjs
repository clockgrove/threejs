// The app as a chat app shows it: the built file in the MCP Apps reference host, in a real browser.
// The world behind the host is a stand-in (stand-in-world.mjs says why).
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { build } from "vite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { serveReferenceHost } from "./reference-host.mjs";
import { GAME, PERSONAL, PLAYER, standInWorld } from "./stand-in-world.mjs";

const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const PHOTO = {
  name: "kite.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
    "base64",
  ),
};
const PHONE = { width: 390, height: 844 };
const YES = "Yes, send this photo";
const BRING = "Yes, bring it into the world";

let world;
let host;
/** Its camera and microphone are fakes, and its user always lets a page use them. */
let willing;
/** The same devices, and nobody who answers the browser's question. */
let unwilling;

beforeAll(async () => {
  await build({ root: `${import.meta.dirname}/..`, logLevel: "error" });
  world = await standInWorld();
  const fake = "--use-fake-device-for-media-stream";
  [host, willing, unwilling] = await Promise.all([
    serveReferenceHost(world.url),
    chromium.launch({ args: [fake, "--use-fake-ui-for-media-stream"] }),
    chromium.launch({ args: [fake] }),
  ]);
}, 60_000);
beforeEach(() => world.reset());
afterAll(async () => {
  await Promise.all([willing?.close(), unwilling?.close()]);
  await host?.close();
  await world?.close();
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

/** The types of an MP4 file's outermost boxes, in order. */
function boxes(bytes) {
  const found = [];
  for (let at = 0; at < bytes.length; at += bytes.readUInt32BE(at))
    found.push(bytes.toString("latin1", at + 4, at + 8));
  return found;
}

it.each(["light", "dark"])(
  "sends a photo by keyboard alone, on the player's yes, and brings it in on another (%s)",
  async (colorScheme) => {
    // The first two answers: the second leaves the app waiting before it asks again.
    world.checking = 2;
    const chat = await open("shared_media", PLAYER, { colorScheme });
    const { page, button } = chat;
    const focused = async (locator) => {
      for (let press = 0; press < 12; press += 1) {
        if (await locator.evaluate((node) => node === document.activeElement)) return;
        await page.keyboard.press("Tab");
      }
      throw new Error("The keyboard never reached it");
    };
    await chat.said("Nothing is sent yet.");
    await chat.sound();
    await chat.picker.focus();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.keyboard.press("Enter"),
    ]);
    await chooser.setFiles(PHOTO);

    // Entry 2: the world's own notice, and nothing sent before the yes.
    await chat.title("Send this photo?");
    const { seenBy, checkedBy, deleting, version } = world.notice;
    for (const words of [seenBy, ...checkedBy.map(({ service }) => service), deleting])
      await chat.app.getByText(words).waitFor();
    await chat.sound();
    expect(world.calls.map(({ name }) => name)).toEqual(["shared_media"]);
    await focused(button(YES));
    await page.keyboard.press("Enter");

    await chat.title("Checking your photo");
    await chat.title("Your photo passed");
    expect(world.files()).toEqual([PHOTO.buffer]);
    const { args } = world.named("shared_media_send")[0];
    expect(args).toMatchObject({ ...PLAYER, kind: "photo", agree: version });
    await chat.app.getByText("A red kite.").waitFor();
    await chat.sound();
    expect(world.named("shared_bring")).toEqual([]);

    await focused(button(BRING));
    await page.keyboard.press("Enter");
    await chat.title("Your photo is in the world");
    await chat.sound();
    const [{ args: brought }, ...more] = world.named("shared_bring");
    expect([brought.token, more]).toEqual([PLAYER.token, []]);

    // Entries 1 and 4: the app itself asked no address for anything; the host alone called the world.
    expect(chat.fromApp()).toEqual([]);
    expect(chat.origins()).toEqual(new Set([...host.origins, world.origin]));
    expect(await chat.app.locator("body").innerHTML()).not.toContain(PLAYER.token);
    await chat.close();
  },
);

it("makes a recording where the microphone is granted, and sends it as an M4A into a private game", async () => {
  world.permissions = { camera: {}, microphone: {} };
  const chat = await open("game_media", GAME, { viewport: { width: 320, height: 640 } });
  await chat.button("Record a sound").click();
  await chat.app.getByText("0:01").waitFor();
  await chat.sound();
  await chat.button("Stop recording").click();
  await chat.title("Send this recording?");
  await chat.sound();
  expect(world.files()).toEqual([]);
  await chat.button("Yes, send this recording").click();
  await chat.title("Your recording passed");
  const { args } = world.named("game_media_send")[0];
  expect(args).toMatchObject({ ...GAME, kind: "sound" });
  // What the media desk takes: one plain M4A, never the fragments a browser records.
  const [bytes] = world.files();
  expect(bytes.toString("latin1", 4, 12)).toBe("ftypisom");
  expect(boxes(bytes).toSorted()).toEqual(expect.arrayContaining(["ftyp", "mdat", "moov"]));
  expect(boxes(bytes)).not.toContain("moof");
  await chat.button(BRING).click();
  await chat.title("Your recording is in the world");
  expect(world.named("act")[0].args.action.kind).toBe("bring");
  await chat.close();
});

it("takes a photo where the camera is granted", async () => {
  world.permissions = { camera: {} };
  const chat = await open("shared_media", PLAYER);
  await chat.button("Take a photo").click();
  await chat.said("The camera is on.");
  expect(await chat.button("Record a sound").count()).toBe(0);
  await chat.sound();
  await chat.button("Take the photo").click();
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Your photo passed");
  expect(world.files()[0].subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  // Left out, it stays out.
  await chat.button("No, leave it out").click();
  await chat.title("Your photo stays out of the world");
  expect(world.named("shared_bring")).toEqual([]);
  await chat.close();
});

it("says why a file was refused, in the world's words, and offers no way in", async () => {
  world.verdict = PERSONAL;
  const chat = await open("shared_media", PLAYER);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Your photo was refused");
  await chat.said(PERSONAL);
  await chat.sound();
  expect(await chat.button(BRING).count()).toBe(0);
  await chat.button("Choose another").click();
  await chat.picker.waitFor();
  await chat.close();
});

it("asks again when the world's notice changed before the yes", async () => {
  const chat = await open("shared_media", PLAYER);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  world.rewrite("Everyone in the world.");
  await chat.button(YES).click();
  await chat.said("The world's notice has changed");
  await chat.app.getByText("Everyone in the world.").waitFor();
  expect(world.files()).toEqual([]);
  await chat.button(YES).click();
  await chat.title("Your photo passed");
  await chat.close();
});

it("hides a camera the chat app didn't grant, and takes the choice away when the player's device refuses it", async () => {
  const ungranted = await open("shared_media", PLAYER);
  await ungranted.picker.waitFor();
  expect(await ungranted.app.locator("button").count()).toBe(0);
  await ungranted.close();

  world.permissions = { camera: {} };
  const chat = await open("shared_media", PLAYER, { browser: unwilling });
  await chat.button("Take a photo").click();
  await chat.said("The camera can't be used here.");
  expect(await chat.button("Take a photo").count()).toBe(0);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Your photo passed");
  expect(world.files()).toEqual([PHOTO.buffer]);
  await chat.close();
});

it("says so plainly in a chat app that can't send a file, with nothing dead to press", async () => {
  const chat = await open("shared_media", PLAYER, { query: "&withhold=tools" });
  await chat.said("This chat app can't send a file from here.");
  expect(await chat.app.locator("button, input, a").count()).toBe(0);
  await chat.sound();
  await chat.close();

  // One that says it can, and loses the file on the way.
  world.loses = true;
  const losing = await open("shared_media", PLAYER);
  await losing.picker.setInputFiles(PHOTO);
  await losing.title("Send this photo?");
  await losing.button(YES).click();
  await losing.said("This chat app couldn't send the photo, so the world has nothing.");
  expect(world.files()).toEqual([]);
  await losing.close();
});
