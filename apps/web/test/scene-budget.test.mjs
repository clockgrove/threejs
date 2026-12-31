import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { measureChunks } from "../../../tools/scene-budget.mjs";

it("charges unknown JS to the first scene and requires every model download", async () => {
  const built = await mkdtemp(path.join(tmpdir(), "scene-budget-"));
  const initial = ["index-a.js", "renderer-b.js", "GLTFLoaderExtra-c.js"];
  const physics = ["physics-d.js", "physics-rapier-e.wasm"];
  const model = [
    "DRACOLoader-f.js",
    "GLTFLoader-g.js",
    "KTX2Loader-h.js",
    "basis_transcoder-i.js",
    "basis_transcoder-j.js",
    "basis_transcoder-k.js",
    "basis_transcoder-l.wasm",
    "meshopt_decoder.module-m.js",
  ];
  const size = (names) => names.reduce((sum, name) => sum + gzipSync(name, { level: 9 }).length, 0);
  try {
    for (const name of [...initial, ...physics, ...model])
      await writeFile(path.join(built, name), name);
    expect(await measureChunks(built)).toEqual({
      initialJsGzipBytes: size(initial),
      modelJsGzipBytes: size(model),
      physicsJsGzipBytes: size(physics),
    });
    for (const name of model) {
      await rm(path.join(built, name));
      await expect(measureChunks(built)).rejects.toThrow(/expected model/);
      await writeFile(path.join(built, name), name);
    }
  } finally {
    await rm(built, { recursive: true });
  }
});
