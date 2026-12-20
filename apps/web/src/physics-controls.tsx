import type { LivingScene } from "@clockgrove/client";
import { useSyncExternalStore } from "react";
import type { LivePhysics, PhysicsView, PushDirection } from "./live-physics.js";
import { refusalText } from "./refusals.js";

const DIRECTIONS: readonly PushDirection[] = ["east", "west", "north", "south"];

function statusText(label: string, world: string, view: PhysicsView): string {
  const settled = view.settled?.coordinates.join(", ") ?? world;
  switch (view.state) {
    case "moving":
      return `${label} is moving.`;
    case "submitted":
      return `${label} came to rest at ${settled}; sent to the world.`;
    case "committed":
      return `${label} rests at ${settled}, recorded at revision ${view.revision}.`;
    case "refused":
      return `Move refused: ${refusalText(view.code ?? "")}. ${label} returned to the world's place at ${world}.`;
    default:
      return `${label} rests at ${world}.`;
  }
}

/** Issue 96: pushes the scene's movable physical objects and shows where each came to rest. */
export function PhysicsControls({
  physics,
  scene,
}: {
  readonly physics: LivePhysics;
  readonly scene: LivingScene;
}) {
  const views = useSyncExternalStore(physics.subscribe, physics.getSnapshot);
  const physical = scene.entities.filter((entity) => entity.physics);
  if (physical.length === 0) return null;
  return (
    <section aria-label="Live physics">
      <h3>Live physics</h3>
      <ul>
        {physical.map((entity) => {
          const label = entity.presentation.label;
          if (!entity.physics?.movable)
            return (
              <li
                key={entity.objectId}
                data-physics-object={entity.objectId}
                data-physics-state="fixed"
              >
                {`${label} is fixed in place.`}
              </li>
            );
          const view = views.get(entity.objectId) ?? { state: "resting" };
          return (
            <li
              key={entity.objectId}
              data-physics-object={entity.objectId}
              data-physics-state={view.state}
              data-physics-settled={view.settled?.coordinates.join(",")}
            >
              {label}{" "}
              {DIRECTIONS.map((direction) => (
                <button
                  key={direction}
                  type="button"
                  onClick={() => physics.push(entity.objectId, direction)}
                >
                  {`Push ${label} ${direction}`}
                </button>
              ))}
              <p role="status">{statusText(label, entity.pose.coordinates.join(", "), view)}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
