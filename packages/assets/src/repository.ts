import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AssetManifest,
  type AssetStyleProfile,
  type AudioTargetProfile,
  decodeAssetManifest,
  decodeAssetStyleProfile,
  decodeAudioAssetManifest,
  decodeAudioTargetProfile,
  decodeModelAssetManifest,
  decodeModelTargetProfile,
  decodePackPresentation,
  type ModelAssetManifest,
  type ModelTargetProfile,
  modelSideImages,
  type PackPresentation,
} from "@clockgrove/asset-formats";
import { ContractDecodeError } from "@clockgrove/contracts";
import type { AssetEntry } from "./atlas.js";
import type { AudioManifestFile } from "./audio.js";

export const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../../../..");

export interface ManifestFile extends AssetEntry {
  /** Repository-relative path of the manifest JSON. */
  readonly path: string;
}
const names = (dir: string, suffix: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => n.endsWith(suffix))
        .sort()
    : [];
/** Parses a JSON file, naming the file when it is malformed (`JSON_INVALID`). */
// biome-ignore lint/suspicious/noExplicitAny: pack resources are read structurally
export function readJson(path: string): Record<string, any> {
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`JSON_INVALID: ${path}: ${(error as Error).message}`);
  }
}

/** Runs a contract decoder, turning its field-path refusal into a coded input error. */
export function decodeAs<T>(code: string, decode: () => T): T {
  try {
    return decode();
  } catch (error) {
    if (error instanceof ContractDecodeError) throw new Error(`${code}: ${error.message}`);
    throw error;
  }
}

/** Presentation data lives beside presentation.json, outside the simulation pack hash. */
export function readAssetStyleProfile(root: string, packDir: string): AssetStyleProfile {
  const path = join(root, packDir, "asset-style.json");
  if (!existsSync(path)) throw new Error(`STYLE_PROFILE_REQUIRED: ${path}`);
  try {
    return decodeAssetStyleProfile(readJson(path), path);
  } catch (error) {
    throw new Error(`STYLE_PROFILE_INVALID: ${(error as Error).message}`);
  }
}

export function readManifests(root: string, assetRoot = "assets"): ManifestFile[] {
  const base = join(root, assetRoot, "manifests");
  const files: ManifestFile[] = [];
  for (const assetId of existsSync(base) ? readdirSync(base).sort() : [])
    for (const name of names(join(base, assetId), ".json")) {
      const path = `${assetRoot}/manifests/${assetId}/${name}`;
      const json = readJson(join(root, path));
      if (json.kind === "model" || json.kind === "audio") continue;
      const manifest: AssetManifest = decodeAs("ASSET_MANIFEST_INVALID", () =>
        decodeAssetManifest(json, path),
      );
      files.push({
        path,
        manifest,
        bytes: readFileSync(join(root, dirname(assetRoot), manifest.source.path)),
        ...(manifest.material === undefined
          ? {}
          : {
              materialSources: readMaterialSources(root, dirname(assetRoot), manifest),
            }),
      });
    }
  return files;
}

/** Every pack directory under `worldRoot` holding a `presentation.json`. */
function presentationDirectories(root: string, worldRoot: string): string[] {
  const directories: string[] = [];
  function visit(directory: string): void {
    if (!existsSync(directory)) return;
    if (existsSync(join(directory, "presentation.json"))) directories.push(directory);
    for (const entry of readdirSync(directory, { withFileTypes: true }))
      if (entry.isDirectory() && !["node_modules", ".git", "assets"].includes(entry.name))
        visit(join(directory, entry.name));
  }
  visit(join(root, worldRoot));
  return directories;
}
/** The decoded `presentation.json` of every pack under `worldRoot`, without its scene placements. */
export function readPackPresentations(root: string, worldRoot = "worlds"): PackPresentation[] {
  return presentationDirectories(root, worldRoot)
    .sort()
    .map((pack) => {
      const file = join(pack, "presentation.json");
      return decodeAs("PRESENTATION_INVALID", () => decodePackPresentation(readJson(file), file));
    });
}

export function readMaterialSources(
  root: string,
  worldRoot: string,
  manifest: AssetManifest,
): Readonly<Record<string, Uint8Array>> {
  const sources: Record<string, Uint8Array> = {};
  for (const rendition of manifest.material?.renditions ?? [])
    for (const source of Object.values(rendition.channels)) {
      const path = join(root, worldRoot, source.path);
      if (existsSync(path)) sources[source.path] = readFileSync(path);
    }
  return sources;
}

export interface ModelManifestFile {
  readonly path: string;
  readonly manifest: ModelAssetManifest;
  readonly bytes: Uint8Array;
  readonly levelSources?: Readonly<Record<string, Uint8Array>>;
}
export function readModelTargetProfile(root: string, packDir: string): ModelTargetProfile {
  const path = join(root, packDir, "model-target.json");
  if (!existsSync(path)) throw new Error(`MODEL_PROFILE_REQUIRED: ${path}`);
  return decodeAs("MODEL_PROFILE_INVALID", () => decodeModelTargetProfile(readJson(path), path));
}
export function readModelBytes(root: string, manifest: ModelAssetManifest): Uint8Array {
  return readModelSource(root, manifest.output.path);
}
function readModelSource(root: string, source: string): Uint8Array {
  const path = resolve(root, source);
  if (relative(root, path).startsWith(".."))
    throw new Error("ASSET_PATH_INVALID: model output is outside world");
  if (!existsSync(path) || !statSync(path).isFile())
    throw new Error(`MODEL_SOURCE_REQUIRED: ${source}`);
  if (relative(realpathSync(root), realpathSync(path)).startsWith(".."))
    throw new Error("ASSET_PATH_INVALID: model output resolves outside world");
  return readFileSync(path);
}
export function readModelLevelSources(
  root: string,
  manifest: ModelAssetManifest,
): Readonly<Record<string, Uint8Array>> {
  const sources: Record<string, Uint8Array> = Object.fromEntries(
    (manifest.output.levels ?? []).flatMap((level) =>
      level.path && level.path !== manifest.output.path
        ? [[level.path, readModelSource(root, level.path)]]
        : [],
    ),
  );
  // Side images: a missing one is left out, so validation names it with MODEL_SIDE_IMAGE_REQUIRED.
  for (const { image } of modelSideImages(manifest.output))
    if (existsSync(resolve(root, image.path)))
      sources[image.path] = readModelSource(root, image.path);
  return sources;
}
export function readModelManifests(root: string, assetRoot = "assets"): ModelManifestFile[] {
  const base = join(root, assetRoot, "manifests");
  const files: ModelManifestFile[] = [];
  for (const assetId of existsSync(base) ? readdirSync(base).sort() : [])
    for (const name of names(join(base, assetId), ".json")) {
      const path = `${assetRoot}/manifests/${assetId}/${name}`;
      const json = readJson(join(root, path));
      if (json.kind !== "model") continue;
      const manifest = decodeAs("ASSET_MANIFEST_INVALID", () =>
        decodeModelAssetManifest(json, path),
      );
      if (name !== "model.json" || assetId !== manifest.assetId)
        throw new Error(
          `MODEL_MANIFEST_PATH: expected assets/manifests/${manifest.assetId}/model.json`,
        );
      files.push({
        path,
        manifest,
        bytes: readModelBytes(join(root, dirname(assetRoot)), manifest),
        levelSources: readModelLevelSources(join(root, dirname(assetRoot)), manifest),
      });
    }
  return files;
}

export function readAudioTargetProfile(root: string, packDir: string): AudioTargetProfile {
  const path = join(root, packDir, "audio-target.json");
  if (!existsSync(path)) throw new Error(`AUDIO_PROFILE_REQUIRED: ${path}`);
  return decodeAs("AUDIO_PROFILE_INVALID", () => decodeAudioTargetProfile(readJson(path), path));
}
/** Every `kind: "audio"` manifest, at `assets/manifests/<assetId>/audio.json`. */
export function readAudioManifests(root: string, assetRoot = "assets"): AudioManifestFile[] {
  const base = join(root, assetRoot, "manifests");
  const files: AudioManifestFile[] = [];
  for (const assetId of existsSync(base) ? readdirSync(base).sort() : [])
    for (const name of names(join(base, assetId), ".json")) {
      const path = `${assetRoot}/manifests/${assetId}/${name}`;
      const json = readJson(join(root, path));
      if (json.kind !== "audio") continue;
      const manifest = decodeAs("ASSET_MANIFEST_INVALID", () =>
        decodeAudioAssetManifest(json, path),
      );
      if (name !== "audio.json" || assetId !== manifest.assetId)
        throw new Error(
          `AUDIO_MANIFEST_PATH: expected assets/manifests/${manifest.assetId}/audio.json`,
        );
      files.push({ path, manifest });
    }
  return files;
}
