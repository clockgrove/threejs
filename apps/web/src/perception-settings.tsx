import type { SceneProjection } from "@clockgrove/client";
import { lazy, Suspense, useEffect, useState } from "react";
import { create } from "zustand";
import type { PerceptionRecord, SceneSession } from "./scene-api.js";

/** The localStorage key holding the viewer's caption and speech choices, as JSON. */
export const PERCEPTION_SETTINGS_KEY = "clockgrove.perception.settings";

export interface PerceptionChoice {
  readonly captions: boolean;
  readonly speech: boolean;
}
const DEFAULTS: PerceptionChoice = { captions: true, speech: false };

/** The stored choices; anything missing or unreadable is the default (captions on, speech off). */
export function readPerceptionSettings(
  storage: Pick<Storage, "getItem"> | undefined,
): PerceptionChoice {
  try {
    const stored = JSON.parse(storage?.getItem(PERCEPTION_SETTINGS_KEY) ?? "null");
    return {
      captions:
        typeof stored?.captions === "boolean" ? (stored.captions as boolean) : DEFAULTS.captions,
      speech: typeof stored?.speech === "boolean" ? (stored.speech as boolean) : DEFAULTS.speech,
    };
  } catch {
    return DEFAULTS;
  }
}

export function writePerceptionSettings(
  storage: Pick<Storage, "setItem"> | undefined,
  { captions, speech }: PerceptionChoice,
): void {
  try {
    storage?.setItem(PERCEPTION_SETTINGS_KEY, JSON.stringify({ captions, speech }));
  } catch {}
}

function browserStorage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

interface PerceptionSettingsState extends PerceptionChoice {
  readonly set: (partial: Partial<PerceptionChoice>) => void;
}
export const usePerceptionSettings = create<PerceptionSettingsState>((set, get) => ({
  ...readPerceptionSettings(browserStorage()),
  set: (partial) => {
    set(partial);
    const { captions, speech } = get();
    writePerceptionSettings(browserStorage(), { captions, speech });
  },
}));

export function PerceptionSettings() {
  const captions = usePerceptionSettings((state) => state.captions);
  const speech = usePerceptionSettings((state) => state.speech);
  const set = usePerceptionSettings((state) => state.set);
  return (
    <details className="rw-settings">
      <summary>Accessibility</summary>
      <div className="rw-settings-panel">
        <label>
          <input
            type="checkbox"
            checked={captions}
            onChange={(event) => set({ captions: event.target.checked })}
          />
          Captions
        </label>
        <label>
          <input
            type="checkbox"
            checked={speech}
            onChange={(event) => set({ speech: event.target.checked })}
          />
          Speak perceptions
        </label>
      </div>
    </details>
  );
}

const PerceptionA11y = lazy(() =>
  import("./perception-a11y.js").then(({ PerceptionA11y }) => ({ default: PerceptionA11y })),
);

/** How many records wait for the lazily loaded presenter; older ones are dropped. */
const BUFFERED = 8;

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * Takes the session's perception feed and hands it to the caption, live-region and speech
 * presenter, which loads only once the feed delivers, a setting is switched on or L is pressed.
 */
export function PerceptionFeed({
  session,
  projection,
}: {
  readonly session: SceneSession;
  readonly projection: SceneProjection | undefined;
}) {
  const [loaded, setLoaded] = useState(false);
  const [feed] = useState(() => {
    let buffer: PerceptionRecord[] = [];
    let forward: ((record: PerceptionRecord) => void) | undefined;
    return {
      receive(record: PerceptionRecord) {
        if (forward) return forward(record);
        buffer = [...buffer, record].slice(-BUFFERED);
      },
      subscribe(listener: (record: PerceptionRecord) => void): () => void {
        const replay = buffer;
        buffer = [];
        forward = listener;
        for (const record of replay) listener(record);
        return () => {
          if (forward === listener) forward = undefined;
        };
      },
    };
  });
  useEffect(
    () =>
      session.subscribePerceptions((record) => {
        setLoaded(true);
        feed.receive(record);
      }),
    [session, feed],
  );
  useEffect(
    () =>
      usePerceptionSettings.subscribe((next, previous) => {
        if ((next.captions && !previous.captions) || (next.speech && !previous.speech))
          setLoaded(true);
      }),
    [],
  );
  useEffect(() => {
    const describe = (event: KeyboardEvent) => {
      if (event.key !== "l" && event.key !== "L") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (typing(event.target)) return;
      setLoaded(true);
      session.describeSpace();
    };
    addEventListener("keydown", describe);
    return () => removeEventListener("keydown", describe);
  }, [session]);
  const captions = usePerceptionSettings((state) => state.captions);
  const speech = usePerceptionSettings((state) => state.speech);
  if (!loaded) return null;
  return (
    <Suspense fallback={null}>
      <PerceptionA11y
        subscribe={feed.subscribe}
        projection={projection}
        captions={captions}
        speech={speech}
      />
    </Suspense>
  );
}
