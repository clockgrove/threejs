import {
  type LivingPose,
  type LivingScene,
  type LivingSpatialFrame,
  metresPerUnit,
  type ObjectId,
} from "@clockgrove/client";
import RAPIER from "@dimforge/rapier3d-compat";

// The client's simulation of the objects a scene declares physical (issue #96, docs/scene.md). The
// only module that imports Rapier, so Rapier stays in this lazily loaded chunk.

/** A simulated body's place in metres of its frame: x and y on the ground plane, elevation of its base. */
export interface BodyPose {
  readonly x: number;
  readonly y: number;
  readonly elevation: number;
}
/** Frame +x, -x, +y, -y. */
export type PushDirection = "east" | "west" | "north" | "south";
export const PUSH_SPEED_MPS = 8;
export const FIXED_STEP_S = 1 / 60;
export const MAX_STEPS_PER_FRAME = 4;

const MATERIALS: readonly (readonly [readonly string[], number, number])[] = [
  [["stone", "granite", "rock", "marble", "brick", "concrete"], 0.7, 0.1],
  [["wood", "timber", "bark"], 0.5, 0.3],
  [["metal", "iron", "steel", "copper", "brass", "tin"], 0.4, 0.2],
  [["glass", "ceramic", "porcelain", "clay"], 0.3, 0.4],
  [["rubber"], 0.9, 0.8],
  [["ice"], 0.05, 0.05],
  [["cloth", "fabric", "wool", "leather"], 0.8, 0.05],
];

/** Friction and restitution of a declared material: the first known word it names, else a default. */
export function materialResponse(material: string): {
  readonly friction: number;
  readonly restitution: number;
} {
  const words = material.toLowerCase().split(/[^a-z]+/u);
  for (const [names, friction, restitution] of MATERIALS)
    if (words.some((word) => names.includes(word))) return { friction, restitution };
  return { friction: 0.5, restitution: 0.2 };
}

export interface SettledBody {
  readonly objectId: ObjectId;
  readonly pose: LivingPose;
  readonly moved: boolean;
}

type Shape = NonNullable<LivingScene["entities"][number]["physics"]>["shape"];
const HALF_HEIGHT: Readonly<Record<Shape, number>> = { sphere: 0.5, box: 0.5, capsule: 0.5 };
const DIRECTIONS: Readonly<Record<PushDirection, readonly [number, number]>> = {
  east: [1, 0],
  west: [-1, 0],
  north: [0, 1],
  south: [0, -1],
};

interface Simulated {
  readonly body: RAPIER.RigidBody;
  readonly dynamic: boolean;
  readonly massKg: number;
  readonly halfHeight: number;
  readonly physicsKey: string;
  frame: LivingSpatialFrame;
  metres: number;
  /** The last synced world pose and its place in metres. */
  world: LivingPose;
  at: BodyPose;
  active: boolean;
}

let initialised: Promise<void> | undefined;

function poseKey(pose: LivingPose): string {
  return `${pose.frameId}@${pose.frameVersion}:${pose.coordinates.join(",")}`;
}

function collider(shape: Shape): RAPIER.ColliderDesc {
  if (shape === "sphere") return RAPIER.ColliderDesc.ball(0.5);
  if (shape === "box") return RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5);
  return RAPIER.ColliderDesc.capsule(0.2, 0.3);
}

export class PhysicsSimulation {
  readonly #world: RAPIER.World;
  readonly #bodies = new Map<ObjectId, Simulated>();
  #accumulated = 0;

  private constructor() {
    this.#world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.#world.timestep = FIXED_STEP_S;
    const ground = this.#world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0),
    );
    this.#world.createCollider(RAPIER.ColliderDesc.cuboid(10000, 1, 10000), ground);
  }

  static async create(): Promise<PhysicsSimulation> {
    initialised ??= RAPIER.init();
    await initialised;
    return new PhysicsSimulation();
  }

  sync(scene: LivingScene): void {
    const frames = new Map(scene.frames.map((frame) => [frame.frameId, frame]));
    const seen = new Set<ObjectId>();
    for (const entity of scene.entities) {
      const physics = entity.physics;
      const frame = frames.get(entity.pose.frameId);
      const metres = frame && metresPerUnit(frame.unit.name);
      if (!physics || !frame || frame.version !== entity.pose.frameVersion || metres === undefined)
        continue;
      const at = placeOf(frame, metres, entity.pose);
      const physicsKey = JSON.stringify(physics);
      let simulated = this.#bodies.get(entity.objectId);
      if (simulated && simulated.physicsKey !== physicsKey) {
        this.#world.removeRigidBody(simulated.body);
        simulated = undefined;
      }
      seen.add(entity.objectId);
      if (!simulated) {
        const halfHeight = HALF_HEIGHT[physics.shape];
        const massKg = Math.max(physics.mass / 1000, 0.001);
        const { friction, restitution } = materialResponse(physics.material);
        const desc = (
          physics.movable ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.fixed()
        )
          .setTranslation(at.x, at.elevation + halfHeight, at.y)
          .setLinearDamping(0.5)
          .setAngularDamping(0.5)
          .setCanSleep(true)
          .setSleeping(physics.movable);
        const body = this.#world.createRigidBody(desc);
        this.#world.createCollider(
          collider(physics.shape).setMass(massKg).setFriction(friction).setRestitution(restitution),
          body,
        );
        this.#bodies.set(entity.objectId, {
          body,
          dynamic: physics.movable,
          massKg,
          halfHeight,
          physicsKey,
          frame,
          metres,
          world: entity.pose,
          at,
          active: false,
        });
      } else if (poseKey(simulated.world) !== poseKey(entity.pose)) {
        Object.assign(simulated, { frame, metres, world: entity.pose, at });
        this.#reset(simulated);
      }
    }
    for (const [objectId, simulated] of this.#bodies)
      if (!seen.has(objectId)) {
        this.#world.removeRigidBody(simulated.body);
        this.#bodies.delete(objectId);
      }
  }

  advance(elapsedSeconds: number): void {
    this.#accumulated += Math.max(0, elapsedSeconds);
    let steps = 0;
    // The tolerance keeps a frame of exactly FIXED_STEP_S from losing its step to rounding.
    while (this.#accumulated + 1e-9 >= FIXED_STEP_S && steps < MAX_STEPS_PER_FRAME) {
      this.#world.step();
      this.#accumulated -= FIXED_STEP_S;
      steps += 1;
      for (const simulated of this.#bodies.values())
        if (simulated.dynamic && !simulated.body.isSleeping()) simulated.active = true;
    }
    if (this.#accumulated + 1e-9 >= FIXED_STEP_S) this.#accumulated = 0;
  }

  push(objectId: ObjectId, direction: PushDirection): boolean {
    const simulated = this.#bodies.get(objectId);
    if (!simulated?.dynamic) return false;
    const [x, z] = DIRECTIONS[direction];
    const impulse = simulated.massKg * PUSH_SPEED_MPS;
    simulated.body.wakeUp();
    simulated.body.applyImpulse({ x: x * impulse, y: 0, z: z * impulse }, true);
    simulated.active = true;
    return true;
  }

  poses(): ReadonlyMap<ObjectId, BodyPose> {
    const poses = new Map<ObjectId, BodyPose>();
    for (const [objectId, simulated] of this.#bodies) poses.set(objectId, this.#place(simulated));
    return poses;
  }

  takeSettled(): readonly SettledBody[] {
    const settled: SettledBody[] = [];
    for (const [objectId, simulated] of this.#bodies) {
      if (!simulated.dynamic || !simulated.active || !simulated.body.isSleeping()) continue;
      simulated.active = false;
      const { frame, metres } = simulated;
      const place = this.#place(simulated);
      const scale = 10 ** frame.unit.fractionalDigits / metres;
      const values =
        frame.dimensions === 3 ? [place.x, place.y, place.elevation] : [place.x, place.y];
      const coordinates = values.map((value) => String(Math.round(value * scale) + 0));
      const pose: LivingPose = { frameId: frame.frameId, frameVersion: frame.version, coordinates };
      settled.push({ objectId, pose, moved: poseKey(pose) !== poseKey(simulated.world) });
    }
    return settled;
  }

  restore(objectId: ObjectId): void {
    const simulated = this.#bodies.get(objectId);
    if (simulated) this.#reset(simulated);
  }

  destroy(): void {
    this.#bodies.clear();
    this.#world.free();
  }

  #place(simulated: Simulated): BodyPose {
    const centre = simulated.body.translation();
    return { x: centre.x, y: centre.z, elevation: centre.y - simulated.halfHeight };
  }

  #reset(simulated: Simulated): void {
    const { body, at, halfHeight } = simulated;
    body.setTranslation({ x: at.x, y: at.elevation + halfHeight, z: at.y }, false);
    body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
    body.setLinvel({ x: 0, y: 0, z: 0 }, false);
    body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    if (simulated.dynamic) body.sleep();
    simulated.active = false;
  }
}

/** A pose's place in metres (as world-scene-adapter.ts's poseMetres): a 2D frame's elevation is 0. */
function placeOf(frame: LivingSpatialFrame, metres: number, pose: LivingPose): BodyPose {
  const scale = metres / 10 ** frame.unit.fractionalDigits;
  const [x = 0, y = 0, elevation = 0] = pose.coordinates.map((value) => Number(value) * scale);
  return { x, y, elevation: frame.dimensions === 3 ? elevation : 0 };
}
