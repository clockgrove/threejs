import {
  type AnswerGrounding,
  decodeBrowserScope,
  decodeEntitySelection,
  decodeFlashbackMarks,
  decodeLivingScene,
  decodeRecordedWhy,
  emptyScene,
  type ObjectId,
} from "@clockgrove/client";
import { QueryObserver } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { WorldClockHud } from "../src/hud.js";
import { refusalText } from "../src/refusals.js";
import type { SceneSession } from "../src/scene-api.js";
import { sceneStatusText } from "../src/scene-projection.js";
import { useSceneStateProjection, WORLD_STATUS_REFRESH_MS } from "../src/scene-queries.js";
import { useSceneView, useWhyView } from "../src/scene-state.js";
import { TextSceneSurfaces } from "../src/text-scene.js";
import { sceneSession, selectionOf } from "./scene-socket-fixture.js";

const scope = decodeBrowserScope({
  tenantId: "tenant-q",
  worldId: "world-q",
  timelineId: "timeline-q",
  spaceId: "space-q",
});
const first = decodeEntitySelection(
  JSON.parse(
    '{"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q","version":1,"privacyClass":"public_scene","grounding":{"mode":"inspectable","groundedRevision":"10","citations":[{"kind":"state_fact","privacyClass":"public_scene","objectId":"a","path":"entity","revision":"10"}],"uncertainty":"none","sessionScope":{"scope":{"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q"},"sessionId":null}},"evidence":{"entity":"canonical","physical":"canonical","derived":"derived","history":"canonical"},"objectId":"a","revision":"10","simulationTime":"20","entity":{"objectId":"a","archetypeId":"resident","pose":{"frameId":"f","frameVersion":1,"coordinates":["1","2"]},"presentation":{"kind":"placeholder","label":"A"}},"physical":{"needs":null,"wellbeing":null,"plant":null,"resource":null,"shelter":null,"locationId":null,"selectedAction":null,"lifecycle":null},"derived":{"canonical":false,"simulationTime":"20","needs":null,"wellbeing":null,"plant":null},"history":{"observedRevision":"10","beforeSequence":"8","actions":[{"eventId":"e","actionId":"a","commandId":"c","type":"routine","partitionSequence":"9","simulationTime":"20","recordedAt":"2026-10-31T00:00:00.000Z"}]}}',
  ),
);
const second = decodeEntitySelection({
  ...first,
  objectId: "b",
  entity: { ...first.entity, objectId: "b" },
  grounding: {
    ...first.grounding,
    citations: first.grounding.citations.map((citation) => ({ ...citation, objectId: "b" })),
  },
});
const scene = decodeLivingScene({
  ...scope,
  version: 1,
  privacyClass: "public_scene",
  revision: "10",
  simulationTime: "20",
  weather: { rainIntensity: 0 },
  frames: JSON.parse(
    '[{"frameId":"f","version":1,"dimensions":2,"axes":{"axes":[{"name":"x","positiveDirection":"east"},{"name":"y","positiveDirection":"north"}]},"unit":{"name":"metre","fractionalDigits":0},"origin":["0","0"],"gravity":{"kind":"constant-vector","vector":["0","-1"]}}]',
  ),
  entities: [first.entity, second.entity],
});
const why = decodeRecordedWhy(
  JSON.parse(
    '{"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q","version":1,"privacyClass":"public_scene","grounding":{"mode":"canonical","groundedRevision":"10","citations":[],"uncertainty":"none","sessionScope":{"scope":{"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q"},"sessionId":null}},"evidence":{"receipt":"canonical","traces":"canonical","schedules":"canonical","links":"derived"},"entry":{"kind":"command"},"commandId":"c","actionId":"a","receiptStatus":"committed","traces":{"status":"redacted","drafts":[]},"schedules":[],"links":{"parents":["parent"],"children":["child"]}}',
  ),
);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
/**
 * Answers the next request with a reply given later. The SDK asks the credential provider for a
 * token before each request, so the request is sent a turn after `action`; it is awaited here, so
 * each reply goes to the request its action sent.
 */
/** A decoded value back on the wire, where its bigints (such as grounding revisions) are decimal strings. */
const wire = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
async function beginReply(action: () => void) {
  const pending = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  action();
  await vi.advanceTimersByTimeAsync(0);
  return async (value: unknown) => {
    pending.resolve(value instanceof Response ? value : Response.json(wire(value)));
    await vi.advanceTimersByTimeAsync(0);
  };
}
const reply = async (value: unknown, action: () => void) => (await beginReply(action))(value);
const Projection = ({ session }: { readonly session: SceneSession }) =>
  createElement("output", null, useSceneStateProjection(session).scene?.revision);
async function observing() {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
  const fixture = sceneSession();
  fixture.session.replace(scope);
  await fixture.deliver(scene);
  return fixture;
}

it("makes committed projection and entity query state authoritative, refreshing and continuing history", async () => {
  const { session } = await observing();
  const { queries } = session;
  const committed = session.getSnapshot();
  expect(committed.scene).toEqual(scene);
  expect([Object.keys(useSceneView.getState()), Object.keys(useWhyView.getState())]).toEqual([
    ["selected", "select"],
    ["commandId", "explain"],
  ]);
  const updated = { ...committed, scene: { ...scene, revision: "11" } };
  queries.setQueryData(["living-scene", "projection"], updated);
  expect(renderToStaticMarkup(createElement(Projection, { session }))).toBe("<output>11</output>");
  queries.setQueryData(["living-scene", "projection"], committed);
  const pending = await beginReply(() => session.select(first.objectId));
  expect(queries.getQueryState(session.getSelectionKey())?.status).toBe("pending");
  expect(session.getSelectionSnapshot().status).toBe("loading");
  await pending(first);
  expect(session.getSelectionSnapshot()).toEqual(selectionOf(first));
  const refreshed = decodeEntitySelection({
    ...first,
    revision: "11",
    grounding: {
      ...first.grounding,
      groundedRevision: 11n,
      citations: first.grounding.citations.map((citation) => ({ ...citation, revision: 11n })),
    },
    history: { ...first.history, observedRevision: "11" },
  });
  queries.setQueryData(session.getSelectionKey(), refreshed);
  expect(session.getSelectionSnapshot()).toEqual(selectionOf(refreshed));
  await reply(first, () => session.refreshSelection());
  expect(session.getSelectionSnapshot()).toEqual(selectionOf(first));
  await reply(refreshed, () => session.earlierActions());
  expect(JSON.parse(vi.mocked(fetch).mock.calls[2]?.[1]?.body?.toString() ?? "null")).toEqual(
    JSON.parse(
      '{"version":1,"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q","objectId":"a","cursor":{"observedRevision":"10","beforeSequence":"8"}}',
    ),
  );
  expect(session.getSelectionSnapshot()).toEqual(selectionOf(refreshed));
  await reply(new Response(null, { status: 503 }), () => session.refreshSelection());
  expect(queries.getQueryState(session.getSelectionKey())).toMatchObject({
    status: "error",
    data: undefined,
    error: { status: 503 },
  });
  expect(session.getSelectionSnapshot().status).toBe("unavailable");
  const stale = await beginReply(() => session.select(first.objectId));
  await reply(second, () => session.select(second.objectId));
  await stale(first);
  expect(session.getSelectionSnapshot()).toEqual(selectionOf(second));
  session.replace(undefined);
});

it("keeps Why query evidence and failures authoritative across close and history replacement", async () => {
  const { session } = await observing();
  const { queries } = session;
  await reply(first, () => session.select(first.objectId));
  const pending = await beginReply(() => session.explain(why.commandId));
  expect(queries.getQueryState(session.getWhyKey())?.status).toBe("pending");
  expect(session.getWhySnapshot().status).toBe("loading");
  await pending(why);
  expect(session.getWhySnapshot()).toEqual({
    commandId: why.commandId,
    status: "ready",
    value: why,
  });
  const unavailable = decodeRecordedWhy({ ...why, traces: { status: "unavailable", drafts: [] } });
  queries.setQueryData(session.getWhyKey(), unavailable);
  expect(session.getWhySnapshot().value).toEqual(unavailable);
  const closed = await beginReply(() => session.explain(why.commandId));
  session.explain(undefined);
  await closed(why);
  expect(session.getWhySnapshot().status).toBe("none");
  expect(queries.getQueryCache().findAll({ queryKey: ["living-scene", "why"] })).toEqual([]);
  const obsolete = await beginReply(() => session.explain(why.commandId));
  await reply(first, () => session.earlierActions());
  await reply(new Response(null, { status: 429 }), () => session.explain(why.commandId));
  await obsolete(new Response(null, { status: 401 }));
  expect(session.getWhySnapshot().status).toBe("refused");
  expect(queries.getQueryState(session.getWhyKey())).toMatchObject({
    status: "error",
    data: undefined,
    error: { status: 429 },
  });
  expect(session.getSnapshot().scene).toEqual(scene);
  await reply(new Response(null, { status: 503 }), () => session.explain(why.commandId));
  expect(session.getWhySnapshot().status).toBe("unavailable");
  session.replace(undefined);
});

/** A read answered in another space, its grounding scoped to that space. */
const inSpace = <T extends { readonly grounding: AnswerGrounding }>(value: T, spaceId: string) => {
  const { sessionScope } = value.grounding;
  return {
    ...value,
    spaceId,
    grounding: {
      ...value.grounding,
      sessionScope: { ...sessionScope, scope: { ...sessionScope.scope, spaceId } },
    },
  };
};

it("retires scope and credential lifetimes, refusal and sign-out without late interference", async () => {
  const fixture = await observing();
  const { session } = fixture;
  const { queries } = session;
  const keys = () =>
    queries
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey);
  const view = () => [
    session.getSnapshot().scene,
    session.getSelectionSnapshot().status,
    session.getWhySnapshot().status,
  ];
  for (const [status, nextScene] of [
    [401, scene],
    [403, decodeLivingScene({ ...scene, spaceId: "other" })],
  ] as const) {
    // The refusal below signs the player out; the player signs in again.
    fixture.signIn.enter("observer");
    session.replace(scope);
    const current = await fixture.deliver(scene);
    await reply(first, () => session.select(first.objectId));
    await reply(why, () => session.explain(why.commandId));
    const { tenantId, worldId, timelineId, spaceId } = nextScene;
    const late = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(late.promise);
    if (status === 401) session.select(first.objectId);
    else session.explain(why.commandId);
    // The request is sent once the provider gave its token.
    await vi.advanceTimersByTimeAsync(0);
    const closed = Promise.withResolvers<void>();
    Object.defineProperty(current.socket, "closed", { value: closed.promise });
    const oldClose = current.socket.onclose;
    session.replace(scope);
    session.replace({ tenantId, worldId, timelineId, spaceId });
    expect(view()).toEqual([undefined, "none", "none"]);
    closed.reject(new Error("retired socket close failed"));
    oldClose?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().status).toBe("connecting");
    await fixture.deliver(nextScene);
    const next = decodeEntitySelection(inSpace(second, spaceId));
    await reply(next, () => session.select(second.objectId));
    late.resolve(status === 401 ? Response.json(wire(first)) : new Response(null, { status: 403 }));
    current.deny();
    await vi.advanceTimersByTimeAsync(0);
    expect([session.getSnapshot().scene, session.getSelectionSnapshot()]).toEqual([
      nextScene,
      selectionOf(next),
    ]);
    await reply(inSpace(first, spaceId), () => session.select(first.objectId));
    await reply(inSpace(why, spaceId), () => session.explain(why.commandId));
    await reply(new Response(null, { status }), () =>
      status === 401 ? session.refreshSelection() : session.explain(why.commandId),
    );
    expect([session.getSnapshot().status, ...view()]).toEqual([
      "Authorization lost",
      undefined,
      "none",
      "none",
    ]);
    expect(keys()).toEqual([["living-scene", "projection"]]);
    // A refused credential signs the player out: the game's provider gives no token any more.
    expect(fixture.signIn.signedIn()).toBe(false);
  }
  fixture.signIn.enter("observer");
  session.replace(scope);
  await fixture.deliver(scene);
  const late = await beginReply(() => session.select(first.objectId));
  session.replace(undefined);
  await late(first);
  expect(view()).toEqual([undefined, "none", "none"]);
  expect(keys()).toEqual([["living-scene", "projection"]]);
  expect(sceneStatusText({ ...emptyScene, status: "Authorization lost" })).toBe(
    "unavailable. Authorization lost",
  );
});

it("sends the selected entity's marks read once, over the selection's idle query, and shows its moments", async () => {
  const { session } = await observing();
  await reply(first, () => session.select(first.objectId));
  const key = session.getMarksKey();
  expect(session.queries.getQueryState(key)).toMatchObject({
    status: "pending",
    fetchStatus: "idle",
  });
  const marks = decodeFlashbackMarks(
    JSON.parse(
      '{"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q","version":1,"privacyClass":"public_scene","target":{"objectId":"a"},"bounds":{"moments":16,"scanEvents":4000},"status":"read","scanned":{"from":"1","to":"9"},"reachesStart":true,"zones":[{"zoneId":"bark","host":{"kind":"object","objectId":"a"},"marks":1,"moments":[{"eventId":"e","commandId":"c","partitionSequence":"9","simulationTime":"20","kind":"interacted","actorId":"b","interactionId":"scratch","leftMark":true}],"more":0}]}',
    ),
  );
  const pending = await beginReply(() => session.loadMarks(key));
  session.loadMarks(key);
  await pending(marks);
  const calls = vi.mocked(fetch).mock.calls;
  expect(calls.map(([url]) => String(url).replace(/^.*(?=\/v1\/)/, ""))).toEqual([
    "/v1/runtime/entity",
    "/v1/runtime/flashback/marks",
  ]);
  expect(JSON.parse(calls[1]?.[1]?.body?.toString() ?? "null")).toEqual({
    version: 1,
    ...scope,
    objectId: "a",
  });
  expect(session.getMarksSnapshot()).toEqual({ status: "ready", value: marks });
  session.loadMarks(key);
  expect(calls).toHaveLength(2);
  session.replace(undefined);
});

it("opens a region-hosted zone's moments by zoneId from the text path, and closes them on sign-out", async () => {
  const { session } = await observing();
  const marks = decodeFlashbackMarks(
    JSON.parse(
      '{"tenantId":"tenant-q","worldId":"world-q","timelineId":"timeline-q","spaceId":"space-q","version":1,"privacyClass":"public_scene","target":{"zoneId":"porch-boards"},"bounds":{"moments":16,"scanEvents":4000},"status":"read","scanned":{"from":"1","to":"9"},"reachesStart":true,"zones":[{"zoneId":"porch-boards","host":{"kind":"region","regionId":"porch"},"marks":1,"moments":[{"eventId":"e","commandId":"c","partitionSequence":"9","simulationTime":"20","kind":"worn","actorId":"b","interactionId":"track","leftMark":true}],"more":0}]}',
    ),
  );
  // The text path's Surfaces list: a region-hosted zone's sentence with its moments button.
  const text = () =>
    renderToStaticMarkup(
      createElement(TextSceneSurfaces, {
        session,
        surfaces: {
          decals: { low: 0, medium: 0, high: 0 },
          zones: [
            {
              zoneId: "porch-boards",
              label: "The porch",
              host: {
                kind: "region",
                regionId: "porch",
                frameId: "porch-frame",
                frameVersion: 1,
                min: ["0", "0"],
                max: ["1", "1"],
              },
              channels: [],
              treatments: [],
              marks: [],
              sentence: "The porch is muddy.",
            },
          ],
        },
      }),
    );
  expect(text()).toContain("The porch is muddy.");
  expect(text()).toContain('aria-pressed="false">Why: moments of porch-boards</button>');
  const pending = await beginReply(() => session.openZoneMarks("porch-boards"));
  expect(session.getZoneMarksSnapshot().status).toBe("loading");
  await pending(marks);
  const calls = vi.mocked(fetch).mock.calls;
  expect(String(calls[0]?.[0])).toMatch(/\/v1\/runtime\/flashback\/marks$/);
  expect(JSON.parse(calls[0]?.[1]?.body?.toString() ?? "null")).toEqual({
    version: 1,
    ...scope,
    zoneId: "porch-boards",
  });
  expect(session.getZoneMarksSnapshot()).toEqual({ status: "ready", value: marks });
  expect(text()).toContain('aria-pressed="true">Why: moments of porch-boards</button>');
  expect(text()).toContain("worn by traffic; b; interaction track");
  expect(text()).toContain("Flashback moment 9");
  session.replace(undefined);
  expect(session.getZoneMarksSnapshot().status).toBe("none");
  expect(
    session.queries.getQueryCache().findAll({ queryKey: ["living-scene", "zone-marks"] }),
  ).toEqual([]);
});

it("shows a world mode set without a revision: the status is read again on an interval and after a world_mode_refused answer", async () => {
  const { session } = await observing();
  const status = (mode?: unknown) => ({
    ...scope,
    version: 1,
    privacyClass: "public_scene",
    revision: "10",
    clock: {
      simulationTime: "20",
      runState: "running",
      speed: 1,
      dayLengthMs: null,
      day: null,
      timeOfDayMs: null,
    },
    feed: [],
    ...(mode === undefined ? {} : { mode }),
  });
  const reads = () =>
    vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/v1/runtime/world-status"))
      .length;
  const hud = () =>
    renderToStaticMarkup(
      createElement(WorldClockHud, { status: observer.getCurrentResult().data, scene }),
    );
  // The status query as the HUD holds it, at one revision throughout: a mode commits nothing.
  const observer = new QueryObserver(session.queries, {
    queryKey: ["living-scene", "status", session.getIntent(), scope, "10"],
    queryFn: ({ signal }) => session.readWorldStatus(session.getIntent(), scope, signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const first = await beginReply(() => observer.subscribe(() => undefined));
  await first(status());
  expect([reads(), hud().includes("rw-world-mode")]).toEqual([1, false]);
  // The developer pauses the world; nothing commits, and the next interval shows it.
  const second = await beginReply(() => vi.advanceTimersByTime(WORLD_STATUS_REFRESH_MS));
  await second(status({ mode: "paused", reason: "subscription_lapsed" }));
  expect(reads()).toBe(2);
  expect(hud()).toContain(
    '<span class="rw-world-mode" role="status" data-world-mode="paused">Play paused: no actions and no model or tool calls (subscription lapsed)</span>',
  );
  expect(hud()).toContain('data-run-state="running">Running</span>');
  // An Influence refused for the mode (here set to `read_only`) reads the status again at once.
  const refusal = await beginReply(() => {
    void session.influence("a" as ObjectId, "water");
  });
  const refetch = await beginReply(() => undefined);
  await refusal(
    Response.json(
      { error: "world_mode_refused", mode: "read_only", reason: "maintenance" },
      { status: 409 },
    ),
  );
  await refetch(status({ mode: "read_only", reason: "maintenance" }));
  expect(reads()).toBe(3);
  expect(hud()).toContain(
    'data-world-mode="read_only">Read-only: the world can be watched, not acted in (maintenance)</span>',
  );
  const third = await beginReply(() => vi.advanceTimersByTime(WORLD_STATUS_REFRESH_MS));
  await third(status());
  expect([reads(), hud().includes("rw-world-mode")]).toEqual([4, false]);
  observer.destroy();
});

it("signs the player out when the scene reports authorization_lost, keeping no stale scene", async () => {
  const fixture = await observing();
  const { session, signIn } = fixture;
  expect(session.getSnapshot().scene).toEqual(scene);
  // The world ends the scene connection with its token: the SDK reports authorization_lost.
  fixture.sockets.at(-1)?.deny();
  await vi.advanceTimersByTimeAsync(0);
  expect([session.getSnapshot().status, session.getSnapshot().scene, signIn.signedIn()]).toEqual([
    "Authorization lost",
    undefined,
    false,
  ]);
  // Nothing more is asked of the world without a new token.
  expect(fixture.sockets).toHaveLength(1);
});

it("drops the token when the player signs out, keeping no scene", async () => {
  const fixture = await observing();
  const { session, signIn } = fixture;
  expect(signIn.signedIn()).toBe(true);
  session.signOut();
  await vi.advanceTimersByTimeAsync(0);
  expect([session.getSnapshot().scene, signIn.signedIn()]).toEqual([undefined, false]);
  // The provider gives no token any more: nothing is sent to the world.
  const sent = vi.mocked(fetch).mock.calls.length;
  expect(await session.say(first.objectId, "hello")).toEqual({ refused: "not_signed_in" });
  expect(vi.mocked(fetch).mock.calls).toHaveLength(sent);
  expect(fixture.sockets).toHaveLength(1);
});

it("words refusals from the SDK's result codes and shows the server's own codes as sent", async () => {
  const fixture = await observing();
  const { session, signIn } = fixture;
  const actor = first.objectId;
  // The game's provider gives no token: nothing is sent, and the SDK answers not_signed_in.
  signIn.signOut();
  const unsigned = await session.say(actor, "hello");
  expect(unsigned).toEqual({ refused: "not_signed_in" });
  signIn.enter("observer");
  // No answer at all, then an answer that is not one: the SDK's other two codes.
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError("network down"));
  const unanswered = await session.say(actor, "hello");
  vi.mocked(fetch).mockResolvedValueOnce(new Response("not json", { status: 502 }));
  const unreadable = await session.say(actor, "hello");
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ error: "world_mode_refused" }, { status: 409 }),
  );
  const server = await session.say(actor, "hello");
  expect(
    [unsigned, unanswered, unreadable, server].map((answer) =>
      "refused" in answer ? refusalText(answer.refused) : "accepted",
    ),
  ).toEqual([
    "sign in to do this",
    "the world did not answer; try again",
    "the world's answer could not be read",
    "world_mode_refused",
  ]);
});
