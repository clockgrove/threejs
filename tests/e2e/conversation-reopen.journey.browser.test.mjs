import { chromium } from "playwright";
import { expect, it } from "vitest";
import { conversationPanel, hold, read, talk } from "../support/conversation-panel.mjs";

conversationPanel((options) => chromium.launch(options));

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
