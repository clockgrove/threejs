// The MCP Apps reference host, `examples/basic-host` of the official repository, installed from its
// v2.2.0 commit, built and served by its own `serve.ts`. The settings changed
// as it is built include the port of its sandbox and `?withhold=tools`, which makes it a chat app that
// gives its apps no way to call the server.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { reserveShellPort } from "../../../tests/support/local-world.mjs";

const root = path.dirname(
  createRequire(import.meta.url).resolve("@modelcontextprotocol/ext-apps-basic-host/package.json"),
);

/** Replaces the one `from` in the host's source; a host that no longer has it fails the build. */
function changed(code, from, to) {
  if (code.split(from).length !== 2) throw new Error(`The reference host has no single ${from}`);
  return code.replace(from, () => to);
}

/** Serves the host over the MCP server at `world`; `url` is its page. */
export async function serveReferenceHost(world) {
  const [port, sandbox] = [await reserveShellPort(), await reserveShellPort()];
  // Inside this package, so that serve.ts finds express and cors.
  const scratch = path.join(import.meta.dirname, "../node_modules/reference-host");
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(path.join(scratch, "run-"));
  const base = { root, configFile: false, logLevel: "error" };
  const page = (input) =>
    build({
      ...base,
      plugins: [
        viteSingleFile(),
        {
          name: "reference-host-settings",
          enforce: "pre",
          transform(code, id) {
            if (!id.endsWith("/src/implementation.ts")) return undefined;
            const ported = changed(code, "http://localhost:8081/", `http://localhost:${sandbox}/`);
            return changed(
              ported,
              "serverTools: serverCapabilities?.tools,",
              'serverTools: location.search.includes("withhold=tools") ? undefined : serverCapabilities?.tools,',
            );
          },
        },
      ],
      build: {
        outDir: path.join(directory, "dist"),
        emptyOutDir: false,
        rollupOptions: { input: path.join(root, input) },
      },
    });
  await Promise.all([
    page("index.html"),
    page("sandbox.html"),
    build({
      ...base,
      plugins: [
        {
          name: "reference-host-sandbox",
          enforce: "pre",
          transform(code, id) {
            if (!id.endsWith("/serve.ts")) return undefined;
            // Express rejects an absolute path through a hidden checkout directory.
            return changed(
              code,
              'res.sendFile(join(DIRECTORY, "sandbox.html"))',
              'res.sendFile("sandbox.html", { root: DIRECTORY })',
            );
          },
        },
      ],
      build: {
        ssr: path.join(root, "serve.ts"),
        outDir: directory,
        emptyOutDir: false,
        rollupOptions: { output: { entryFileNames: "serve.mjs" } },
      },
    }),
  ]);
  const server = spawn(process.execPath, [path.join(directory, "serve.mjs")], {
    env: {
      ...process.env,
      HOST_PORT: String(port),
      SANDBOX_PORT: String(sandbox),
      SERVERS: JSON.stringify([world]),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  // A run that ends without closing the host still stops it.
  const orphaned = () => server.kill();
  process.once("exit", orphaned);
  const exited = once(server, "exit");
  let said = "";
  await new Promise((resolve, reject) => {
    // Read to the end, so that the server never writes to a closed pipe.
    server.stdout.on("data", (chunk) => {
      said += chunk;
      if (said.includes("Host server:") && said.includes("Sandbox server:")) resolve();
    });
    void exited.then(() => reject(new Error("The reference host stopped before it was ready")));
  });
  return {
    url: `http://localhost:${port}/index.html`,
    origins: [`http://localhost:${port}`, `http://localhost:${sandbox}`],
    async close() {
      process.off("exit", orphaned);
      server.kill();
      await exited;
      await rm(directory, { recursive: true, force: true });
    },
  };
}
