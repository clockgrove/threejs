import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  root,
  runtimeRequest,
  serveShell,
  withLocalWorld,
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

async function journey(run) {
  const code = await withLocalWorld(
    { seed: "selection", scenario: "conversations" },
    async (world) => {
      const previous = process.env.CLOCKGROVE_WORLD_SHELL;
      process.env.CLOCKGROVE_WORLD_SHELL = path.join(root, "worlds/fixture/reference/shell.json");
      let shell;
      let browser;
      try {
        shell = await serveShell(world);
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
        const page = await browser.newPage();
        const request = async (action, fields) => {
          const response = await runtimeRequest(
            world,
            "/v1/runtime/conversations/" + action,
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
        await run({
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
        });
      } finally {
        if (previous === undefined) delete process.env.CLOCKGROVE_WORLD_SHELL;
        else process.env.CLOCKGROVE_WORLD_SHELL = previous;
        await browser?.close();
        await shell?.close();
      }
    },
  );
  expect(code).toBe(0);
}

it("preserves direct append, list order and the running turn's cancellation target", async () => {
  await journey(
    async ({ page, button, picker, messages, alpha, beta, choose, send, transcript }) => {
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
    },
  );
});

it("isolates replies, reads and management across conversation switches", async () => {
  await journey(
    async ({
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
    }) => {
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
        if (action === "title")
          await page.getByLabel("Title", { exact: true }).fill("Renamed Beta");
        const response = page.waitForResponse("**/v1/runtime/conversations/" + action);
        await button(label).click();
        const result = await response;
        expect(result.request().postDataJSON().sessionId).toBe(beta);
        expect(result.ok()).toBe(true);
        if (action === "title")
          await expect
            .poll(() => picker.locator("option:checked").textContent())
            .toBe("Renamed Beta");
        if (action === "archive") {
          await button("Unarchive").click();
          await button("Archive").waitFor();
        }
      }
      await expect.poll(() => picker.inputValue()).toBe(alpha);
      expect(await picker.locator("option").allTextContents()).toEqual(["Alpha"]);
    },
  );
});
