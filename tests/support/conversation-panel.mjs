import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import {
  reserveShellPort,
  root,
  runtimeRequest,
  serveShell,
  startLocalWorld,
  worldRoute,
} from "../support/local-world.mjs";

export const talk = "**/v1/runtime/talk";
export const read = "**/v1/runtime/conversations/read";

// Hold just the next matching request so the picker can still load another conversation.
export async function hold(page, url) {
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

export function conversationPanel(launch) {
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
    browser = await launch({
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
}
