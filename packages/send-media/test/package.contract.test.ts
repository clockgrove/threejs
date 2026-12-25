import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { expect, it, onTestFinished } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
/** The largest page the engine's deploy takes. */
const MAX_HTML_BYTES = 2 * 1024 * 1024;

it("packs one HTML file that loads nothing from outside itself, declared as the engine reads it", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "send-media-"));
  onTestFinished(() => rm(outDir, { recursive: true, force: true }));
  await build({ root, logLevel: "error", build: { outDir, emptyOutDir: true } });
  const html = await readFile(path.join(outDir, "app.html"), "utf8");
  expect(Buffer.byteLength(html)).toBeLessThan(MAX_HTML_BYTES);

  // The page's own markup and style, its script aside: no address of any kind in them.
  const script = /<script type="module"[^>]*>([\s\S]*)<\/script>/u.exec(html);
  const page = html.replace(script![1]!, "");
  expect(page.match(/<script|<style|<link|<img|<iframe/gu)).toEqual(["<script", "<style"]);
  expect(page).not.toMatch(/\bsrc=|\bhref=|url\(|@import|@font-face|\/\//u);
  // Its own policy lets it reach no address, whatever the chat app's allows.
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/u.exec(page);
  expect(policy![1]!.split("; ")).toEqual([
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "media-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ]);
  // It logs nothing: the SDK's own log would hold the player's token and file.
  expect(script![1]).not.toMatch(/\bconsole\b/u);
  // The script asks the network for nothing and stores nothing.
  expect(script![1]).not.toMatch(
    /\bfetch\(|XMLHttpRequest|WebSocket\(|EventSource\(|sendBeacon|localStorage|sessionStorage|document\.cookie/u,
  );

  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  expect(manifest.mcpApp).toEqual({
    title: expect.any(String),
    description: expect.any(String),
    html: "dist/app.html",
    tools: ["shared_media", "game_media"],
    permissions: { camera: {}, microphone: {} },
  });
  expect(manifest.dependencies).toBeUndefined();
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  // `dist/` is there once built; what is packed beside it is only what npm always adds.
  const beside = packed.files
    .map(({ path: file }: { path: string }) => file)
    .filter((file: string) => !file.startsWith("dist/"));
  expect(beside.toSorted()).toEqual(["LICENSE", "README.md", "package.json"]);
});
