import { chromium } from "playwright";
import { expect, it } from "vitest";
import { BRING, BUDGET, join, mediaApp, PHOTO, YES } from "./media-app.mjs";

const setup = mediaApp((options) => chromium.launch(options));

/** The types of an MP4 file's outermost boxes, in order. */
function boxes(bytes) {
  const found = [];
  for (let at = 0; at < bytes.length; at += bytes.readUInt32BE(at))
    found.push(bytes.toString("latin1", at + 4, at + 8));
  return found;
}

it("forgets the player when the chat app gives it another, and when it is closed", async () => {
  const { open, player, world, client } = setup();
  const other = await join(client, "Alex");

  const chat = await open("play_media", player);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.tell({ method: "ui/notifications/tool-input", params: { arguments: other } });
  await chat.title("Send a photo or recording");
  expect(await chat.app.locator("figure").count()).toBe(0);
  const answer = await client.callTool({ name: "play_media", arguments: other });
  await chat.tell({ method: "ui/notifications/tool-result", params: answer });
  await chat.said("Nothing is sent yet.");
  const before = world.calls.length;
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.said(BUDGET);
  const since = world.calls.slice(before);
  expect(since.map(({ name }) => name)).toEqual(["play_media", "play_media_send"]);
  expect(since.every(({ args }) => args.token === other.token)).toBe(true);

  await chat.tell({ id: "closing", method: "ui/resource-teardown", params: {} });
  await chat.said("This is closed.");
  expect(await chat.app.locator("button, input, figure").count()).toBe(0);
  expect(world.calls.length).toBe(before + since.length);
  await chat.close();
});

it("makes a recording where the microphone is granted, and sends it as an M4A into the world", async () => {
  const { open, player, world } = setup();

  world.permissions = { camera: {}, microphone: {} };
  const chat = await open("play_media", player, { viewport: { width: 320, height: 640 } });
  await chat.button("Record a sound").click();
  await chat.app.getByText("0:01").waitFor();
  await chat.sound();
  await chat.button("Stop recording").click();
  await chat.title("Send this recording?");
  await chat.sound();
  expect(world.files()).toEqual([]);
  await chat.button("Yes, send this recording").click();
  await chat.title("Your recording was refused");
  const { args } = world.named("play_media_send")[0];
  expect(args.token === player.token).toBe(true);
  expect(args).toMatchObject({ kind: "sound" });
  // What the world takes: one plain M4A, never the fragments a browser records.
  const [bytes] = world.files();
  expect(bytes.toString("latin1", 4, 12)).toBe("ftypisom");
  expect(boxes(bytes).toSorted()).toEqual(expect.arrayContaining(["ftyp", "mdat", "moov"]));
  expect(boxes(bytes)).not.toContain("moof");
  await chat.said(BUDGET);
  expect(await chat.button(BRING).count()).toBe(0);
  await chat.close();
});

it("takes a photo where the camera is granted", async () => {
  const { open, player, world } = setup();

  world.permissions = { camera: {} };
  const chat = await open("play_media", player);
  await chat.button("Take a photo").click();
  await chat.said("The camera is on.");
  expect(await chat.button("Record a sound").count()).toBe(0);
  await chat.sound();
  await chat.button("Take the photo").click();
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Your photo was refused");
  expect(world.files()[0].subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  await chat.said(BUDGET);
  expect(world.named("play_act")).toEqual([]);
  await chat.close();
});

it("hides a camera the chat app didn't grant, and takes the choice away when the player's device refuses it", async () => {
  const { open, player, world, unwilling } = setup();

  const ungranted = await open("play_media", player);
  await ungranted.picker.waitFor();
  expect(await ungranted.app.locator("button").count()).toBe(0);
  await ungranted.close();

  world.permissions = { camera: {} };
  const chat = await open("play_media", player, { browser: unwilling });
  await chat.button("Take a photo").click();
  await chat.said("The camera can't be used here.");
  expect(await chat.button("Take a photo").count()).toBe(0);
  await chat.picker.setInputFiles(PHOTO);
  await chat.title("Send this photo?");
  await chat.button(YES).click();
  await chat.title("Your photo was refused");
  expect(world.files()).toEqual([PHOTO.buffer]);
  await chat.close();
});

it("says so plainly in a chat app that can't send a file, with nothing dead to press", async () => {
  const { open, player, world } = setup();

  const chat = await open("play_media", player, { query: "&withhold=tools" });
  await chat.said("This chat app can't send a file from here.");
  expect(await chat.app.locator("button, input, a").count()).toBe(0);
  await chat.sound();
  await chat.close();

  // One that says it can, and loses the file on the way.
  const losing = await open("play_media", player);
  await losing.page.route(world.url, (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON().params?.name === "play_media_send")
      return route.abort();
    return route.continue();
  });
  await losing.picker.setInputFiles(PHOTO);
  await losing.title("Send this photo?");
  await losing.button(YES).click();
  await losing.said("This chat app couldn't send the photo, so the world has nothing.");
  expect(world.files()).toEqual([]);
  expect(world.calls.map(({ name }) => name)).toEqual([
    "play_media",
    "play_media",
    "play_media",
    "play_media",
  ]);
  await losing.close();
});
