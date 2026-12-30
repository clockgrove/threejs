import path from "node:path";
import { chromium } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  canonicalNode,
  reserveShellPort,
  root,
  runtimeRequest,
  serveShell,
  startLocalWorld,
  worldRoute,
} from "../support/local-world.mjs";

let world;
let shell;
let browser;
const keeper = "fixture.keeper";
const gate = "fixture.fence-gate";
const empty = "No recorded decision in this entity's history.";
const unavailable = "History unavailable. Try again.";

function advanceCommand(scope, key, targetTime, expected) {
  const { tenantId, worldId, timelineId } = scope;
  return {
    schemaVersion: 1,
    commandId: key,
    type: "world.advance",
    target: { version: 1, tenantId, worldId, timelineId, kind: "world", id: worldId },
    expected: { partitionRevision: expected },
    issuedAt: new Date().toISOString(),
    context: { version: 1, correlationId: `correlation-${key}`, requestId: key },
    attribution: { effectiveActorId: "integration-test", causalRootActionId: `action-${key}` },
    payload: { schemaVersion: 1, targetTime, maxInputs: 1024, maxEvents: 4096 },
  };
}

async function advance() {
  const { scope, owner } = world;
  const { body } = await runtimeRequest(
    world,
    "/v1/runtime/entity",
    { version: 1, ...scope, objectId: keeper },
    owner.credential,
  );
  const command = advanceCommand(
    scope,
    `history-${body.revision}`,
    BigInt(body.simulationTime) + 1000n,
    BigInt(body.revision),
  );
  const result = await runtimeRequest(
    world,
    "/v1/runtime/commands",
    {
      schemaVersion: 1,
      ...scope,
      routingEpoch: "1",
      authorityEpoch: "1",
      command: canonicalNode(command),
    },
    owner.credential,
  );
  expect(result.status).toBe(200);
}

beforeAll(async () => {
  world = await startLocalWorld({ shellPort: await reserveShellPort(), seed: "history" });
  await advance();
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
    args: ["--disable-webgl", "--disable-webgl2", "--disable-blink-features=WebGPU"],
  });
});
afterAll(async () => {
  await browser?.close();
  await shell?.close();
  if (world) expect(await world.stop()).toBe(0);
});

// Fail on the false empty-history message as soon as it appears.
async function expectNonEmptyResult(page, expected) {
  const missing = page.getByText(empty, { exact: true });
  await expected.or(missing).waitFor();
  expect(await missing.isVisible(), empty).toBe(false);
}

async function select({ onTestFinished }, { full = false, onCursor } = {}) {
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  const reads = [];
  let decision;
  await page.route("**/v1/runtime/entity", async (route) => {
    const { cursor, objectId } = route.request().postDataJSON();
    if (objectId !== keeper) return route.continue();
    reads.push(cursor);
    if (cursor) {
      const status = await onCursor?.();
      if (status)
        return route.fulfill({
          status,
          json: {},
          headers: { "access-control-allow-origin": shell.url },
        });
      return route.continue();
    }
    if (reads.length > 1) return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const { history } = json;
    decision = history.actions.find((action) => action.decision);
    // Limit the first page to one real action. The world serves every subsequent page.
    if (!full) {
      const [first] = history.actions;
      history.actions = [first];
      history.beforeSequence = first.partitionSequence;
    }
    await route.fulfill({ response, json });
  });
  await page.goto(shell.url + worldRoute(world.scope));
  await page.getByLabel("Local session credential").fill(world.player.credential);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Sign in").click();
  await button(keeper).press("Enter");
  await page.getByText("Recent authorized actions", { exact: true }).waitFor();
  const why = () => button("Why").click();
  const opened = () =>
    expectNonEmptyResult(
      page,
      page.getByRole("heading", { name: `Recorded Why: ${decision.commandId}`, exact: true }),
    );
  return { page, button, reads, why, opened, decision };
}

it("recovers a moved revision at the original boundary", async (context) => {
  const { why, opened, reads, button, page, decision } = await select(context);
  await advance();
  await why();
  await opened();
  expect(reads).toHaveLength(4);
  expect(reads[2]).toBeUndefined();
  expect(reads[3].beforeSequence).toBe(reads[1].beforeSequence);
  expect(BigInt(reads[3].observedRevision)).toBeGreaterThan(BigInt(reads[1].observedRevision));
  await button("Close Why").click();
  await button("Earlier authorized actions").click();
  await page.getByText(`event ${decision.eventId};`, { exact: false }).waitFor();
});

it("retries a temporary failure on the next press", async (context) => {
  let attempts = 0;
  const { page, why, opened } = await select(context, {
    onCursor: () => (++attempts === 1 ? 503 : undefined),
  });
  await why();
  await expectNonEmptyResult(page, page.getByText(unavailable, { exact: true }));
  await why();
  await opened();
  expect(await page.getByText(unavailable).count()).toBe(0);
});

it("clears the observation on refused history", async (context) => {
  const { page, why } = await select(context, { onCursor: () => 403 });
  await why();
  await expectNonEmptyResult(page, page.getByLabel("Local session credential"));
  expect(await page.locator("#rw-observation-status").textContent()).toContain(
    "Authorization lost",
  );
  expect(await page.getByRole("region", { name: "Interactions" }).count()).toBe(0);
});

it("reports only exhausted history as empty", async (context) => {
  // A different 409 is a failure, not evidence of either a moved revision or an empty history.
  const { page, why, button, reads } = await select(context, { onCursor: () => 409 });
  await why();
  await expectNonEmptyResult(page, page.getByText(unavailable, { exact: true }));
  expect(reads).toHaveLength(2);
  await button(gate).press("Enter");
  await page.getByText("No authorized actions in this page.").waitFor();
  expect(await page.getByText(unavailable).count()).toBe(0);
  expect(await page.getByText(empty).count()).toBe(0);
  await why();
  await page.getByText(empty, { exact: true }).waitFor();
});

it("leaves a replacement entity alone after a delayed failure", async (context) => {
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { page, why, button } = await select(context, {
    onCursor: () => {
      pending.resolve();
      return release.promise;
    },
  });
  await why();
  await pending.promise;
  await button(gate).press("Enter");
  await page.getByText("No authorized actions in this page.").waitFor();
  const finished = page.waitForResponse((response) => response.status() === 503);
  release.resolve(503);
  await (await finished).finished();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await page.locator("#rw-recorded-why").count()).toBe(0);
  expect(await page.getByRole("region", { name: "Interactions" }).getByRole("status").count()).toBe(
    0,
  );
});

it("bounds recovery under continuous commits", async (context) => {
  const { page, why, reads } = await select(context, { onCursor: advance });
  await why();
  await expectNonEmptyResult(page, page.getByText(unavailable, { exact: true }));
  expect(reads).toHaveLength(4);
});

it("opens a first page decision without another entity request", async (context) => {
  const { why, opened, reads } = await select(context, { full: true });
  await why();
  await opened();
  expect(reads).toEqual([undefined]);
});
