import { decodeBrowserScope, decodeLivingScene } from "@clockgrove/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PerceptionRecord } from "../src/scene-api.js";
import { sceneSession, scope } from "./scene-socket-fixture.js";

const scene = decodeLivingScene({
  ...scope,
  version: 1,
  privacyClass: "public_scene",
  revision: "10",
  simulationTime: "20",
  weather: { rainIntensity: 0 },
  frames: [],
  entities: [],
});
/** A perception as the engine sends it: its simulation time is a decimal string on the wire. */
const perception = (
  cursor: string,
  { reasonCode = "space-contents", description = "A loud thud from the desk." } = {},
) => ({
  protocolVersion: 1,
  type: "perception",
  cursor,
  resolverVersion: "resolver-1",
  reasonCode,
  modality: "sound",
  simulationTime: "9007199254740995",
  spaceId: scope.spaceId,
  description,
  detailLevel: "full",
  actorId: "object-resident",
});
const description = {
  protocolVersion: 1,
  type: "space_description",
  spaceId: scope.spaceId,
  name: "The hall",
  description: "A long hall with a desk.",
  exits: [{ name: "north", to: "space-yard" }],
  entities: [
    { id: "object-desk", name: "Desk", description: "An oak desk.", visibleState: ["upright"] },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function observing() {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
  const fixture = sceneSession();
  const records: PerceptionRecord[] = [];
  const unsubscribe = fixture.session.subscribePerceptions((record) => records.push(record));
  expect(fixture.session.describeSpace()).toBe(false);
  fixture.session.replace(scope);
  const socket = await fixture.deliver(scene);
  return { ...fixture, socket, records, unsubscribe };
}

it("delivers the engine's perceptions and the asked-for description of where the viewer is", async () => {
  const { session, socket, records } = await observing();
  socket.deliver(JSON.stringify(perception("cursor-1")));
  expect(records).toEqual([{ ...perception("cursor-1"), simulationTime: 9007199254740995n }]);
  expect(socket.messages.at(-1)).toEqual({
    protocolVersion: 1,
    type: "perception_ack",
    cursor: "cursor-1",
  });
  expect(session.describeSpace()).toBe(true);
  expect(socket.messages.at(-1)).toEqual({ protocolVersion: 1, type: "describe_space" });
  socket.deliver(JSON.stringify(description));
  expect(records.at(-1)).toEqual(description);
});

it("stops delivering to an unsubscribed listener and from a replaced observation", async () => {
  const fixture = await observing();
  const { session, socket, records, unsubscribe } = fixture;
  const kept: PerceptionRecord[] = [];
  session.subscribePerceptions((record) => kept.push(record));
  unsubscribe();
  socket.deliver(JSON.stringify(perception("cursor-1")));
  expect(records).toEqual([]);
  expect(kept).toHaveLength(1);

  const yard = decodeBrowserScope({ ...scope, spaceId: "space-yard" });
  session.replace(yard);
  socket.deliver(JSON.stringify(perception("cursor-2")));
  expect(kept).toHaveLength(1);

  const other = await fixture.deliver({ ...scene, spaceId: yard.spaceId });
  session.signOut();
  other.deliver(JSON.stringify(perception("cursor-3")));
  expect(kept).toHaveLength(1);
  expect(session.describeSpace()).toBe(false);
});

it("keeps what arrives while nothing listens for the next listener, never across observations", async () => {
  const fixture = await observing();
  const { session, socket, unsubscribe } = fixture;
  unsubscribe();
  socket.deliver(JSON.stringify(perception("cursor-1")));
  // The SDK acknowledges it, so the engine never sends it again: the session must keep it.
  expect(socket.messages.at(-1)).toMatchObject({ type: "perception_ack", cursor: "cursor-1" });
  const late: PerceptionRecord[] = [];
  const stop = session.subscribePerceptions((record) => late.push(record));
  expect(late).toEqual([{ ...perception("cursor-1"), simulationTime: 9007199254740995n }]);
  stop();

  socket.deliver(JSON.stringify(perception("cursor-2")));
  session.replace(decodeBrowserScope({ ...scope, spaceId: "space-yard" }));
  const other: PerceptionRecord[] = [];
  session.subscribePerceptions((record) => other.push(record));
  expect(other).toEqual([]);
});

it("never drops what is addressed to the player while nothing listens", async () => {
  const { session, socket, unsubscribe } = await observing();
  unsubscribe();
  const whisper = perception("cursor-0", {
    reasonCode: "direct-target",
    description: 'Gracie whispers, "Over here."',
  });
  socket.deliver(JSON.stringify(whisper));
  for (let i = 1; i <= 9; i += 1) socket.deliver(JSON.stringify(perception(`cursor-${i}`)));
  const late: PerceptionRecord[] = [];
  session.subscribePerceptions((record) => late.push(record));
  expect(late[0]).toEqual({ ...whisper, simulationTime: 9007199254740995n });
  expect(late.map((record) => record.type === "perception" && record.cursor)).toEqual([
    "cursor-0",
    "cursor-3",
    "cursor-4",
    "cursor-5",
    "cursor-6",
    "cursor-7",
    "cursor-8",
    "cursor-9",
  ]);
});
