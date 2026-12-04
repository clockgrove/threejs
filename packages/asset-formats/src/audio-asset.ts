import {
  ASSET_MANIFEST_HEADER_KEYS,
  ASSET_MANIFEST_OPTIONAL_HEADER_KEYS,
  type AssetManifestHeader,
  decodeAssetManifestHeader,
} from "./asset-manifest.js";
import {
  array,
  ContractDecodeError,
  exactKeys,
  finite,
  literal,
  nonNegativeInteger,
  nullable,
  optional,
  positive,
  positiveInteger,
  record,
  relativePath,
  sha256,
  string,
} from "./validation.js";

/** The rendition formats a browser plays: Ogg Opus first, AAC-LC in `.m4a` as the fallback. */
export const AUDIO_RENDITION_FORMATS = ["opus", "aac"] as const;
export type AudioRenditionFormat = (typeof AUDIO_RENDITION_FORMATS)[number];

export interface AudioLoop {
  /** In master sample frames; `startFrame < endFrame <=` the master's frame count. */
  readonly startFrame: number;
  readonly endFrame: number;
  readonly bpm?: number;
  readonly bars?: number;
  readonly beatsPerBar?: number;
}
export type AudioRecipeParam = string | number | boolean;
export interface AudioRendition {
  readonly format: AudioRenditionFormat;
  /** The container media type, e.g. `audio/ogg`. */
  readonly mediaType: string;
  readonly codec: string;
  readonly sampleRate: number;
  readonly channels: number;
  /** Frames the decoded rendition carries before the master's frame 0. */
  readonly paddingStartFrames: number;
  /** Frames the decoded rendition carries after the master's last frame. */
  readonly paddingEndFrames: number;
  readonly recipe: readonly {
    readonly op: string;
    readonly params: Readonly<Record<string, AudioRecipeParam>>;
  }[];
  readonly encoder: {
    readonly name: string;
    readonly version: string;
    readonly vendor: string;
    readonly license: string;
    readonly sha256?: string;
  };
  readonly tool?: {
    readonly kind: string;
    readonly tool: string;
    readonly hash: string;
    readonly method: string;
  };
  /** Repository-relative. */
  readonly path: string;
  readonly sha256: string;
  /** The master's `contentHash` this rendition was encoded from. */
  readonly masterSha256: string;
  /** Repository-relative path of the rendition's C2PA manifest. */
  readonly contentCredentials?: string;
}
/** A hand-off audio manifest (`manifests/<assetId>/audio.json`). */
export interface AudioManifest extends AssetManifestHeader {
  readonly kind: "audio";
  /** The master's sample frames. */
  readonly frames: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly durationS: number;
  readonly loudness: {
    /** What `lufs` measures, e.g. `integrated`; `lufs` is null when too short to measure. */
    readonly measure: string;
    readonly lufs: number | null;
    readonly truePeak: number;
  };
  readonly loop?: AudioLoop;
  readonly renditions: readonly AudioRendition[];
}

function recipeParam(value: unknown, path: string): AudioRecipeParam {
  if (typeof value === "string" || typeof value === "boolean") return value;
  return finite(value, path);
}

export function decodeAudioManifest(value: unknown, path = "manifest"): AudioManifest {
  const v = record(value, path);
  exactKeys(
    v,
    [
      ...ASSET_MANIFEST_HEADER_KEYS,
      "kind",
      "frames",
      "sampleRate",
      "channels",
      "durationS",
      "loudness",
      "renditions",
    ],
    [...ASSET_MANIFEST_OPTIONAL_HEADER_KEYS, "loop"],
    path,
  );
  literal(v.kind, ["audio"], `${path}.kind`);
  const header = decodeAssetManifestHeader(v, path);
  const frames = nonNegativeInteger(v.frames, `${path}.frames`);
  const loudness = record(v.loudness, `${path}.loudness`);
  exactKeys(loudness, ["measure", "lufs", "truePeak"], [], `${path}.loudness`);
  const loop = optional(
    v,
    "loop",
    (value, p) => {
      const loop = record(value, p);
      exactKeys(loop, ["startFrame", "endFrame"], ["bpm", "bars", "beatsPerBar"], p);
      const startFrame = nonNegativeInteger(loop.startFrame, `${p}.startFrame`);
      const endFrame = nonNegativeInteger(loop.endFrame, `${p}.endFrame`);
      if (endFrame <= startFrame || endFrame > frames)
        throw new ContractDecodeError(
          `${p}.endFrame`,
          "must follow startFrame and lie within the master's frames",
        );
      const bpm = optional(loop, "bpm", positive, p);
      const bars = optional(loop, "bars", positiveInteger, p);
      const beatsPerBar = optional(loop, "beatsPerBar", positiveInteger, p);
      return Object.freeze({
        startFrame,
        endFrame,
        ...(bpm === undefined ? {} : { bpm }),
        ...(bars === undefined ? {} : { bars }),
        ...(beatsPerBar === undefined ? {} : { beatsPerBar }),
      });
    },
    path,
  );
  const renditions = array(v.renditions, `${path}.renditions`, (value, p): AudioRendition => {
    const r = record(value, p);
    exactKeys(
      r,
      [
        "format",
        "mediaType",
        "codec",
        "sampleRate",
        "channels",
        "paddingStartFrames",
        "paddingEndFrames",
        "recipe",
        "encoder",
        "path",
        "sha256",
        "masterSha256",
      ],
      ["tool", "contentCredentials"],
      p,
    );
    const encoder = record(r.encoder, `${p}.encoder`);
    exactKeys(encoder, ["name", "version", "vendor", "license"], ["sha256"], `${p}.encoder`);
    const encoderHash = optional(encoder, "sha256", sha256, `${p}.encoder`);
    const tool = optional(
      r,
      "tool",
      (value, q) => {
        const t = record(value, q);
        exactKeys(t, ["kind", "tool", "hash", "method"], [], q);
        return Object.freeze({
          kind: string(t.kind, `${q}.kind`),
          tool: string(t.tool, `${q}.tool`),
          hash: sha256(t.hash, `${q}.hash`),
          method: string(t.method, `${q}.method`),
        });
      },
      p,
    );
    const contentCredentials = optional(r, "contentCredentials", relativePath, p);
    return Object.freeze({
      format: literal(r.format, AUDIO_RENDITION_FORMATS, `${p}.format`),
      mediaType: string(r.mediaType, `${p}.mediaType`),
      codec: string(r.codec, `${p}.codec`),
      sampleRate: positiveInteger(r.sampleRate, `${p}.sampleRate`),
      channels: positiveInteger(r.channels, `${p}.channels`),
      paddingStartFrames: nonNegativeInteger(r.paddingStartFrames, `${p}.paddingStartFrames`),
      paddingEndFrames: nonNegativeInteger(r.paddingEndFrames, `${p}.paddingEndFrames`),
      recipe: array(r.recipe, `${p}.recipe`, (value, q) => {
        const step = record(value, q);
        exactKeys(step, ["op", "params"], [], q);
        const params = record(step.params, `${q}.params`);
        return Object.freeze({
          op: string(step.op, `${q}.op`),
          params: Object.freeze(
            Object.fromEntries(
              Object.entries(params).map(([key, param]) => [
                key,
                recipeParam(param, `${q}.params.${key}`),
              ]),
            ),
          ),
        });
      }),
      encoder: Object.freeze({
        name: string(encoder.name, `${p}.encoder.name`),
        version: string(encoder.version, `${p}.encoder.version`),
        vendor: string(encoder.vendor, `${p}.encoder.vendor`),
        license: string(encoder.license, `${p}.encoder.license`),
        ...(encoderHash === undefined ? {} : { sha256: encoderHash }),
      }),
      ...(tool === undefined ? {} : { tool }),
      path: relativePath(r.path, `${p}.path`),
      sha256: sha256(r.sha256, `${p}.sha256`),
      masterSha256: sha256(r.masterSha256, `${p}.masterSha256`),
      ...(contentCredentials === undefined ? {} : { contentCredentials }),
    });
  });
  if (
    renditions.length === 0 ||
    new Set(renditions.map((r) => r.format)).size !== renditions.length
  )
    throw new ContractDecodeError(
      `${path}.renditions`,
      "expected at least one rendition and at most one per format",
    );
  renditions.forEach((r, index) => {
    if (r.masterSha256 !== header.contentHash)
      throw new ContractDecodeError(
        `${path}.renditions[${index}].masterSha256`,
        "expected the manifest's contentHash",
      );
  });
  return Object.freeze({
    ...header,
    kind: "audio",
    frames,
    sampleRate: positiveInteger(v.sampleRate, `${path}.sampleRate`),
    channels: positiveInteger(v.channels, `${path}.channels`),
    durationS: positive(v.durationS, `${path}.durationS`),
    loudness: Object.freeze({
      measure: string(loudness.measure, `${path}.loudness.measure`),
      lufs: nullable(loudness.lufs, `${path}.loudness.lufs`, finite),
      truePeak: finite(loudness.truePeak, `${path}.loudness.truePeak`),
    }),
    ...(loop === undefined ? {} : { loop }),
    renditions,
  });
}
