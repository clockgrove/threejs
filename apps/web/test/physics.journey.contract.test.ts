import type { LivingEntity, LivingScene, LivingSpatialFrame, ObjectId } from "@clockgrove/client";
import { describe, expect, it } from "vitest";
import { type BodyPose, FIXED_STEP_S, PhysicsSimulation } from "../src/physics.js";

// Issue #96: the client simulates, with real Rapier, only the objects the scene declares physical.
const frame = {
  frameId: "frame-grove",
  version: 1,
  dimensions: 2,
  unit: { name: "meter", fractionalDigits: 3 },
} as unknown as LivingSpatialFrame;
const sphere = "object-boulder" as ObjectId;
const box = "object-crate" as ObjectId;
const capsule = "object-post" as ObjectId;
const scenery = "object-lantern" as ObjectId;

function entity(
  objectId: ObjectId,
  coordinates: readonly [string, string],
  physics?: LivingEntity["physics"],
): LivingEntity {
  return {
    objectId,
    archetypeId: "archetype",
    pose: { frameId: frame.frameId, frameVersion: frame.version, coordinates },
    ...(physics ? { physics } : {}),
    presentation: { kind: "placeholder", label: objectId },
  } as LivingEntity;
}

function scene(boxGrams = 5000, boxAt: readonly [string, string] = ["22000", "8000"]): LivingScene {
  return {
    frames: [frame],
    entities: [
      entity(sphere, ["15000", "8000"], {
        movable: true,
        mass: 20000,
        material: "Granite",
        friction: 0.7,
        restitution: 0.1,
        shape: "sphere",
        breakable: false,
      }),
      entity(box, boxAt, {
        movable: true,
        mass: boxGrams,
        material: "oak wood",
        friction: 0.5,
        restitution: 0.3,
        shape: "box",
        breakable: false,
      }),
      entity(capsule, ["15000", "14000"], {
        movable: false,
        mass: 50000,
        material: "stone",
        friction: 0.7,
        restitution: 0.1,
        shape: "capsule",
        breakable: false,
      }),
      entity(scenery, ["15000", "8000"]),
    ],
  } as unknown as LivingScene;
}

function surfaceScene(
  bodies: readonly (readonly [ObjectId, string, number, number])[],
): LivingScene {
  return {
    frames: [frame],
    entities: bodies.map(([objectId, material, friction, restitution], index) =>
      entity(objectId, [String(10000 + index * 5000), "8000"], {
        movable: true,
        mass: 5000,
        material,
        friction,
        restitution,
        shape: "box",
        breakable: false,
      }),
    ),
  } as unknown as LivingScene;
}

function settle(simulation: PhysicsSimulation) {
  const settled = [];
  for (let step = 0; step < 30 / FIXED_STEP_S; step += 1) {
    simulation.advance(FIXED_STEP_S);
    settled.push(...simulation.takeSettled());
    if (settled.length === 2) break;
  }
  return settled;
}

function place(simulation: PhysicsSimulation, objectId: ObjectId): BodyPose {
  const pose = simulation.poses().get(objectId);
  if (!pose) throw new Error(`${objectId} has no simulated pose`);
  return pose;
}

describe("live physics simulation", () => {
  it("builds each collider from the declared friction and restitution", async () => {
    const simulation = await PhysicsSimulation.create();
    simulation.sync(
      surfaceScene([
        [sphere, "icy pond surface", 0.05, 0.05],
        [box, "rubber-coated iron", 0.9, 0.8],
      ]),
    );
    const surfaces = simulation.surfaces();
    // Rapier stores f32, so the declared numbers read back at that precision.
    expect(surfaces.get(sphere)).toEqual({
      friction: Math.fround(0.05),
      restitution: Math.fround(0.05),
    });
    expect(surfaces.get(box)).toEqual({
      friction: Math.fround(0.9),
      restitution: Math.fround(0.8),
    });
    simulation.destroy();
  });

  it("ignores the material text: equal numbers give equal surfaces", async () => {
    const simulation = await PhysicsSimulation.create();
    simulation.sync(
      surfaceScene([
        [sphere, "icy pond surface", 0.3, 0.4],
        [box, "steel wool", 0.3, 0.4],
      ]),
    );
    const surfaces = simulation.surfaces();
    expect(surfaces.get(sphere)).toEqual(surfaces.get(box));
    expect(surfaces.get(sphere)).toEqual({
      friction: Math.fround(0.3),
      restitution: Math.fround(0.4),
    });
    simulation.destroy();
  });

  it("leaves an unpushed scene still, then rolls a pushed sphere into a box that tumbles", async () => {
    const simulation = await PhysicsSimulation.create();
    simulation.sync(scene());
    const before = simulation.poses();
    expect([...before.keys()].sort()).toEqual([sphere, box, capsule].sort());
    expect(before.get(sphere)?.x).toBeCloseTo(15);
    expect(before.get(sphere)?.y).toBeCloseTo(8);
    expect(before.get(sphere)?.elevation).toBeCloseTo(0);
    for (let step = 0; step < 180; step += 1) simulation.advance(FIXED_STEP_S);
    expect(simulation.takeSettled()).toEqual([]);
    expect(simulation.poses()).toEqual(before);

    expect(simulation.push(capsule, "east")).toBe(false);
    expect(simulation.push(scenery, "east")).toBe(false);
    expect(simulation.push(sphere, "east")).toBe(true);
    const settled = settle(simulation);
    const after = simulation.poses();
    expect(after.has(scenery)).toBe(false);
    expect(place(simulation, sphere).x).toBeGreaterThan(16);
    expect(place(simulation, box).x).toBeGreaterThan(22.1);
    expect(after.get(capsule)).toEqual(before.get(capsule));
    expect(settled.map((body) => body.objectId).sort()).toEqual([sphere, box].sort());
    for (const body of settled) {
      expect(body.moved).toBe(true);
      expect(body.pose.frameId).toBe("frame-grove");
      expect(body.pose.coordinates).toHaveLength(2);
      for (const value of body.pose.coordinates) expect(value).toMatch(/^-?(?:0|[1-9]\d*)$/u);
      const metres = place(simulation, body.objectId);
      expect(Number(body.pose.coordinates[0]) / 1000).toBeCloseTo(metres.x, 2);
    }
    expect(simulation.takeSettled()).toEqual([]);

    simulation.restore(box);
    expect(place(simulation, box)).toEqual(before.get(box));
    // A world pose the scene moves is synced; an unchanged one leaves the settled sphere where it is.
    simulation.sync(scene(5000, ["30000", "2000"]));
    expect(place(simulation, box).x).toBeCloseTo(30);
    expect(place(simulation, sphere).x).toBe(after.get(sphere)?.x);
    simulation.destroy();
  });

  it("removes an object that leaves the scene and rebuilds one whose declaration changes", async () => {
    const simulation = await PhysicsSimulation.create();
    simulation.sync(scene());
    simulation.push(sphere, "east");
    settle(simulation);
    expect(place(simulation, sphere).x).toBeGreaterThan(16);

    // A new mass rebuilds the box where the world has it; the sphere is gone, and nothing moves.
    const changed = scene(80000);
    simulation.sync({
      ...changed,
      entities: changed.entities.filter((entity) => entity.objectId !== sphere),
    });
    for (let step = 0; step < 180; step += 1) simulation.advance(FIXED_STEP_S);
    expect([...simulation.poses().keys()].sort()).toEqual([box, capsule].sort());
    expect(place(simulation, box)).toEqual({ x: 22, y: 8, elevation: 0 });
    expect(simulation.push(sphere, "east")).toBe(false);
    expect(simulation.takeSettled()).toEqual([]);
    simulation.destroy();
  });

  it("leaves a resting object still when a fixed one is added or moved in to touch it", async () => {
    const space = { ...frame, dimensions: 3 } as LivingSpatialFrame;
    const beside = (boxX?: string): LivingScene => {
      const [ball, crate] = scene().entities;
      const raised = (from: LivingEntity | undefined, x: string, movable: boolean) => ({
        ...from,
        pose: { ...from?.pose, coordinates: [x, "8000", "1000"] },
        physics: { ...from?.physics, movable },
      });
      return {
        frames: [space],
        entities: [raised(ball, "15000", true), ...(boxX ? [raised(crate, boxX, false)] : [])],
      } as unknown as LivingScene;
    };
    // The ball rests 1 m up, where the world has it; the box then touches its side.
    for (const start of [beside(), beside("22000")]) {
      const simulation = await PhysicsSimulation.create();
      simulation.sync(start);
      for (let step = 0; step < 30; step += 1) simulation.advance(FIXED_STEP_S);
      simulation.sync(beside("16000"));
      for (let step = 0; step < 180; step += 1) simulation.advance(FIXED_STEP_S);
      expect(place(simulation, sphere)).toEqual({ x: 15, y: 8, elevation: 1 });
      expect(simulation.takeSettled()).toEqual([]);
      expect(simulation.push(box, "east")).toBe(false);
      expect(simulation.push(sphere, "west")).toBe(true);
      simulation.advance(FIXED_STEP_S);
      expect(place(simulation, sphere).x).toBeLessThan(15);
      simulation.destroy();
    }
  });

  it("uses the declared mass: a heavier box travels less", async () => {
    const travel = async (boxGrams: number) => {
      const simulation = await PhysicsSimulation.create();
      simulation.sync(scene(boxGrams));
      simulation.push(sphere, "east");
      settle(simulation);
      const x = place(simulation, box).x;
      simulation.destroy();
      return x - 22;
    };
    const light = await travel(5000);
    const heavy = await travel(80000);
    expect(light).toBeGreaterThan(heavy + 0.5);
  });
});
