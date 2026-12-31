import { chromium } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startLocalWorld } from "../../../tests/support/local-world.mjs";
import { World } from "../src/world.ts";
import { BRING, BUDGET, env, join, mediaApp, PHOTO, YES } from "./media-app.mjs";
import { connectPlayer } from "./player.mjs";

const setup = mediaApp((options) => chromium.launch(options));
let off;
let previousWorld;
beforeAll(async () => {
  [off, previousWorld] = await Promise.all([
    startLocalWorld({
      seed: "off",
      example: "fixture",
      env: { ...process.env, PLAYER_MEDIA: "" },
    }),
    startLocalWorld({ seed: "previous", example: "fixture", env }),
  ]);
});
afterAll(async () => {
  const codes = await Promise.all([off?.stop(), previousWorld?.stop()]);
  expect(codes).toEqual([0, 0]);
});
async function noticeFor(client, player) {
  const status = await client.callTool({ name: "play_media", arguments: player });
  return status.structuredContent.notice;
}

it("shows the local world's upload refusal and sends file and bring requests through its player tools", async () => {
  const { open, world } = setup();
  const client = await connectPlayer(off, off.player.credential);
  try {
    world.client = client;
    const player = await join(client, "Robin");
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
  } finally {
    await client.close();
  }
});

it.each(["light", "dark"])(
  "sends a photo by keyboard alone, on the player's yes, and shows the world’s refusal (%s)",
  async (colorScheme) => {
    const { open, world, player, host, client } = setup();
    const notice = await noticeFor(client, player);
    const chat = await open("play_media", player, { colorScheme });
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
    const { seenBy, checkedBy, deleting, version } = notice;
    for (const words of [seenBy, ...checkedBy.map(({ service }) => service), deleting])
      await chat.app.getByText(words).waitFor();
    await chat.sound();
    expect(world.calls.map(({ name }) => name)).toEqual(["play_media"]);
    await focused(button(YES));
    await page.keyboard.press("Enter");

    await chat.title("Your photo was refused");
    expect(world.files()).toEqual([PHOTO.buffer]);
    const { args } = world.named("play_media_send")[0];
    expect(args.token === player.token).toBe(true);
    expect(args).toMatchObject({ kind: "photo", agree: version });
    await chat.said(BUDGET);
    expect(await button(BRING).count()).toBe(0);
    await chat.sound();
    expect(world.named("play_act")).toEqual([]);

    await button("Choose another").click();
    await chat.picker.waitFor();
    // Entries 1 and 4: the app itself asked no address for anything; the host alone called the world.
    expect(chat.fromApp()).toEqual([]);
    expect(chat.origins()).toEqual(new Set([...host.origins, world.origin]));
    expect(await chat.app.locator("body").innerHTML()).not.toContain(player.token);
    await chat.close();
  },
);

it("gives the player's token back to the world's own tools and puts it nowhere else", async () => {
  const { open, player } = setup();
  const chat = await open("play_media", player);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.said(BUDGET);
  const frame = chat.page.frames().at(-1);
  const calls = [];
  for (const { method, params, ...rest } of await chat.heard()) {
    if (method === "tools/call") calls.push(params);
    else {
      // Nothing for the model, the chat, a link or a log, and the token in none of the rest.
      expect(method ?? "answer").toMatch(/^(?:answer|ui\/initialize|ui\/notifications\/.+)$/u);
      expect(JSON.stringify([params, rest])).not.toContain(player.token);
    }
  }
  expect(new Set(calls.map(({ name }) => name))).toEqual(
    new Set(["play_media", "play_media_send"]),
  );
  for (const { arguments: args } of calls) expect(args.token === player.token).toBe(true);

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
  expect(kept).not.toContain(player.token);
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

it("asks again when the world's notice changed before the yes", async () => {
  const { open, world, local } = setup();
  // Both authenticated connections use the same local player handle. Each
  // keeps its own credential when the host switches to the updated policy.
  const previous = await connectPlayer(previousWorld, previousWorld.player.credential);
  const current = await connectPlayer(local, local.player.credential);
  try {
    const original = await join(previous, "Robin");
    const updated = await join(current, "Robin");
    expect(original.token === updated.token).toBe(true);
    const old = await noticeFor(previous, original);
    const notice = await noticeFor(current, updated);
    expect(old.version).not.toBe(notice.version);
    world.client = previous;
    const chat = await open("play_media", original);
    await chat.picker.setInputFiles(PHOTO);
    await chat.title("Send this photo?");
    await chat.app.getByText(old.seenBy).waitFor();
    await chat.button(YES).click();
    await chat.said("This world doesn't take this kind of file.".replaceAll(original.token, "…"));
    await chat.button("Choose another").click();
    await chat.picker.setInputFiles(PHOTO);
    await chat.title("Send this photo?");
    await chat.app.getByText(old.seenBy).waitFor();
    const sent = world.files().length;
    expect(sent).toBe(1);

    world.client = current;
    await chat.button(YES).click();
    await chat.said("The world's notice has changed".replaceAll(updated.token, "…"));
    await chat.app.getByText(notice.seenBy).waitFor();
    expect(world.files()).toHaveLength(sent);
    await chat.button(YES).click();
    await chat.said(BUDGET.replaceAll(updated.token, "…"));
    expect(world.files()).toEqual([PHOTO.buffer, PHOTO.buffer]);
    await chat.close();
  } finally {
    await Promise.all([previous.close(), current.close()]);
  }
});
