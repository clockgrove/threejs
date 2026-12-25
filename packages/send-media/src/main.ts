// The app's steps: choose or make a file, read the world's notice and say yes, hear how the check
// went, and say yes to bringing in what passed. Nothing leaves the page before the first yes.
import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import { version } from "../package.json";
import {
  type Device,
  granted,
  LONGEST_RECORDING_S,
  record,
  release,
  still,
  use,
} from "./capture.js";
import { base64Of, type Chosen, choose, NAMES, toM4a } from "./file.js";
import { button, el, row, show } from "./view.js";
import {
  answerOf,
  type Fields,
  type Kind,
  Refused,
  type Standing,
  type Status,
  statusOf,
  World,
} from "./world.js";

const TITLE = "Send a photo or recording";
/** How often a check still under way is asked about, and for how long: as long as the world keeps it open. */
const ASK_EVERY_MS = 3_000;
const ASK_FOR_MS = 600_000;

const app = new App({ name: "@clockgrove/send-media", version }, {});
const refusedDevices = new Set<Device>();
let world: World | undefined;

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The chat app can't call the world for this app, so there is nothing to press. */
function cannotSend(): void {
  show(
    TITLE,
    "This chat app can't send a file from here. Nothing was sent. To send one, open this world in a chat app that lets its apps talk to the world.",
  );
}

/** The world, or the way to it, said no before a file was chosen. */
function stopped(say: string): void {
  show(TITLE, say, row(button("Ask the world again", start)));
}

async function start(): Promise<void> {
  if (!world)
    return show(TITLE, "This chat app didn't say which player you are, so nothing can be sent.");
  try {
    chooseStep(await world.status());
  } catch (error) {
    stopped(
      error instanceof Refused
        ? error.message
        : "The world couldn't be reached through this chat app. Nothing was sent.",
    );
  }
}

type Again = (say?: string) => void;
type Next = (file: Blob, again: Again) => Promise<void>;

function chooseStep(
  status: Status,
  say = "Choose one from your device. Nothing is sent yet.",
): void {
  const next: Next = (file, stay) =>
    choose(file).then(
      (chosen) => noticeStep(status, chosen),
      (error) => stay(words(error)),
    );
  const again: Again = (said) => chooseStep(status, said);
  const picker = el("input", { type: "file", accept: "image/*,audio/*" });
  picker.onchange = () => {
    const [file] = picker.files ?? [];
    if (file) void next(file, again);
  };
  const host = app.getHostCapabilities();
  const offers = (device: Device) => !refusedDevices.has(device) && granted(device, host);
  show(
    TITLE,
    say,
    row(
      el("label", { className: "pick main" }, picker, "Choose a photo or recording"),
      offers("camera") ? button("Take a photo", () => cameraStep(next, again)) : undefined,
      offers("microphone")
        ? button("Record a sound", () => microphoneStep(next, again))
        : undefined,
    ),
  );
}

const cancel = (again: Again) =>
  button("Cancel", () => {
    release();
    again();
  });

/** The device wasn't given after all: its choice goes away and the file picker stays. */
function withheld(device: Device, again: Again): void {
  release();
  refusedDevices.add(device);
  again(`The ${device} can't be used here. You can still choose a file from your device.`);
}

async function cameraStep(next: Next, again: Again): Promise<void> {
  show("Take a photo", "Waiting for the camera.", row(cancel(again)));
  try {
    const video = el("video", { muted: true, playsInline: true, autoplay: true });
    video.setAttribute("aria-label", "What the camera sees");
    const stream = await use("camera");
    if (!stream) return;
    video.srcObject = stream;
    // Cancelled while the picture was starting, it stops playing.
    await video.play().catch(() => {});
    if (!stream.active) return;
    const take = async () => {
      try {
        const photo = await still(video);
        release();
        await next(photo, again);
      } catch {
        withheld("camera", again);
      }
    };
    show(
      "Take a photo",
      "The camera is on. Nothing is sent yet.",
      video,
      row(button("Take the photo", take, true), cancel(again)),
    );
  } catch {
    withheld("camera", again);
  }
}

async function microphoneStep(next: Next, again: Again): Promise<void> {
  show("Record a sound", "Waiting for the microphone.", row(cancel(again)));
  try {
    const stream = await use("microphone");
    if (!stream) return;
    const { stop, recording } = record(stream);
    let cancelled = false;
    const time = el("p", {}, "0:00");
    time.setAttribute("role", "timer");
    const began = Date.now();
    const clock = setInterval(() => {
      const seconds = Math.floor((Date.now() - began) / 1000);
      time.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      if (seconds >= LONGEST_RECORDING_S) stop();
    }, 500);
    show(
      "Record a sound",
      `Recording. Nothing is sent yet. It stops by itself after ${LONGEST_RECORDING_S / 60} minutes.`,
      time,
      row(
        button("Stop recording", stop, true),
        button("Cancel", () => {
          cancelled = true;
          stop();
        }),
      ),
    );
    try {
      const heard = await recording;
      release();
      if (cancelled) again();
      else await next(await toM4a(heard), again);
    } finally {
      clearInterval(clock);
    }
  } catch {
    withheld("microphone", again);
  }
}

/** The player's own copy of the file, shown from this page. */
function preview({ kind, url }: Chosen, caption: string): HTMLElement {
  const said = el("figcaption", {}, caption);
  if (kind === "sound") {
    const audio = el("audio", { controls: true, src: url });
    audio.setAttribute("aria-label", caption);
    return el("figure", {}, audio, said);
  }
  const image = el("img", { src: url, alt: "" });
  // A photo in a form this browser can't draw is still one the world may take.
  image.onerror = () => {
    image.remove();
    said.textContent = `${caption} This chat app can't show it.`;
  };
  return el("figure", {}, image, said);
}

function noticeStep(
  status: Status,
  chosen: Chosen,
  say = "Read what this world does with it. Nothing is sent until you say yes.",
): void {
  const { notice } = status;
  const name = NAMES[chosen.kind];
  show(
    `Send this ${name}?`,
    say,
    preview(chosen, `The ${name} you chose.`),
    el(
      "section",
      { className: "notice" },
      el("h2", {}, "Where it goes and who can see it"),
      el("p", {}, notice.seenBy),
      el("h2", {}, "What checks it"),
      el(
        "ul",
        {},
        ...notice.checkedBy.map(({ service, does }) => el("li", {}, `${service}: ${does}`)),
      ),
      el("h2", {}, "Deleting it"),
      el("p", {}, notice.deleting),
    ),
    row(
      button(`Yes, send this ${name}`, () => void send(status, chosen), true),
      button("No, choose another", () => chooseStep(status)),
    ),
  );
}

async function send(shown: Status, chosen: Chosen): Promise<void> {
  const name = NAMES[chosen.kind];
  const retry = (say: string, status = shown) => noticeStep(status, chosen, say);
  show(`Sending your ${name}`, `Your ${name} is on its way. The world checks it when it arrives.`);
  let before: Status;
  try {
    // The yes is to the notice as it stands now, and only a new upload can be this one.
    before = await world!.status();
  } catch (error) {
    return retry(
      error instanceof Refused
        ? error.message
        : "The world couldn't be reached through this chat app, so nothing was sent. You can try again.",
    );
  }
  const changed = "The world's notice has changed, so nothing was sent. Read it again first.";
  if (before.notice.version !== shown.notice.version) return retry(changed, before);
  try {
    await checked(await world!.send(chosen.kind, shown.notice.version, base64Of(chosen)), chosen);
  } catch (error) {
    if (!(error instanceof Refused)) return lost(before, chosen);
    // It changed between the reading and the send: the next press reads it again and shows it.
    if (error.code === "media_notice_changed") return retry(changed);
    refusedStep(chosen.kind, error.message);
  }
}

/** No answer came to the send: the world's own list says whether the file arrived all the same. */
async function lost(before: Status, chosen: Chosen): Promise<void> {
  const name = NAMES[chosen.kind];
  try {
    const { uploads } = await world!.status();
    const known = new Set(before.uploads.map(({ uploadId }) => uploadId));
    const arrived = uploads.find(({ uploadId }) => !known.has(uploadId));
    if (arrived) return await checked(asked(arrived.uploadId), chosen);
    noticeStep(
      before,
      chosen,
      `This chat app couldn't send the ${name}, so the world has nothing. You can try again, or send it from another chat app.`,
    );
  } catch {
    show(
      `Did your ${name} arrive?`,
      "The chat app lost touch with the world while sending, so this app can't tell yet.",
      row(button("Ask the world again", () => void lost(before, chosen), true)),
    );
  }
}

/** An upload whose standing is still to be asked for. */
const asked = (uploadId: string): Standing => ({ upload: { uploadId, state: "checking" } });

/** Follows a sent file until the world says it passed or not. */
async function checked(first: Standing, chosen: Chosen): Promise<void> {
  const name = NAMES[chosen.kind];
  const { uploadId } = first.upload;
  let standing = first;
  const until = Date.now() + ASK_FOR_MS;
  const settled = ({ upload }: Standing) => upload.state !== "checking";
  if (!settled(standing))
    show(
      `Checking your ${name}`,
      `Your ${name} arrived and is being checked. This can take a minute.`,
    );
  for (let failed = 0; !settled(standing); ) {
    if (Date.now() > until || failed === 3)
      return show(
        `Checking your ${name}`,
        `The world hasn't said yet whether your ${name} passed.`,
        row(button("Ask again", () => void checked(first, chosen), true)),
      );
    if (standing !== first || failed > 0) await pause(ASK_EVERY_MS);
    try {
      standing = await world!.follow(uploadId);
      failed = 0;
    } catch (error) {
      if (error instanceof Refused) return refusedStep(chosen.kind, error.message);
      failed += 1;
    }
  }
  const { state, reason } = standing.upload;
  if (state === "passed") return passedStep(standing, chosen);
  if (state === "refused") return refusedStep(chosen.kind, reason);
  show(
    `Your ${name} wasn't checked`,
    reason ?? `The world couldn't check your ${name} just now.`,
    row(
      button("Ask again", () => void checked(asked(uploadId), chosen)),
      button("Choose another", () => void start()),
    ),
  );
}

function refusedStep(kind: Kind, reason = "The world gave no reason."): void {
  show(
    `Your ${NAMES[kind]} was refused`,
    reason,
    row(button("Choose another", () => void start())),
  );
}

function passedStep(standing: Standing, chosen: Chosen): void {
  const name = NAMES[chosen.kind];
  const item = standing.upload.item!;
  // One key for this item: pressing again never brings it in twice.
  const key = crypto.randomUUID();
  const ask = (say: string) =>
    show(
      `Your ${name} passed`,
      say,
      preview(chosen, `The ${name} you sent.`),
      ...(standing.words
        ? [
            el(
              "h2",
              {},
              chosen.kind === "photo" ? "What the world saw in it" : "What the world heard in it",
            ),
            el("blockquote", {}, standing.words),
          ]
        : []),
      el(
        "p",
        {},
        standing.kept === "words"
          ? `The world kept only these words, not the ${name}.`
          : `The world kept the ${name}.`,
      ),
      row(
        button("Yes, bring it into the world", () => void bring(), true),
        button("No, leave it out", () =>
          show(
            `Your ${name} stays out of the world`,
            "It was not brought in. The world still keeps what it checked, for you alone, until you ask in the chat to delete it.",
            row(button("Send another", () => void start())),
          ),
        ),
      ),
    );
  const bring = async () => {
    show(`Bringing in your ${name}`, "Asking the world.");
    try {
      await world!.bring(item, key);
      show(
        `Your ${name} is in the world`,
        "You are holding it there. Go on in the chat to show it, give it away or put it down.",
        row(button("Send another", () => void start())),
      );
    } catch (error) {
      ask(
        error instanceof Refused
          ? `It was not brought in. ${error.message}`
          : "The world hasn't answered, so it may or may not be in. Asking again is safe.",
      );
    }
  };
  ask("It arrived and passed the check. It is not in the world yet. Do you want to bring it in?");
}

const hear = (context: { theme?: "light" | "dark" | undefined } | undefined) => {
  if (context?.theme) applyDocumentTheme(context.theme);
};

/** How long the app waits for the answer it is shown beside before it asks the world itself. */
const RESULT_WAIT_MS = 10_000;

let input: Fields | undefined;
let begun = false;
app.ontoolinput = ({ arguments: args }) => {
  input = args;
  setTimeout(() => void ready(() => void start()), RESULT_WAIT_MS);
};
const connected = Promise.withResolvers<boolean>();
/** Takes the first step once, when the chat app has said it can call the world. */
const ready = async (step: () => void) => {
  if (!(await connected.promise) || begun) return;
  begun = true;
  world = World.of(app, input);
  step();
};
app.ontoolresult = (result) =>
  void ready(() => {
    if (!world) return void start();
    try {
      chooseStep(statusOf(answerOf(result)));
    } catch (error) {
      if (error instanceof Refused) stopped(error.message);
      else void start();
    }
  });
app.ontoolcancelled = () => void ready(() => void start());
app.onhostcontextchanged = hear;
app.onteardown = () => {
  release();
  return {};
};

try {
  await app.connect();
  hear(app.getHostContext());
  const able = app.getHostCapabilities()?.serverTools !== undefined;
  if (!able) cannotSend();
  connected.resolve(able);
} catch {
  cannotSend();
}
