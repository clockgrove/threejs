import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { connectPlayer } from "../../packages/send-media/test/player.mjs";
import { examplePack, serveShell, withLocalWorld, worldRoute } from "../support/local-world.mjs";
import { canonicalJson, manifestJson } from "../support/pack-json.mjs";

// The default local player has no media grant. The public guest policy lets the
// world issue its own credential with a picture grant, without a paid provider.
async function picturePack(pack) {
  await cp(examplePack("fixture"), pack, { recursive: true });
  const visitors = "policies/visitors.json";
  const resource = path.join(pack, "resources", visitors);
  const manifestPath = path.join(pack, "manifest.json");
  const policy = JSON.parse(await readFile(resource, "utf8"));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const bytes = canonicalJson({
    ...policy,
    sharedGuests: true,
    allowedMedia: ["picture", "ambient_sound"],
    guestMedia: ["picture", "ambient_sound"],
  });
  manifest.policies.find((entry) => entry.path === visitors).sha256 = createHash("sha256")
    .update(bytes)
    .digest("hex");
  await writeFile(resource, bytes);
  await writeFile(manifestPath, manifestJson(manifest));
}

it("joins a fresh player, shows a signed-in guest's world picture and clears it on sign-out", async ({
  onTestFinished,
}) => {
  const pack = await mkdtemp(path.join(tmpdir(), "turn-media-"));
  onTestFinished(() => rm(pack, { recursive: true, force: true }));
  await picturePack(pack);
  const exit = await withLocalWorld(
    { seed: "turn-media", pack, env: { ...process.env, WORLD_MEDIA: "{}" } },
    async (world) => {
      const client = await connectPlayer(world);
      const guest = await client
        .callTool({ name: "play_join", arguments: { name: "Robin" } })
        .finally(() => client.close());
      expect(guest.isError).toBeFalsy();
      const shell = await serveShell(world);
      let browser;
      try {
        browser = await chromium.launch({ args: ["--disable-webgl"] });
        const page = await browser.newPage();
        const button = page.getByRole("button", { name: "Pictures and sound" });
        const endpoint = new URL("/v1/runtime/visitors/turn", world.origin).href;
        const reads = [];
        page.on("request", (request) => {
          if (request.url() === endpoint && request.method() === "POST")
            reads.push(request.postDataJSON());
        });
        await page.goto(shell.url + worldRoute(world.scope));
        const field = page.getByLabel("Local session credential");
        await field.fill(world.player.credential);
        expect(await button.count()).toBe(0);
        expect(reads).toEqual([]);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await button.click();
        const dialog = page.getByRole("dialog", { name: "Pictures and sound" });
        await dialog
          .getByText(
            "Picture unavailable. Your game hasn't given you this kind of media yet, so it comes to you in words.",
            { exact: true },
          )
          .waitFor({ timeout: 6000 });
        await dialog.getByRole("button", { name: "Close" }).click();
        await page.getByRole("button", { name: "Sign out" }).click();
        await field.fill(guest.structuredContent.token);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await button.click();
        const picture = dialog.getByRole("img", { name: "View of this turn" });
        await picture.waitFor({ timeout: 6000 });
        expect(
          await picture.evaluate(async (image) => {
            await image.decode();
            return image.naturalWidth;
          }),
        ).toBeGreaterThan(0);
        const request = {
          scope: { version: 1, ...world.scope },
          turnMedia: "both",
          presents: "both",
        };
        expect(reads).toEqual([request, request, request]);
        await dialog.getByRole("button", { name: "Close" }).click();
        await page.getByRole("button", { name: "Sign out" }).click();
        await field.waitFor();
        expect(await button.count()).toBe(0);
        expect(await page.locator("dialog.rw-turn").count()).toBe(0);
        expect(reads).toHaveLength(3);
      } finally {
        await browser?.close();
        await shell.close();
      }
    },
  );
  expect(exit).toBe(0);
});
