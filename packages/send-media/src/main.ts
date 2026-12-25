// The app in the page: whom the chat app shows it for, and when that player's steps begin and end.
import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import { version } from "../package.json";
import { release } from "./capture.js";
import { stepsOf, TITLE } from "./steps.js";
import { show } from "./view.js";
import { type Answer, World } from "./world.js";

const app = new App({ name: "@clockgrove/send-media", version }, {});
/** The world as the player the app is shown for reaches it. */
let world: World | undefined;
let begun = false;

/** The chat app can't call the world for this app, so there is nothing to press. */
function cannotSend(): void {
  show(
    TITLE,
    "This chat app can't send a file from here. Nothing was sent. To send one, open this world in a chat app that lets its apps talk to the world.",
  );
}

/** Forgets the player, turns off what they had on, and takes their steps off the page. */
function leave(say: string): void {
  world?.leave();
  world = undefined;
  release();
  show(TITLE, say);
}

const hear = (context: { theme?: "light" | "dark" | undefined } | undefined) => {
  if (context?.theme) applyDocumentTheme(context.theme);
};

/** How long the app waits for the answer it is shown beside before it asks the world itself. */
const RESULT_WAIT_MS = 10_000;

const connected = Promise.withResolvers<boolean>();
/** Takes the player's first step once, when the chat app has said it can call the world. */
const begin = async (result?: Answer) => {
  if (!(await connected.promise) || begun) return;
  begun = true;
  if (world) stepsOf(app, world).begin(result);
  else show(TITLE, "This chat app didn't say which player you are, so nothing can be sent.");
};
app.ontoolinput = ({ arguments: args }) => {
  if (world?.isFor(args)) return;
  // Another player: nothing of the one before stays.
  if (begun) leave("Asking the world what it does with a file.");
  else world?.leave();
  begun = false;
  const player = World.of(app, args);
  world = player;
  setTimeout(() => {
    if (world === player) void begin();
  }, RESULT_WAIT_MS);
};
app.ontoolresult = (result) => void begin(result);
app.ontoolcancelled = () => void begin();
app.onhostcontextchanged = hear;
app.onteardown = () => {
  begun = true;
  leave("This is closed. Ask in the chat to open it again.");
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
