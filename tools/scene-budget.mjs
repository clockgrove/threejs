import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Build-time scene budgets (apps/web/docs/scene.md): run after `vite build` in apps/web.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "apps/web");
const { budgets } = JSON.parse(await readFile(path.join(web, "scene-budgets.json"), "utf8"));
const built = path.join(web, "dist/assets");
// Every built JS chunk counts (today the entry and the scene chunk), so a renamed or newly split
// chunk can only raise the figure, never drop out of it. The physics chunks (#96: Rapier and the
// simulation, loaded only when the scene declares a physical object) count in their own budget.
const files = await readdir(built);
const chunks = files.filter((name) => name.endsWith(".js"));
const isPhysics = (name) => name.startsWith("physics-");
// Rapier's WebAssembly is a file of its own (apps/web/rapier-wasm.ts), downloaded with its chunk.
const physicsWasm = files.filter((name) => isPhysics(name) && name.endsWith(".wasm"));
if (
  !chunks.some((name) => name.startsWith("index-")) ||
  !chunks.some((name) => name.startsWith("renderer-")) ||
  !chunks.some(isPhysics) ||
  !physicsWasm.length
)
  throw new Error(
    `scene budget: expected the entry, scene and physics chunks and the physics WebAssembly in ${built}, found ${files.join(", ")}`,
  );
let initial = 0;
let physics = 0;
for (const name of [...chunks, ...physicsWasm]) {
  const bytes = gzipSync(await readFile(path.join(built, name)), { level: 9 }).length;
  if (isPhysics(name)) physics += bytes;
  else initial += bytes;
}
// Every hand-off file the build serves (vite.config.ts): the atlas, the manifests and the audio.
let assets = 0;
for (const directory of ["atlas", "manifests", "source"]) {
  const served = path.join(web, "dist", directory);
  for (const entry of await readdir(served, { recursive: true, withFileTypes: true }).catch(
    () => [],
  ))
    if (entry.isFile()) assets += (await stat(path.join(entry.parentPath, entry.name))).size;
}
const measured = { initialJsGzipBytes: initial, physicsJsGzipBytes: physics, assetBytes: assets };
const over = Object.entries(measured).filter(([name, value]) => value > budgets[name].limit);
if (over.length)
  throw new Error(
    `scene budget exceeded: ${over.map(([name, value]) => `${name} ${value} > ${budgets[name].limit}`).join(", ")}`,
  );
console.log(`scene build budgets held: ${JSON.stringify(measured)}`);
