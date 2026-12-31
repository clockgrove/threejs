import { chromium } from "playwright";
import { expect, it } from "vitest";
import { conversationPanel, hold, read, talk } from "../support/conversation-panel.mjs";

conversationPanel((options) => chromium.launch(options));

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
