import { ASSET_ANIMATION_FAMILIES, type AssetAnimationFamily } from "./asset-manifest.js";
import {
  array,
  boolean,
  ContractDecodeError,
  exactKeys,
  integerFields,
  kebabId,
  literal,
  nonNegativeInteger,
  optional,
  positive,
  positiveInteger,
  record,
  relativePath,
  sha256,
  string,
} from "./validation.js";

/**
 * A hand-off's sprite atlas index (`atlas/sprites.json`), written by Assetgrove's `atlas-pack`
 * preset in TexturePacker's multi-pack layout. A sprite key is opaque: `meta.sprites` names its
 * asset id and family. A sprite is either an animation, its frames named in `animations`, or a
 * single frame named by the sprite key itself (`spriteFrames`).
 */

export interface AtlasRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export interface AtlasFrame {
  readonly filename: string;
  /** Where the frame sits in its page, in page pixels. */
  readonly frame: AtlasRect;
  readonly rotated: boolean;
  readonly trimmed: boolean;
  readonly spriteSourceSize: AtlasRect;
  readonly sourceSize: { readonly w: number; readonly h: number };
  /** Milliseconds; absent on a single-frame sprite. */
  readonly duration?: number;
  readonly sha256: string;
}
export interface AtlasPage {
  /** The page's PNG, relative to the index. */
  readonly image: string;
  /** The page's KTX2 rendition, relative to the index. */
  readonly ktx2?: string;
  readonly format: string;
  readonly size: { readonly w: number; readonly h: number };
  readonly scale: number;
  readonly frames: readonly AtlasFrame[];
  /** SHA-256 of each of the page's files, keyed by the file name. */
  readonly checksums: Readonly<Record<string, string>>;
}
export interface SpriteAtlas {
  readonly textures: readonly AtlasPage[];
  /** A sprite key's frame filenames, in play order. */
  readonly animations: Readonly<Record<string, readonly string[]>>;
  readonly meta: {
    readonly app: string;
    readonly version: string;
    readonly maxSize: number;
    readonly padding: number;
    readonly sources: Readonly<
      Record<string, { readonly digitalSourceType: string; readonly models: readonly string[] }>
    >;
    readonly sprites: Readonly<
      Record<string, { readonly assetId: string; readonly animationFamily: AssetAnimationFamily }>
    >;
  };
}

function keyed<T>(
  value: unknown,
  path: string,
  decode: (item: unknown, itemPath: string) => T,
): Readonly<Record<string, T>> {
  const v = record(value, path);
  return Object.freeze(
    Object.fromEntries(
      Object.entries(v).map(([key, item]) => [key, decode(item, `${path}.${key}`)]),
    ),
  );
}
const size = (value: unknown, path: string) =>
  integerFields(value, ["w", "h"], path, positiveInteger);
const rect = (value: unknown, path: string) => integerFields(value, ["x", "y", "w", "h"], path);

export function decodeSpriteAtlas(value: unknown, path = "atlas"): SpriteAtlas {
  const v = record(value, path);
  exactKeys(v, ["textures", "animations", "meta"], [], path);
  const filenames = new Set<string>();
  const textures = array(v.textures, `${path}.textures`, (value, p): AtlasPage => {
    const t = record(value, p);
    exactKeys(t, ["image", "format", "size", "scale", "frames", "checksums"], ["ktx2"], p);
    const image = relativePath(t.image, `${p}.image`);
    const ktx2 = optional(t, "ktx2", relativePath, p);
    const pageSize = size(t.size, `${p}.size`);
    const frames = array(t.frames, `${p}.frames`, (value, q): AtlasFrame => {
      const f = record(value, q);
      exactKeys(
        f,
        ["filename", "frame", "rotated", "trimmed", "spriteSourceSize", "sourceSize", "sha256"],
        ["duration"],
        q,
      );
      const filename = string(f.filename, `${q}.filename`);
      if (filenames.has(filename))
        throw new ContractDecodeError(`${q}.filename`, "duplicate frame filename");
      filenames.add(filename);
      const frame = rect(f.frame, `${q}.frame`);
      if (
        frame.w === 0 ||
        frame.h === 0 ||
        frame.x + frame.w > pageSize.w ||
        frame.y + frame.h > pageSize.h
      )
        throw new ContractDecodeError(`${q}.frame`, "expected a non-empty box within the page");
      const duration = optional(f, "duration", positiveInteger, q);
      return Object.freeze({
        filename,
        frame,
        rotated: boolean(f.rotated, `${q}.rotated`),
        trimmed: boolean(f.trimmed, `${q}.trimmed`),
        spriteSourceSize: rect(f.spriteSourceSize, `${q}.spriteSourceSize`),
        sourceSize: size(f.sourceSize, `${q}.sourceSize`),
        ...(duration === undefined ? {} : { duration }),
        sha256: sha256(f.sha256, `${q}.sha256`),
      });
    });
    const checksums = keyed(t.checksums, `${p}.checksums`, sha256);
    const files = [image, ...(ktx2 === undefined ? [] : [ktx2])];
    if (
      Object.keys(checksums).length !== files.length ||
      files.some((file) => !(file in checksums))
    )
      throw new ContractDecodeError(`${p}.checksums`, "expected one checksum per page file");
    return Object.freeze({
      image,
      ...(ktx2 === undefined ? {} : { ktx2 }),
      format: string(t.format, `${p}.format`),
      size: pageSize,
      scale: positive(t.scale, `${p}.scale`),
      frames,
      checksums,
    });
  });
  const animations = keyed(v.animations, `${path}.animations`, (value, p) => {
    const names = array(value, p, (name, q) => {
      const filename = string(name, q);
      if (!filenames.has(filename)) throw new ContractDecodeError(q, "names no atlas frame");
      return filename;
    });
    if (names.length === 0) throw new ContractDecodeError(p, "expected at least one frame");
    return names;
  });

  const meta = record(v.meta, `${path}.meta`);
  exactKeys(
    meta,
    ["app", "version", "maxSize", "padding", "sources", "sprites"],
    [],
    `${path}.meta`,
  );
  const sources = keyed(meta.sources, `${path}.meta.sources`, (value, p) => {
    const s = record(value, p);
    exactKeys(s, ["digitalSourceType", "models"], [], p);
    return Object.freeze({
      digitalSourceType: string(s.digitalSourceType, `${p}.digitalSourceType`),
      models: array(s.models, `${p}.models`, string),
    });
  });
  const sprites = keyed(meta.sprites, `${path}.meta.sprites`, (value, p) => {
    const s = record(value, p);
    exactKeys(s, ["assetId", "animationFamily"], [], p);
    const assetId = kebabId(s.assetId, `${p}.assetId`);
    const animationFamily = literal(
      s.animationFamily,
      ASSET_ANIMATION_FAMILIES,
      `${p}.animationFamily`,
    );
    return Object.freeze({ assetId, animationFamily });
  });
  for (const key of Object.keys(sprites)) {
    if (!(key in animations) && !filenames.has(key))
      throw new ContractDecodeError(
        `${path}.meta.sprites.${key}`,
        "names neither an animation nor an atlas frame",
      );
  }
  for (const key of Object.keys(animations))
    if (!(key in sprites))
      throw new ContractDecodeError(`${path}.animations.${key}`, "names no sprite in meta.sprites");
  for (const key of Object.keys(sources))
    if (!(key in sprites))
      throw new ContractDecodeError(
        `${path}.meta.sources.${key}`,
        "names no sprite in meta.sprites",
      );

  return Object.freeze({
    textures,
    animations,
    meta: Object.freeze({
      app: string(meta.app, `${path}.meta.app`),
      version: string(meta.version, `${path}.meta.version`),
      maxSize: positiveInteger(meta.maxSize, `${path}.meta.maxSize`),
      padding: nonNegativeInteger(meta.padding, `${path}.meta.padding`),
      sources,
      sprites,
    }),
  });
}

/** A sprite's frames in play order, each with the index of the page that holds it. */
export function spriteFrames(
  atlas: SpriteAtlas,
  key: string,
): readonly { readonly page: number; readonly frame: AtlasFrame }[] {
  const names = atlas.animations[key] ?? [key];
  return names.map((name) => {
    for (const [page, texture] of atlas.textures.entries()) {
      const frame = texture.frames.find((f) => f.filename === name);
      if (frame) return { page, frame };
    }
    throw new ContractDecodeError(`atlas.animations.${key}`, `names no atlas frame ${name}`);
  });
}
