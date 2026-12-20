import { decodeOpaqueId, decodeSceneServerControl } from "@clockgrove/client";
import { expect, it } from "vitest";
import { captionText, descriptionText, direction, placer } from "../src/perception-words.js";
import { isoPixels, pickOrder } from "../src/world-scene-adapter.js";
import { snapshot } from "./scene-socket-fixture.js";

const perception = (fields: Record<string, unknown>) => {
  const record = decodeSceneServerControl({
    protocolVersion: 1,
    type: "perception",
    cursor: "perception-1",
    resolverVersion: "1",
    reasonCode: "containing-space",
    modality: "sound",
    simulationTime: "9007199254740995",
    spaceId: "hall",
    description: "A loud thud from the desk.",
    detailLevel: "full",
    ...fields,
  });
  if (record.type !== "perception") throw new Error("not a perception");
  return record;
};

// The fixture hall with a desk 2 m west of the origin, placed as the renderer places it.
const [keeper] = snapshot.payload.entities;
if (!keeper) throw new Error("fixture has no entity");
const where = placer(
  pickOrder({
    frames: snapshot.payload.frames,
    entities: [
      {
        ...keeper,
        objectId: decodeOpaqueId("desk", "ObjectId"),
        pose: { ...keeper.pose, coordinates: ["-2000", "0"] },
      },
    ],
  }),
);
const centre = [0, 0] as const;

it("names the four directions from the camera centre on screen, and none at the centre", () => {
  expect(direction(centre, [-5, 1])).toBe("to your left");
  expect(direction(centre, [5, -1])).toBe("to your right");
  expect(direction(centre, [1, -5])).toBe("ahead");
  expect(direction(centre, [-1, 5])).toBe("behind");
  expect(direction(centre, [0, 0])).toBeUndefined();
});

it("captions a sound with its direction when the record's actor or target is placed", () => {
  expect(captionText(perception({ actorId: "desk" }), where, centre)).toBe(
    "A loud thud from the desk, to your left.",
  );
  expect(captionText(perception({ actorId: "ghost", targetId: "desk" }), where, centre)).toBe(
    "A loud thud from the desk, to your left.",
  );
  for (const [record, camera] of [
    [perception({ actorId: "ghost" }), centre],
    [perception({ actorId: "desk" }), undefined],
    [perception({ detailLevel: "reduced", description: "A thud." }), centre],
  ] as const)
    expect(captionText(record, where, camera)).toMatch(/^A (loud )?thud( from the desk)?\.$/);
});

it("captions a visitor's speech with what was said", () => {
  const said = perception({
    modality: "social",
    description: "A visitor speaks",
    actorId: "desk",
    speech: { kind: "say", speakerPersonaId: "persona-visitor", text: "Hello?" },
  });
  expect(captionText(said, where, centre)).toBe("A visitor speaks, to your left. “Hello?”");
});

it("reads a space description as one passage", () => {
  const room = decodeSceneServerControl({
    protocolVersion: 1,
    type: "space_description",
    spaceId: "hall",
    name: "Hall",
    description: "A long room.",
    exits: [{ name: "north door", to: "den" }],
    entities: [{ id: "keeper", name: "Keeper", description: "Resting.", visibleState: [] }],
  });
  if (room.type !== "space_description") throw new Error("not a space description");
  expect(descriptionText(room)).toBe("Hall. A long room. Exits: north door. You see: Keeper.");
});

it("keeps the renderer's isometric mapping", () => {
  expect(isoPixels({ x: 2, y: 1, elevation: 0.5 })).toEqual([37.5, 0]);
});
