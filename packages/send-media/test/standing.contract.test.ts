import { livingAnswers } from "@clockgrove/client";
import { expect, it } from "vitest";
import { confirmBring, standingOf, Unanswered } from "../src/world.js";

it("follows a pending check and offers the passed item with the world's words and retention choice", () => {
  const photo = { uploadId: "upload-1", kind: "photo" };
  const pending = livingAnswers.play_media_send(
    { upload: { ...photo, state: "checking" } },
    "send",
  );
  expect(standingOf(pending)).toEqual({ uploadId: photo.uploadId, state: "checking" });

  const words = "A red kite. <img src=x>";
  const passed = livingAnswers.play_media(
    { upload: { ...photo, state: "passed", item: "kite", words, kept: "words" } },
    "collect",
  );
  expect(standingOf(passed)).toEqual({
    uploadId: photo.uploadId,
    state: "passed",
    item: "kite",
    words,
    wordsOnly: true,
  });
});

it("offers a checked recording and accepts only a committed bring", () => {
  const upload = {
    uploadId: "upload-2",
    kind: "sound",
    state: "passed",
    words: "Hello",
    kept: "file",
  };
  expect(() => standingOf(livingAnswers.play_media_send({ upload }, "send"))).toThrow(Unanswered);
  expect(
    standingOf(livingAnswers.play_media_send({ upload: { ...upload, item: "greeting" } }, "send")),
  ).toEqual({
    uploadId: upload.uploadId,
    state: "passed",
    item: "greeting",
    words: "Hello",
    wordsOnly: false,
  });
  type Outcome = Pick<ReturnType<typeof livingAnswers.play_act>["outcome"], "status">;
  expect(() => confirmBring({ outcome: { status: "pending" } satisfies Outcome })).toThrow(
    Unanswered,
  );
  expect(() => confirmBring({ outcome: { status: "committed" } satisfies Outcome })).not.toThrow();
});

it("keeps a failed check distinct from a refusal and preserves the reason for retry", () => {
  const upload = {
    uploadId: "upload-3",
    kind: "sound",
    state: "unchecked",
    reason: "Cannot check the recording.",
  };
  expect(standingOf(livingAnswers.play_media({ upload }, "collect"))).toEqual({
    uploadId: upload.uploadId,
    state: "unchecked",
    reason: upload.reason,
  });
});
