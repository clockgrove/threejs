// `pnpm dev:world`: the `clockgrove` package's local world (`clockgrove world dev`) run as a
// process, with this repository's shell and the test world's art served on Vite from the shell's own
// origin, which the world names (`--client-origin`); the shell reaches the world directly, with no
// proxy. It prints the address to open and the owner's and player's tokens to sign in with. Ctrl-C, SIGTERM or a closed
// terminal (SIGHUP) closes Vite, then stops the world with SIGTERM, which removes its database.
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  reserveShellPort,
  root,
  serveShell,
  startLocalWorld,
  worldRoute,
} from "../tests/support/local-world.mjs";

const usage =
  "Usage: node scripts/dev-world.mjs [--pack <pack-directory> --shell <shell-json> --assets <handoff-directory>] [--seed <text>] [--hours <hours>]";
/** The seed the world starts from unless --seed names another. */
const DEFAULT_SEED = "dev-world";

let options;
try {
  const { values } = parseArgs({
    options: {
      pack: { type: "string" },
      shell: { type: "string" },
      assets: { type: "string" },
      seed: { type: "string" },
      hours: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  // CLOCKGROVE_DEV_WORLD_HOURS still bounds a session when --hours is not given.
  values.hours ??= process.env.CLOCKGROVE_DEV_WORLD_HOURS;
  options = { seed: values.seed ?? DEFAULT_SEED, hours: values.hours };
  const given = [values.pack, values.shell, values.assets];
  if (given.some((value) => value !== undefined)) {
    if (given.some((value) => !value || value.startsWith("--")))
      throw new Error("--pack, --shell and --assets are given together");
    const [pack, shell, assets] = given.map((value) => path.resolve(value));
    for (const directory of [pack, assets])
      if (!(await stat(directory)).isDirectory()) throw new Error(`Not a directory: ${directory}`);
    if (!(await stat(shell)).isFile()) throw new Error(`Not a file: ${shell}`);
    Object.assign(options, { pack, shell, assets });
  }
  if (!options.seed || options.seed.startsWith("--")) throw new Error("--seed must name a text");
  // `clockgrove world dev`'s own bound: at most 596 h, under Node's longest timer.
  if (values.hours !== undefined && !(Number(values.hours) > 0 && Number(values.hours) <= 596))
    throw new Error(
      `--hours must be a number of hours above 0 and at most 596, not "${values.hours}"`,
    );
} catch (error) {
  process.stderr.write(`${error.message}\n${usage}\n`);
  process.exit(2);
}

// apps/web/vite.config.ts reads these when Vite loads it. Without --pack the world is the
// `clockgrove` package's bundled examples/reference pack, shown in the neutral shell unless this
// repository has a shell.json for it, and drawn from this repository's presentation records and the
// fixture's Assetgrove hand-off (worlds/fixture/handoff), the config's defaults. --assets names another world's hand-off root.
if (options.pack === undefined) {
  const packShell = path.join(root, "worlds/fixture/reference/shell.json");
  if (existsSync(packShell)) process.env.CLOCKGROVE_WORLD_SHELL ??= packShell;
} else {
  process.env.CLOCKGROVE_WORLD_SHELL = options.shell;
  process.env.CLOCKGROVE_WORLD_ASSETS = options.assets;
  const presentation = path.join(options.pack, "runtime.json");
  if (existsSync(presentation)) process.env.CLOCKGROVE_WORLD_PRESENTATION = presentation;
}

// A closed terminal fails writes; the world still stops and cleans up.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
const say = (text) => process.stdout.writable && process.stdout.write(text);
const exitWith = (code) => process.exit(code === 0 ? 0 : code || 1);

let world;
let shell;
const starting = new AbortController();
let requested = false;
let stopping;
/** Closes Vite, then stops the world; exits 0 only when the world exited 0. */
const stop = () => {
  stopping ??= (async () => {
    await shell?.close().catch(() => undefined);
    exitWith(await world.stop());
  })();
  return stopping;
};
const onSignal = () => {
  if (requested) return;
  requested = true;
  say("\nStopping the shell and the world, and removing its database…\n");
  // Before the world is ready, the launcher stops it and startup below exits.
  if (world !== undefined) stop();
  else starting.abort();
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, onSignal);

try {
  // The preferred port 5173 moves to a free one when it is taken, so a second session can run beside
  // the first; the world names the shell's origin on it before the shell starts.
  const shellPort = await reserveShellPort(5173);
  world = await startLocalWorld({
    seed: options.seed,
    pack: options.pack,
    hours: options.hours,
    shellPort,
    inheritStderr: true,
    signal: starting.signal,
  });
} catch (error) {
  // A stop asked for before the ready line: the world stopped before printing it.
  if (requested && / exited 0 before /u.test(error.message)) process.exit(0);
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}
// The world may end on its own (its --hours bound passed, or a failure): the shell goes with it.
world.exited.then(async (code) => {
  if (stopping !== undefined) return;
  stopping = Promise.resolve();
  await shell?.close().catch(() => undefined);
  exitWith(code);
});
if (requested) await stop();

try {
  shell = await serveShell(world);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  // Claim the stop first, so the world's exit below is not taken for a clean one: a failed start
  // exits 1 even when the world itself exits 0.
  stopping ??= world.stop().then(() => process.exit(1));
  await stopping;
}
if (stopping !== undefined) await shell.close();
else if (requested) await stop();
else
  say(
    `\nLocal world: ${world.pack.id}@${world.pack.version} (seed "${world.seed}", ${world.scope.worldId} / ${world.scope.spaceId})\n` +
      `  Open:    ${shell.url}${worldRoute(world.scope)}\n` +
      `  Sign in: paste one of these tokens in "Local session credential" (kept in memory only):\n` +
      `           owner   ${world.owner.credential}\n` +
      `           player  ${world.player.credential}\n` +
      `  Stop:    Ctrl-C; the world's database is temporary and removed on exit.\n\n`,
  );
