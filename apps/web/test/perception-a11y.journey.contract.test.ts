import { afterEach, expect, it, vi } from "vitest";
import { PerceptionAnnouncer, Speaker } from "../src/perception-a11y.js";
import {
  PERCEPTION_SETTINGS_KEY,
  readPerceptionSettings,
  writePerceptionSettings,
} from "../src/perception-settings.js";

const storage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

afterEach(() => {
  vi.useRealTimers();
});

it("keeps the caption and speech choices for the next visit, defaulting to captions only", () => {
  const profile = storage();
  expect(readPerceptionSettings(profile)).toEqual({ captions: true, speech: false });
  writePerceptionSettings(profile, { captions: false, speech: true });
  expect(JSON.parse(profile.values.get(PERCEPTION_SETTINGS_KEY) ?? "null")).toEqual({
    captions: false,
    speech: true,
  });
  // A reload reads the same profile again.
  expect(readPerceptionSettings(profile)).toEqual({ captions: false, speech: true });

  profile.values.set(PERCEPTION_SETTINGS_KEY, "{not json");
  expect(readPerceptionSettings(profile)).toEqual({ captions: true, speech: false });
  profile.values.set(PERCEPTION_SETTINGS_KEY, JSON.stringify({ captions: "yes", speech: 1 }));
  expect(readPerceptionSettings(profile)).toEqual({ captions: true, speech: false });
  const broken = {
    getItem: (): string | null => {
      throw new Error("denied");
    },
  };
  expect(readPerceptionSettings(broken)).toEqual({ captions: true, speech: false });
  expect(readPerceptionSettings(undefined)).toEqual({ captions: true, speech: false });
});

it("announces the first perception at once and a burst as its newest three per interval", () => {
  vi.useFakeTimers();
  const announced: string[] = [];
  const announcer = new PerceptionAnnouncer(
    (text) => announced.push(text),
    { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as never) },
    1500,
    3,
    () => Date.now(),
  );
  announcer.push("A door opens.");
  expect(announced).toEqual(["A door opens."]);
  vi.advanceTimersByTime(100);
  for (const n of [1, 2, 3, 4, 5]) announcer.push(`Step ${n}.`);
  expect(announced).toHaveLength(1);
  vi.advanceTimersByTime(1399);
  expect(announced).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(announced).toEqual(["A door opens.", "Step 3. Step 4. Step 5."]);
  // Nothing waits, so nothing more is scheduled.
  vi.advanceTimersByTime(10_000);
  expect(announced).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);

  // A requested description pre-empts what waits.
  announcer.push("A bell rings.");
  announcer.push("A cat purrs.");
  expect(announced).toHaveLength(3);
  announcer.now("Hall. Exits: north.");
  expect(announced.at(-1)).toBe("Hall. Exits: north.");
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(10_000);
  expect(announced).toEqual([
    "A door opens.",
    "Step 3. Step 4. Step 5.",
    "A bell rings.",
    "Hall. Exits: north.",
  ]);
  announcer.destroy();
});

const fakeAnnouncer = (announced: string[]) =>
  new PerceptionAnnouncer(
    (text) => announced.push(text),
    { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as never) },
    1500,
    3,
    () => Date.now(),
  );

it("never drops a whisper addressed to the player from a busy interval", () => {
  vi.useFakeTimers();
  const announced: string[] = [];
  const announcer = fakeAnnouncer(announced);
  announcer.push("A clock ticks.");
  vi.advanceTimersByTime(100);
  announcer.push('Gracie whispers, "Over here."', true);
  for (const n of [1, 2, 3, 4]) announcer.push(`Step ${n}.`);
  announcer.push("A door creaks.");
  vi.advanceTimersByTime(1400);
  expect(announced).toEqual([
    "A clock ticks.",
    'Gracie whispers, "Over here." Step 3. Step 4. A door creaks.',
  ]);
  announcer.destroy();
});

it("speaks every addressed text of an interval in arrival order", () => {
  vi.useFakeTimers();
  const announced: string[] = [];
  const announcer = fakeAnnouncer(announced);
  announcer.push("A clock ticks.");
  const burst: [string, boolean][] = [
    ["Step 1.", false],
    ['Ana says, "One."', true],
    ["Step 2.", false],
    ["Step 3.", false],
    ['Bo says, "Two."', true],
    ["Step 4.", false],
    ["Step 5.", false],
    ['Cy says, "Three."', true],
    ["Step 6.", false],
  ];
  for (const [text, addressed] of burst) announcer.push(text, addressed);
  vi.advanceTimersByTime(1500);
  expect(announced.at(-1)).toBe(
    'Ana says, "One." Bo says, "Two." Step 4. Step 5. Cy says, "Three." Step 6.',
  );
  announcer.destroy();
});

it("keeps an addressed text waiting behind a requested description", () => {
  vi.useFakeTimers();
  const announced: string[] = [];
  const announcer = fakeAnnouncer(announced);
  announcer.push("A clock ticks.");
  vi.advanceTimersByTime(100);
  announcer.push('Gracie says, "Wait."', true);
  announcer.push("A cat purrs.");
  announcer.now("Hall. Exits: north.");
  expect(announced).toEqual(["A clock ticks.", "Hall. Exits: north."]);
  vi.advanceTimersByTime(1499);
  expect(announced).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(announced).toEqual(["A clock ticks.", "Hall. Exits: north.", 'Gracie says, "Wait."']);
  expect(vi.getTimerCount()).toBe(0);
  announcer.destroy();
});

it("speaks only while speech is on and stops speaking when it is switched off", () => {
  const spoken: string[] = [];
  let cancelled = 0;
  const synth = {
    speak: (utterance: SpeechSynthesisUtterance) => void spoken.push(utterance.text),
    cancel: () => void cancelled++,
  };
  const speaker = new Speaker(synth, (text) => ({ text }) as SpeechSynthesisUtterance);
  speaker.speak("Unheard.");
  expect(spoken).toEqual([]);
  speaker.enabled = true;
  speaker.speak("A loud thud from the desk, to your left.");
  expect(spoken).toEqual(["A loud thud from the desk, to your left."]);
  speaker.enabled = false;
  expect(cancelled).toBe(1);
  speaker.speak("Unheard again.");
  expect(spoken).toHaveLength(1);
  // Without speech synthesis nothing happens.
  const mute = new Speaker(undefined);
  mute.enabled = true;
  mute.speak("Nothing.");
  mute.enabled = false;
});
