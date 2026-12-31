import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Build-time scene budgets (apps/web/docs/scene.md): run after `vite build` in apps/web.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "apps/web");
// Vite emits the Basis script plus a JS URL module for each of the script and WebAssembly.
const modelDownloads = [
  [/^DRACOLoader-.*\.js$/, 1],
  [/^GLTFLoader-.*\.js$/, 1],
  [/^KTX2Loader-.*\.js$/, 1],
  [/^basis_transcoder-.*\.js$/, 3],
  [/^basis_transcoder-.*\.wasm$/, 1],
  [/^meshopt_decoder\.module-.*\.js$/, 1],
];

export async function measureChunks(built) {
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
  const modelFiles = new Set();
  for (const [pattern, minimum] of modelDownloads) {
    const matches = files.filter((name) => pattern.test(name));
    if (matches.length < minimum)
      throw new Error(
        `scene budget: expected model downloads matching ${pattern} in ${built}, found ${matches.length} of ${minimum}`,
      );
    for (const name of matches) modelFiles.add(name);
  }
  let model = 0;
  let initial = 0;
  let physics = 0;
  for (const name of new Set([...chunks, ...physicsWasm, ...modelFiles])) {
    const bytes = gzipSync(await readFile(path.join(built, name)), { level: 9 }).length;
    if (isPhysics(name)) physics += bytes;
    else if (modelFiles.has(name)) model += bytes;
    // Every unrecognised JS chunk counts toward the first scene.
    else initial += bytes;
  }
  return { initialJsGzipBytes: initial, modelJsGzipBytes: model, physicsJsGzipBytes: physics };
}

if (import.meta.main) {
  const { budgets } = JSON.parse(await readFile(path.join(web, "scene-budgets.json"), "utf8"));
  const built = path.join(web, "dist/assets");
  const measuredChunks = await measureChunks(built);
  // Every hand-off file the build serves (vite.config.ts): the atlas, the manifests and the audio.
  let assets = 0;
  for (const directory of ["atlas", "manifests", "source"]) {
    const served = path.join(web, "dist", directory);
    for (const entry of await readdir(served, { recursive: true, withFileTypes: true }).catch(
      () => [],
    ))
      if (entry.isFile()) assets += (await stat(path.join(entry.parentPath, entry.name))).size;
  }
  const measured = { ...measuredChunks, assetBytes: assets };
  const over = Object.entries(measured).filter(([name, value]) => value > budgets[name].limit);
  if (over.length)
    throw new Error(
      `scene budget exceeded: ${over.map(([name, value]) => `${name} ${value} > ${budgets[name].limit}`).join(", ")}`,
    );
  console.log(`scene build budgets held: ${JSON.stringify(measured)}`);
}
