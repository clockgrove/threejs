import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, test } from "vitest";
import {
  type AudioManifest,
  ContractDecodeError,
  decodeAudioManifest,
  decodePackPresentation,
  decodeSpriteAtlas,
  decodeSpriteManifest,
  type SpriteManifest,
} from "../src/index.js";

// Only the hand-off's JSON is read: its PNG and audio media are Git LFS objects a checkout may lack.
const handoff = join(import.meta.dirname, "../../../worlds/fixture/handoff");
const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const manifestFiles = readdirSync(join(handoff, "manifests"), { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".json"))
  .sort();

function decodeAll() {
  const sprites = new Map<string, SpriteManifest>();
  const sounds = new Map<string, AudioManifest>();
  for (const file of manifestFiles) {
    const [assetId, name] = file.split(sep);
    const value = json(join(handoff, "manifests", file));
    if (name === "audio.json") {
      const manifest = decodeAudioManifest(value, file);
      expect(manifest.assetId, file).toBe(assetId);
      sounds.set(manifest.assetId, manifest);
    } else {
      const manifest = decodeSpriteManifest(value, file);
      expect(`${manifest.assetId}/${manifest.animationFamily}.json`, file).toBe(
        file.split(sep).join("/"),
      );
      sprites.set(`${manifest.assetId}-${manifest.animationFamily}`, manifest);
    }
  }
  return { sprites, sounds };
}

test("every committed hand-off manifest and the atlas index decode, and the atlas names only manifested sprites", () => {
  const { sprites, sounds } = decodeAll();
  expect(sprites.size + sounds.size).toBe(manifestFiles.length);
  expect(sounds.size).toBeGreaterThan(0);

  const atlas = decodeSpriteAtlas(json(join(handoff, "atlas/sprites.json")), "atlas/sprites.json");
  expect(Object.keys(atlas.meta.sprites).sort()).toEqual([...sprites.keys()].sort());
  for (const [key, { assetId, animationFamily }] of Object.entries(atlas.meta.sprites)) {
    const manifest = sprites.get(key);
    expect(manifest?.assetId, key).toBe(assetId);
    expect(manifest?.animationFamily, key).toBe(animationFamily);
    expect(atlas.animations[key]?.length ?? 1, key).toBe(manifest?.frames.count);
  }

  const { presentations } = json(join(handoff, "../reference/presentations.json")) as {
    presentations: { presentation: unknown }[];
  };
  for (const { presentation } of presentations) {
    const audio = decodePackPresentation(presentation).audio;
    const named = [
      ...(audio?.soundtrack ? [audio.soundtrack.assetId] : []),
      ...Object.values(audio?.variantSets ?? {}).flat(),
      ...(audio?.events ?? []).flatMap((event) => (event.assetId ? [event.assetId] : [])),
    ];
    for (const assetId of named) expect(sounds.has(assetId), assetId).toBe(true);
  }
});

test("the fixture's cue bindings decode and name only hand-off assets, and a malformed binding is refused", () => {
  const { sprites, sounds } = decodeAll();
  const { presentations } = json(join(handoff, "../reference/presentations.json")) as {
    presentations: { presentation: Record<string, unknown> }[];
  };
  const presentation = presentations[0]!.presentation;
  const cues = decodePackPresentation(presentation).cues;
  expect(cues).toEqual([
    { cue: "particle", effect: { assetId: "rain", animationFamily: "loop" } },
    { cue: "splash", effect: { assetId: "puddle", animationFamily: "loop" } },
    { cue: "footstep", sound: { assetId: "fixture-footstep-1", priority: 10 } },
    { cue: "sound", sound: { assetId: "fixture-eat", priority: 20 } },
  ]);
  for (const { cue, effect, sound } of cues ?? []) {
    if (effect)
      expect(sprites.get(`${effect.assetId}-${effect.animationFamily}`)?.animationFamily, cue).toBe(
        effect.animationFamily,
      );
    if (sound) expect(sounds.has(sound.assetId), cue).toBe(true);
  }

  const refused = (cues: unknown[]) => () => decodePackPresentation({ ...presentation, cues });
  const footstep = { cue: "footstep", sound: { assetId: "fixture-eat", priority: 10 } };
  expect(refused([footstep, footstep])).toThrow(
    new ContractDecodeError("presentation.cues[1].cue", "duplicate cue"),
  );
  expect(refused([{ ...footstep, cue: "thunder" }])).toThrow(
    new ContractDecodeError("presentation.cues[0].cue", "unsupported discriminator"),
  );
  expect(refused([{ cue: "emote" }])).toThrow(
    new ContractDecodeError("presentation.cues[0]", "expected an effect or a sound"),
  );
  expect(refused([{ cue: "sound", sound: { assetId: "fixture-eat", priority: 101 } }])).toThrow(
    new ContractDecodeError("presentation.cues[0].sound.priority", "expected at most 100"),
  );
});

function fixtureHall(): Record<string, unknown> {
  const { presentations } = json(join(handoff, "../reference/presentations.json")) as {
    presentations: { presentation: { pack: { id: string } } & Record<string, unknown> }[];
  };
  const record = presentations.find((r) => r.presentation.pack.id === "clockgrove.fixture-hall");
  expect(record).toBeDefined();
  return record!.presentation;
}

test("the fixture hall's presentation draws its light and temperature bands", () => {
  expect(decodePackPresentation(fixtureHall()).environment).toEqual({
    lightBands: [
      { band: "dark", daylight: 0 },
      { band: "dim", daylight: 0.35 },
      { band: "bright", daylight: 1 },
    ],
    temperatureBands: [
      { band: "mild", tint: "#ffffff" },
      { band: "cool", tint: "#dde8ff" },
    ],
  });
});

test("a malformed environment look is refused naming its field", () => {
  const presentation = fixtureHall();
  const environment = presentation.environment as {
    lightBands: { band: string; daylight: number }[];
    temperatureBands: { band: string; tint: string }[];
  };
  const decode = (change: Partial<typeof environment>) => () =>
    decodePackPresentation({ ...presentation, environment: { ...environment, ...change } });
  expect(
    decode({ lightBands: [...environment.lightBands, { band: "dim", daylight: 0.5 }] }),
  ).toThrow(
    new ContractDecodeError("presentation.environment.lightBands[3].band", "duplicate band"),
  );
  expect(decode({ lightBands: [{ band: "dark", daylight: 1.5 }] })).toThrow(
    new ContractDecodeError(
      "presentation.environment.lightBands[0].daylight",
      "expected a number from 0 to 1",
    ),
  );
  expect(decode({ temperatureBands: [{ band: "mild", tint: "blue" }] })).toThrow(
    new ContractDecodeError(
      "presentation.environment.temperatureBands[0].tint",
      "expected RGB hex colour",
    ),
  );
});

test("a manifest with a key Assetgrove does not write is refused", () => {
  const file = manifestFiles.find((name) => !name.endsWith("audio.json"))!;
  const value = json(join(handoff, "manifests", file)) as Record<string, unknown>;
  expect(() => decodeSpriteManifest({ ...value, material: {} }, "sprite")).toThrow(
    new ContractDecodeError("sprite.material", "unknown field"),
  );
});

test("a manifest the template wrote without an accessibility label decodes", () => {
  for (const file of [
    manifestFiles.find((name) => !name.endsWith("audio.json"))!,
    manifestFiles.find((name) => name.endsWith("audio.json"))!,
  ]) {
    const { accessibilityLabel, ...value } = json(join(handoff, "manifests", file)) as Record<
      string,
      unknown
    >;
    expect(accessibilityLabel, file).toEqual(expect.any(String));
    const decode = file.endsWith("audio.json") ? decodeAudioManifest : decodeSpriteManifest;
    expect(decode(value, file), file).not.toHaveProperty("accessibilityLabel");
  }
});
