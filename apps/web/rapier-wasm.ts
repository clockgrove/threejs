import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

// Rapier's published WebAssembly holds every feature of the engine (soft bodies, vehicles, joints,
// queries, snapshots). This plugin serves and builds a copy with only the exports that
// src/physics.ts reaches through Rapier's JavaScript, and none of the code only the others need
// (docs/scene.md, "Budgets"). The tests load the same copy (vitest.config.ts), so a call to an export
// missing here fails them with "wasm.<name> is not a function": add that name.
const REACHED: ReadonlySet<string> = new Set([
  // Every object the client creates is freed, by hand or by its finalizer.
  ...[
    "broadphase",
    "ccdsolver",
    "colliderset",
    "debugrenderpipeline",
    "impulsejointset",
    "integrationparameters",
    "islandmanager",
    "multibodyjointset",
    "narrowphase",
    "physicspipeline",
    "rigidbodyset",
    "rotation",
    "serializationpipeline",
    "shape",
    "softbodyset",
    "vector",
  ].map((name) => `__wbg_raw${name}_free`),
  // new World, which creates one of each part, and World.step.
  "rawbroadphase_new",
  "rawccdsolver_new",
  "rawcolliderset_forEachColliderHandle",
  "rawcolliderset_new",
  "rawdebugrenderpipeline_new",
  "rawimpulsejointset_new",
  "rawintegrationparameters_new",
  "rawintegrationparameters_set_dt",
  "rawislandmanager_new",
  "rawmultibodyjointset_new",
  "rawnarrowphase_new",
  "rawphysicspipeline_new",
  "rawphysicspipeline_step",
  "rawrigidbodyset_forEachRigidBodyHandle",
  "rawrigidbodyset_new",
  "rawserializationpipeline_new",
  "rawsoftbodyset_forEachSoftBodyHandle",
  "rawsoftbodyset_new",
  // Colliders and their shapes.
  "rawcolliderset_coFriction",
  "rawcolliderset_coRestitution",
  "rawcolliderset_contains",
  "rawcolliderset_createCollider",
  "rawrotation_new",
  "rawshape_ball",
  "rawshape_capsule",
  "rawshape_cuboid",
  "rawvector_new",
  // Rigid bodies, and what removing one looks through.
  "rawimpulsejointset_forEachJointAttachedToRigidBody",
  "rawmultibodyjointset_forEachJointAttachedToRigidBody",
  "rawrigidbodyset_contains",
  "rawrigidbodyset_createRigidBody",
  "rawrigidbodyset_rbApplyImpulse",
  "rawrigidbodyset_rbCollider",
  "rawrigidbodyset_rbIsSleeping",
  "rawrigidbodyset_rbLockRotations",
  "rawrigidbodyset_rbLockTranslations",
  "rawrigidbodyset_rbNumColliders",
  "rawrigidbodyset_rbSetAngvel",
  "rawrigidbodyset_rbSetLinvel",
  "rawrigidbodyset_rbSetRotation",
  "rawrigidbodyset_rbSetTranslation",
  "rawrigidbodyset_rbSleep",
  "rawrigidbodyset_rbTranslation",
  "rawrigidbodyset_rbWakeUp",
  "rawrigidbodyset_remove",
]);
/** wasm-bindgen's own exports, which its JavaScript calls for any of the others. */
const bindgen = (name: string) => name === "memory" || name.startsWith("__wbindgen_");

const cache = fileURLToPath(new URL("node_modules/.cache/rapier/", import.meta.url));
const published = createRequire(import.meta.url).resolve(
  "@dimforge/rapier3d/rapier_wasm3d_bg.wasm",
);

/** The path of the reduced copy, made once for each Rapier release and version of this file. */
async function reduced(): Promise<string> {
  const source = readFileSync(published);
  const key = createHash("sha256")
    .update(source)
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest("hex")
    .slice(0, 16);
  // The `physics-` name puts the built file in the physics budget (tools/scene-budget.mjs).
  const out = join(cache, key, "physics-rapier.wasm");
  if (existsSync(out)) return out;
  const names = WebAssembly.Module.exports(new WebAssembly.Module(source)).map(({ name }) => name);
  const missing = [...REACHED].filter((name) => !names.includes(name));
  if (missing.length) throw new Error(`Rapier no longer exports ${missing.join(", ")}`);
  const { default: binaryen } = await import("binaryen");
  const module = binaryen.readBinary(source);
  try {
    for (const name of names) if (!REACHED.has(name) && !bindgen(name)) module.removeExport(name);
    module.runPasses(["remove-unused-module-elements"]);
    mkdirSync(dirname(out), { recursive: true });
    // Renamed into place, so a process running beside this one never reads half a file.
    const partial = `${out}.${process.pid}`;
    writeFileSync(partial, module.emitBinary());
    renameSync(partial, out);
  } finally {
    module.dispose();
  }
  return out;
}

export function rapierWasm(): Plugin {
  let copy: string;
  return {
    name: "rapier-wasm",
    enforce: "pre",
    async config() {
      // Made before anything is served, so the first world with physics does not wait for it.
      copy = await reduced();
      // The dependency optimizer would leave Rapier's WebAssembly import out of this plugin's reach.
      return { optimizeDeps: { exclude: ["@dimforge/rapier3d"] } };
    },
    resolveId(source, importer) {
      if (source.endsWith("/rapier_wasm3d_bg.wasm")) return copy;
      // The copy imports its JavaScript half from beside the published file.
      return importer?.split("?")[0] === copy
        ? this.resolve(source, published, { skipSelf: true })
        : undefined;
    },
  };
}
