import { readFileSync } from "node:fs";
import type { ProjectionSocket } from "@clockgrove/client";
import * as client from "@clockgrove/client";
import { vi } from "vitest";
import { tokenSignIn } from "../src/credentials.js";
import { SceneSession } from "../src/scene-api.js";

// The scene protocol's wire examples this client's tests start from. fixtures/scene-snapshot.json
// and fixtures/scene-patch.json are copies of the engine's protocol examples
// (packages/contracts/test/fixtures/realtime-projection/{snapshot,patch}.golden.json), kept only
// until a published package ships them (issue #133); they are decoded with the published
// @clockgrove/client's decoder, so a protocol change in an SDK release fails here first.
const wire = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const decodedSnapshot = client.decodeObserverSceneMessage(wire("scene-snapshot"));
const decodedPatch = client.decodeObserverSceneMessage(wire("scene-patch"));
if (decodedSnapshot.type !== "snapshot" || decodedPatch.type !== "patch")
  throw new Error("wrong wire fixtures");
export const snapshot = decodedSnapshot;
export const patch = decodedPatch;
export const scope = {
  tenantId: snapshot.tenantId,
  worldId: snapshot.worldId,
  timelineId: snapshot.timelineId,
  spaceId: snapshot.spaceId,
};
export const resumeMessage = (lastAppliedRevision: string | null) =>
  ({ protocolVersion: 1, type: "resume", lastAppliedRevision }) as const;
export const ackMessage = (revision: string, connectionVersion: number) =>
  ({ protocolVersion: 1, type: "ack", revision, connectionVersion }) as const;

/** A scene socket the test drives: what the client sent, and frames delivered as a world would. */
export function sceneSocket() {
  const messages: unknown[] = [];
  const close = vi.fn(() => socket.onclose?.());
  const socket: ProjectionSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (message) => {
      messages.push(JSON.parse(message));
    },
    close,
  };
  const deliver = (message: string) => {
    socket.onmessage?.({ data: message });
    return message;
  };
  return {
    socket,
    messages,
    close,
    deliver,
    deny: () =>
      deliver(JSON.stringify({ protocolVersion: 1, type: "disconnect", reason: "unauthorized" })),
    receive: (scene: client.LivingScene) => {
      const { version: _version, ...fields } = scene;
      return deliver(
        client.encodeObserverSceneMessage({
          protocolVersion: client.SCENE_PROTOCOL_VERSION,
          messageId: `snapshot-${scene.revision}`,
          sentAt: "2026-10-31T00:00:00.000Z",
          tenantId: scene.tenantId,
          worldId: scene.worldId,
          timelineId: scene.timelineId,
          spaceId: scene.spaceId,
          projectionRevision: BigInt(scene.revision),
          lane: "projection",
          type: "snapshot",
          payload: {
            ...fields,
            revision: BigInt(scene.revision),
            simulationTime: BigInt(scene.simulationTime),
            compatibility: {
              projectionVersion: client.SCENE_PROJECTION_VERSION,
              clientVersion: client.SCENE_CLIENT_VERSION,
            },
            hierarchy: [{ spaceId: scene.spaceId, label: scene.spaceId }],
            interactions: [],
            feedCursor: scene.revision,
            audienceHash: "session-test-audience",
          },
        }),
      );
    },
  };
}

/** A session signed in with a pasted test token, as the dev shell's sign-in field holds one. */
export function sceneSession(onClear = () => {}) {
  const sockets: ReturnType<typeof sceneSocket>[] = [];
  const signIn = tokenSignIn();
  signIn.enter("observer");
  const session = new SceneSession("http://local.test", signIn, onClear, () => {
    const fixture = sceneSocket();
    sockets.push(fixture);
    return fixture.socket;
  });
  return {
    session,
    signIn,
    sockets,
    async deliver(scene: client.LivingScene) {
      await vi.advanceTimersByTimeAsync(0);
      const current = sockets.at(-1);
      if (!current) throw new Error("scene socket not opened");
      current.socket.onopen?.();
      current.receive(scene);
      await vi.advanceTimersByTimeAsync(0);
      return current;
    },
  };
}

export function selectionOf(value?: client.EntitySelection) {
  return { objectId: value?.objectId, status: value ? "ready" : "none", value };
}
