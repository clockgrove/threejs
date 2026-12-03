import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { assertBrowserSource } from "../../../tools/web-boundaries.mjs";

// `pnpm check` runs tools/web-boundaries.mjs with plain-import negatives; these cover the forms it does not.
const sourceFile = fileURLToPath(new URL("../src/negative.ts", import.meta.url));
it("rejects private type-only and import-equals references", () => {
  expect(() =>
    assertBrowserSource('type Private = import("@clockgrove/persistence").Private;', sourceFile),
  ).toThrow();
  expect(() =>
    assertBrowserSource('import Private = require("@clockgrove/runtime");', sourceFile),
  ).toThrow();
  expect(() =>
    assertBrowserSource(
      'declare module "@clockgrove/contracts" { interface SceneProjection { readonly privateData: string; } }',
      sourceFile,
    ),
  ).toThrow("module augmentation forbidden");
});

it("confines Three.js to its renderer and permits only the required server and transient state libraries", () => {
  const rendererFile = fileURLToPath(new URL("../src/renderer.ts", import.meta.url));
  expect(() => assertBrowserSource('import * as THREE from "three";', rendererFile)).toThrow();
  expect(() => assertBrowserSource('import * as THREE from "three";', sourceFile)).toThrow();
  expect(() => assertBrowserSource('import Phaser from "phaser";', rendererFile)).toThrow();
  expect(() =>
    assertBrowserSource('import * as THREE from "three/webgpu";', rendererFile),
  ).not.toThrow();
  expect(() =>
    assertBrowserSource('import { applyScenePatch } from "@clockgrove/client";', rendererFile),
  ).not.toThrow();
  expect(() =>
    assertBrowserSource(
      'import { bloom } from "three/addons/tsl/display/BloomNode.js";',
      rendererFile,
    ),
  ).not.toThrow();
  expect(() =>
    assertBrowserSource(
      'import { bloom } from "three/addons/tsl/display/BloomNode.js";',
      sourceFile,
    ),
  ).toThrow();
  expect(() =>
    assertBrowserSource('import { QueryClient } from "@tanstack/react-query";', sourceFile),
  ).not.toThrow();
  expect(() => assertBrowserSource('import { create } from "zustand";', sourceFile)).not.toThrow();
  expect(() =>
    assertBrowserSource('import internal from "three/src/core/Object3D.js";', rendererFile),
  ).toThrow();
  expect(() =>
    assertBrowserSource('import internal from "zustand/middleware";', sourceFile),
  ).toThrow();
});

it("keeps renderer SDK types and its renderer out of the headless 3D adapter fixture's whole program", () => {
  // Rooted at the fixture with no ambient type packages, a global `THREE.` reference in it fails to
  // resolve, and any import or type reference that reaches Three.js or the renderer joins the program.
  // The files it imports are type-checked by `tsc` in `pnpm check`, also without ambient Three types.
  const directory = fileURLToPath(new URL("..", import.meta.url));
  const tsconfig = ts.readConfigFile(`${directory}tsconfig.json`, ts.sys.readFile).config;
  const { options } = ts.parseJsonConfigFileContent(tsconfig, ts.sys, directory);
  const fixture = `${directory}test/headless-3d-adapter.ts`;
  const program = ts.createProgram([fixture], { ...options, types: [] });
  const source = program.getSourceFile(fixture);
  expect(
    [
      ...program.getOptionsDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    ].map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n")),
  ).toEqual([]);
  expect(
    program
      .getSourceFiles()
      .map(({ fileName }) => fileName)
      .filter((file) =>
        /\/node_modules\/(?:phaser|three|@types\/three)\/|\/src\/renderer\.ts$/u.test(file),
      ),
  ).toEqual([]);
});
