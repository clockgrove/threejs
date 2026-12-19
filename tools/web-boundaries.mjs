import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "apps/web");
const web = path.join(app, "src");
// Wave 4 plan §3.1 and §5: Three.js stays in its renderer adapter, which reaches the React shell only
// through the renderer-neutral bridge, which imports only the engine's published client SDK
// (@clockgrove/client, with the protocol's types and decoders); React, TanStack Query and Zustand stay
// in the shell. #648: any web module may read a pack's presentation and the asset formats through this
// repository's browser-safe @clockgrove/asset-formats (itself confined to the client SDK), never the
// asset pipeline itself.
const adapter = path.join(web, "renderer.ts");
const bridge = path.join(web, "world-scene-adapter");
const content = path.join(web, "renderer-content.ts");
// #266: the occlusion reveal is part of the renderer adapter: Three, the bridge and the content contract.
const occlusion = path.join(web, "scene-occlusion.ts");
// #96: the physics engine stays in the live simulation, a lazily loaded chunk of its own.
const physics = path.join(web, "physics.ts");
const rapier = "@dimforge/rapier3d-compat";
export function assertBrowserSource(source, file) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  function visit(node) {
    // Augmenting a module from the web app could widen a shared contract beside its pin.
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
      throw new Error(`${file}: module augmentation forbidden`);
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      specifier = node.moduleSpecifier;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      specifier = node.argument.literal;
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
      specifier = node.moduleReference.expression;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(ast) === "require")
    )
      specifier = node.arguments[0];
    if (specifier && !path.resolve(file).startsWith(`${web}/`)) {
      // Tests, fixtures and configuration elsewhere in apps/web may import anything but a renderer SDK.
      if (ts.isStringLiteralLike(specifier) && /^(?:phaser|three)(?:\/|$)/u.test(specifier.text))
        throw new Error(`${file}: renderer SDK outside its renderer adapter`);
    } else if (specifier) {
      if (!ts.isStringLiteral(specifier))
        throw new Error(`${file}: dynamic import target forbidden`);
      const target = specifier.text;
      const local = target.startsWith(".") && path.resolve(path.dirname(file), target);
      const allowed =
        target === "@clockgrove/client" ||
        target === "@clockgrove/asset-formats" ||
        (path.resolve(file) === adapter
          ? target === "three/webgpu" ||
            target === "three/tsl" ||
            target === "three/addons/tsl/display/BloomNode.js" ||
            local === `${bridge}.js` ||
            local === path.join(web, "shell.js") ||
            local === path.join(web, "renderer-content.js") ||
            // #356: the renderer's own tier policy, free of imports.
            local === path.join(web, "quality-tier.js") ||
            local === path.join(web, "scene-occlusion.js") ||
            // #648: the look the client derives from the feed's facts, free of renderer imports.
            local === path.join(web, "scene-look.js") ||
            // #99: the cue gate and the cue's binding and pose, free of renderer imports.
            local === path.join(web, "scene-cues.js") ||
            local === path.join(web, "world-presentation.js")
          : path.resolve(file) === content
            ? target === "three/webgpu" ||
              target === "three/tsl" ||
              /^three\/addons\/(?:loaders\/(?:GLTFLoader|KTX2Loader|DRACOLoader)\.js|libs\/meshopt_decoder\.module\.js|libs\/basis\/basis_transcoder\.(?:js|wasm)\?url)$/u.test(
                target,
              ) ||
              local === path.join(web, "renderer.js")
            : path.resolve(file) === occlusion
              ? target === "three/webgpu" ||
                target === "three/tsl" ||
                local === `${bridge}.js` ||
                local === path.join(web, "renderer-content.js")
              : path.resolve(file) === physics
                ? target === rapier
                : path.resolve(file) === `${bridge}.ts`
                  ? local === path.join(web, "scene-look.js")
                  : target === "@tanstack/react-query" ||
                    target === "zustand" ||
                    /^(?:react|react-dom)(?:\/|$)/u.test(target) ||
                    (local && local.startsWith(`${web}/`)));
      if (!allowed) throw new Error(`${file}: forbidden browser import ${target}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!/^(?:node_modules|dist|\..*)$/u.test(entry.name)) await walk(file);
    } else if (/\.(?:[cm]?[jt]s|tsx)$/u.test(entry.name))
      assertBrowserSource(await readFile(file, "utf8"), file);
  }
}
export async function checkWebBoundaries() {
  await walk(app);
  // Neither the shell nor the adapter reaches runtime, persistence, application, testkit or trusted
  // sources, nor authentication-provider, model (cognition) provider or database packages.
  const outward = [
    "@clockgrove/persistence",
    "../../runtime/src/worker.js",
    "@clockgrove/application",
    "@clockgrove/testkit",
    "better-auth",
    "@anthropic-ai/sdk",
    "openai",
    "postgres",
    "pg",
  ];
  for (const [file, targets] of [
    [path.join(web, "negative.ts"), ["phaser", "three", rapier, ...outward]],
    [
      adapter,
      ["react", "@tanstack/react-query", "zustand", "./scene-state.js", rapier, ...outward],
    ],
    [occlusion, ["react", "zustand", "./scene-state.js", "./scene.js", rapier, ...outward]],
    [`${bridge}.ts`, ["react", "zustand", "./scene-state.js", rapier]],
    [physics, ["three", "react", "zustand", "./scene-state.js", ...outward]],
    [path.join(app, "test/negative.ts"), ["phaser", "three"]],
  ]) {
    for (const target of targets) {
      let refused = false;
      try {
        assertBrowserSource(`import value from ${JSON.stringify(target)};`, file);
      } catch {
        refused = true;
      }
      if (!refused) throw new Error(`negative import fixture accepted: ${target} in ${file}`);
    }
  }
  console.log("browser import boundaries verified");
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await checkWebBoundaries();
