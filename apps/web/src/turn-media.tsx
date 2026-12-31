import type { TurnMediaResult } from "@clockgrove/client";
import { useEffect, useRef, useState } from "react";
import type { SceneSession } from "./scene-api.js";

export function TurnMedia({ session }: { readonly session: SceneSession }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [parts, setParts] = useState<TurnMediaResult["content"] | string>("Loading…");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    session.readTurnMedia(signal).then(
      ({ content }) => {
        if (!signal.aborted)
          setParts(content.length ? content : "No pictures or sound for this turn.");
      },
      () => {
        if (!signal.aborted) setParts("Turn media unavailable.");
      },
    );
    return () => controller.abort();
  }, [open, session]);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Pictures and sound
      </button>
      <dialog
        className="rw-turn"
        aria-label="Pictures and sound"
        ref={dialog}
        onClose={() => {
          setOpen(false);
          setParts("Loading…");
        }}
      >
        <form method="dialog">
          <button type="submit">Close</button>
        </form>
        {typeof parts === "string" ? <p role="status">{parts}</p> : <TurnContent parts={parts} />}
      </dialog>
    </>
  );
}

export function TurnContent({ parts }: { readonly parts: TurnMediaResult["content"] }) {
  return parts.map((part, index) => {
    // The world supplies an ordered, immutable sequence without part ids.
    const key = `${part.type}-${index}`;
    if (part.type === "text") return <p key={key}>{part.text}</p>;
    const src = `data:${part.mimeType};base64,${part.data}`;
    return part.type === "image" ? (
      <img key={key} alt="View of this turn" src={src} />
    ) : (
      // biome-ignore lint/a11y/useMediaCaption: The SDK returns companion text inline, without timed tracks.
      <audio key={key} controls src={src} aria-label="Sound of this turn" />
    );
  });
}
