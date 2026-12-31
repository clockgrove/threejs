// The app as a chat app shows it: the built file in the MCP Apps reference host, in a real browser.

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { build } from "vite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { startLocalWorld } from "../../../tests/support/local-world.mjs";
import { World } from "../src/world.ts";
import { appHost, OTHER, PERSONAL, PLAYER } from "./app-host.mjs";
import { connectPlayer } from "./player.mjs";
import { serveReferenceHost } from "./reference-host.mjs";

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
  local = await startLocalWorld({ seed: "send-media", example: "fixture" });
  client = await connectPlayer(local, local.player.credential);
  world = await appHost(client);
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
  await client?.close();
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
        .evaluate((data) => document.querySelector("iframe").contentWindow.postMessage(data, "*"), {
          jsonrpc: "2.0",
          ...message,
        }),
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

it("shows the local world's upload refusal and sends file and bring requests through its player tools", async () => {
  const joined = await client.callTool({ name: "play_join", arguments: { name: "Robin" } });
  expect(joined.isError).toBeFalsy();
  const player = { token: joined.structuredContent.token };
  world.playerToken = player.token;
  const chat = await open("play_media", player);
  try {
    // The app redacts the player token even when it is an ordinary word.
    await chat.said("This world does not take files.".replaceAll(player.token, "…"));
    expect(await chat.picker.count()).toBe(0);
  } finally {
    await chat.close();
  }
  // Uploads are disabled on the stock world. Exercise the app's calls directly
  // through the same player connection without enabling paid file checks.
  const app = World.of(
    { callServerTool: (request, options) => client.callTool(request, undefined, options) },
    player,
  );
  await expect(
    app.send("photo", "0".repeat(64), PHOTO.buffer.toString("base64")),
  ).rejects.toMatchObject({
    code: "media_uploads_off",
    message: "This world does not take files.",
  });
  await expect(app.bring(crypto.randomUUID(), crypto.randomUUID())).rejects.toMatchObject({
    code: "absent",
    message: "You have no photo or recording that passed checks with that id.",
  });
});

// Scripted UI cases cover the consent and interruption states the local world
// cannot produce without uploading to third-party checking services.
it.each(["light", "dark"])(
  "sends a photo by keyboard alone, on the player's yes, and brings it in on another (%s)",
  async (colorScheme) => {
    // The first two answers: the second leaves the app waiting before it asks again.
    world.checking = 2;
    const chat = await open("play_media", PLAYER, { colorScheme });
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
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      chat.picker.press("Enter"),
    ]);
    await chooser.setFiles(PHOTO);

    // Entry 2: the world's own notice, and nothing sent before the yes.
    await chat.title("Send this photo?");
    const { seenBy, checkedBy, deleting, version } = world.notice;
    for (const words of [seenBy, ...checkedBy.map(({ service }) => service), deleting])
      await chat.app.getByText(words).waitFor();
    await chat.sound();
    expect(world.calls.map(({ name }) => name)).toEqual(["play_media"]);
    await focused(button(YES));
    await page.keyboard.press("Enter");

    await chat.title("Checking your photo");
    await chat.title("Your photo passed");
    expect(world.files()).toEqual([PHOTO.buffer]);
    const { args } = world.named("play_media_send")[0];
    expect(args).toMatchObject({ ...PLAYER, kind: "photo", agree: version });
    await chat.app.getByText("A red kite.").waitFor();
    await chat.sound();
    expect(world.named("play_act")).toEqual([]);

    await focused(button(BRING));
    await page.keyboard.press("Enter");
    await chat.title("Your photo is in the world");
    await chat.sound();
    const [{ args: brought }, ...more] = world.named("play_act");
    expect(brought.action.kind).toBe("bring");
    expect([brought.token, more]).toEqual([PLAYER.token, []]);

    // Entries 1 and 4: the app itself asked no address for anything; the host alone called the world.
    expect(chat.fromApp()).toEqual([]);
    expect(chat.origins()).toEqual(new Set([...host.origins, world.origin]));
    expect(await chat.app.locator("body").innerHTML()).not.toContain(PLAYER.token);
    await chat.close();
  },
);

it("gives the player's token back to the world's own tools and puts it nowhere else", async () => {
  const markup = '<img id="made" src="x" onerror="document.title = `run`">';
  world.rewrite(`Everyone. ${markup}`);
  world.words = `A kite. ${markup}`;
  const chat = await open("play_media", PLAYER);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.app.getByText(`Everyone. ${markup}`).waitFor();
  await chat.button(YES).click();
  await chat.title("Your photo passed");
  const frame = chat.page.frames().at(-1);
  // The world's words are words, never a part of the page.
  await chat.app.getByText(`A kite. ${markup}`).waitFor();
  expect(await chat.app.locator("#made").count()).toBe(0);
  expect(await frame.title()).not.toBe("run");
  await chat.button(BRING).click();
  await chat.title("Your photo is in the world");

  // A refusal that repeats the token is shown without it.
  world.verdict = `No photo from ${PLAYER.token} is taken.`;
  await chat.button("Send another").click();
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.said("No photo from … is taken.");

  const calls = [];
  for (const { method, params, ...rest } of await chat.heard()) {
    if (method === "tools/call") calls.push(params);
    else {
      // Nothing for the model, the chat, a link or a log, and the token in none of the rest.
      expect(method ?? "answer").toMatch(/^(?:answer|ui\/initialize|ui\/notifications\/.+)$/u);
      expect(JSON.stringify([params, rest])).not.toContain(PLAYER.token);
    }
  }
  expect(new Set(calls.map(({ name }) => name))).toEqual(
    new Set(["play_media", "play_media_send", "play_act"]),
  );
  for (const { arguments: args } of calls) expect(args.token).toBe(PLAYER.token);

  const kept = await frame.evaluate(() =>
    JSON.stringify([
      document.documentElement.outerHTML,
      location.href,
      document.cookie,
      { ...localStorage },
      { ...sessionStorage },
      Object.values(globalThis).filter((value) => typeof value === "string"),
    ]),
  );
  expect(kept).not.toContain(PLAYER.token);
  // The reference host lets an app reach its own origin; the app's own policy doesn't.
  const reached = await frame.evaluate(() =>
    fetch(`${location.origin}/sandbox.html`).then(
      () => "reached",
      () => "kept in",
    ),
  );
  expect(reached).toBe("kept in");
  await chat.close();
});

it("forgets the player when the chat app gives it another, and when it is closed", async () => {
  // The first player's check is still under way when the second comes.
  world.checking = 1000;
  const chat = await open("play_media", PLAYER);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Checking your photo");
  await chat.tell({ method: "ui/notifications/tool-input", params: { arguments: OTHER } });
  await chat.title("Send a photo or recording");
  expect(await chat.app.locator("figure").count()).toBe(0);
  const answer = { notice: world.notice, agreed: false, uploads: [] };
  await chat.tell({
    method: "ui/notifications/tool-result",
    params: { content: [{ type: "text", text: JSON.stringify(answer) }] },
  });
  await chat.said("Nothing is sent yet.");
  const before = world.calls.length;
  // Longer than the app waits before it asks about a check again.
  await chat.page.waitForTimeout(4_000);
  expect(world.calls.length).toBe(before);
  await chat.title("Send a photo or recording");

  world.checking = 0;
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Your photo passed");
  const since = world.calls.slice(before);
  expect(since.map(({ args }) => args.token)).toEqual(since.map(() => OTHER.token));

  await chat.tell({ id: "closing", method: "ui/resource-teardown", params: {} });
  await chat.said("This is closed.");
  expect(await chat.app.locator("button, input, figure").count()).toBe(0);
  expect(world.calls.length).toBe(before + since.length);
  await chat.close();
});

it("makes a recording where the microphone is granted, and sends it as an M4A into the world", async () => {
  world.permissions = { camera: {}, microphone: {} };
  const chat = await open("play_media", PLAYER, { viewport: { width: 320, height: 640 } });
  await chat.button("Record a sound").click();
  await chat.app.getByText("0:01").waitFor();
  await chat.sound();
  await chat.button("Stop recording").click();
  await chat.title("Send this recording?");
  await chat.sound();
  expect(world.files()).toEqual([]);
  await chat.button("Yes, send this recording").click();
  await chat.title("Your recording passed");
  const { args } = world.named("play_media_send")[0];
  expect(args).toMatchObject({ ...PLAYER, kind: "sound" });
  // What the world takes: one plain M4A, never the fragments a browser records.
  const [bytes] = world.files();
  expect(bytes.toString("latin1", 4, 12)).toBe("ftypisom");
  expect(boxes(bytes).toSorted()).toEqual(expect.arrayContaining(["ftyp", "mdat", "moov"]));
  expect(boxes(bytes)).not.toContain("moof");
  await chat.button(BRING).click();
  await chat.title("Your recording is in the world");
  expect(world.named("play_act")[0].args.action.kind).toBe("bring");
  await chat.close();
});

it("takes a photo where the camera is granted", async () => {
  world.permissions = { camera: {} };
  const chat = await open("play_media", PLAYER);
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
  expect(world.named("play_act")).toEqual([]);
  await chat.close();
});

it("says why a file was refused, in the world's words, and offers no way in", async () => {
  world.verdict = PERSONAL;
  const chat = await open("play_media", PLAYER);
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
  const chat = await open("play_media", PLAYER);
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
  const ungranted = await open("play_media", PLAYER);
  await ungranted.picker.waitFor();
  expect(await ungranted.app.locator("button").count()).toBe(0);
  await ungranted.close();

  world.permissions = { camera: {} };
  const chat = await open("play_media", PLAYER, { browser: unwilling });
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
  const chat = await open("play_media", PLAYER, { query: "&withhold=tools" });
  await chat.said("This chat app can't send a file from here.");
  expect(await chat.app.locator("button, input, a").count()).toBe(0);
  await chat.sound();
  await chat.close();

  // One that says it can, and loses the file on the way.
  world.loses = true;
  const losing = await open("play_media", PLAYER);
  await losing.picker.setInputFiles(PHOTO);
  await losing.title("Send this photo?");
  await losing.button(YES).click();
  await losing.said("This chat app couldn't send the photo, so the world has nothing.");
  expect(world.files()).toEqual([]);
  await losing.close();
});
