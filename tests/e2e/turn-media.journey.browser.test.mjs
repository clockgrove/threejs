import { chromium } from "playwright";
import { expect, it } from "vitest";
import { serveShell, withLocalWorld, worldRoute } from "../support/local-world.mjs";

it("reads the signed-in player's preferred turn from the observed world and clears it on sign-out", async () => {
  const exit = await withLocalWorld({ seed: "turn-media" }, async (world) => {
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
      // The reference world has no media production configured.
      await dialog.getByText("No pictures or sound for this turn.", { exact: true }).waitFor();
      expect(reads).toEqual([
        { scope: { version: 1, ...world.scope }, turnMedia: "preferred", presents: "both" },
      ]);
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await field.waitFor();
      expect(await button.count()).toBe(0);
      expect(await page.locator("dialog.rw-turn").count()).toBe(0);
      expect(reads).toHaveLength(1);
    } finally {
      await browser?.close();
      await shell.close();
    }
  });
  expect(exit).toBe(0);
});
