import {
  array,
  ContractDecodeError,
  exactKeys,
  integerFields,
  kebabId,
  literal,
  literalVersion,
  nullable,
  optional,
  pattern,
  positiveInteger,
  record,
  relativePath,
  sha256,
  string,
  text,
  utcTimestamp,
} from "./validation.js";

/**
 * The asset manifests of a world's hand-off, written by Assetgrove (`assetgrove`) from the manifest
 * template in the world's target profile (`.assetgrove/profile.json`): a sprite manifest per asset
 * and animation family (`manifests/<assetId>/<family>.json`) and an audio manifest per sound
 * (`manifests/<assetId>/audio.json`, `audio-asset.ts`).
 */

/** The asset-manifest version a scene snapshot's `compatibility.assetManifestVersion` names. */
export const ASSET_MANIFEST_VERSION = 3;
export const ASSET_ANIMATION_FAMILIES = [
  "idle",
  "walk",
  "sniff",
  "eat",
  "play",
  "shelter",
  "static",
  "loop",
] as const;
export type AssetAnimationFamily = (typeof ASSET_ANIMATION_FAMILIES)[number];
export const ASSET_ROLES = ["actor", "object", "terrain", "effect"] as const;
export type AssetRole = (typeof ASSET_ROLES)[number];
export const ASSET_REVIEW_STATUSES = ["pending", "approved", "rejected"] as const;
export type AssetReviewStatus = (typeof ASSET_REVIEW_STATUSES)[number];

export interface AssetSource {
  readonly kind: "authored";
  /** Repository-relative path of the source media. */
  readonly path: string;
  readonly creator: string;
  readonly tool?: string;
}
export interface AssetProvenance {
  readonly prompt?: string;
  readonly references: readonly string[];
}
export interface AssetReview {
  readonly status: AssetReviewStatus;
  /** The reviewer's login; null until reviewed. */
  readonly reviewer: string | null;
  readonly reviewedAt: string | null;
  readonly notes: string;
}
export interface AssetSemantic {
  readonly role: AssetRole;
  readonly entity: string | null;
  readonly archetype: string | null;
}
/** The fields every hand-off manifest carries, sprite or audio. */
export interface AssetManifestHeader {
  readonly assetManifestVersion: typeof ASSET_MANIFEST_VERSION;
  /** Kebab-case. */
  readonly assetId: string;
  readonly source: AssetSource;
  /** An SPDX license identifier. */
  readonly license: string;
  readonly provenance: AssetProvenance;
  readonly review: AssetReview;
  readonly semantic?: AssetSemantic;
  /** SHA-256 of the exact source bytes. */
  readonly contentHash: string;
  /** Absent when the asset's spec names none (the profile's template writes it as optional). */
  readonly accessibilityLabel?: string;
}

export interface SpriteManifest extends AssetManifestHeader {
  readonly animationFamily: AssetAnimationFamily;
  readonly frames: {
    readonly count: number;
    readonly width: number;
    readonly height: number;
    readonly durationMs: number;
  };
  /** The frame pixel that sits on the entity's position. */
  readonly anchor: { readonly x: number; readonly y: number };
  /** World footprint in the pack frame's unit (millimetres). */
  readonly footprint: { readonly width: number; readonly depth: number };
  /** Opaque bounding box of the union of all frames, in frame pixels. */
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** Every opaque colour the source uses, `#rrggbb`, unique; absent when unconstrained. */
  readonly palette?: readonly string[];
}

export const ASSET_MANIFEST_HEADER_KEYS = [
  "assetManifestVersion",
  "assetId",
  "source",
  "license",
  "provenance",
  "review",
  "contentHash",
] as const;

/** The header fields the profile's manifest template writes only when the spec gives them. */
export const ASSET_MANIFEST_OPTIONAL_HEADER_KEYS = ["semantic", "accessibilityLabel"] as const;

/** Decodes the header fields of an already key-checked manifest record. */
export function decodeAssetManifestHeader(
  v: Record<string, unknown>,
  path: string,
): AssetManifestHeader {
  literalVersion(v.assetManifestVersion, ASSET_MANIFEST_VERSION, `${path}.assetManifestVersion`);
  const source = record(v.source, `${path}.source`);
  exactKeys(source, ["kind", "path", "creator"], ["tool"], `${path}.source`);
  const tool = optional(source, "tool", string, `${path}.source`);
  const provenance = record(v.provenance, `${path}.provenance`);
  exactKeys(provenance, ["references"], ["prompt"], `${path}.provenance`);
  const prompt = optional(provenance, "prompt", string, `${path}.provenance`);
  const review = record(v.review, `${path}.review`);
  exactKeys(review, ["status", "reviewer", "reviewedAt", "notes"], [], `${path}.review`);
  const status = literal(review.status, ASSET_REVIEW_STATUSES, `${path}.review.status`);
  const reviewer = nullable(review.reviewer, `${path}.review.reviewer`, string);
  const reviewedAt = nullable(review.reviewedAt, `${path}.review.reviewedAt`, utcTimestamp);
  if (
    (status === "pending") !== (reviewer === null) ||
    (reviewer === null) !== (reviewedAt === null)
  )
    throw new ContractDecodeError(
      `${path}.review`,
      "a reviewed asset names its reviewer and time; a pending one names neither",
    );
  const accessibilityLabel = optional(v, "accessibilityLabel", string, path);
  const semantic = optional(
    v,
    "semantic",
    (value, p) => {
      const s = record(value, p);
      exactKeys(s, ["role", "entity", "archetype"], [], p);
      return Object.freeze({
        role: literal(s.role, ASSET_ROLES, `${p}.role`),
        entity: nullable(s.entity, `${p}.entity`, string),
        archetype: nullable(s.archetype, `${p}.archetype`, string),
      });
    },
    path,
  );
  return {
    assetManifestVersion: ASSET_MANIFEST_VERSION,
    assetId: kebabId(v.assetId, `${path}.assetId`),
    source: Object.freeze({
      kind: literal(source.kind, ["authored"], `${path}.source.kind`),
      path: relativePath(source.path, `${path}.source.path`),
      creator: string(source.creator, `${path}.source.creator`),
      ...(tool === undefined ? {} : { tool }),
    }),
    license: pattern(v.license, /^[A-Za-z0-9.+-]+$/u, `${path}.license`, "an SPDX identifier"),
    provenance: Object.freeze({
      ...(prompt === undefined ? {} : { prompt }),
      references: array(provenance.references, `${path}.provenance.references`, string),
    }),
    review: Object.freeze({
      status,
      reviewer,
      reviewedAt,
      notes: text(review.notes, `${path}.review.notes`),
    }),
    ...(semantic === undefined ? {} : { semantic }),
    contentHash: sha256(v.contentHash, `${path}.contentHash`),
    ...(accessibilityLabel === undefined ? {} : { accessibilityLabel }),
  };
}

export function decodeSpriteManifest(value: unknown, path = "manifest"): SpriteManifest {
  const v = record(value, path);
  exactKeys(
    v,
    [...ASSET_MANIFEST_HEADER_KEYS, "animationFamily", "frames", "anchor", "footprint", "bounds"],
    [...ASSET_MANIFEST_OPTIONAL_HEADER_KEYS, "palette"],
    path,
  );
  const header = decodeAssetManifestHeader(v, path);
  const frames = integerFields(
    v.frames,
    ["count", "width", "height", "durationMs"],
    `${path}.frames`,
    positiveInteger,
  );
  const anchor = integerFields(v.anchor, ["x", "y"], `${path}.anchor`);
  if (anchor.x > frames.width || anchor.y > frames.height)
    throw new ContractDecodeError(`${path}.anchor`, "expected a point within the frame");
  const bounds = integerFields(v.bounds, ["x", "y", "width", "height"], `${path}.bounds`);
  if (
    bounds.width === 0 ||
    bounds.height === 0 ||
    bounds.x + bounds.width > frames.width ||
    bounds.y + bounds.height > frames.height
  )
    throw new ContractDecodeError(`${path}.bounds`, "expected a non-empty box within the frame");
  const palette = optional(
    v,
    "palette",
    (value, p) => {
      const colours = array(value, p, (c, at) => pattern(c, /^#[0-9a-f]{6}$/u, at, "#rrggbb"));
      if (new Set(colours).size !== colours.length)
        throw new ContractDecodeError(p, "expected unique colours");
      return colours;
    },
    path,
  );
  return Object.freeze({
    ...header,
    animationFamily: literal(
      v.animationFamily,
      ASSET_ANIMATION_FAMILIES,
      `${path}.animationFamily`,
    ),
    frames,
    anchor,
    footprint: integerFields(v.footprint, ["width", "depth"], `${path}.footprint`, positiveInteger),
    bounds,
    ...(palette === undefined ? {} : { palette }),
  });
}
