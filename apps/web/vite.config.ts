import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, runnerImport } from "vite";
import { rapierWasm } from "./rapier-wasm.js";
import { neutralShell, readWorldShell } from "./src/shell-input.js";

// The composition root supplies a world-owned file; the platform never imports a world.
const shell = process.env.CLOCKGROVE_WORLD_SHELL
  ? readWorldShell(JSON.parse(readFileSync(process.env.CLOCKGROVE_WORLD_SHELL, "utf8")))
  : neutralShell;
// The world's presentation records, from which the client derives effects, lighting and materials;
// unset, this repository's records for the pinned engine's fixture world, as the assets below
// default to this repository's hand-off for that world. The engine's feed names no assets.
const { presentationVersion, presentations } = JSON.parse(
  readFileSync(
    process.env.CLOCKGROVE_WORLD_PRESENTATION ??
      fileURLToPath(new URL("../../worlds/fixture/reference/presentations.json", import.meta.url)),
    "utf8",
  ),
);
// Only the presentation reaches the bundle: a runtime.json's model and approver are the runtime's.
const presentation = { presentationVersion, presentations };
// The config bundle leaves package imports to Node, which cannot load the contracts' TypeScript
// source, so the decoder runs through Vite's module runner (a malformed record fails here).
const { module: look } = await runnerImport<typeof import("./src/scene-look.js")>(
  fileURLToPath(new URL("./src/scene-look.ts", import.meta.url)),
  { configFile: false, root: fileURLToPath(new URL(".", import.meta.url)) },
);
look.decodeWorldPresentations(presentation);
// The root of the world's Assetgrove hand-off; unset, this repository's fixture world's.
const assets = process.env.CLOCKGROVE_WORLD_ASSETS;
const handoff =
  assets === undefined
    ? fileURLToPath(new URL("../../worlds/fixture/handoff", import.meta.url))
    : resolve(assets);
if (assets !== undefined && (!assets.trim() || !statSync(handoff).isDirectory()))
  throw new Error(`CLOCKGROVE_WORLD_ASSETS must name a directory: ${assets}`);

// Every file in the world's assets directory is served and built at its path, as before the hand-off,
// so a world can publish its own content (models, textures, decoder files) beside it. Of the
// hand-off's own files only those the client fetches are: the atlas index and PNG pages, the
// manifests and the audio renditions. Its sources, masters, KTX2 pages, credits, provenance and notes
// stay out of the app, as do dotfiles.
const HANDOFF: readonly (readonly [RegExp, RegExp])[] = [
  [/^atlas\//u, /\.(?:json|png)$/u],
  [/^manifests\//u, /\.json$/u],
  [/^source\//u, /\.(?:opus|m4a)$/u],
  [/^(?:credits\.report\.(?:json|md)|index\.md)$/u, /^$/u],
];
const served = (path: string): boolean => {
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    return false;
  if (segments.some((segment) => segment.startsWith("."))) return false;
  const owned = HANDOFF.find(([within]) => within.test(path));
  return owned === undefined || owned[1].test(path);
};
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  json: "application/json",
  png: "image/png",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  txt: "text/plain; charset=utf-8",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  ktx2: "image/ktx2",
  wasm: "application/wasm",
  js: "text/javascript",
};
function handoffAssets(): Plugin {
  return {
    name: "world-handoff",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = decodeURIComponent(
          new URL(request.url ?? "/", "http://handoff").pathname,
        ).slice(1);
        if (!served(path)) return next();
        let bytes: Buffer;
        try {
          if (!statSync(join(handoff, path)).isFile()) return next();
          bytes = readFileSync(join(handoff, path));
        } catch {
          return next();
        }
        response.setHeader(
          "Content-Type",
          CONTENT_TYPES[path.split(".").at(-1) ?? ""] ?? "application/octet-stream",
        );
        response.setHeader("Cache-Control", "no-cache");
        response.end(bytes);
      });
    },
    generateBundle() {
      for (const entry of readdirSync(handoff, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const fileName = join(entry.parentPath, entry.name)
          .slice(handoff.length + 1)
          .split(sep)
          .join("/");
        if (served(fileName))
          this.emitFile({ type: "asset", fileName, source: readFileSync(join(handoff, fileName)) });
      }
    },
  };
}

// A running world's origin (the `origin` of the engine's local world ready line), which the shell
// reaches directly from its own origin: no proxy stands in front of the world, so the world must
// name the shell's origin (`--client-origin`). Unset, the shell takes the page's own origin.
const world = process.env.CLOCKGROVE_WORLD_ORIGIN;
if (world !== undefined && new URL(world).origin !== world)
  throw new Error(
    `CLOCKGROVE_WORLD_ORIGIN must be an origin, such as http://127.0.0.1:8787: ${world}`,
  );

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  define: {
    __WORLD_SHELL__: JSON.stringify(shell),
    __WORLD_PRESENTATION__: JSON.stringify(presentation),
    ...(world === undefined ? {} : { __WORLD_ORIGIN__: JSON.stringify(world) }),
  },
  publicDir: false,
  // Group static shell dependencies first so the lazy renderer can share them without preloading Three.
  build: {
    rolldownOptions: {
      optimization: { inlineConst: { mode: "all", pass: 3 } },
      output: {
        codeSplitting: {
          groups: [
            { name: "shell", priority: 1, test: /\/src\/main\.tsx$/u },
            { name: "renderer", test: /\/src\/renderer\.ts$/u },
          ],
        },
      },
    },
  },
  plugins: [
    handoffAssets(),
    rapierWasm(),
    {
      name: "explicit-content-decoders",
      enforce: "pre",
      transform(source, id) {
        const loader = id.match(
          /\/three\/examples\/jsm\/loaders\/(DRACOLoader|KTX2Loader)\.js$/u,
        )?.[1];
        if (!loader) return;
        // Three 0.187 defaults eagerly emit every decoder variant. Content always supplies pinned URLs,
        // so omit only those unused defaults, keeping decoder assets out of the neutral shell bundle.
        let count = 0;
        const code = source.replace(
          /new URL\( '\.\.\/libs\/(?:draco|basis)\/[^']+', import\.meta\.url \)\.toString\(\)/gu,
          () => {
            count += 1;
            return '""';
          },
        );
        if (count !== (loader === "DRACOLoader" ? 5 : 2))
          throw new Error(`Pinned ${loader} decoder defaults changed`);
        return { code, map: null };
      },
    },
    {
      name: "world-shell-title",
      transformIndexHtml: (html) =>
        html.replace(
          "<title>Clockgrove</title>",
          `<title>${shell.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</title>`,
        ),
    },
  ],
});
