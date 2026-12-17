import {
  array,
  ContractDecodeError,
  decodeOpaqueId,
  exactKeys,
  integer,
  literal,
  literalVersion,
  MAX_SURFACE_DECALS,
  nonNegativeInteger,
  type ObjectId,
  optional,
  record,
  type SceneCueKind,
  string,
} from "@clockgrove/client";
import {
  ASSET_ANIMATION_FAMILIES,
  ASSET_MANIFEST_VERSION,
  type AssetAnimationFamily,
} from "./asset-manifest.js";

/**
 * A world pack's presentation record (one entry of `presentations.json`) and its reader: how a client draws the
 * pack's objects, effects, graded surfaces and sounds, by the asset ids of the world's Assetgrove
 * hand-off. World data, not the engine's (issue 648): the web client validates it on load.
 * Browser-safe; it imports only the engine's public contracts and this package.
 */

function nullable<T>(value: unknown, path: string, decode: (v: unknown, p: string) => T): T | null {
  return value === null ? null : decode(value, path);
}
function pattern(value: unknown, expression: RegExp, path: string, what: string): string {
  const decoded = string(value, path);
  if (!expression.test(decoded)) throw new ContractDecodeError(path, `expected ${what}`);
  return decoded;
}
const kebab = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
function kebabId(value: unknown, path: string): string {
  return pattern(value, kebab, path, "a kebab-case id");
}
function positiveInteger(value: unknown, path: string): number {
  const result = nonNegativeInteger(value, path);
  if (result === 0) throw new ContractDecodeError(path, "expected a positive integer");
  return result;
}

/** The pack presentation-metadata version. */
export const PACK_PRESENTATION_VERSION = 1;

/**
 * Surface presentation (issue 267): how a world draws the graded surface state its pack declares.
 * The look is derived from state and these records, never stored.
 */
export const SURFACE_TIERS = ["low", "medium", "high"] as const;
export type SurfaceTier = (typeof SURFACE_TIERS)[number];

/** One tier's renderer-neutral treatment of a band: a tint over the zone and whether marks show. */
export interface SurfaceTierTreatment {
  readonly tint: string;
  readonly opacity: number;
  readonly marks: boolean;
}
export type SurfaceTierTreatments = Readonly<Record<SurfaceTier, SurfaceTierTreatment>>;
export type SurfaceDecalBudgets = Readonly<Record<SurfaceTier, number>>;

/** A pack presentation's surface bindings: zone labels, band treatments and decal budgets. */
export interface PackSurfacePresentation {
  readonly decals: SurfaceDecalBudgets;
  readonly zones: readonly { readonly zoneId: string; readonly label: string }[];
  readonly treatments: readonly {
    readonly channel: string;
    readonly band: string;
    /** Plain text completing the zone's label into the text path's sentence ("is scratched"). */
    readonly phrase: string;
    readonly tiers: SurfaceTierTreatments;
  }[];
}

function text(value: unknown, path: string): string {
  const s = string(value, path);
  if (s.trim() === "" || s.trim() !== s)
    throw new ContractDecodeError(path, "expected non-empty text without surrounding whitespace");
  return s;
}
function tint(value: unknown, path: string): string {
  const c = string(value, path);
  if (!/^#[0-9a-f]{6}$/u.test(c)) throw new ContractDecodeError(path, "expected RGB hex colour");
  return c;
}
function boundedInteger(value: unknown, path: string, min: number, max: number): number {
  const n = integer(value, path);
  if (n < min || n > max) throw new ContractDecodeError(path, `expected ${min} to ${max}`);
  return n;
}

export function decodeSurfaceTierTreatments(value: unknown, path: string): SurfaceTierTreatments {
  const v = record(value, path);
  exactKeys(v, SURFACE_TIERS, [], path);
  const tier = (key: SurfaceTier): SurfaceTierTreatment => {
    const p = `${path}.${key}`;
    const t = record(v[key], p);
    exactKeys(t, ["tint", "opacity", "marks"], [], p);
    if (typeof t.opacity !== "number" || !Number.isFinite(t.opacity))
      throw new ContractDecodeError(`${p}.opacity`, "expected a number from 0 to 1");
    if (t.opacity < 0 || t.opacity > 1)
      throw new ContractDecodeError(`${p}.opacity`, "expected a number from 0 to 1");
    if (typeof t.marks !== "boolean")
      throw new ContractDecodeError(`${p}.marks`, "expected a boolean");
    return { tint: tint(t.tint, `${p}.tint`), opacity: t.opacity, marks: t.marks };
  };
  return { low: tier("low"), medium: tier("medium"), high: tier("high") };
}

function decodeDecalBudgets(value: unknown, path: string): SurfaceDecalBudgets {
  const v = record(value, path);
  exactKeys(v, SURFACE_TIERS, [], path);
  const budget = (key: SurfaceTier) =>
    boundedInteger(v[key], `${path}.${key}`, 0, MAX_SURFACE_DECALS);
  return { low: budget("low"), medium: budget("medium"), high: budget("high") };
}

export function decodePackSurfacePresentation(
  value: unknown,
  path = "surfaces",
): PackSurfacePresentation {
  const v = record(value, path);
  exactKeys(v, ["decals", "zones", "treatments"], [], path);
  const zoneIds = new Set<string>();
  const zones = array(v.zones, `${path}.zones`, (item, p) => {
    const zone = record(item, p);
    exactKeys(zone, ["zoneId", "label"], [], p);
    const zoneId = text(zone.zoneId, `${p}.zoneId`);
    if (zoneIds.has(zoneId)) throw new ContractDecodeError(`${p}.zoneId`, "duplicate zone");
    zoneIds.add(zoneId);
    return { zoneId, label: text(zone.label, `${p}.label`) };
  });
  const bands = new Set<string>();
  const treatments = array(v.treatments, `${path}.treatments`, (item, p) => {
    const t = record(item, p);
    exactKeys(t, ["channel", "band", "phrase", "tiers"], [], p);
    const channel = text(t.channel, `${p}.channel`);
    const band = text(t.band, `${p}.band`);
    const key = JSON.stringify([channel, band]);
    if (bands.has(key)) throw new ContractDecodeError(p, "duplicate channel band");
    bands.add(key);
    return {
      channel,
      band,
      phrase: text(t.phrase, `${p}.phrase`),
      tiers: decodeSurfaceTierTreatments(t.tiers, `${p}.tiers`),
    };
  });
  return { decals: decodeDecalBudgets(v.decals, `${path}.decals`), zones, treatments };
}

export interface SurfaceDecalRefusal {
  readonly code: "SURFACE_DECAL_BUDGET_EXCEEDED";
  readonly tier: SurfaceTier;
  readonly required: number;
  readonly budget: number;
}

/**
 * Whether a presentation's decal budget holds every mark its pack can keep: at each tier, the summed
 * mark capacity of the labelled zones with a channel whose band treatment draws marks at that tier
 * must fit that tier's budget, so a renderer never has to drop a mark. `undefined` when it fits.
 */
export function surfaceDecalRefusal(
  surfaces: PackSurfacePresentation,
  zones: readonly {
    readonly zoneId: string;
    readonly channels: readonly string[];
    readonly markCapacity: number;
  }[],
): SurfaceDecalRefusal | undefined {
  const labelled = new Set(surfaces.zones.map((zone) => zone.zoneId));
  for (const tier of SURFACE_TIERS) {
    const marked = new Set(
      surfaces.treatments.filter((t) => t.tiers[tier].marks).map((t) => t.channel),
    );
    const required = zones
      .filter((zone) => labelled.has(zone.zoneId) && zone.channels.some((c) => marked.has(c)))
      .reduce((sum, zone) => sum + zone.markCapacity, 0);
    const budget = surfaces.decals[tier];
    if (required > budget) return { code: "SURFACE_DECAL_BUDGET_EXCEEDED", tier, required, budget };
  }
  return undefined;
}

/**
 * What in an actor's committed state fires a pack's audio event, whatever art the world ships:
 * `move` while its movement is active, `arrive` as it comes to stand at its selected action's target.
 */
export const AUDIO_EVENT_TRIGGERS = ["move", "arrive"] as const;
export type AudioEventTrigger = (typeof AUDIO_EVENT_TRIGGERS)[number];
/** The selected-action kinds an audio event may be limited to. */
export const AUDIO_EVENT_ACTIONS = ["stay", "seek-food", "seek-shelter", "seek-water"] as const;
export type AudioEventAction = (typeof AUDIO_EVENT_ACTIONS)[number];
/** One pack-declared actor event bound to a sound (`assetId`) or a variant set (`variantSet`). */
export interface PackAudioEvent {
  /** The pack's name for the event, unique in the presentation. */
  readonly event: string;
  /**
   * What fires it, from the actor's committed state and never from the art: `move` while the
   * actor's movement is active, `arrive` once as it comes to stand at its selected action's target.
   */
  readonly on: AudioEventTrigger;
  /** Only while the actor's selected action is one of these kinds; any action when absent. */
  readonly actions?: readonly AudioEventAction[];
  /** For `move` only: repeat interval in simulated milliseconds, from the movement's start. */
  readonly everyMs?: number;
  readonly assetId?: string;
  readonly variantSet?: string;
  /** Higher survives: over a budget, the lowest-priority sound is the one dropped. */
  readonly priority: number;
}
/** A pack presentation's audio: its soundtrack and the sounds its actor events make. */
export interface PackAudioPresentation {
  readonly soundtrack?: { readonly assetId: string };
  /** Each variant set's interchangeable sounds, by asset id; an event's `variantSet` names one. */
  readonly variantSets?: Readonly<Record<string, readonly string[]>>;
  readonly events: readonly PackAudioEvent[];
}
/**
 * The highest event priority; the soundtrack ranks above every event (decision: a closed 0–100
 * range keeps a pack's priorities comparable with another pack's and leaves the soundtrack a rank
 * no event can take; 101 levels are more than any world's handful of event kinds needs).
 */
export const MAX_AUDIO_EVENT_PRIORITY = 100;
/** The fastest repeat (decision: 50 ms, twenty steps a second, faster than any gait). */
export const MIN_AUDIO_EVENT_EVERY_MS = 50;

export function decodePackAudioPresentation(value: unknown, path = "audio"): PackAudioPresentation {
  const v = record(value, path);
  exactKeys(v, ["events"], ["soundtrack", "variantSets"], path);
  const soundtrack = optional(
    v,
    "soundtrack",
    (value, p) => {
      const track = record(value, p);
      exactKeys(track, ["assetId"], [], p);
      return Object.freeze({ assetId: kebabId(track.assetId, `${p}.assetId`) });
    },
    path,
  );
  const variantSets = optional(
    v,
    "variantSets",
    (value, p) => {
      const sets = record(value, p);
      return Object.freeze(
        Object.fromEntries(
          Object.entries(sets).map(([name, members]) => {
            const q = `${p}.${name}`;
            kebabId(name, q);
            const ids = array(members, q, kebabId);
            if (ids.length === 0) throw new ContractDecodeError(q, "expected at least one asset");
            if (new Set(ids).size !== ids.length)
              throw new ContractDecodeError(q, "duplicate asset");
            return [name, ids];
          }),
        ),
      );
    },
    path,
  );
  const names = new Set<string>();
  const events = array(v.events, `${path}.events`, (item, p) => {
    const e = record(item, p);
    exactKeys(e, ["event", "on", "priority"], ["actions", "everyMs", "assetId", "variantSet"], p);
    const event = kebabId(e.event, `${p}.event`);
    if (names.has(event)) throw new ContractDecodeError(`${p}.event`, "duplicate event");
    names.add(event);
    if ((e.assetId === undefined) === (e.variantSet === undefined))
      throw new ContractDecodeError(p, "expected exactly one of assetId and variantSet");
    const on = literal(e.on, AUDIO_EVENT_TRIGGERS, `${p}.on`);
    const actions = optional(
      e,
      "actions",
      (value, q) => {
        const kinds = array(value, q, (kind, r) => literal(kind, AUDIO_EVENT_ACTIONS, r));
        if (kinds.length === 0) throw new ContractDecodeError(q, "expected at least one action");
        if (new Set(kinds).size !== kinds.length)
          throw new ContractDecodeError(q, "duplicate action");
        return kinds;
      },
      p,
    );
    const everyMs = optional(e, "everyMs", positiveInteger, p);
    if (everyMs !== undefined && on !== "move")
      throw new ContractDecodeError(`${p}.everyMs`, "expected only on a move event");
    if (everyMs !== undefined && everyMs < MIN_AUDIO_EVENT_EVERY_MS)
      throw new ContractDecodeError(
        `${p}.everyMs`,
        `expected at least ${MIN_AUDIO_EVENT_EVERY_MS}`,
      );
    const priority = nonNegativeInteger(e.priority, `${p}.priority`);
    if (priority > MAX_AUDIO_EVENT_PRIORITY)
      throw new ContractDecodeError(
        `${p}.priority`,
        `expected at most ${MAX_AUDIO_EVENT_PRIORITY}`,
      );
    const assetId = optional(e, "assetId", kebabId, p);
    const variantSet = optional(e, "variantSet", kebabId, p);
    if (variantSet !== undefined && !(variantSets !== undefined && variantSet in variantSets))
      throw new ContractDecodeError(`${p}.variantSet`, "names no declared variant set");
    return Object.freeze({
      event,
      on,
      ...(actions === undefined ? {} : { actions }),
      ...(everyMs === undefined ? {} : { everyMs }),
      ...(assetId === undefined ? {} : { assetId }),
      ...(variantSet === undefined ? {} : { variantSet }),
      priority,
    });
  });
  return Object.freeze({
    ...(soundtrack === undefined ? {} : { soundtrack }),
    ...(variantSets === undefined ? {} : { variantSets }),
    events,
  });
}

/** Every transient cue kind the engine sends; a pack binds each at most once. */
export const PACK_CUE_KINDS = [
  "footstep",
  "splash",
  "particle",
  "sound",
  "emote",
  "hover_hint",
  "animation_transition",
] as const satisfies readonly SceneCueKind[];
/**
 * How one kind of the engine's transient cues looks and sounds: the engine's pack names the cue
 * (`CueBinding {cue, effect?, sound?}`), the client says which effect and which sound play it.
 */
export interface PackCueBinding {
  readonly cue: SceneCueKind;
  readonly effect?: { readonly assetId: string; readonly animationFamily: AssetAnimationFamily };
  readonly sound?: { readonly assetId: string; readonly priority: number };
}

export function decodePackCueBindings(value: unknown, path = "cues"): readonly PackCueBinding[] {
  const seen = new Set<SceneCueKind>();
  return array(value, path, (item, p) => {
    const v = record(item, p);
    exactKeys(v, ["cue"], ["effect", "sound"], p);
    const cue: SceneCueKind = literal(v.cue, PACK_CUE_KINDS, `${p}.cue`);
    if (seen.has(cue)) throw new ContractDecodeError(`${p}.cue`, "duplicate cue");
    seen.add(cue);
    if (v.effect === undefined && v.sound === undefined)
      throw new ContractDecodeError(p, "expected an effect or a sound");
    const effect = optional(
      v,
      "effect",
      (value, q) => {
        const e = record(value, q);
        exactKeys(e, ["assetId", "animationFamily"], [], q);
        return Object.freeze({
          assetId: kebabId(e.assetId, `${q}.assetId`),
          animationFamily: literal(
            e.animationFamily,
            ASSET_ANIMATION_FAMILIES,
            `${q}.animationFamily`,
          ),
        });
      },
      p,
    );
    const sound = optional(
      v,
      "sound",
      (value, q) => {
        const s = record(value, q);
        exactKeys(s, ["assetId", "priority"], [], q);
        const priority = nonNegativeInteger(s.priority, `${q}.priority`);
        if (priority > MAX_AUDIO_EVENT_PRIORITY)
          throw new ContractDecodeError(
            `${q}.priority`,
            `expected at most ${MAX_AUDIO_EVENT_PRIORITY}`,
          );
        return Object.freeze({ assetId: kebabId(s.assetId, `${q}.assetId`), priority });
      },
      p,
    );
    return Object.freeze({
      cue,
      ...(effect === undefined ? {} : { effect }),
      ...(sound === undefined ? {} : { sound }),
    });
  });
}

/** How a world pack's environment bands look (issue 97): the bands are names the pack chooses. */
export interface PackEnvironmentPresentation {
  /** The daylight, 0 (night) to 1 (full day), each light band is drawn with. */
  readonly lightBands: readonly { readonly band: string; readonly daylight: number }[];
  /** The grade tint, `#rrggbb`, each temperature band is drawn with. */
  readonly temperatureBands: readonly { readonly band: string; readonly tint: string }[];
}

export function decodePackEnvironmentPresentation(
  value: unknown,
  path = "environment",
): PackEnvironmentPresentation {
  const v = record(value, path);
  exactKeys(v, ["lightBands", "temperatureBands"], [], path);
  const bandOf = (seen: Set<string>, entry: Record<string, unknown>, p: string): string => {
    const band = text(entry.band, `${p}.band`);
    if (seen.has(band)) throw new ContractDecodeError(`${p}.band`, "duplicate band");
    seen.add(band);
    return band;
  };
  const lights = new Set<string>();
  const lightBands = array(v.lightBands, `${path}.lightBands`, (item, p) => {
    const entry = record(item, p);
    exactKeys(entry, ["band", "daylight"], [], p);
    const band = bandOf(lights, entry, p);
    const daylight = entry.daylight;
    if (typeof daylight !== "number" || !Number.isFinite(daylight) || daylight < 0 || daylight > 1)
      throw new ContractDecodeError(`${p}.daylight`, "expected a number from 0 to 1");
    return Object.freeze({ band, daylight });
  });
  const temperatures = new Set<string>();
  const temperatureBands = array(v.temperatureBands, `${path}.temperatureBands`, (item, p) => {
    const entry = record(item, p);
    exactKeys(entry, ["band", "tint"], [], p);
    const band = bandOf(temperatures, entry, p);
    return Object.freeze({ band, tint: tint(entry.tint, `${p}.tint`) });
  });
  return Object.freeze({ lightBands, temperatureBands });
}

export type PackPresentationEffectRole =
  | "path"
  | "rain"
  | "puddle"
  | "lantern"
  | "window"
  | "selection";
export interface PackPresentationEffect {
  readonly role: PackPresentationEffectRole;
  readonly assetId: string;
  readonly animationFamily: AssetAnimationFamily;
  /** Where a placed effect sits (lantern, window); null for scene-wide effects. */
  readonly objectId: ObjectId | null;
}
/** A pack presentation's binding of one object to its asset and default family. */
export interface PackPresentationBinding {
  readonly objectId: ObjectId;
  readonly assetId: string;
  readonly animationFamily: string;
  readonly accessibilityLabel: string;
  /** The pack declares that this object sways in the wind; absent, it stands still. */
  readonly sway?: true;
}
/** A world pack's versioned presentation metadata: its stable IDs bound to asset manifests. */
export interface PackPresentation {
  readonly presentationVersion: 1;
  readonly assetManifestVersion: 3;
  readonly pack: { readonly id: string; readonly version: string };
  /** `animationFamily` is each binding's default. */
  readonly bindings: readonly PackPresentationBinding[];
  readonly effects: readonly PackPresentationEffect[];
  /** How the pack's graded surfaces look (issue 267); absent when the pack binds none. */
  readonly surfaces?: PackSurfacePresentation;
  /** The pack's soundtrack and actor-event sounds (issue 474); absent when the pack plays none. */
  readonly audio?: PackAudioPresentation;
  /** How the engine's transient cues look and sound; absent when the pack binds none. */
  readonly cues?: readonly PackCueBinding[];
  /** How the pack's environment bands look (issue 97); absent when the pack gives them none. */
  readonly environment?: PackEnvironmentPresentation;
}

export function decodePackPresentation(value: unknown, path = "presentation"): PackPresentation {
  const v = record(value, path);
  exactKeys(
    v,
    ["presentationVersion", "assetManifestVersion", "pack", "bindings", "effects"],
    ["surfaces", "audio", "cues", "environment"],
    path,
  );
  literalVersion(v.presentationVersion, PACK_PRESENTATION_VERSION, `${path}.presentationVersion`);
  literalVersion(v.assetManifestVersion, ASSET_MANIFEST_VERSION, `${path}.assetManifestVersion`);
  const pack = record(v.pack, `${path}.pack`);
  exactKeys(pack, ["id", "version"], [], `${path}.pack`);
  const seen = new Set<string>();
  const bindings = array(v.bindings, `${path}.bindings`, (item, p) => {
    const v = record(item, p);
    exactKeys(v, ["objectId", "assetId", "animationFamily", "accessibilityLabel"], ["sway"], p);
    if (v.sway !== undefined && v.sway !== true)
      throw new ContractDecodeError(`${p}.sway`, "expected true when present");
    const binding: PackPresentationBinding = {
      objectId: decodeOpaqueId(v.objectId, "ObjectId", `${p}.objectId`),
      assetId: string(v.assetId, `${p}.assetId`),
      animationFamily: string(v.animationFamily, `${p}.animationFamily`),
      accessibilityLabel: string(v.accessibilityLabel, `${p}.accessibilityLabel`),
      ...(v.sway === true ? { sway: true as const } : {}),
    };
    if (seen.has(binding.objectId)) throw new ContractDecodeError(p, "duplicate object");
    seen.add(binding.objectId);
    pattern(binding.assetId, kebab, `${p}.assetId`, "a kebab-case id");
    literal(binding.animationFamily, ASSET_ANIMATION_FAMILIES, `${p}.animationFamily`);
    return Object.freeze(binding);
  });
  const effects = array(v.effects, `${path}.effects`, (item, p) => {
    const effect = record(item, p);
    exactKeys(effect, ["role", "assetId", "animationFamily", "objectId"], [], p);
    return Object.freeze({
      role: literal(
        effect.role,
        ["path", "rain", "puddle", "lantern", "window", "selection"],
        `${p}.role`,
      ),
      assetId: pattern(effect.assetId, kebab, `${p}.assetId`, "a kebab-case id"),
      animationFamily: literal(
        effect.animationFamily,
        ASSET_ANIMATION_FAMILIES,
        `${p}.animationFamily`,
      ),
      objectId: nullable(effect.objectId, `${p}.objectId`, (o, q) =>
        decodeOpaqueId(o, "ObjectId", q),
      ),
    });
  });
  return Object.freeze({
    presentationVersion: 1,
    assetManifestVersion: 3,
    pack: Object.freeze({
      id: string(pack.id, `${path}.pack.id`),
      version: string(pack.version, `${path}.pack.version`),
    }),
    bindings,
    effects,
    ...(v.surfaces === undefined
      ? {}
      : { surfaces: deepFreeze(decodePackSurfacePresentation(v.surfaces, `${path}.surfaces`)) }),
    ...(v.audio === undefined
      ? {}
      : { audio: decodePackAudioPresentation(v.audio, `${path}.audio`) }),
    ...(v.cues === undefined ? {} : { cues: decodePackCueBindings(v.cues, `${path}.cues`) }),
    ...(v.environment === undefined
      ? {}
      : {
          environment: decodePackEnvironmentPresentation(v.environment, `${path}.environment`),
        }),
  });
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
