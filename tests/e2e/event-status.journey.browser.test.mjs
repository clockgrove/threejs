import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  canonicalNode,
  runtimeRequest,
  serveShell,
  withLocalWorld,
} from "../support/local-world.mjs";

const endpoint = "**/v1/runtime/world-status";

async function journey(run) {
  const exit = await withLocalWorld({ seed: "event-status" }, async (world) => {
    const shell = await serveShell(world);
    let browser;
    try {
      browser = await chromium.launch({ args: ["--disable-webgl"] });
      const page = await browser.newPage();
      await page.goto(shell.url);
      await page.getByLabel("Local session credential").fill(world.player.credential);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const observe = () =>
        page
          .getByLabel("World", { exact: true })
          .selectOption({ label: `${world.scope.worldId} / ${world.scope.spaceId}` });
      const timeline = page.getByRole("region", { name: "Timeline" });
      const feed = page.getByRole("region", { name: "Event feed" });
      const message = async (text) => {
        await feed.getByText(text, { exact: true }).waitFor();
        expect(await timeline.locator("h3 + p").textContent()).toBe(text);
        expect(await timeline.locator("h3").textContent()).toBe("Recent material events");
      };
      const unavailable = async () => {
        await message("Events unavailable.");
        await timeline.getByText("Clock unavailable", { exact: true }).waitFor();
      };
      const fail = (route) =>
        route.fulfill({ status: 503, headers: { "access-control-allow-origin": shell.url } });
      await run({ world, page, observe, timeline, feed, message, fail, unavailable });
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exit).toBe(0);
}

it("shows loading then unavailable in both views when the initial status returns 503", async () => {
  await journey(async ({ page, observe, message, fail, unavailable }) => {
    const pending = Promise.withResolvers();
    await page.route(endpoint, (route) => pending.resolve(route), { times: 1 });
    await observe();
    const route = await pending.promise;
    await message("Events loading.");
    await fail(route);
    await unavailable();
  });
});

async function rain(world, rainIntensity) {
  const { tenantId, worldId, timelineId } = world.scope;
  const key = `rain-${rainIntensity}`;
  const result = await runtimeRequest(
    world,
    "/v1/runtime/commands",
    {
      schemaVersion: 1,
      ...world.scope,
      routingEpoch: "1",
      authorityEpoch: "1",
      command: canonicalNode({
        schemaVersion: 1,
        commandId: key,
        type: "world.weather.set",
        target: { version: 1, tenantId, worldId, timelineId, kind: "world", id: worldId },
        expected: {},
        issuedAt: new Date().toISOString(),
        context: { version: 1, correlationId: `correlation-${key}`, requestId: key },
        attribution: { effectiveActorId: "event-status", causalRootActionId: `action-${key}` },
        payload: { schemaVersion: 2, rainIntensity },
      }),
    },
    world.owner.credential,
  );
  expect(result.status).toBe(200);
}

it("distinguishes empty from a failed later revision and restores the chosen event", async () => {
  await journey(async ({ world, page, observe, timeline, feed, message, fail, unavailable }) => {
    await observe();
    await message("No recent events.");
    const events = feed.locator(".rw-feed-text");
    await rain(world, 1000);
    await events.first().waitFor();
    const chosen = await events.first().textContent();
    await rain(world, 2000);
    await events.nth(1).waitFor();
    await timeline.getByRole("button", { name: "Earlier event" }).click();
    const step = timeline.locator("#rw-timeline-event");
    expect(await step.textContent()).toContain(`Event 1 of 2: Weather; ${chosen};`);
    await page.route(endpoint, fail);
    await rain(world, 3000);
    await unavailable();
    await page.unroute(endpoint, fail);
    await rain(world, 4000);
    await events.nth(3).waitFor();
    expect(await events.nth(3).textContent()).toBe(chosen);
    expect(await step.textContent()).toContain(`Event 1 of 4: Weather; ${chosen};`);
  });
});
