import path from "node:path";
import { chromium } from "playwright";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  reserveShellPort,
  root,
  runtimeRequest,
  serveShell,
  startLocalWorld,
  worldRoute,
} from "../support/local-world.mjs";

const talk = "**/v1/runtime/talk";
const read = "**/v1/runtime/conversations/read";

// Hold just the next matching request so the picker can still load another conversation.
async function hold(page, url) {
  const pending = Promise.withResolvers();
  await page.route(url, (route) => pending.resolve(route), { times: 1 });
  return async () => {
    const route = await pending.promise;
    await route.continue();
    await (await route.request().response()).finished();
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  };
}

let world;
let shell;
let browser;
beforeAll(async () => {
  world = await startLocalWorld({
    shellPort: await reserveShellPort(),
    seed: "selection",
    scenario: "conversations",
  });
  const previous = process.env.CLOCKGROVE_WORLD_SHELL;
  process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
  try {
    shell = await serveShell(world);
  } finally {
    if (previous === undefined) delete process.env.CLOCKGROVE_WORLD_SHELL;
    else process.env.CLOCKGROVE_WORLD_SHELL = previous;
  }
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
});
afterAll(async () => {
  await browser?.close();
  await shell?.close();
  if (world) expect(await world.stop()).toBe(0);
});

beforeEach(async (context) => {
  const page = await browser.newPage();
  const request = async (action, fields) => {
    const response = await runtimeRequest(
      world,
      `/v1/runtime/conversations/${action}`,
      { version: 1, ...world.scope, ...fields },
      world.player.credential,
    );
    expect(response.status).toBe(200);
    return response.body;
  };
  const create = async (title) =>
    (await request("create", { actorId: "fixture.keeper", title })).sessionId;
  const alpha = await create("Alpha");
  const beta = await create("Beta");
  await page.goto(shell.url + worldRoute(world.scope));
  await page.getByLabel("Local session credential").fill(world.player.credential);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Sign in").click();
  await button("fixture.keeper").press("Enter");
  await button("Talk").click();
  const panel = page.getByRole("region", { name: "Private conversation" });
  const picker = panel.getByRole("combobox", { name: /^Conversation/u });
  const manage = panel.getByText("Manage conversation", { exact: true });
  const messages = panel.locator(".rw-bubble p:first-of-type");
  const choose = async (id) => {
    await picker.selectOption(id);
    await manage.waitFor();
  };
  const send = async (text) => {
    await page.getByLabel("Message Keeper…", { exact: true }).fill(text);
    await button("Send").click();
  };
  await manage.waitFor();
  await choose(beta);
  await send("Beta message");
  await panel.getByText("Completed", { exact: true }).waitFor();
  const transcript = async (sessionId) =>
    (await request("read", { sessionId })).messages.map((m) => m.text);
  const betaText = await transcript(beta);
  await choose(alpha);

  context.panel = {
    page,
    button,
    picker,
    manage,
    messages,
    alpha,
    beta,
    choose,
    send,
    transcript,
    betaText,
  };
  return async () => {
    await page.close();
    const { sessions } = await request("list", { actorId: "fixture.keeper" });
    for (const { sessionId } of sessions)
      if (sessionId === alpha || sessionId === beta) await request("delete", { sessionId });
  };
});

it("preserves direct append, list order and the running turn's cancellation target", async ({
  panel,
}) => {
  const { page, button, picker, messages, alpha, beta, choose, send, transcript } = panel;
  const reads = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/conversations/read")) reads.push(req.postDataJSON().sessionId);
  });
  expect(await picker.locator("option").first().getAttribute("value")).toBe(beta);
  await send("Direct");
  await page.getByText("Completed", { exact: true }).waitFor();
  expect(await messages.allTextContents()).toEqual(await transcript(alpha));
  expect(reads).toEqual([]);
  expect(await picker.locator("option").first().getAttribute("value")).toBe(alpha);
  const queued = page.waitForRequest(talk);
  const release = await hold(page, talk);
  await send("Still running");
  const { messageId } = (await queued).postDataJSON();
  await choose(beta);
  expect(await button("Send").isDisabled()).toBe(true);
  expect(await button("Cancel turn").count()).toBe(0);
  await choose(alpha);
  const cancel = page.waitForRequest("**/v1/runtime/turns/cancel");
  await button("Cancel turn").click();
  expect((await cancel).postDataJSON()).toMatchObject({ sessionId: alpha, messageId });
  await release();
});

it("isolates replies, reads and management across conversation switches", async ({ panel }) => {
  const {
    page,
    button,
    picker,
    manage,
    messages,
    alpha,
    beta,
    choose,
    send,
    transcript,
    betaText,
  } = panel;
  const checkBeta = async () => {
    expect(await picker.inputValue()).toBe(beta);
    expect(await messages.allTextContents()).toEqual(betaText);
  };
  const lateReply = async (text) => {
    const release = await hold(page, talk);
    await send(text);
    await choose(beta);
    await release();
    await expect.poll(() => button("Send").isEnabled()).toBe(true);
    await checkBeta();
    expect(await picker.locator("option").first().getAttribute("value")).toBe(alpha);
  };
  await lateReply("Alpha message");
  const load = await hold(page, read);
  await picker.selectOption(alpha);
  expect(await messages.count()).toBe(0);
  expect(await manage.count()).toBe(0);
  await load();
  await manage.waitFor();
  const alphaText = await transcript(alpha);
  expect(alphaText).toHaveLength(2);
  expect(await messages.allTextContents()).toEqual(alphaText);

  await choose(beta);
  await page.route(
    read,
    (route) =>
      route.continue({
        postData: JSON.stringify({ ...route.request().postDataJSON(), limit: 1 }),
      }),
    { times: 1 },
  );
  await choose(alpha);
  const more = await hold(page, read);
  await button("Load more").click();
  await choose(beta);
  await more();
  await checkBeta();

  // Lose the stream after the world has answered. The SDK recovers via status and re-reads.
  await choose(alpha);
  await page.route(
    talk,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  const recovery = page.waitForRequest(read);
  const settle = await hold(page, read);
  await send("Recover");
  expect((await recovery).postDataJSON().sessionId).toBe(alpha);
  await choose(beta);
  const refreshed = page.waitForResponse("**/v1/runtime/conversations/list");
  await settle();
  await (await refreshed).finished();
  await expect.poll(() => button("Send").isEnabled()).toBe(true);
  await checkBeta();

  for (const [label, action] of [
    ["Rename", "title"],
    ["Archive", "archive"],
    ["Delete conversation", "delete"],
  ]) {
    await choose(alpha);
    await lateReply(label);
    await manage.click();
    if (action === "title") await page.getByLabel("Title", { exact: true }).fill("Renamed Beta");
    const response = page.waitForResponse(`**/v1/runtime/conversations/${action}`);
    await button(label).click();
    const result = await response;
    expect(result.request().postDataJSON().sessionId).toBe(beta);
    expect(result.ok()).toBe(true);
    if (action === "title")
      await expect.poll(() => picker.locator("option:checked").textContent()).toBe("Renamed Beta");
    if (action === "archive") {
      await button("Unarchive").click();
      await button("Archive").waitFor();
    }
  }
  await expect.poll(() => picker.inputValue()).toBe(alpha);
  await expect.poll(() => picker.locator("option").allTextContents()).toEqual(["Alpha"]);
});

it("reconciles a pending reply with the reopened transcript", async ({ panel }) => {
  const { page, button, messages, alpha, beta, choose, send, transcript } = panel;
  await send("First pair");
  await page.getByText("Completed", { exact: true }).waitFor();
  const first = await transcript(alpha);
  // Keep interception active while the one-shot Talk handler waits for the next read.
  await page.route(read, (route) => route.continue());
  // Hold the stream until the reopened read has seen the world's committed messages.
  const reopen = async (text, limit) => {
    const committed = Promise.withResolvers();
    const deliver = Promise.withResolvers();
    await page.route(
      talk,
      async (route) => {
        const response = await route.fetch();
        committed.resolve();
        await deliver.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await send(text);
    await choose(beta);
    await committed.promise;
    if (limit)
      await page.route(
        read,
        (route) =>
          route.continue({
            postData: JSON.stringify({ ...route.request().postDataJSON(), limit }),
          }),
        { times: 1 },
      );
    await choose(alpha);
    deliver.resolve();
    await expect.poll(() => button("Send").isEnabled()).toBe(true);
  };
  await reopen("After the first page", 1);
  expect(await messages.allTextContents()).toEqual(first.slice(0, 1));
  await button("Load more").click();
  await button("Load more").waitFor({ state: "hidden" });
  expect(await messages.allTextContents()).toEqual(await transcript(alpha));

  await reopen("Already in the transcript");
  const stored = await transcript(alpha);
  expect(stored).toHaveLength(6);
  expect(await messages.allTextContents()).toEqual(stored);
});

it("appends successive replies after a refused opening read", async ({ panel }) => {
  const { page, picker, messages, alpha, beta, choose, send, transcript } = panel;
  await choose(beta);
  let reads = 0;
  await page.route(read, (route) => {
    reads++;
    return route.abort();
  });
  await picker.selectOption(alpha);
  await page.getByText(/^Conversation refused:/u).waitFor();
  for (const text of ["After refusal", "Another message"]) {
    await send(text);
    await page.getByText("Completed", { exact: true }).waitFor();
    expect(await messages.allTextContents()).toEqual(await transcript(alpha));
  }
  expect(reads).toBe(1);
});

it("uses the reopened title and releases a queued reply when the read fails", async ({ panel }) => {
  const { page, picker, manage, messages, alpha, beta, choose, send, transcript } = panel;
  await page.route(read, (route) => route.continue());
  const release = await hold(page, talk);
  await send("Before refusal");
  await choose(beta);
  const opening = Promise.withResolvers();
  await page.route(read, (route) => opening.resolve(route), { times: 1 });
  await picker.selectOption(alpha);
  const route = await opening.promise;
  await release();
  await manage.click();
  const title = page.getByLabel("Title", { exact: true });
  expect(await title.inputValue()).toBe("Alpha");
  await title.fill("Draft title");
  await route.abort();
  await page.getByText(/^Conversation refused:/u).waitFor();
  expect(await messages.allTextContents()).toEqual(await transcript(alpha));
  await send("After reopening");
  await page.getByText("After reopening", { exact: true }).waitFor();
  await page.getByText("Completed", { exact: true }).waitFor();
  expect(await title.inputValue()).toBe("Draft title");
});
