import type { PackCueBinding } from "@clockgrove/asset-formats";
import type { LivingPose, SceneTransientCue } from "@clockgrove/client";
import type { LookedScene } from "./scene-look.js";

/** How many of the latest admitted cue keys the gate remembers. */
export const CUE_KEYS = 64;
/** Why the gate drops a cue: its key was already played, or it expired before it arrived. */
export type CueDrop = "duplicate" | "expired";

/** Plays each transient cue at most once: drops expired cues and repeats of a recent dedupe key. */
export class CueGate {
  readonly #keys: string[] = [];
  readonly #recent = new Set<string>();

  admit(cue: SceneTransientCue, nowMs = Date.now()): CueDrop | undefined {
    if (Date.parse(cue.expiresAt) <= nowMs) return "expired";
    if (this.#recent.has(cue.dedupeKey)) return "duplicate";
    this.#keys.push(cue.dedupeKey);
    this.#recent.add(cue.dedupeKey);
    if (this.#keys.length > CUE_KEYS) this.#recent.delete(this.#keys.shift() as string);
    return undefined;
  }

  clear(): void {
    this.#keys.length = 0;
    this.#recent.clear();
  }
}

/** The pack's binding for the cue's kind; none, and the cue plays nothing. */
export function cueBinding(
  scene: Pick<LookedScene, "cueBindings">,
  cue: SceneTransientCue,
): PackCueBinding | undefined {
  return scene.cueBindings?.find((binding) => binding.cue === cue.kind);
}

/** Where the cue plays: its own pose, else its object's projected pose. */
export function cuePose(
  scene: Pick<LookedScene, "entities">,
  cue: SceneTransientCue,
): LivingPose | undefined {
  return cue.pose ?? scene.entities.find((entity) => entity.objectId === cue.objectId)?.pose;
}
