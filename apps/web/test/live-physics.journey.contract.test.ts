import type {
  LivingEntity,
  LivingPose,
  LivingScene,
  LivingSpatialFrame,
  MoveObjectWithinSpaceInput,
  MoveObjectWithinSpaceResult,
  ObjectId,
} from "@clockgrove/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LivePhysics } from "../src/live-physics.js";

// Issue #96: the live-physics controller, with real Rapier, against a world that holds one scene,
// commits a settled move only at its current revision and streams each committed scene to every
// client watching it.
const frame = {
  frameId: "frame-grove",
  version: 1,
  dimensions: 2,
  unit: { name: "meter", fractionalDigits: 3 },
} as unknown as LivingSpatialFrame;
const can = "fixture.trash-can" as ObjectId;
const bowl = "fixture.water-bowl" as ObjectId;
const keeper = "fixture.keeper" as ObjectId;

const pose = (x: string, y: string): LivingPose =>
  ({ frameId: frame.frameId, frameVersion: frame.version, coordinates: [x, y] }) as LivingPose;

function entity(objectId: ObjectId, at: LivingPose, physics?: LivingEntity["physics"]) {
  return {
    objectId,
    archetypeId: "archetype@1",
    pose: at,
    ...(physics ? { physics } : {}),
    presentation: { kind: "placeholder", label: objectId },
  } as LivingEntity;
}

function scene(revision: number, poses: ReadonlyMap<ObjectId, LivingPose>): LivingScene {
  return {
    version: 1,
    privacyClass: "public_scene",
    tenantId: "tenant",
    worldId: "world",
    timelineId: "timeline",
    spaceId: "fixture.neighborhood",
    revision: String(revision),
    simulationTime: "0",
    weather: { rainIntensity: 0 },
    frames: [frame],
    entities: [
      entity(can, poses.get(can) ?? pose("15000", "8000"), {
        movable: true,
        mass: 20000,
        material: "granite",
        friction: 0.7,
        restitution: 0.1,
        shape: "sphere",
        breakable: false,
      }),
      entity(bowl, poses.get(bowl) ?? pose("22000", "8000"), {
        movable: true,
        mass: 5000,
        material: "wood",
        friction: 0.5,
        restitution: 0.3,
        shape: "box",
        breakable: true,
      }),
      entity(keeper, pose("15000", "8000")),
    ],
  } as unknown as LivingScene;
}

/** A world of one scene: it commits a move made at its revision and streams the new scene. */
class World {
  revision = 1;
  readonly poses = new Map<ObjectId, LivingPose>();
  readonly watchers: LivePhysics[] = [];
  readonly submitted: MoveObjectWithinSpaceInput[] = [];
  /** Answers held back until the test lets them through. */
  hold = false;
  readonly held: (() => void)[] = [];
  /** A refusal code the world answers every settled move with, as a world that grants none. */
  refuse: string | undefined;

  scene = () => scene(this.revision, this.poses);

  stream() {
    for (const watcher of this.watchers) watcher.observe(this.scene());
  }

  /** Another participant's committed move. */
  move(objectId: ObjectId, at: LivingPose) {
    this.poses.set(objectId, at);
    this.revision += 1;
    this.stream();
  }

  submit = (input: MoveObjectWithinSpaceInput): Promise<MoveObjectWithinSpaceResult> => {
    this.submitted.push(input);
    const answer = (): MoveObjectWithinSpaceResult => {
      if (this.refuse) return { status: "denied", reasonCode: this.refuse };
      if (input.expectedRevision !== BigInt(this.revision))
        return { status: "denied", reasonCode: "revision-conflict" };
      this.move(input.objectId, input.pose);
      return {
        status: "committed",
        commandId: input.commandId,
        revision: String(this.revision),
        simulationTime: "0",
        complete: true,
        eventCount: 1,
        stateHash: "hash",
      } as MoveObjectWithinSpaceResult;
    };
    if (!this.hold) return Promise.resolve(answer());
    return new Promise((resolve) => this.held.push(() => resolve(answer())));
  };
}

let frames: FrameRequestCallback[] = [];
let now = 0;

/** Runs `count` animation frames of 1/60 s each, letting settled moves resolve between them. */
async function run(count: number, until?: () => boolean) {
  for (let index = 0; index < count && !until?.(); index += 1) {
    now += 1000 / 60;
    const due = frames;
    frames = [];
    for (const callback of due) callback(now);
    await Promise.resolve();
  }
}

const metres = (at: LivingPose) => at.coordinates.map((value) => Number(value) / 1000);
const at = (client: LivePhysics, objectId: ObjectId) => {
  const place = client.poses().get(objectId);
  return place && [place.x, place.y];
};

async function client(world: World) {
  const live = new LivePhysics(world.submit);
  world.watchers.push(live);
  live.observe(world.scene());
  await vi.waitFor(() => expect(live.poses().size).toBe(2));
  return live;
}

// Vitest serves Rapier's many small files one by one, a cost the built chunk does not have. Loaded here,
// it takes no part of the time client() gives the simulation to start.
beforeAll(async () => {
  await import("../src/physics.js");
});
beforeEach(() => {
  frames = [];
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe("live physics controller", () => {
  it("submits each settled pose, and another client watching shows the objects where the world committed them", async () => {
    const world = new World();
    const pusher = await client(world);
    const watcher = await client(world);
    expect(pusher.poses().has(keeper)).toBe(false);

    pusher.push(can, "east");
    expect(pusher.getSnapshot().get(can)?.state).toBe("moving");
    await run(1800, () =>
      [can, bowl].every((id) => pusher.getSnapshot().get(id)?.state === "committed"),
    );
    const views = pusher.getSnapshot();
    expect(views.get(can)?.state).toBe("committed");
    expect(views.get(bowl)?.state).toBe("committed");
    expect(world.submitted.map((input) => input.objectId).sort()).toEqual([bowl, can].sort());
    expect(world.revision).toBe(3);

    for (const objectId of [can, bowl]) {
      const settled = world.poses.get(objectId);
      if (!settled) throw new Error(`${objectId} was not committed`);
      expect(views.get(objectId)?.settled).toEqual(settled);
      // The tumble moved both objects east.
      expect(metres(settled)[0]).toBeGreaterThan(objectId === can ? 16 : 22.1);
      // The watcher, which pushed nothing, shows each at the committed pose.
      const shown = at(watcher, objectId);
      expect(shown?.[0]).toBeCloseTo(metres(settled)[0] ?? Number.NaN, 2);
      expect(shown?.[1]).toBeCloseTo(metres(settled)[1] ?? Number.NaN, 2);
      expect(watcher.getSnapshot().get(objectId)).toBeUndefined();
    }
    pusher.destroy();
    watcher.destroy();
  });

  it("refuses a push that knocked another object, and returns both to the world's pose together", async () => {
    const world = new World();
    world.refuse = "runtime-grant-missing";
    const pusher = await client(world);
    pusher.push(can, "east");
    await run(1800, () =>
      [can, bowl].every((id) => pusher.getSnapshot().get(id)?.state === "refused"),
    );
    // Let any body a restore knocked loose come to rest and be submitted again, were it to be.
    await run(600);
    const views = pusher.getSnapshot();
    // Each object came to rest once, east of the world's pose, and was submitted once.
    expect(world.submitted.map((input) => input.objectId).sort()).toEqual([bowl, can].sort());
    for (const [objectId, x, y] of [
      [can, 15, 8],
      [bowl, 22, 8],
    ] as const) {
      const view = views.get(objectId);
      expect(view?.state).toBe("refused");
      expect(view?.code).toBe("runtime-grant-missing");
      expect(metres(view?.settled ?? pose("0", "0"))[0]).toBeGreaterThan(x);
      // Both are back at the world's pose, which the world kept.
      expect(at(pusher, objectId)?.[0]).toBeCloseTo(x, 2);
      expect(at(pusher, objectId)?.[1]).toBeCloseTo(y, 2);
    }
    expect(world.revision).toBe(1);
    pusher.destroy();
  });

  it("drops a queued settle whose object another participant moved meanwhile", async () => {
    const world = new World();
    const pusher = await client(world);
    world.hold = true;
    pusher.push(can, "east");
    // One settled move goes out and waits for the world's answer; the other settles behind it.
    await run(1800, () =>
      [can, bowl].every((id) => pusher.getSnapshot().get(id)?.state === "submitted"),
    );
    expect(world.submitted).toHaveLength(1);
    const first = world.submitted[0]?.objectId;
    const queued = first === can ? bowl : can;
    expect(pusher.getSnapshot().get(queued)?.state).toBe("submitted");

    // Another participant moves the queued object; the scene stream brings its new pose.
    const elsewhere = pose("30000", "2000");
    world.move(queued, elsewhere);
    for (const release of world.held.splice(0)) release();
    await run(30);

    // The stale settle was never sent, so the world keeps the other participant's move.
    expect(world.submitted.map((input) => input.objectId)).toEqual([first]);
    expect(world.poses.get(queued)).toEqual(elsewhere);
    expect(pusher.getSnapshot().get(queued)?.state).toBe("resting");
    expect(at(pusher, queued)?.[0]).toBeCloseTo(30);
    expect(at(pusher, queued)?.[1]).toBeCloseTo(2);
    pusher.destroy();
  });
});
