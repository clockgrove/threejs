import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CUE_KEYS, CueGate, cueBinding, cuePose } from "../src/scene-cues.js";
import { decodeWorldPresentations, lookScene } from "../src/scene-look.js";
import { Headless3DAdapter } from "./headless-3d-adapter.js";
import { snapshot } from "./scene-socket-fixture.js";

const fixtureRuntime = () =>
  JSON.parse(
    readFileSync(
      new URL("../../../worlds/fixture/reference/presentations.json", import.meta.url),
      "utf8",
    ),
  );

it("derives effects and lighting from the feed's facts and the world's presentation, and lights every world with a record", () => {
  const record = {
    presentation: {
      presentationVersion: 1,
      assetManifestVersion: 3,
      pack: { id: "clockgrove.fixture-hall", version: "1.0.0" },
      bindings: [
        {
          objectId: "keeper",
          assetId: "keeper-reviewed",
          animationFamily: "idle",
          accessibilityLabel: "Keeper resting",
        },
      ],
      effects: [
        { role: "puddle", assetId: "puddle", animationFamily: "loop", objectId: null },
        { role: "lantern", assetId: "lamp", animationFamily: "static", objectId: "keeper" },
        { role: "window", assetId: "window", animationFamily: "static", objectId: "keeper" },
      ],
    },
    drawable: ["keeper-reviewed/walk"],
    activity: { families: ["idle"], moving: "walk", shelter: "s", arrived: "e", seeking: "f" },
  };
  const malformed = { ...record, activity: { ...record.activity, moving: 3 } };
  expect(() =>
    decodeWorldPresentations({ presentationVersion: 1, presentations: [record, malformed] }),
  ).toThrow("presentations[1].activity.moving: expected string");
  const [route] = snapshot.payload.routes ?? [];
  const projection = {
    ...snapshot.payload,
    simulationTime: 0n,
    routes: [{ ...route!, from: ["-3", "4"], to: ["0", "6"] }],
  };
  const adapter = new Headless3DAdapter(
    decodeWorldPresentations({ presentationVersion: 1, presentations: [record] }),
  );
  adapter.loadSnapshot(projection);
  const pose = projection.entities[0]!.pose;
  // A puddle at the route's floored midpoint, a lantern and a window at their projected object.
  expect(adapter.looked?.effects).toEqual([
    {
      role: "puddle",
      assetId: "puddle",
      animationFamily: "loop",
      pose: { ...pose, coordinates: ["-2", "5"] },
    },
    { role: "lantern", assetId: "lamp", animationFamily: "static", pose },
    { role: "window", assetId: "window", animationFamily: "static", pose },
  ]);
  // Midnight in rain: the moon, both lamps lit, the night grade.
  expect(adapter.looked?.lighting).toEqual({
    directional: [
      { kind: "sun", direction: [Math.cos(-Math.PI / 2), 0, 1], colour: "#fff1d6", intensity: 0 },
      {
        kind: "moon",
        direction: [-Math.cos(-Math.PI / 2), -0, -1],
        colour: "#cbdcff",
        intensity: Math.PI * 0.25,
      },
    ],
    placed: ["lantern", "window"].map((kind) => ({
      kind,
      pose,
      colour: "#ffb966",
      intensity: 1500,
      rangeMetres: 14.4,
    })),
    weatherIntensity: 0.6,
    gradingKey: "night",
    environment: {
      daylight: 0,
      ambientColour: "#9caeca",
      ambientIntensity: Math.PI * 0.4,
      backgroundColour: "#192b20",
      fogColour: "#25334c",
      gradeColour: "#d6dfff",
    },
  });
  // Dry noon: the sun, lamps off, the day grade.
  adapter.loadSnapshot({
    ...projection,
    revision: projection.revision + 1n,
    simulationTime: 43_200_000n,
    weather: { rainIntensity: 0 },
  });
  const noon = adapter.looked?.lighting;
  expect(noon?.directional.map((light) => light.intensity)).toEqual([Math.PI, 0]);
  expect(noon?.placed.map((light) => light.intensity)).toEqual([0, 0]);
  expect(noon?.gradingKey).toBe("day");
  expect(noon?.environment).toEqual({
    daylight: 1,
    ambientColour: "#ffffff",
    ambientIntensity: Math.PI,
    backgroundColour: "#3f6b3a",
    fogColour: "#43534b",
    gradeColour: "#ffffff",
  });
  // Decision 2026-12-04: lighting is product behaviour, so the fixture world, which has no
  // generated materials, is lit too; a projection with no presentation record has no look at all.
  const fixture = new Headless3DAdapter(decodeWorldPresentations(fixtureRuntime()));
  fixture.loadSnapshot({
    ...snapshot.payload,
    simulationTime: 43_200_000n,
    weather: { rainIntensity: 0 },
  });
  expect(fixture.looked?.lighting?.gradingKey).toBe("day");
  expect(fixture.looked?.lighting?.environment?.daylight).toBe(1);
  const unknown = new Headless3DAdapter([]);
  unknown.loadSnapshot(snapshot.payload);
  expect(unknown.looked?.lighting).toBeUndefined();
});

it("lights the scene from the feed's environment against the pack's day and its band looks (issue 97)", () => {
  const [fixture] = decodeWorldPresentations(fixtureRuntime());
  if (!fixture) throw new Error("missing fixture presentation");
  const lit = (
    environment: Record<string, string>,
    rainIntensity: number,
    simulationTime = 0n,
    record = fixture,
  ) =>
    lookScene(
      { ...snapshot.payload, simulationTime, weather: { rainIntensity, environment } } as never,
      [record],
    ).lighting;
  const near = (actual: readonly number[] | undefined, expected: readonly number[]) =>
    expect(actual?.map((v, i) => Math.abs(v - expected[i]!) < 1e-9)).toEqual([true, true, true]);
  // Dusk, dim, cool, three quarters through a 24-second day, in rain: the pack's dim daylight, the
  // phase's grade tinted by the cool look, the sun setting in the west.
  const dusk = {
    phase: "dusk",
    lightBand: "dim",
    temperatureBand: "cool",
    dayLengthMs: "24000",
    timeOfDayMs: "18000",
  };
  const cool = lit(dusk, 9000);
  expect(cool?.gradingKey).toBe("dusk");
  expect(cool?.weatherIntensity).toBe(0.9);
  near(cool?.directional[0]?.direction, [-1, 0, 0]);
  // Untinted grade at daylight 0.35 is #fdd8b7; times #dde8ff per channel, rounded.
  expect(cool?.environment).toMatchObject({
    daylight: 0.35,
    temperatureTint: "#dde8ff",
    gradeColour: "#dbc5b7",
  });
  const untinted = lit(dusk, 9000, 0n, {
    ...fixture,
    presentation: {
      ...fixture.presentation,
      environment: { ...fixture.presentation.environment!, temperatureBands: [] },
    },
  });
  expect(untinted?.environment?.gradeColour).toBe("#fdd8b7");
  expect(untinted?.environment).not.toHaveProperty("temperatureTint");
  // The pack's day rules: a quarter of its day puts the sun due east, where a 24-hour reading of
  // the same simulation time (midnight) would put it below the horizon.
  const morning = { ...dusk, phase: "dawn", lightBand: "rose", timeOfDayMs: "6000" };
  near(lit(morning, 0)?.directional[0]?.direction, [1, 0, 0]);
  near(
    lit({ ...morning, dayLengthMs: "86400000", timeOfDayMs: "0" }, 0)?.directional[0]?.direction,
    [0, 0, 1],
  );
  // A light band with no look falls back to the sun curve: half daylight at sunrise.
  expect(lit(morning, 0)?.environment?.daylight).toBe(0.5);
  expect(lit(morning, 0)?.gradingKey).toBe("dawn");
  // Full day in rain is overcast; a temperature band with no look leaves the grade untinted.
  const wet = lit(
    { ...dusk, phase: "day", lightBand: "bright", temperatureBand: "warm", timeOfDayMs: "12000" },
    500,
  );
  expect(wet?.gradingKey).toBe("overcast");
  expect(wet?.environment?.daylight).toBe(1);
  expect(wet?.environment?.gradeColour).toBe("#ffffff");
  expect(wet?.environment).not.toHaveProperty("temperatureTint");
});

it("draws each actor in its activity's family when the pack draws it, and refuses a malformed record naming the field", () => {
  const runtime = fixtureRuntime();
  const [fixture] = decodeWorldPresentations(runtime);
  if (!fixture) throw new Error("missing fixture presentation");
  const [keeper] = snapshot.payload.entities;
  // The feed's facts: which actors move, what each one is doing and whether it stands at its target.
  const facts = (
    movements: readonly [string, "active" | "completed"][],
    activities: readonly [string, string, boolean][],
  ) =>
    ({
      ...snapshot.payload,
      entities: ["fixture.keeper", "fixture.companion", "fixture.dependent", "fixture.den"].map(
        (objectId) => ({ ...keeper!, objectId }),
      ),
      movements: movements.map(([objectId, status]) => ({
        objectId,
        status,
        startedAt: 1n,
        ...(status === "active" ? {} : { endedAt: 2n }),
        waypoints: [keeper!.pose.coordinates],
        unitsPerSecond: "1000",
        destination: keeper!.pose.coordinates,
      })),
      activities: activities.map(([objectId, action, atTarget]) => ({
        objectId,
        action,
        ...(atTarget ? { atTarget: true } : {}),
      })),
    }) as never;
  const families = (scene: unknown, record = fixture) =>
    lookScene(scene as never, [record]).presentationBindings.map((binding) => [
      binding.objectId,
      binding.animationFamily,
    ]);
  // Moving walks, a shelter routine shelters, a seek at its target eats; the den's static family is
  // no activity family and stays; the unprojected cedar, herb, trash can and feeder are not drawn.
  expect(
    families(
      facts(
        [
          ["fixture.keeper", "active"],
          ["fixture.den", "active"],
        ],
        [
          ["fixture.keeper", "seek-food", true],
          ["fixture.companion", "seek-shelter", false],
          ["fixture.dependent", "seek-water", true],
        ],
      ),
    ),
  ).toEqual([
    ["fixture.keeper", "walk"],
    ["fixture.companion", "shelter"],
    ["fixture.dependent", "eat"],
    ["fixture.den", "static"],
  ]);
  // A seek short of its target sniffs; staying, a completed movement or no activity keeps idle.
  const seeking = facts(
    [["fixture.companion", "completed"]],
    [
      ["fixture.keeper", "seek-food", false],
      ["fixture.companion", "stay", true],
    ],
  );
  expect(families(seeking)).toEqual([
    ["fixture.keeper", "sniff"],
    ["fixture.companion", "idle"],
    ["fixture.dependent", "idle"],
    ["fixture.den", "static"],
  ]);
  // A family the pack does not draw for the asset falls back to the binding's default.
  const undrawable = { ...fixture, drawable: fixture.drawable.filter((d) => d !== "keeper/sniff") };
  expect(families(seeking, undrawable)[0]).toEqual(["fixture.keeper", "idle"]);
  // The client refuses a malformed presentation record when it loads the pack, naming the field.
  const malformed = structuredClone(runtime);
  malformed.presentations[0].presentation.bindings[0].assetId = 7;
  expect(() => decodeWorldPresentations(malformed)).toThrow(
    "presentations[0].presentation.bindings[0].assetId: expected a non-empty string",
  );
});

it("plays each transient cue once through the pack's binding for its kind, at its pose or its object's", () => {
  const presentations = decodeWorldPresentations(fixtureRuntime());
  const scene = lookScene(snapshot.payload, presentations);
  // The looked fixture scene carries exactly the fixture's cue bindings; emote, hover hints and
  // animation transitions are unbound and play nothing.
  expect(scene.cueBindings).toEqual([
    { cue: "particle", effect: { assetId: "rain", animationFamily: "loop" } },
    { cue: "splash", effect: { assetId: "puddle", animationFamily: "loop" } },
    { cue: "footstep", sound: { assetId: "fixture-footstep-1", priority: 10 } },
    { cue: "sound", sound: { assetId: "fixture-eat", priority: 20 } },
  ]);
  // A previous look's bindings do not survive a projection whose pack has no record.
  const relooked = lookScene({ ...snapshot.payload, cueBindings: scene.cueBindings } as never, []);
  expect(relooked.cueBindings).toBeUndefined();
  const entity = scene.entities[0]!;
  const now = Date.parse("2026-10-31T00:00:00.000Z");
  const cue = (dedupeKey: string, kind = "footstep" as const) => ({
    kind,
    objectId: entity.objectId,
    reference: "fixture.step",
    expiresAt: "2026-10-31T00:00:05.000Z",
    dedupeKey,
  });
  expect(cueBinding(scene, cue("a"))).toEqual({
    cue: "footstep",
    sound: { assetId: "fixture-footstep-1", priority: 10 },
  });
  expect(cueBinding(scene, { ...cue("a"), kind: "emote" })).toBeUndefined();
  // Its own pose first, else its object's projected pose, else nowhere.
  const pose = { ...entity.pose, coordinates: ["9", "9"] };
  expect(cuePose(scene, { ...cue("a"), pose })).toEqual(pose);
  expect(cuePose(scene, cue("a"))).toEqual(entity.pose);
  expect(cuePose(scene, { ...cue("a"), objectId: "fixture.absent" as never })).toBeUndefined();
  // A fresh cue plays; its key again is a duplicate; one at or past its expiry never plays.
  const gate = new CueGate();
  expect(gate.admit(cue("a"), now)).toBeUndefined();
  expect(gate.admit(cue("a"), now)).toBe("duplicate");
  expect(gate.admit(cue("b"), Date.parse("2026-10-31T00:00:05.000Z"))).toBe("expired");
  expect(gate.admit(cue("b"), now)).toBeUndefined();
  // The gate remembers the last 64 admitted keys: once 64 more are admitted, "a" plays again.
  for (let i = 0; i < CUE_KEYS - 1; i += 1) expect(gate.admit(cue(`k${i}`), now)).toBeUndefined();
  expect(gate.admit(cue("b"), now)).toBe("duplicate");
  expect(gate.admit(cue("a"), now)).toBeUndefined();
  gate.clear();
  expect(gate.admit(cue("b"), now)).toBeUndefined();
});
