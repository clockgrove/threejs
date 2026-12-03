import { readFileSync } from "node:fs";
import { decodeAssetManifest, decodeAssetStyleProfile } from "@clockgrove/asset-formats";
import { expect, it } from "vitest";
import {
  type AssetEntry,
  buildAtlases,
  encodePng,
  sha256Hex,
  validateSource,
  worldPaletteProblems,
} from "../src/index.js";

const template = JSON.parse(
  readFileSync(
    new URL("../../asset-formats/test/fixtures/asset-manifest/approved.json", import.meta.url),
    "utf8",
  ),
);
/** A 4x4-frame strip whose frame i paints a 2x3 block in the i-th of two colours. */
function entry(assetId: string, count: number): AssetEntry {
  const palette = ["#202020", "#808080"];
  const rgba = new Uint8Array(4 * count * 4 * 4);
  for (let f = 0; f < count; f++)
    for (let py = 1; py < 4; py++)
      for (let px = 1; px < 3; px++) {
        const c = f === 0 ? 0x20 : 0x80;
        rgba.set([c, c, c, 255], (py * 4 * count + f * 4 + px) * 4);
      }
  const bytes = encodePng({ width: 4 * count, height: 4, rgba });
  const manifest = decodeAssetManifest({
    ...template,
    assetId,
    source: { ...template.source, path: `assets/source/${assetId}/idle.png` },
    frames: { width: 4, height: 4, count, durationMs: count > 1 ? 100 : null },
    anchor: { x: 2, y: 3 },
    bounds: { x: 1, y: 1, width: 2, height: 3 },
    palette: count > 1 ? palette : [palette[0]],
    contentHash: sha256Hex(bytes),
  });
  return { manifest, bytes };
}

// The fixture's own pixel-art profile (exact two-colour palette), unmodified.
const fixtureProfile = decodeAssetStyleProfile(
  JSON.parse(
    readFileSync(
      new URL("../../../worlds/fixture/reference/asset-style.json", import.meta.url),
      "utf8",
    ),
  ),
);
const entries = [entry("critter-a", 2), entry("critter-b", 1), entry("critter-c", 1)];
it("builds identical atlases in any order and refuses a world palette colour no asset uses", async () => {
  // critter-b uses one of the two world colours; `exact` holds across the world, not per asset.
  expect(
    entries.flatMap((e) => validateSource(e.manifest, e.bytes, undefined, fixtureProfile)),
  ).toEqual([]);
  const manifests = entries.map((e) => e.manifest);
  expect(worldPaletteProblems(manifests, fixtureProfile)).toEqual([]);
  expect(worldPaletteProblems(manifests.slice(1), fixtureProfile)).toEqual([
    "STYLE_PALETTE: world palette colour #808080 is unused by every asset",
  ]);
  const [forward] = buildAtlases(entries);
  const [reversed] = buildAtlases([...entries].reverse());
  expect(Buffer.from(forward?.png ?? [])).toEqual(Buffer.from(reversed?.png ?? []));
  expect(forward?.animations).toBe(reversed?.animations);
  expect(JSON.parse(forward?.animations ?? "").image.sha256).toBe(
    sha256Hex(forward?.png ?? new Uint8Array()),
  );
});
