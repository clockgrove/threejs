import {
  CLIENT_RESULT_CODES,
  decodeOpaqueId,
  type LivingPose,
  type LivingScene,
  type MoveObjectWithinSpaceInput,
  type MoveObjectWithinSpaceResult,
  type ObjectId,
  sameSceneScope,
} from "@clockgrove/client";
import type { BodyPose, PhysicsSimulation, PushDirection, SettledBody } from "./physics.js";
import type { WorldSceneAdapter } from "./world-scene-adapter.js";

export type { BodyPose, PushDirection } from "./physics.js";

export type PhysicsState = "resting" | "moving" | "submitted" | "committed" | "refused";

/** A movable object's panel state; an object without one rests at the world's pose. */
export interface PhysicsView {
  readonly state: PhysicsState;
  /** The last pose it came to rest at, once it has. */
  readonly settled?: LivingPose;
  /** The revision that recorded a committed move. */
  readonly revision?: string;
  /** The refusal code of a move the world did not commit. */
  readonly code?: string;
}

export type SubmitMove = (
  input: MoveObjectWithinSpaceInput,
) => Promise<MoveObjectWithinSpaceResult>;

const MAX_ELAPSED_S = 0.25;
/** How far a body may drift from where it last rested, in metres, before it counts as moving. */
const MOVING_M = 0.01;
const EMPTY = new Map<ObjectId, BodyPose>();

const poseKey = (pose: LivingPose) =>
  `${pose.frameId}@${pose.frameVersion}:${pose.coordinates.join(",")}`;

function refusalCode(result: MoveObjectWithinSpaceResult | undefined): string {
  if (!result) return CLIENT_RESULT_CODES.runtimeUnavailable;
  if (result.status === "denied") return result.reasonCode;
  if (result.status === "refused") return result.refusal.code;
  if (result.status === "failed") return result.refused;
  return "";
}

/**
 * The client's live simulation of the physical objects a committed scene declares (issue #96). It
 * loads the physics chunk only for a scene with a physical object, steps it at frame rate, draws the
 * live poses through the renderer and submits each settled pose to the world, one at a time.
 */
export class LivePhysics {
  readonly #submit: SubmitMove;
  #scene: LivingScene | undefined;
  #sim: PhysicsSimulation | undefined;
  #loading = false;
  #generation = 0;
  #destroyed = false;
  #adapter: WorldSceneAdapter | undefined;
  #frame: number | undefined;
  #last: number | undefined;
  #views: ReadonlyMap<ObjectId, PhysicsView> = new Map();
  readonly #listeners = new Set<() => void>();
  /** Where each body last rested in the simulation; a body that leaves it is moving. */
  readonly #anchors = new Map<ObjectId, BodyPose>();
  #queue: {
    readonly generation: number;
    readonly objectId: ObjectId;
    readonly pose: LivingPose;
  }[] = [];
  #draining = false;
  /** Refused bodies waiting to be put back together with every body the same push displaced. */
  readonly #refused = new Set<ObjectId>();
  #committedRevision: bigint | undefined;

  constructor(submit: SubmitMove) {
    this.#submit = submit;
  }

  observe(scene: LivingScene | undefined): void {
    // Without a scene the last one is kept, so a scope change is still seen when one arrives.
    if (this.#destroyed || !scene) return;
    const previous = this.#scene;
    if (previous && !sameSceneScope(previous, scene)) this.#reset();
    this.#scene = scene;
    const sim = this.#sim;
    if (!sim) {
      if (!this.#loading && scene.entities.some((entity) => entity.physics)) this.#load();
      return;
    }
    sim.sync(scene);
    if (previous && sameSceneScope(previous, scene)) {
      const before = new Map(previous.entities.map((entity) => [entity.objectId, entity.pose]));
      const views = new Map(this.#views);
      let changed = false;
      for (const entity of scene.entities) {
        const was = before.get(entity.objectId);
        if (!was || poseKey(was) === poseKey(entity.pose)) continue;
        this.#anchors.delete(entity.objectId);
        this.#refused.delete(entity.objectId);
        // A settle simulated from the pose the world has since replaced is stale: sending it with
        // this newer revision would write it over the move that replaced it.
        this.#queue = this.#queue.filter((queued) => queued.objectId !== entity.objectId);
        const view = views.get(entity.objectId);
        if (!view) continue;
        const kept =
          view.state === "committed" &&
          view.settled !== undefined &&
          poseKey(view.settled) === poseKey(entity.pose);
        if (!kept && view.state !== "resting") {
          views.set(entity.objectId, { state: "resting" });
          changed = true;
        }
      }
      if (changed) this.#publish(views);
    }
    this.#restoreRefused();
  }

  poses(): ReadonlyMap<ObjectId, BodyPose> {
    return this.#sim?.poses() ?? EMPTY;
  }

  attach(adapter: WorldSceneAdapter | undefined): void {
    if (this.#adapter === adapter) return;
    this.#adapter?.setLivePoses?.(EMPTY);
    this.#adapter = adapter;
    if (this.#sim) adapter?.setLivePoses?.(this.#sim.poses());
  }

  push(objectId: ObjectId, direction: PushDirection): void {
    if (!this.#sim?.push(objectId, direction)) return;
    this.#anchors.delete(objectId);
    this.#set(objectId, { ...this.#views.get(objectId), state: "moving" });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): ReadonlyMap<ObjectId, PhysicsView> => this.#views;

  destroy(): void {
    this.#destroyed = true;
    this.#reset();
    this.#adapter?.setLivePoses?.(EMPTY);
    this.#adapter = undefined;
    this.#listeners.clear();
  }

  /** Forgets the simulation and every state of the scope it simulated. */
  #reset(): void {
    this.#generation += 1;
    this.#loading = false;
    this.#stop();
    this.#sim?.destroy();
    this.#sim = undefined;
    this.#anchors.clear();
    this.#queue = [];
    this.#refused.clear();
    this.#committedRevision = undefined;
    this.#adapter?.setLivePoses?.(EMPTY);
    this.#publish(new Map());
  }

  #load(): void {
    this.#loading = true;
    const generation = this.#generation;
    void import("./physics.js")
      .then(({ PhysicsSimulation }) => PhysicsSimulation.create())
      .then(
        (sim) => {
          if (generation !== this.#generation || this.#destroyed) {
            sim.destroy();
            return;
          }
          this.#loading = false;
          this.#sim = sim;
          if (this.#scene) sim.sync(this.#scene);
          this.#last = undefined;
          this.#frame = requestAnimationFrame(this.#step);
        },
        // A chunk that does not load leaves the scene as committed; it is not retried.
        () => undefined,
      );
  }

  #stop(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
  }

  readonly #step = (time: number): void => {
    this.#frame = undefined;
    const sim = this.#sim;
    if (!sim || this.#destroyed) return;
    const elapsed = this.#last === undefined ? 0 : (time - this.#last) / 1000;
    this.#last = time;
    sim.advance(Math.min(Math.max(elapsed, 0), MAX_ELAPSED_S));
    const poses = sim.poses();
    this.#adapter?.setLivePoses?.(poses);
    this.#detectMoving(poses);
    for (const settled of sim.takeSettled()) this.#settle(sim, settled);
    this.#frame = requestAnimationFrame(this.#step);
  };

  /** A movable body knocked from where it rested is moving, pushed or not. */
  #detectMoving(poses: ReadonlyMap<ObjectId, BodyPose>): void {
    const movable = new Set(
      this.#scene?.entities
        .filter((entity) => entity.physics?.movable)
        .map((entity) => entity.objectId),
    );
    for (const [objectId, pose] of poses) {
      if (!movable.has(objectId)) continue;
      const state = this.#views.get(objectId)?.state ?? "resting";
      if (state === "moving" || state === "submitted") continue;
      const anchor = this.#anchors.get(objectId);
      if (!anchor) {
        this.#anchors.set(objectId, pose);
        continue;
      }
      const drift = Math.hypot(
        pose.x - anchor.x,
        pose.y - anchor.y,
        pose.elevation - anchor.elevation,
      );
      if (drift > MOVING_M) {
        this.#anchors.delete(objectId);
        this.#set(objectId, { ...this.#views.get(objectId), state: "moving" });
      }
    }
  }

  #settle(sim: PhysicsSimulation, { objectId, pose, moved }: SettledBody): void {
    this.#anchors.delete(objectId);
    if (!moved) {
      // Back within one unit of the world's pose. Only a body shown moving is put back and shown
      // resting; a committed or refused view stays, and a body that a neighbour only woke is left
      // where it lies, as putting it back would wake that neighbour again.
      if (this.#views.get(objectId)?.state === "moving") {
        sim.restore(objectId);
        this.#set(objectId, { state: "resting" });
      }
      this.#restoreRefused();
      return;
    }
    this.#refused.delete(objectId);
    this.#set(objectId, { state: "submitted", settled: pose });
    this.#queue.push({ generation: this.#generation, objectId, pose });
    void this.#drain();
  }

  async #drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      for (let next = this.#queue.shift(); next; next = this.#queue.shift()) await this.#send(next);
    } finally {
      this.#draining = false;
    }
  }

  async #send({
    generation,
    objectId,
    pose,
  }: {
    readonly generation: number;
    readonly objectId: ObjectId;
    readonly pose: LivingPose;
  }): Promise<void> {
    const scene = this.#scene;
    if (generation !== this.#generation || !scene) return;
    let expectedRevision = BigInt(scene.revision);
    if (this.#committedRevision !== undefined && this.#committedRevision > expectedRevision)
      expectedRevision = this.#committedRevision;
    let result: MoveObjectWithinSpaceResult | undefined;
    try {
      result = await this.#submit({
        commandId: decodeOpaqueId(crypto.randomUUID(), "CommandId"),
        issuedAt: new Date().toISOString(),
        routingEpoch: "1",
        authorityEpoch: "1",
        expectedRevision,
        objectId,
        pose,
      });
    } catch {
      result = undefined;
    }
    if (generation !== this.#generation || this.#destroyed) return;
    if (result?.status === "committed") {
      const revision = BigInt(result.revision);
      if (this.#committedRevision === undefined || revision > this.#committedRevision)
        this.#committedRevision = revision;
      this.#set(objectId, { state: "committed", settled: pose, revision: result.revision });
      return;
    }
    this.#refused.add(objectId);
    this.#set(objectId, { state: "refused", settled: pose, code: refusalCode(result) });
    this.#restoreRefused();
  }

  /**
   * Puts every refused body back at the world's pose at once, but only when no body is moving or
   * waiting for the world's answer. A body put back alone could land on a neighbour the same push
   * left lying over its world pose, be knocked away and come to rest, and be submitted, again.
   */
  #restoreRefused(): void {
    const sim = this.#sim;
    if (!sim || this.#refused.size === 0 || this.#queue.length > 0) return;
    for (const view of this.#views.values())
      if (view.state === "moving" || view.state === "submitted") return;
    for (const objectId of this.#refused) {
      sim.restore(objectId);
      this.#anchors.delete(objectId);
    }
    this.#refused.clear();
  }

  #set(objectId: ObjectId, view: PhysicsView): void {
    const views = new Map(this.#views);
    views.set(objectId, view);
    this.#publish(views);
  }

  #publish(views: ReadonlyMap<ObjectId, PhysicsView>): void {
    if (views.size === 0 && this.#views.size === 0) return;
    this.#views = views;
    for (const listener of this.#listeners) listener();
  }
}
