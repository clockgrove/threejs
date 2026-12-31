// A local world for this repository's browser journeys, visual captures and `pnpm dev:world`: the
// published `clockgrove` package's `clockgrove world dev`, at the exact version package.json pins (its
// README, "Run a local world" and "Test a client against the example worlds"), run as a process, the
// way any client starts one. Its one stdout line, the ready line, names
// the world's origin, scope and an owner's and a player's credential; everything else it prints goes
// to stderr. SIGTERM stops the world and removes its database, and the command then exits 0. Nothing
// here imports the engine: the world is reached through the protocol alone. The shell is served from
// its own origin, which the world names (`--client-origin`), and reaches the world directly: no proxy
// stands in front of it.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
const requireFromRoot = createRequire(path.join(root, "package.json"));
/** The `clockgrove` CLI of the installed package; `world dev` is its local world command. */
export const DEV_WORLD = requireFromRoot.resolve("clockgrove/clockgrove");
/** The installed `clockgrove` package's directory, which holds its example packs. */
const PACKAGE_DIR = path.dirname(requireFromRoot.resolve("clockgrove/package.json"));
/** The absolute path of the package's bundled example pack `name` (`reference` or `fixture`). */
export const examplePack = (name) => path.join(PACKAGE_DIR, "examples", name);
/** How long a world may take to print its ready line: initdb, the schema, provisioning, workerd. */
const READY_MS = 120_000;
/** The loopback host the shell is served on; its origin is `http://127.0.0.1:<port>`. */
const SHELL_HOST = "127.0.0.1";

/** A free loopback port for the shell: `preferred` when it is free, else one the system picks. */
export async function reserveShellPort(preferred = 0) {
  const listen = (port) =>
    new Promise((resolve, reject) => {
      const server = createNetServer();
      server.once("error", reject);
      server.listen(port, SHELL_HOST, () => {
        const { port: bound } = server.address();
        server.close(() => resolve(bound));
      });
    });
  if (preferred === 0) return listen(0);
  return listen(preferred).catch(() => listen(0));
}

/** The origin of a shell served on `port`, as the browser sends it and the world must name it. */
export const shellOrigin = (port) => `http://${SHELL_HOST}:${port}`;

/**
 * Starts `clockgrove world dev --ephemeral --port 0 --seed <seed>` with `--pack <pack>` or `--example <example>`
 * (`--example reference` when neither is given; giving both throws), and `--scenario <scenario>` when
 * given, and resolves once it prints its ready line. With `shellPort`,
 * the world names the shell's origin on that port (`--client-origin http://127.0.0.1:<port>`), so a
 * shell served there (serveShell) may read the world's answers; the world records it as `shellPort`. A scenario brings
 * the world into one of its pack's named states before the ready line (the package README's
 * `--scenario`). `stop()` sends SIGTERM and resolves with the
 * command's exit code (0 once the world and its database are gone); `exited` resolves with it too.
 * `inheritStderr` passes the world's progress and logs through; otherwise they are kept for errors.
 * Aborting `signal` stops the world with SIGTERM, also before its ready line.
 * `grantPlayerMoveObject` starts it with `--grant-player-move-object`: its owner grants the local
 * player `runtime:world-move-object`, so the player's settled moves commit (issue 96).
 */
export async function startLocalWorld({
  seed,
  pack,
  example,
  scenario,
  hours,
  shellPort,
  grantPlayerMoveObject = false,
  port = 0,
  inheritStderr = false,
  env = process.env,
  signal,
}) {
  if (!seed) throw new Error("A local world needs a fixed --seed");
  if (pack !== undefined && example !== undefined)
    throw new Error("A local world takes a pack or an example, not both");
  const args = [DEV_WORLD, "world", "dev", "--ephemeral", "--port", String(port), "--seed", seed];
  if (pack !== undefined) args.push("--pack", path.resolve(root, pack));
  else args.push("--example", example ?? "reference");
  if (scenario !== undefined) args.push("--scenario", scenario);
  if (hours !== undefined) args.push("--hours", String(hours));
  if (shellPort !== undefined) args.push("--client-origin", shellOrigin(shellPort));
  if (grantPlayerMoveObject) args.push("--grant-player-move-object");
  const world = spawn(process.execPath, args, {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", inheritStderr ? "inherit" : "pipe"],
  });
  const terminate = () => world.kill("SIGTERM");
  if (signal?.aborted) terminate();
  else signal?.addEventListener("abort", terminate, { once: true });
  let log = "";
  world.stderr?.setEncoding("utf8").on("data", (chunk) => {
    log = (log + chunk).slice(-16_384);
  });
  // A parent that exits without stopping its world (a failed run, a closed terminal) still stops it.
  const orphaned = () => world.kill("SIGTERM");
  process.once("exit", orphaned);
  const exited = new Promise((resolve) =>
    world.on("exit", (code, signal) => {
      process.off("exit", orphaned);
      resolve(code ?? (signal === null ? 1 : 128));
    }),
  );
  const lines = createInterface({ input: world.stdout });
  let timer;
  const line = await Promise.race([
    once(lines, "line").then(([first]) => first),
    exited.then((code) => {
      throw new Error(`The local world exited ${code} before its ready line\n${log}`);
    }),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The local world printed no ready line in ${READY_MS} ms\n${log}`)),
        READY_MS,
      );
    }),
  ])
    .catch(async (error) => {
      world.kill("SIGTERM");
      await exited;
      throw error;
    })
    .finally(() => clearTimeout(timer));
  lines.close();
  // Nothing else comes on stdout; keep it drained.
  world.stdout.resume();
  let ready;
  try {
    ready = JSON.parse(line);
  } catch {}
  if (ready?.event !== "clockgrove.world.ready" || ready.version !== 1) {
    world.kill("SIGTERM");
    await exited;
    throw new Error(`Invalid local world ready line\n${log}`);
  }
  let stopped;
  return {
    ...ready,
    ready,
    shellPort,
    exited,
    /** The world's stderr so far (empty when it is inherited). */
    log: () => log,
    stop() {
      stopped ??= (async () => {
        if (world.exitCode === null && world.signalCode === null) world.kill("SIGTERM");
        return exited;
      })();
      return stopped;
    },
  };
}

/**
 * Runs `journey(world)` against a local world started with `options` (see startLocalWorld), then
 * stops it with SIGTERM, whether the journey passed or not, and resolves with the command's exit
 * code, which the caller checks is 0. A journey's failure is thrown after the world stopped. The
 * world names a free port's origin for the journey's shell (serveShell).
 */
export async function withLocalWorld(options, journey) {
  const world = await startLocalWorld({ shellPort: await reserveShellPort(), ...options });
  try {
    await journey(world);
  } catch (error) {
    await world.stop();
    throw error;
  }
  return world.stop();
}

/** The world route this client opens for a scope: `/worlds/<tenant>/<world>/<timeline>/<space>`. */
export const worldRoute = (scope) =>
  `/worlds/${[scope.tenantId, scope.worldId, scope.timelineId, scope.spaceId].map(encodeURIComponent).join("/")}`;

/** POSTs `body` to the runtime route `route` on the world with `credential`: { status, body }. */
export async function runtimeRequest(world, route, body, credential) {
  const response = await fetch(new URL(route, world.origin), {
    method: "POST",
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: JSON.stringify(body, (_, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  });
  const text = await response.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: response.status, body: parsed };
}

/**
 * This repository's web shell on Vite (apps/web/vite.config.ts), served from its own origin on the
 * port the world names (`world.shellPort`), with the world's origin compiled in as the one
 * `sceneSocket` and `WorldClient` take. Nothing is proxied: the browser reaches the world directly,
 * which answers it because the world names the shell's origin. The shell, presentation and art come
 * from CLOCKGROVE_WORLD_SHELL, CLOCKGROVE_WORLD_PRESENTATION and CLOCKGROVE_WORLD_ASSETS (an
 * Assetgrove hand-off root) as the config reads them. Resolves with the listening server and its URL, the shell's origin.
 */
export async function serveShell(world, { plugins = [] } = {}) {
  if (world.shellPort === undefined)
    throw new Error("The world names no shell origin: start it with a shellPort");
  const { createServer } = await import(
    path.join(root, "apps/web/node_modules/vite/dist/node/index.js")
  );
  const server = await createServer({
    root: path.join(root, "apps/web"),
    configFile: path.join(root, "apps/web/vite.config.ts"),
    // Inline plugins are added to those of the config file; the inline define is merged with its.
    plugins,
    define: { __WORLD_ORIGIN__: JSON.stringify(world.origin) },
    server: { host: SHELL_HOST, port: world.shellPort, strictPort: true },
  });
  await server.listen();
  const url = shellOrigin(server.httpServer.address().port);
  return { server, url, close: () => server.close() };
}

/**
 * The kernel's canonical node of a plain value, the form in which `POST /v1/runtime/commands` takes
 * its `command` (the engine's docs/protocols/runtime-world-commands.md): a tagged array keeping
 * integers and bigints apart, record keys in UTF-16 code-unit order. Neither engine package exports
 * the encoder, so this client keeps its own copy of the wire format.
 */
export function canonicalNode(value) {
  if (value === null) return ["null"];
  if (typeof value === "boolean") return ["boolean", value];
  if (typeof value === "string") return ["string", value];
  if (typeof value === "bigint") return ["bigint", value.toString()];
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError(`Not a canonical integer: ${value}`);
    return ["integer", value.toString()];
  }
  if (Array.isArray(value)) return ["array", value.map(canonicalNode)];
  return [
    "record",
    Object.keys(value)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .map((key) => [key, canonicalNode(value[key])]),
  ];
}
