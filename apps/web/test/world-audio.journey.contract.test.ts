import { existsSync, readFileSync } from "node:fs";
import {
  applyScenePatch,
  decodeScenePatch,
  decodeSceneProjection,
  type SceneProjection,
  type SceneTransientCue,
} from "@clockgrove/client";
import { expect, it } from "vitest";
import { decodeWorldPresentations, type LookedScene, lookScene } from "../src/scene-look.js";
import {
  AUDIO_MUTED_KEY,
  type AudioIndex,
  attachFirstGesture,
  loadAudioIndex,
  soundsBetween,
  WorldAudio,
} from "../src/world-audio.js";

const read = (url: string) => readFileSync(new URL(url, import.meta.url), "utf8");
/** The hand-off root, as the client's server serves it. */
const handoff = new URL("../../../worlds/fixture/handoff/", import.meta.url);
const golden = JSON.parse(
  readFileSync(
    new URL(
      import.meta.resolve("@clockgrove/client/golden/realtime-projection/snapshot.golden.json"),
    ),
    "utf8",
  ),
).payload;
const presentations = decodeWorldPresentations(
  JSON.parse(read("../../../worlds/fixture/reference/presentations.json")),
);
/** The client's look of a committed projection: its cues come from its facts and the record. */
const look = (projection: SceneProjection): LookedScene => lookScene(projection, presentations);
/** The index the client builds from the world's presentations and its hand-off's sound manifests. */
const readManifest: typeof fetch = async (input) => {
  const file = new URL(`.${String(input)}`, handoff);
  return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
};
const loadedIndex = await loadAudioIndex(presentations, readManifest);
if (!loadedIndex) throw new Error("the fixture world has no audio");
const baseIndex: AudioIndex = loadedIndex;
const wire = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
const withIndex = (edit: (index: Mutable<AudioIndex>) => void): AudioIndex => {
  const copy = structuredClone(baseIndex) as Mutable<AudioIndex>;
  edit(copy);
  return copy;
};

const T0 = 10_000n;
/** A movement's route through `waypoints` at 2.5 mm per ms. */
const route = (...waypoints: bigint[][]) => ({
  waypoints,
  unitsPerSecond: 2500n,
  destination: waypoints.at(-1),
});
const HALL = { frameId: "hall-frame", frameVersion: 1 };
/** The keeper walks 2.5 mm per ms from the origin to the food at x = 4000 mm, arriving at T0 + 1600. */
function projection(offsetMs: bigint, guest = false): SceneProjection {
  const t = T0 + offsetMs;
  const arrived = offsetMs >= 1600n;
  const x = ((arrived ? 1600n : offsetMs) * 5n) / 2n;
  const world = [
    { objectId: "keeper", coordinates: [x, 2000n] },
    { objectId: "food", coordinates: [4000n, 2000n] },
    ...(guest ? [{ objectId: "guest", coordinates: [0n, 2000n] }] : []),
  ];
  const [keeper] = golden.entities;
  return decodeSceneProjection(
    wire({
      ...golden,
      revision: t,
      simulationTime: t,
      entities: world.map(({ objectId, coordinates }) => ({
        ...keeper,
        objectId,
        pose: { ...HALL, coordinates },
      })),
      movements: [
        {
          objectId: "keeper",
          startedAt: T0,
          ...route([0n, 2000n], [4000n, 2000n]),
          ...(arrived ? { status: "completed", endedAt: T0 + 1600n } : { status: "active" }),
        },
        ...(guest
          ? [
              {
                objectId: "guest",
                status: "completed",
                startedAt: T0,
                endedAt: T0 + 450n,
                ...route([0n, 2000n]),
              },
            ]
          : []),
      ],
      activities: [
        { objectId: "keeper", action: "seek-food", ...(arrived ? { atTarget: true } : {}) },
      ],
    }),
  );
}
/**
 * The next projection as a client receives it: a patch, as a world sends one for this change
 * (removed entities, then each entity, the clock, movements and activities), decoded and applied.
 */
function viaPatch(previous: SceneProjection, next: SceneProjection): SceneProjection {
  const kept = new Set(next.entities.map((entity) => entity.objectId));
  const patch = decodeScenePatch(
    wire({
      fromRevision: previous.revision,
      toRevision: next.revision,
      operations: [
        ...previous.entities
          .filter((entity) => !kept.has(entity.objectId))
          .map((entity) => ({ op: "remove_entity", objectId: entity.objectId })),
        ...next.entities.map((entity) => ({ op: "upsert_entity", entity })),
        { op: "set_clock", simulationTime: next.simulationTime },
        { op: "set_movements", movements: next.movements ?? [] },
        { op: "set_activities", activities: next.activities ?? [] },
      ],
      sourceEventIds: [],
      audienceHash: next.audienceHash,
    }),
  );
  return applyScenePatch(previous, patch);
}
/** The (moment, event, asset) list a client replaying `steps` in order hears. */
function heard(steps: SceneProjection[]) {
  const lastPick = new Map<string, string>();
  return steps.flatMap((next, i) =>
    soundsBetween(i === 0 ? undefined : look(steps[i - 1]!), look(next), lastPick).map((s) => [
      s.at,
      s.event,
      s.assetId,
    ]),
  );
}

interface Param {
  value: number;
  sets: number[];
  setTargetAtTime(value: number): void;
}
interface Fake {
  kind: string;
  targets: Fake[];
  connect(target: Fake): void;
  gain: Param;
  positionX: Param;
  positionY: Param;
  positionZ: Param;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  buffer?: { path: string };
  started?: number[];
  stopped: boolean;
  onended: (() => void) | null;
  start(...args: number[]): void;
  stop(): void;
}
const param = (): Param => ({
  value: 0,
  sets: [],
  setTargetAtTime(value) {
    this.sets.push(value);
  },
});

function rig(
  options: {
    index?: AudioIndex;
    opus?: boolean;
    store?: Map<string, string>;
    /** How many resume() calls the context needs before it runs (a phone may refuse the first). */
    resumesNeeded?: number;
  } = {},
) {
  const nodes: Fake[] = [];
  const fetched: string[] = [];
  const paths = new Map<ArrayBuffer, string>();
  let contexts = 0;
  let resumes = 0;
  const make = (kind: string): Fake => {
    const node: Fake = {
      kind,
      targets: [],
      connect(target) {
        this.targets.push(target);
      },
      gain: param(),
      positionX: param(),
      positionY: param(),
      positionZ: param(),
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      stopped: false,
      onended: null,
      start(...args) {
        this.started = args;
      },
      stop() {
        this.stopped = true;
      },
    };
    nodes.push(node);
    return node;
  };
  const destination = make("destination");
  const context = {
    currentTime: 0,
    state: "suspended",
    destination,
    listener: { positionX: param(), positionY: param(), positionZ: param() },
    createGain: () => make("gain"),
    createPanner: () => make("panner"),
    createBufferSource: () => make("source"),
    decodeAudioData: async (data: ArrayBuffer) => ({
      path: paths.get(data),
      duration: 0,
      length: 0,
      numberOfChannels: 1,
      sampleRate: 48000,
    }),
    resume() {
      resumes++;
      if (resumes >= (options.resumesNeeded ?? 1)) this.state = "running";
      return Promise.resolve();
    },
    close: async () => {},
  };
  const store = options.store ?? new Map<string, string>();
  const audio = new WorldAudio(options.index ?? baseIndex, {
    createContext: () => {
      contexts++;
      return context as unknown as AudioContext;
    },
    fetch: async (path) => {
      fetched.push(path);
      // The rendition is in the hand-off; the fake decoder needs only distinct bytes, not its audio.
      if (!existsSync(new URL(path, handoff))) throw new Error(`no ${path} in the hand-off`);
      const bytes = new Uint8Array(1);
      paths.set(bytes.buffer, path);
      return bytes.buffer;
    },
    canPlayType: (media) => (options.opus === false && media.includes("opus") ? "" : "maybe"),
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
  });
  const kind = (k: string) => nodes.filter((n) => n.kind === k);
  const shots = () => kind("source").filter((n) => n.targets[0]?.kind === "panner");
  return {
    audio,
    fetched,
    store,
    destination,
    contexts: () => contexts,
    resumes: () => resumes,
    clock: (seconds: number) => {
      context.currentTime = seconds;
    },
    gains: () => kind("gain"),
    soundtrack: () => kind("source").find((n) => n.loop),
    shots,
    heardAssets: () => shots().map((s) => s.buffer?.path.split("/").at(-1)?.split(".")[0]),
    startTimes: () => shots().map((s) => s.started?.[0]),
    at: (s: Fake) =>
      ["positionX", "positionY", "positionZ"].map((k) => s.targets[0]?.[k as "positionX"].value),
    finishClips: () => {
      for (const s of shots()) s.onended?.();
    },
  };
}

it("plays nothing before the first gesture and starts once on it", async () => {
  const r = rig();
  r.audio.present(look(projection(0n)));
  r.audio.present(look(projection(500n)));
  expect(r.contexts()).toBe(0);
  expect(r.audio.state).toEqual({ started: false, muted: false, droppedSounds: 0, voices: 0 });
  const target = new EventTarget();
  let count = 0;
  attachFirstGesture(target, () => {
    count++;
    return r.audio.gesture();
  });
  target.dispatchEvent(new Event("pointerdown"));
  target.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
  expect([count, r.contexts()]).toEqual([0, 0]);
  target.dispatchEvent(new Event("pointerup"));
  target.dispatchEvent(new Event("click"));
  expect(count).toBe(1);
  expect(r.contexts()).toBe(1);
  expect(r.shots()).toEqual([]);
});

it("resumes a context the first touch left suspended on the next gesture, then stops listening", () => {
  const r = rig({ resumesNeeded: 2 });
  const target = new EventTarget();
  let count = 0;
  attachFirstGesture(target, () => {
    count++;
    return r.audio.gesture();
  });
  target.dispatchEvent(new Event("touchend"));
  expect([count, r.contexts(), r.resumes()]).toEqual([1, 1, 1]);
  target.dispatchEvent(Object.assign(new Event("keydown"), { key: "a" }));
  expect([count, r.contexts(), r.resumes()]).toEqual([2, 1, 2]);
  target.dispatchEvent(new Event("touchend"));
  expect([count, r.contexts(), r.resumes()]).toEqual([2, 1, 2]);
});

it("loops the soundtrack at its manifest's loop points in the rendition the browser decodes", async () => {
  const opus = rig();
  opus.audio.present(look(projection(0n)));
  await opus.audio.start();
  const [master, music, effects] = opus.gains();
  // The manifest loops master frames 0 to 96 000 at 48 kHz; each rendition adds its encoder delay.
  const opusPad = 312 / 48000;
  expect(opus.fetched[0]).toBe("source/fixture-soundtrack/fixture-soundtrack.opus");
  expect(opus.soundtrack()).toMatchObject({
    loop: true,
    loopStart: opusPad,
    loopEnd: 2 + opusPad,
    started: [0, opusPad],
    targets: [music],
  });
  expect(master?.targets).toEqual([opus.destination]);
  expect(music?.targets).toEqual([master]);
  expect(effects?.targets).toEqual([master]);

  const pad = 1024 / 48000;
  const aac = rig({ opus: false });
  aac.audio.present(look(projection(0n)));
  await aac.audio.start();
  expect(aac.fetched[0]).toBe("source/fixture-soundtrack/fixture-soundtrack.m4a");
  expect(aac.soundtrack()).toMatchObject({
    loopStart: pad,
    loopEnd: 2 + pad,
    started: [0, pad],
  });
});

const footsteps = ["fixture-footstep-1", "fixture-footstep-2", "fixture-footstep-3"];
const eatSteps = ["fixture-eat", "fixture-eat", "fixture-eat"];

async function walkingWorld(second: boolean, reversed: boolean) {
  const fixture = presentations[0]!;
  // Direct transient bindings also rank eat and footstep-1 independently of walking.
  const first = { ...fixture, presentation: { ...fixture.presentation, cues: [] } };
  const { pack, audio } = first.presentation;
  if (!audio) throw new Error("missing fixture audio");
  const other = {
    ...first,
    presentation: {
      ...first.presentation,
      pack: { ...pack, id: "clockgrove.other-hall" },
      audio: { ...audio, variantSets: { "fixture-footstep": ["fixture-eat"] } },
    },
  };
  const records = reversed ? [other, first] : [first, other];
  const index = await loadAudioIndex(records, readManifest);
  if (!index) throw new Error("missing audio");
  const installed = second ? other.presentation.pack : pack;
  return {
    index,
    scene: (ms: bigint) => lookScene({ ...projection(ms), pack: installed }, records),
  };
}

it.each([
  { name: "first", second: false, expected: footsteps },
  { name: "second", second: true, expected: eatSteps },
])("$name pack walk in either order", async ({ second, expected }) => {
  for (const reversed of [false, true]) {
    const { index, scene } = await walkingWorld(second, reversed);
    const r = rig({ index });
    r.audio.present(scene(0n));
    await r.audio.start();
    for (const ms of [400n, 800n, 1200n]) r.audio.present(scene(ms));
    expect(r.heardAssets()).toEqual(expected);
  }
});

it("gives live step priority to the installed pack's members", async () => {
  for (const second of [false, true]) {
    for (const reversed of [false, true]) {
      const { index, scene } = await walkingWorld(second, reversed);
      // After music, fit either eat or all three steps. The other pack ranks
      // above the installed pack until the live step raises its members to 10.
      const priorities = Object.fromEntries(footsteps.map((id) => [id, second ? 5 : 0]));
      priorities["fixture-eat"] = second ? 0 : 5;
      const low = { ...index.tiers.low, decodedBytes: 442_000 };
      const r = rig({ index: { ...index, priorities, tiers: { ...index.tiers, low } } });
      r.audio.present(scene(0n));
      await r.audio.start();
      expect(r.fetched.map((path) => path.split("/")[1])).toEqual([
        "fixture-soundtrack",
        ...(second ? ["fixture-eat"] : footsteps),
      ]);
    }
  }
});

it("keeps single pack picks on the exact step boundaries", async () => {
  const r = rig();
  r.audio.present(look(projection(0n)));
  await r.audio.start();
  for (const [i, ms] of [400n, 800n, 1200n].entries()) {
    r.audio.present(look(projection(ms - 1n)));
    expect(r.heardAssets()).toEqual(footsteps.slice(0, i));
    r.audio.present(look(projection(ms)));
    expect(r.heardAssets()).toEqual(footsteps.slice(0, i + 1));
  }
});

it("plays footsteps on the 400 ms grid at the walker, then the eat sound once on arrival", async () => {
  const r = rig();
  const steps = [0n, 500n, 1300n, 1600n, 2000n].map((ms) => projection(ms));
  r.audio.present(look(steps[0] as SceneProjection));
  await r.audio.start();
  let received = steps[0] as SceneProjection;
  const counts: number[] = [];
  // Each projection arrives on the audio clock as many seconds later as it is simulated ms later.
  const arrivals = [10, 10.8, 11.1, 11.5];
  for (const [i, next] of steps.slice(1).entries()) {
    received = viaPatch(received, next);
    expect(received).toEqual(next);
    r.clock(arrivals[i] as number);
    r.audio.present(look(received));
    r.finishClips();
    counts.push(r.shots().length);
  }
  expect(counts).toEqual([1, 3, 4, 4]);
  const ids = r.heardAssets();
  expect(ids).toEqual(heard(steps).map(([, , asset]) => asset));
  expect(ids.slice(0, 3).every((id) => id?.startsWith("fixture-footstep-"))).toBe(true);
  expect(ids[0]).not.toBe(ids[1]);
  expect(ids[1]).not.toBe(ids[2]);
  expect(ids[3]).toBe("fixture-eat");
  const [first, second, third, eat] = r.shots();
  // Where the keeper was at T0 + 400, 800, 1200 and 1600: 2.5 mm per ms.
  expect(r.at(first as Fake)).toEqual([1, 0, -2]);
  expect(r.at(second as Fake)).toEqual([2, 0, -2]);
  expect(r.at(third as Fake)).toEqual([3, 0, -2]);
  expect(r.at(eat as Fake)).toEqual([4, 0, -2]);
  // The first interval has no earlier arrival to spread over; the next keep their 400 ms spacing.
  const times = r.startTimes();
  expect(times[0]).toBe(10);
  expect(times[1]).toBeCloseTo(11.1, 9);
  expect(times[2]).toBeCloseTo(11.5, 9);
  expect(times[3]).toBeCloseTo(11.4, 9);
  expect(first?.targets[0]?.targets).toEqual([r.gains()[2]]);
});

it("hears the same sounds however the committed projections are grouped", () => {
  const steps = [0n, 500n, 1300n, 1600n, 2000n].map((ms) => projection(ms));
  const [p0, , p2, , p4] = steps as SceneProjection[];
  const grouped = [p0 as SceneProjection, viaPatch(p0 as SceneProjection, p2 as SceneProjection)];
  grouped.push(viaPatch(grouped[1] as SceneProjection, p4 as SceneProjection));
  const all = heard(steps);
  expect(all.map(([at, event]) => [at, event])).toEqual([
    [T0 + 400n, "step"],
    [T0 + 800n, "step"],
    [T0 + 1200n, "step"],
    [T0 + 1600n, "eat"],
  ]);
  expect(heard(grouped)).toEqual(all);
});

it("plays no burst after a long gap: moments over 1 s of simulated time old are skipped", async () => {
  const r = rig();
  r.audio.present(look(projection(0n)));
  await r.audio.start();
  r.clock(60);
  r.audio.present(look(projection(2000n)));
  const all = heard([projection(0n), projection(2000n)]).map(([, , asset]) => asset);
  expect(r.heardAssets()).toEqual(all.slice(2));
  expect(r.heardAssets()[1]).toBe("fixture-eat");
  expect(r.audio.droppedSounds).toBe(0);
});

it("picks the same variants at the same moments whenever the gesture or unmute comes", async () => {
  // A first gesture or an unmute at T0 + 900 hears the walk's later steps as a replay from T0 does.
  const steps = [0n, 900n, 1300n, 1600n, 2000n].map((ms) => projection(ms));
  const all = heard(steps).map(([, , asset]) => asset);
  const late = rig();
  late.audio.present(look(steps[0] as SceneProjection));
  late.audio.present(look(steps[1] as SceneProjection));
  await late.audio.start();
  for (const next of steps.slice(2)) late.audio.present(look(next));
  expect(late.heardAssets()).toEqual(all.slice(2));

  const muted = rig({ store: new Map([[AUDIO_MUTED_KEY, "1"]]) });
  muted.audio.present(look(steps[0] as SceneProjection));
  await muted.audio.start();
  muted.audio.present(look(steps[1] as SceneProjection));
  muted.audio.setMuted(false);
  for (const next of steps.slice(2)) muted.audio.present(look(next));
  expect(muted.heardAssets()).toEqual(all.slice(2));
});

it("decodes by declared event priority and evicts on a tier downgrade", async () => {
  // As 48 kHz mono float: soundtrack 384 000 B, eat 57 600 B, footsteps 11 660, 12 028 and 12 088 B.
  const ranked = rig({
    index: withIndex((i) => {
      i.tiers.low.decodedBytes = 410_000;
      for (const id of footsteps) i.priorities[id] = 30;
    }),
  });
  ranked.audio.present(look(projection(0n)));
  await ranked.audio.start();
  expect(ranked.fetched.filter((p) => p.startsWith("source/fixture-footstep-")).length).toBe(2);
  expect(ranked.fetched.some((p) => p.startsWith("source/fixture-eat/"))).toBe(false);

  const tiers = rig({
    index: withIndex((i) => {
      i.tiers.low.decodedBytes = 420_000;
    }),
  });
  tiers.audio.setTier("high");
  tiers.audio.present(look(projection(1300n)));
  await tiers.audio.start();
  expect(tiers.fetched.some((p) => p.startsWith("source/fixture-eat/"))).toBe(true);
  tiers.audio.setTier("low");
  tiers.audio.present(look(projection(1600n)));
  expect(tiers.heardAssets()).toEqual([]);
  expect(tiers.audio.droppedSounds).toBe(1);
});

it("drops or steals sounds over the voice budget and drops clips the memory budget left undecoded", async () => {
  const voices = rig({
    index: withIndex((i) => {
      i.tiers.low.voices = 2;
    }),
  });
  voices.audio.present(look(projection(0n, true)));
  await voices.audio.start();
  voices.audio.present(look(projection(500n, true)));
  expect(voices.audio.droppedSounds).toBe(1);
  expect(voices.at(voices.shots()[0] as Fake)).toEqual([0, 0, -2]);
  voices.audio.present(look(projection(1600n, true)));
  const [guestStep, , eat] = [...voices.shots(), undefined, undefined];
  expect(voices.audio.droppedSounds).toBe(3);
  expect(guestStep?.stopped).toBe(true);
  expect(voices.heardAssets()).toEqual([voices.heardAssets()[0], "fixture-eat"]);
  expect(eat).toBeUndefined();
  expect(voices.audio.state.voices).toBe(2);

  const bytes = rig({
    index: withIndex((i) => {
      i.tiers.low.decodedBytes = 420_000;
    }),
  });
  bytes.audio.present(look(projection(0n)));
  await bytes.audio.start();
  bytes.audio.present(look(projection(500n)));
  bytes.audio.present(look(projection(1300n)));
  const before = bytes.audio.droppedSounds;
  bytes.audio.present(look(projection(1600n)));
  bytes.audio.present(look(projection(2000n)));
  expect(bytes.audio.droppedSounds - before).toBe(1);
  expect(bytes.fetched.some((p) => p.startsWith("source/fixture-eat/"))).toBe(false);
  expect(bytes.heardAssets()).not.toContain("fixture-eat");
});

it("mutes the master gain, remembers the choice and plays no one-shots while muted", async () => {
  const r = rig();
  r.audio.present(look(projection(0n)));
  await r.audio.start();
  r.audio.setMuted(true);
  expect(r.gains()[0]?.gain.sets).toEqual([0]);
  expect(r.store.get(AUDIO_MUTED_KEY)).toBe("1");
  r.audio.present(look(projection(500n)));
  r.audio.present(look(projection(1600n)));
  expect(r.shots()).toEqual([]);
  expect(r.audio.state).toEqual({ started: true, muted: true, droppedSounds: 0, voices: 1 });

  const next = rig({ store: r.store });
  next.audio.present(look(projection(0n)));
  await next.audio.start();
  expect(next.audio.muted).toBe(true);
  expect(next.gains()[0]?.gain.value).toBe(0);
});

it("cues move sounds from each movement and arrive sounds at a completed movement's target", () => {
  const [keeper] = golden.entities;
  const ids = ["fixture.keeper", "fixture.companion", "fixture.dependent", "fixture.herb"];
  const facts = decodeSceneProjection(
    wire({
      ...golden,
      entities: ids.map((objectId) => ({ ...keeper, objectId })),
      interactions: [],
      movements: [
        { objectId: "fixture.keeper", status: "active", startedAt: 100n },
        { objectId: "fixture.companion", status: "completed", startedAt: 10n, endedAt: 20n },
        { objectId: "fixture.dependent", status: "completed", startedAt: 50n, endedAt: 90n },
        { objectId: "fixture.herb", status: "completed", startedAt: 7n, endedAt: 8n },
      ].map((movement) => ({ ...movement, ...route(keeper.pose.coordinates.map(BigInt)) })),
      activities: [
        { objectId: "fixture.keeper", action: "seek-food" },
        { objectId: "fixture.companion", action: "seek-shelter", atTarget: true },
        { objectId: "fixture.dependent", action: "seek-food", atTarget: true },
        { objectId: "fixture.herb", action: "seek-food" },
      ],
    }),
  );
  const step = { event: "step", variants: footsteps, priority: 10, everyMs: 400 };
  // Steps for every movement; the eat sound only where a seek-food movement completed at its target.
  expect(look(facts).audio).toEqual({
    soundtrack: { assetId: "fixture-soundtrack" },
    cues: [
      { objectId: "fixture.keeper", ...step, since: 100n },
      { objectId: "fixture.companion", ...step, since: 10n, until: 20n },
      { objectId: "fixture.dependent", ...step, since: 50n, until: 90n },
      { objectId: "fixture.herb", ...step, since: 7n, until: 8n },
      {
        objectId: "fixture.dependent",
        event: "eat",
        assetId: "fixture-eat",
        priority: 20,
        since: 90n,
      },
    ],
  });
  // Without the world's presentation record there is no look: no bindings, no sounds.
  expect(lookScene(facts, [])).toMatchObject({ presentationBindings: [] });
  expect(lookScene(facts, []).audio).toBeUndefined();
});

/** A transient cue as the world's transient lane carries one, live for a minute unless given. */
const cue = (fields: Partial<SceneTransientCue> & Pick<SceneTransientCue, "kind" | "dedupeKey">) =>
  ({
    objectId: "keeper",
    reference: "fixture",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...fields,
  }) as SceneTransientCue;

it("plays the isolated cue once after budgeting its clip ahead of footsteps", async () => {
  const record = presentations[0]!;
  const { audio } = record.presentation;
  if (!audio) throw new Error("missing fixture events");
  const events = audio.events.filter((event) => event.event !== "eat");
  const records = [
    { ...record, presentation: { ...record.presentation, audio: { ...audio, events } } },
  ];
  const index = await loadAudioIndex(records, readManifest);
  if (!index) throw new Error("missing audio");
  expect(index.priorities["fixture-eat"]).toBe(20);
  // Room for the soundtrack and eat, but not even one footstep alongside them.
  const low = { ...index.tiers.low, decodedBytes: 442_000 };
  const r = rig({ index: { ...index, tiers: { ...index.tiers, low } } });
  r.audio.present(lookScene(projection(0n), records));
  await r.audio.start();
  expect(r.fetched.map((path) => path.split("/")[1])).toEqual([
    "fixture-soundtrack",
    "fixture-eat",
  ]);
  const sound = cue({ kind: "sound", dedupeKey: "isolated" });
  r.audio.playCue(sound);
  r.audio.playCue(sound);
  expect(r.heardAssets()).toEqual(["fixture-eat"]);
  expect(r.audio.state.droppedSounds).toBe(0);
});

it.each([5, 35])(
  "reads a shared clip once and keeps the higher priority with cue priority %i",
  async (priority) => {
    const cues = [{ cue: "sound", sound: { assetId: "fixture-eat", priority } }] as const;
    const records = [{ presentation: { ...presentations[0]!.presentation, cues } }];
    const reads: string[] = [];
    const index = await loadAudioIndex(records, async (input) => {
      reads.push(String(input));
      return readManifest(input);
    });
    expect(reads.filter((url) => url === "/manifests/fixture-eat/audio.json")).toHaveLength(1);
    expect(index?.priorities["fixture-eat"]).toBe(Math.max(20, priority));
  },
);

it("rejects unavailable sound manifests and skips a silent presentation", async () => {
  const { audio: _audio, cues, ...silent } = presentations[0]!.presentation;
  const records = [
    { presentation: { ...silent, cues: cues?.filter((binding) => !binding.sound) ?? [] } },
  ];
  const reads: string[] = [];
  expect(
    await loadAudioIndex(records, async (input) => {
      reads.push(String(input));
      return readManifest(input);
    }),
  ).toBeUndefined();
  expect(reads).toEqual([]);
  expect(
    await loadAudioIndex(presentations, async () => new Response(null, { status: 404 })),
  ).toBeUndefined();
  expect(await loadAudioIndex(presentations, async () => Response.json({}))).toBeUndefined();
});

it("plays a transient cue's bound sound once at its pose, or at its object without one", async () => {
  const r = rig();
  r.audio.present(look(projection(0n)));
  await r.audio.start();
  // Where the keeper is at T0 + 400; the projection being presented has it at the origin.
  const pose = projection(400n).entities[0]?.pose;
  r.audio.playCue(cue({ kind: "sound", dedupeKey: "eat-1", ...(pose ? { pose } : {}) }));
  expect(r.heardAssets()).toEqual(["fixture-eat"]);
  expect(r.at(r.shots()[0] as Fake)).toEqual([1, 0, -2]);
  expect(r.shots()[0]?.targets[0]?.targets).toEqual([r.gains()[2]]);

  r.audio.playCue(cue({ kind: "sound", dedupeKey: "eat-1", ...(pose ? { pose } : {}) }));
  r.audio.playCue(
    cue({ kind: "sound", dedupeKey: "eat-2", expiresAt: new Date(Date.now() - 1).toISOString() }),
  );
  expect(() => {
    r.audio.playCue(cue({ kind: "particle", dedupeKey: "dust-1" }));
    r.audio.playCue(cue({ kind: "emote", dedupeKey: "wave-1" }));
  }).not.toThrow();
  expect(r.heardAssets()).toEqual(["fixture-eat"]);

  // The keeper stands at the origin, 2 m north, at T0.
  r.audio.playCue(cue({ kind: "footstep", dedupeKey: "step-1" }));
  expect(r.heardAssets()).toEqual(["fixture-eat", "fixture-footstep-1"]);
  expect(r.at(r.shots()[1] as Fake)).toEqual([0, 0, -2]);
  expect(r.audio.droppedSounds).toBe(0);
});

it("plays no transient cue sound while muted", async () => {
  const r = rig({ store: new Map([[AUDIO_MUTED_KEY, "1"]]) });
  r.audio.present(look(projection(0n)));
  await r.audio.start();
  r.audio.playCue(cue({ kind: "sound", dedupeKey: "eat-1" }));
  r.audio.playCue(cue({ kind: "footstep", dedupeKey: "step-1" }));
  expect(r.shots()).toEqual([]);
});
