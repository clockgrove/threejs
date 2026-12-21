import type { SceneProjection } from "@clockgrove/client";
import { useEffect, useRef, useState } from "react";
import { captionText, descriptionText, GAP_TEXT, placer } from "./perception-words.js";
import type { PerceptionRecord } from "./scene-api.js";
import { useCameraView } from "./scene-state.js";
import { pickOrder } from "./world-scene-adapter.js";

interface Timers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}
// Wrapped, since a browser refuses setTimeout called as a method of another object.
const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Rate-limits announcements: one at once, then at most one per interval, which reads what arrived
 * meanwhile in arrival order: every text addressed to the viewer and the newest `keep` others, so a
 * busy scene does not flood a screen reader nor drown speech meant for the player.
 */
export class PerceptionAnnouncer {
  private last = Number.NEGATIVE_INFINITY;
  private queue: { readonly text: string; readonly addressed: boolean }[] = [];
  private timer: unknown;
  constructor(
    private readonly announce: (text: string) => void,
    private readonly timers: Timers = browserTimers,
    private readonly intervalMs = 1500,
    private readonly keep = 3,
    private readonly clock: () => number = () => performance.now(),
  ) {}
  push(text: string, addressed = false): void {
    if (this.timer === undefined && this.clock() - this.last >= this.intervalMs)
      return this.say(text);
    this.queue.push({ text, addressed });
    if (this.queue.filter((entry) => !entry.addressed).length > this.keep)
      this.queue.splice(
        this.queue.findIndex((entry) => !entry.addressed),
        1,
      );
    this.schedule();
  }
  /**
   * Announces at once the description the viewer asked for, dropping the other texts that waited;
   * texts addressed to the viewer still follow one interval later.
   */
  now(text: string): void {
    this.destroy();
    this.queue = this.queue.filter((entry) => entry.addressed);
    this.say(text);
    if (this.queue.length > 0) this.schedule();
  }
  destroy(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
  }
  private schedule(): void {
    this.timer ??= this.timers.set(
      () => {
        this.timer = undefined;
        const queued = this.queue.map((entry) => entry.text).join(" ");
        this.queue = [];
        if (queued) this.say(queued);
      },
      Math.max(0, this.last + this.intervalMs - this.clock()),
    );
  }
  private say(text: string): void {
    this.last = this.clock();
    this.announce(text);
  }
}

/** Speaks announcements through the browser's speech synthesis while switched on. */
export class Speaker {
  private on = false;
  constructor(
    private readonly synth:
      | Pick<SpeechSynthesis, "speak" | "cancel">
      | undefined = globalThis.speechSynthesis,
    private readonly utter: (text: string) => SpeechSynthesisUtterance = (text) =>
      new SpeechSynthesisUtterance(text),
  ) {}
  set enabled(on: boolean) {
    if (this.on && !on) this.synth?.cancel();
    this.on = on;
  }
  speak(text: string): void {
    if (this.on && this.synth) this.synth.speak(this.utter(text));
  }
}

const CAPTION_LINES = 3;
const CAPTION_MS = 6000;

export function PerceptionA11y({
  subscribe,
  projection,
  captions,
  speech,
}: {
  readonly subscribe: (listener: (record: PerceptionRecord) => void) => () => void;
  readonly projection: SceneProjection | undefined;
  readonly captions: boolean;
  readonly speech: boolean;
}) {
  const [live, setLive] = useState("");
  const [lines, setLines] = useState<readonly { readonly id: number; readonly text: string }[]>([]);
  const latest = useRef({ projection, captions });
  latest.current = { projection, captions };
  const [speaker] = useState(() => new Speaker());
  useEffect(() => {
    speaker.enabled = speech;
  }, [speaker, speech]);
  useEffect(() => {
    if (!captions) setLines([]);
  }, [captions]);
  useEffect(() => {
    const announcer = new PerceptionAnnouncer((text) => {
      setLive(text);
      speaker.speak(text);
    });
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let next = 0;
    const stop = subscribe((record) => {
      if (record.type === "space_description") return announcer.now(descriptionText(record));
      const shown = latest.current.projection;
      const text =
        record.type === "perception"
          ? captionText(
              record,
              placer(shown ? pickOrder(shown) : []),
              useCameraView.getState().centre?.(),
            )
          : GAP_TEXT;
      if (latest.current.captions) {
        const id = next++;
        setLines((current) => [...current, { id, text }].slice(-CAPTION_LINES));
        const timer = setTimeout(() => {
          timers.delete(timer);
          setLines((current) => current.filter((line) => line.id !== id));
        }, CAPTION_MS);
        timers.add(timer);
      }
      announcer.push(text, record.type === "perception" && record.reasonCode === "direct-target");
    });
    return () => {
      stop();
      announcer.destroy();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [subscribe, speaker]);
  return (
    <>
      {captions && (
        <div className="rw-captions" aria-hidden="true">
          {lines.map((line) => (
            <p key={line.id} className="rw-caption">
              {line.text}
            </p>
          ))}
        </div>
      )}
      <div
        className="rw-visually-hidden"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label="Perceptions"
      >
        {live}
      </div>
    </>
  );
}
