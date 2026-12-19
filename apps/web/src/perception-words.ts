import type { ScenePerception, SceneSpaceDescription } from "@clockgrove/client";
import { isoPixels, type ScenePlacement } from "./world-scene-adapter.js";

/** Where something is relative to the fixed camera's centre, as a caption says it. */
export type Direction = "to your left" | "to your right" | "ahead" | "behind";

/** The direction from one `isoPixels` point to another (y grows down); none at the same point. */
export function direction(
  from: readonly [number, number],
  to: readonly [number, number],
): Direction | undefined {
  const dx = to[0] - from[0],
    dy = to[1] - from[1];
  if (dx === 0 && dy === 0) return undefined;
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "to your left" : "to your right";
  return dy < 0 ? "ahead" : "behind";
}

const sentence = (text: string): string => text.trim().replace(/[.\s]+$/, "");

/**
 * A perception as a caption: its description, with the direction of its actor (or else its target)
 * from the camera centre when the record is full and placed, then any spoken text.
 */
export function captionText(
  record: ScenePerception,
  where?: (objectId: string) => readonly [number, number] | undefined,
  centre?: readonly [number, number],
): string {
  let at: readonly [number, number] | undefined;
  if (record.detailLevel === "full" && where) {
    at =
      (record.actorId === undefined ? undefined : where(record.actorId)) ??
      (record.targetId === undefined ? undefined : where(record.targetId));
  }
  const dir = at && centre ? direction(centre, at) : undefined;
  const caption = `${sentence(record.description)}${dir ? `, ${dir}` : ""}.`;
  return record.detailLevel === "full" && record.speech
    ? `${caption} “${record.speech.text}”`
    : caption;
}

/** What a gap in the perception stream reads as. */
export const GAP_TEXT = "Some of what happened was missed.";

/** A space description as one passage: name, description, exits and what is seen. */
export function descriptionText(room: SceneSpaceDescription): string {
  const parts = [`${sentence(room.name)}.`];
  if (sentence(room.description)) parts.push(`${sentence(room.description)}.`);
  if (room.exits.length) parts.push(`Exits: ${room.exits.map((exit) => exit.name).join(", ")}.`);
  if (room.entities.length)
    parts.push(`You see: ${room.entities.map((entity) => entity.name).join(", ")}.`);
  return parts.join(" ");
}

/** Looks up an object's `isoPixels` position among placements; undefined when it is not placed. */
export function placer(
  placements: readonly Pick<ScenePlacement, "objectId" | "x" | "y" | "elevation">[],
): (objectId: string) => readonly [number, number] | undefined {
  const byId = new Map(placements.map((placement) => [placement.objectId as string, placement]));
  return (objectId) => {
    const placement = byId.get(objectId);
    return placement && isoPixels(placement);
  };
}
