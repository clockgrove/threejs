import { neutralShell, readWorldShell, type WorldShellInput } from "./shell-input.js";

declare const __WORLD_SHELL__: unknown;
export const worldShell: WorldShellInput =
  typeof __WORLD_SHELL__ === "undefined" ? neutralShell : readWorldShell(__WORLD_SHELL__);

declare const __WORLD_ORIGIN__: string | undefined;
/**
 * The world's origin, which `sceneSocket` and `WorldClient` take: the one the build names
 * (`CLOCKGROVE_WORLD_ORIGIN`), else the page's own origin. The shell is served from its own origin
 * and reaches the world directly; the world must name the shell's origin (`--client-origin`).
 */
export const worldOrigin: string =
  typeof __WORLD_ORIGIN__ === "string" ? __WORLD_ORIGIN__ : location.origin;
