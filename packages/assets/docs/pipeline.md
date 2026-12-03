# Asset pipeline

Contract for `@clockgrove/assets`. Manifest and presentation shapes are owned by
[`@clockgrove/asset-formats`](../../asset-formats/README.md) (`AssetManifest`,
`PackPresentation`); this document does not restate them.

## Steps

1. Author or generate a source PNG and its manifest (`generated`, `authored` or `imported`).
2. Decode the manifest; the decoder enforces naming, ids, frame limits and review consistency.
3. Validate the source PNG against the manifest (validator rules below).
4. A human reviews the asset and sets `review` to `approved` with their login.
5. Check the declared licence, generated provenance/provider grant and reviewer against the deploy gate.
6. Pack approved assets into atlases and write `worlds/fixture/assets/reviewed`.
7. Regenerate `worlds/fixture/assets/license-report.md`.

## Layout

| Path | Content |
| --- | --- |
| `worlds/fixture/assets/manifests/<assetId>/<animationFamily>.json` | one manifest per strip |
| `worlds/fixture/assets/source/<assetId>/<animationFamily>.png` | the source strip: `frames.count` frames side by side |
| `worlds/fixture/assets/reviewed/<atlasId>.png`, `<atlasId>.animations.json` | build output, approved and licensed assets only, one pair per page |
| `worlds/fixture/assets/reviewed/atlases.json` | build output: every page's basename in build order, the index the local shell loads |
| `worlds/fixture/assets/license-report.md` | generated table of every manifest |
| `worlds/fixture/reference/presentation.json` | pack presentation metadata |
| `worlds/fixture/assets/manifests/<assetId>/audio.json` | one manifest per audio clip |
| `worlds/fixture/assets/reviewed/<assetId>.<sha256>.<ogg\|m4a>`, `audio.json` | build output: audio renditions and their index |
| `worlds/fixture/reference/audio-target.json` | the world's loudness ceilings and per-tier audio budgets |

## Validator rules

`validateSource` reports each failing rule; the manifest path must match the layout above.

- `contentHash` equals the SHA-256 of the source bytes.
- The PNG is 8-bit RGBA ("transparency") of `frames.width * frames.count` by `frames.height`
  ("dimensions").
- Manifest version 3 admits frame edges up to the 2048 px WebGL envelope.
- A declared `reference/asset-style.json` supplies alpha, colour, edge and per-role frame limits.
  Missing and malformed profiles are refused with `STYLE_PROFILE_REQUIRED` and `STYLE_PROFILE_INVALID`.
- Binary alpha permits only 0 and 255; soft alpha accepts all byte values. Bounds use 255 for
  binary profiles and `boundsThreshold` for soft profiles, including pixels equal to the threshold.
- Palette profiles check every nonzero-alpha colour against the world palette. Manifest
  palettes still list exactly the colours used by that asset, in any order; an absent `palette`
  lists none, so each used colour is reported as not listed. Strictness applies to the whole
  world, not to each asset: `exact` requires every declared world colour to appear in at least
  one of the world's manifests, while `subset` permits unused world colours. A single asset may
  use part of an `exact` palette. `validateSource` checks one asset; `worldPaletteProblems`
  checks the `exact` rule across the world's manifests, so `validate` (one manifest) cannot
  report it and `check` and `build` do. Unrestricted profiles do not check
  the manifest palette inventory, allowing full-colour art and binary placeholders side by side.
- `transparent-pixel` requires a transparent pixel unless the role is `terrain`;
  `transparent-border` requires zero alpha on every outer edge of every frame, including terrain.
  `unrestricted` imposes no edge requirement.
- `bounds` equals the thresholded bounding box of the union of all frames, in frame coordinates.
- Profile failures use `STYLE_ALPHA`, `STYLE_PALETTE`, `STYLE_EDGE` and `STYLE_SIZE`; hash,
  frame grid, naming, PNG decoding and bounds remain platform checks under every profile.

`validateSource(manifest, bytes, manifestPath, profile)` requires an explicit decoded profile;
omission returns `STYLE_PROFILE_REQUIRED`. `check` and `build` preflight every
source against the profile, then the world palette rule, before writing any
reviewed output. A world with no manifests under `assets/manifests` is refused with
`ASSETS_REQUIRED`. Profile and source refusals exit 1; an unknown command exits 2.

## Packing

Manifests carry no atlas placement; the build computes it. Every strip packs into one logical
atlas, `world` (`ATLAS_ID`), sorted by (`assetId`, `animationFamily`). A strip that fits one page packs as one
block. A strip at most 2048 px wide is a single row of its frames. A wider strip wraps its frames
into the fewest rows of at most 2048 px, with the frames spread evenly across them (frame `i` sits
in column `i mod columns`, row `floor(i / columns)`): an 8-frame strip of 300 px frames becomes two
rows of four, 1200 by 600 px. Each frame keeps its own rectangle in the page's animation JSON, which
the renderer reads.

A strip whose rows would pass 2048 px in height continues onto further pages. It packs as full
pages of `floor(2048 / width)` columns by `floor(2048 / height)` rows, then a last block with the
frames left over. Its first block takes the next shelf slot as usual; each further block starts a
new page at 0,0, and the next strip continues that page's shelf. A 5-frame strip of 1024 by
1024 px frames puts four frames on its first page and the fifth on the next. So every frame size
and count the manifest and profile admit can be built. Only a frame larger than a page is refused
(`ATLAS_SIZE`), and the manifest's 2048 px frame envelope already refuses that.

The shelf width is the larger of 1024 px and the widest block, bounded by 2048 px. Blocks are
placed left to right; a block that does not fit starts a new row at the previous row's y plus its
tallest block. If the row would exceed 2048 px in height, packing starts a new page.

The first page is `world`; overflow pages are `world-page-2`, `world-page-3`, ... Each page
writes its own PNG and animation JSON; the JSON's `atlasId` identifies the physical page. A page
lists the animations whose first frame it holds. A frame held by a later page carries that page's
`atlasId` beside its rectangle; a frame without one is on the listing page. A page that holds only
continued frames lists no animations. A page image is the maximum extent of its blocks on a
transparent background, at most 2048 by 2048 px.
`atlases.json` lists every page id in build order, so the local shell can load all of them.

Placements and page identities are computed over every manifest, so a pending asset keeps its
slot while only approved ones are built. Removing an asset from the layout can change later
placements; changing its review status does not.

Numbers: the 1024 px baseline shelf width is the issue 813 decision; the 2048 px page envelope
is WebGL's guaranteed minimum texture size. `MAX_ASSET_FRAME_EDGE` is the 2048 px manifest
envelope. The issue 813 256 px frame-edge decision applies to the fixture's declared pixel-art
profile, rather than every style. Profile frame widths remain at most 1024 px; multi-frame strips
may use the full 2048 px atlas width, wrap onto further rows beyond it and continue onto further
pages. Inputs in any order produce identical bytes (deflate level 9,
filter 0, sorted-key JSON).

## Deploy gate

`pnpm check` proves the gate on the committed `unreviewed` and `unlicensed` fixtures
(`packages/asset-formats/test/fixtures/asset-manifest`),
requires `worlds/fixture/assets/reviewed` to equal a fresh build of exactly the manifests with no
`assetDeployRefusals`, and requires the license report to be current. For an external world, `check --world` also prints
every manifest's deploy refusals.

Generated assets use manifest version 3's complete provenance: `model`, `provider`, `route`,
`providerTermsVersion`, prompt or serialized parameters, reference hashes and `outputGrant`.
The provider grant uses the tool-neutral fields `license`, `plan`, `commercial`, `relabel` and,
when required, `attribution`; see the
[manifest contract](../../asset-formats/README.md#generated-provenance).
The top-level `license` declares the asset's licence. MIT requires a commercial grant that
permits relicensing. A CC-BY-4.0 grant remains CC-BY-4.0 with its required credit line, published
in the licence report. Non-commercial or provider-retained output, incomplete provenance and
an incompatible declared licence are refused with stable deploy reasons. No refusal changes
an asset's declared licence, and provenance never replaces human review.

## Golden approval

The fixture world's visual captures are approved in `tests/visual/approved-captures.json`
([visual captures](../../../tests/visual/README.md)), and `check` judges who approved them. That
record's `review.approver` names:

- a person, `{"kind": "person", "login": "<GitHub login>"}`, whose login is listed under `people`
  in `approvers.json`;
- an agent, `{"kind": "agent", "agent": "<which agent>", "delegation": "<id>"}`, citing the `id` of
  an owner's delegation recorded under `delegations` (`id`, `owner`, `date`, `grant`) in
  `approvers.json`.

`approvers.json` sits at the root of this repository. A missing file recognises nobody; a
malformed one is refused (`APPROVERS_INVALID`). People and delegations are added in a reviewed
change, and the check reads them offline, with no GitHub call. `check` refuses an approval that
names no approver, such as a bare `reviewer` name (`GOLDEN_APPROVER_REQUIRED`), a person whose
login is blank or a GitHub `[bot]` account (`GOLDEN_REVIEWER_NOT_HUMAN`), a person
`approvers.json` does not list (`GOLDEN_APPROVER_UNRECOGNISED`), and an agent citing no delegation
or one `approvers.json` does not record (`GOLDEN_DELEGATION_UNRECOGNISED`). Each refusal names
the record's file, so a changed approval record cannot merge without a recognised approver.
`check --world` judges no approver: an external world records its capture approvals in its own
reviewed changes.

The fixture captures are approved by an agent under Kirk's standing delegation of 2026-11-16
(`kirk-2026-11-16-fixture-goldens`). Tests approve with people and delegations that only the
registry the test builds records, so the repository refuses them.

## Fixture placeholders

`node worlds/fixture/tools/generate-assets.mjs` regenerates neutral checkerboard rectangles
from the committed manifest frame sizes and bounds. It preserves review records, writes sources
under `worlds/fixture/assets/source`, and updates content hashes.
`pnpm --filter @clockgrove/assets run build` rebuilds the fixture atlas and license report.

The manifests use the synthetic `fixture-reviewer` identity already used by contract fixtures.
They test the approved branch of the manifest review gate; they do not represent a human review
of external world artwork. The capture record's approval is not synthetic: it names the agent and
the delegation it acted under, as [Golden approval](#golden-approval) describes, and a
`fixture-reviewer` name there is refused with `GOLDEN_APPROVER_REQUIRED`. Unreviewed and unlicensed negative controls,
source validation and exact atlas rebuilding stay enabled.

## World style data

World authors can declare `reference/asset-style.json` beside their presentation metadata.
The [style-profile contract](../../asset-formats/README.md#world-asset-style-profile)
documents the version-1 JSON format and its strict decoder. This file is presentation data,
not simulation-pack content, so editing it does not change simulation hashes.
The fixture declares binary alpha, its existing exact palette, a transparent-pixel edge
rule and 256 px frame limits for every role. Other profiles can declare soft alpha with a
bounds threshold, unrestricted colour, palette subsets, transparent borders and larger
frames within the platform envelope.

The validator and fixture CLI enforce the declared profile. Manifest version 3 allows larger
frames within the platform envelope, while the declared role limits and atlas strip budget
still apply. A soft-alpha, unrestricted-colour profile continues to accept binary-alpha
placeholders alongside painterly assets. Bounded multi-atlas packing supports larger strips and
multiple pages. External-world commands accept a world location as described below.

## External world commands

Use a checkout of this repository at an exact commit, installed as its
[README](../../../README.md#quick-start) describes. No npm project is
required in the world repository. From any working directory:

```sh
node /path/to/threejs/packages/assets/bin/clockgrove-assets.mjs validate /path/to/world/assets/manifests/example/idle.json --world /path/to/world
node /path/to/threejs/packages/assets/bin/clockgrove-assets.mjs build --world /path/to/world
node /path/to/threejs/packages/assets/bin/clockgrove-assets.mjs check --world /path/to/world
```

The world directory holds `assets/` and `reference/`; presentation metadata,
style profile and resources live in `reference/`. Source paths remain relative
to the world directory. Reviewed output and the licence report
are written into that world's `assets/`. No world files are copied into the
checkout. Omitting `--world` runs the fixture pipeline.

`validate` reads only the named manifest, its media and the world's style
profile, including provenance and licence refusals. Pending human review is accepted
by this generation-tool hook; build and check retain the human review gate. It prints refusals on stderr and exits 1
on refusal, 0 on success. Invalid command usage or world directory exits 2, as does a
`validate` manifest that is missing or not a file (`ASSET_MANIFEST_REQUIRED`) or lies outside
the world (`ASSET_PATH_INVALID`). Unexpected internal errors exit 70. External success prints a
JSON object with `status: "ok"` and the command name. `check` also refuses
undeployable external assets, stale reviewed output and stale licence reporting.
Deploy refusals print as
`<code> <assetId>/<animationFamily>: <detail>`.

Malformed world input exits 1 with a stable code that names the file: `JSON_INVALID` for
unparseable JSON, `ASSET_MANIFEST_INVALID` and `PRESENTATION_INVALID` for decoder refusals
(with the field path). `build` includes only
deployable assets; human review is still required. External
local sessions serve the world's reviewed directory; the shell loads every
page its `atlases.json` lists.


## Lit material rollout

Issue 66 adds a standalone, versioned `AssetMaterial` source declaration and optional per-role
material policies on `AssetStyleProfile`; see the
[material source contract](../../asset-formats/README.md#lit-material-source-declarations).
World tools supply lossless RGBA8 PNG maps and 1×/2×/optional 4× renditions. The source contract
requires albedo, permits the named companion channels, and identifies each source by a safe
world-relative path and exact SHA-256. All declared densities carry the same channels. The style
profile declares channel encoding, RGB byte ranges and a maximum adjacent-frame RGB change,
including the loop seam; alpha represents coverage separately. Those limits belong to the world,
with no implicit platform defaults.

`AssetManifest.material` opts an asset into material acceptance. The owning manifest supplies
role, frame count, frame dimensions and bounds; every channel uses those dimensions scaled by
its supplied density. Both 1× and 2× are required; 4× is optional. The CLI reads each declared
source under the world directory. Missing sources, hash mismatches, grid or coverage mismatch,
out-of-range values and excessive adjacent-frame change are refused. The loop seam is checked
with the same world-declared bound. The pipeline never repairs a refused map.

The atlas build packs each density and channel into its own aligned atlas, `world-<density>x-<channel>`
(overflow `world-<density>x-<channel>-page-N`), and writes each page twice:
`<page>.ktx2`, the GPU texture, and `<page>.png`, the lossless fallback. The KTX2 file holds Basis
Universal UASTC LDR 4×4 with Zstandard supercompression (`compressed.format` `ktx2-uastc`): one
file that a client transcodes to whichever block format its GPU samples, ASTC 4×4 on phones, BC7
(or BC3) on desktops, or ETC2 RGBA8. Each is 16 bytes per 4×4 block, a quarter of RGBA8. See the
[KTX 2.0 specification](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html) and
[Basis Universal](https://github.com/BinomialLLC/basis_universal). A client uses the PNG only
when its GPU samples none of those formats.

The encoder is the Basis Universal wasm build bundled by the pinned `ktx2-encoder` dependency
(Basis Universal is Apache-2.0; the package is MIT), loaded from its own install, never the network.
It runs single-threaded with fixed settings: one level, no mipmaps, alpha always present, top row
first, no rate-distortion optimisation. So the output is a function of the page alone: the same
input gives the same bytes on every host and run, and the material pipeline journey pins two page
hashes to prove it. A page's transfer function and the encoder's error metric follow the channel's
declared encoding: linear when any packed asset declares that channel linear, otherwise sRGB.
Delivery records include content hashes, dimensions, byte sizes, per-page references and frame
rectangles, so adapters can select within their device and memory budgets. Both fallback and
compressed page dimensions are padded transparently to multiples of four; frame rectangles and
logical dimensions stay intact. UASTC and its transcodes are lossy, while PNG preserves the exact
source pixels. The reviewed build includes companion outputs. Flat assets
keep their PNG output. Compressed files belong to packed atlas output, never a
world's per-asset source declaration. The pipeline never derives, paints, estimates or upscales a
missing map or rendition.

The reviewed `materials.json` index is the `assetId/animationFamily` delivery map extracted from
built animation manifests (`atlasMaterials`). World composition passes it as `materials` in its
runtime presentation input; per-family lookup preserves correct frame metadata as an actor's
activity changes. The CLI passes the world's style profile to the builder so each delivered
channel retains its declared `srgb` or `linear` encoding. Programmatic builders can supply the
same profile as the third `buildAtlases` argument. The product renderer uses the albedo encoding;
other maps remain available to adapters that support them.

## glTF models

A world may put `kind: "model"` version-3 manifests beside strip manifests in
`assets/manifests/<assetId>/model.json`. Existing strip declarations and their
atlas output are unchanged. Model manifests use the same source attribution,
provenance, licence, review, semantic role and accessibility fields, plus the
[model output contract](../../asset-formats/README.md#3d-model-assets).
Models have no strip frame grid, palette or atlas placement. `output.path` names
a `.glb`, relative to the world; `source.path` names that same file.
The CLI refuses files outside the world, including symlink escapes. Buffers must be
embedded buffer views or data URIs. Images may be embedded too, or sit beside the
`.glb` as declared side images (below); remote resources are refused, so validation
never downloads anything.

Declare `reference/model-target.json`, for example:

```json
{
  "version": 1,
  "limits": {"triangles": 1200, "textureMaxPx": 1024, "materials": 3, "bones": 24, "lods": 3},
  "tiers": {
    "mobile": {"triangles": 800, "textureMaxPx": 512, "materials": 2, "bones": 24, "lods": 3}
  }
}
```

These are illustrative world-owned maxima, not platform defaults. Validation
checks every metric against `limits` and every named tier, including a tier named
`default`; no tier can replace `limits`. A world supplies its own numbers. All
five metrics are required in each limit record, and zero is allowed (for example,
zero bones for an unrigged prop or zero texture pixels for an untextured model).

`clockgrove-assets validate <manifest> --world <world>` validates the exact GLB
header, version and chunk structure, then reads them with the pinned stable glTF
Transform reader and checks the decoded model facts.
Meshopt geometry is decoded with the pinned Meshoptimizer decoder. PNG and JPEG
handoff textures and KTX2 shipped textures are accepted by the same inspection path;
no target-side compression is required before handoff.

The inspected metrics have explicit meanings:

- `triangles` is level zero's triangle count. With `MSFT_lod`, the inspector reports
  `levelTriangles` in full-to-low detail order, substituting each chain's node subtree
  while retaining ordinary scene geometry. Shorter parallel chains retain their last
  level. Each mesh definition is counted once per level, regardless of node instances.
  Alternate-node lists must be unique, acyclic and reference existing nodes.
  Nested alternate chains expand depth-first in declared order, counting each node
  once in a chain. Triangle lists, strips and fans
  are supported. Models without LODs retain the existing sum over all mesh definitions.
- `textureMaxPx` is the greatest width or height of the embedded and side images, or zero
  with no images. `materials` counts declared material records.
- `bones` counts distinct joint nodes across every skin. `lods` is one base level
  plus the largest expanded `MSFT_lod` alternate-node chain (one when no LODs are declared).
  Separate-file declarations use their number of entries.
- `bounds.min/max` are the default scene's rest/base geometry AABB after node
  transforms, in glTF metres. They are calculated from decoded vertex data, not
  copied from accessor bounds, and do not represent the envelope of animations.
  A one-micrometre comparison tolerance accounts for float32 transform rounding.
- Clips are matched by name. `durationMs` is the greatest keyframe time among samplers referenced by channels with target nodes
  in milliseconds, matching the renderer's clip duration; the comparison allows
  one microsecond of float32 rounding. `loop` and optional `generated` are stored
  in each glTF animation's `extras`, since glTF has no native playback-loop flag.
  Unused samplers and channels without a target node do not affect playback duration.
  Malformed channel targets, sampler references, interpolation, sample times and
  output shapes are refused with `MODEL_GLB_INVALID`.
  Names must be nonempty and unique. Any generated clip requires generated-asset
  provenance rather than bypassing the output-grant gate through authored metadata.
- Optional `output.rig` is the shared-rig identity `{template, sha256}` from
  `asset.extras.rig`. It is compared as identity metadata, not a hash of GLB bytes
  or an inferred skeleton hash. The world's tooling owns this identity.

Stable refusals include `MODEL_GLB_INVALID`, `MODEL_HASH_MISMATCH`,
`MODEL_METRIC_MISMATCH`, `MODEL_BUDGET_EXCEEDED`, `MODEL_CLIPS_MISMATCH`,
`MODEL_BOUNDS_MISMATCH`, `MODEL_RIG_MISMATCH`, `MODEL_PROFILE_REQUIRED`,
`MODEL_PROFILE_INVALID`, `MODEL_SOURCE_REQUIRED`, `MODEL_MANIFEST_PATH` and the
`MODEL_SIDE_IMAGE_*` codes of [side images](#side-images).
Manifest decoder failures retain `ASSET_MANIFEST_INVALID`. Licence and provider
output-grant refusals retain the existing deploy codes. Pending human review is
accepted by `validate`; `check` and `build` keep the manifest's human review gate.
The inspector has a 60-second local process deadline so malformed media cannot
hold the synchronous validation hook indefinitely. The package's own tests inspect
their GLBs in-process instead (`inspectModelInProcess` in `src/model.ts`), with no
deadline and a cache kept for the life of the process; the package index does not
export it.

Optional `output.levels` declares ordered triangle counts, either embedded entries
`{"triangles": 59847}` or separate-file entries with `path` and `sha256` as well.
The entry count equals `output.lods`; file level zero matches the top-level path/hash,
and all file paths are distinct safe world-relative GLBs. Each separate GLB must have
one level. Every declared file must exist within the world (including symlink resolution),
hash-match and decode, even if no tier selects it. All declared triangle counts are
compared to inspection with `MODEL_METRIC_MISMATCH` on differences.
`output.renditions`, for example `{"phone": [1, 2]}`, selects every level a named tier
may draw. Tier names must exist in the world profile and indices must be distinct,
nonempty and in range. Default limits always apply to level zero; each named tier's
budgets apply to every selected level, or level zero when omitted. Chain length is
checked against each `lods` budget. Separate files use their own measured resource
metrics; embedded levels conservatively share texture/material/bone counts. A lower
file containing generated clips still requires generated provenance on the manifest.
These optional additions require no changes to a single-level manifest.

### Side images

A model may ship its look-dev maps beside its `.glb` with Assetgrove's hand-off
fields: `output.groom`, `output.textures`, `output.eyes` and, per profile tier,
`output.tiers.<tier>.<field>` (shapes in the
[model contract](../../asset-formats/README.md#3d-model-assets)), for example:

```json
"sideImages": "beside",
"textures": {"baseColor": {"path": "assets/source/fox/textures/base.png", "sha256": "…"}},
"groom": {"winter": {"path": "assets/source/fox/groom/winter.png", "sha256": "…"}},
"tiers": {"low": {"textures": {"baseColor": {"path": "assets/source/fox/textures/base.png", "sha256": "…"}}}}
```

The `.glb`'s `images[].uri` names each image relative to the `.glb`'s directory
(`textures/base.png`); `uri`s are percent-decoded. The same validator checks both
shapes, and `sideImages: "embedded"` (no side images declared, every image inside the
`.glb`) validates exactly as before. Each failure names the image by its manifest field
and path, or by its `uri`:

- `MODEL_SIDE_IMAGE_URI_INVALID`: a `uri` is absolute (a scheme or a leading `/`) or
  leaves the model's directory.
- `MODEL_SIDE_IMAGE_UNDECLARED`: an image's file `uri` (one with no `bufferView`) names
  an image the manifest does not declare, including such a `uri` in a model that declares
  no side images.
- `MODEL_GLB_INVALID`: an image has both a `bufferView` and a non-`data:` `uri`. A `data:`
  `uri` beside a `bufferView` is accepted, as before.
- `MODEL_SIDE_IMAGE_UNUSED`: a declared image is not used by any `.glb` image `uri`.
- `MODEL_SIDE_IMAGE_REQUIRED`: a declared image's file is missing.
- `MODEL_SIDE_IMAGE_HASH_MISMATCH`: its bytes do not match its `sha256`.
- `MODEL_SIDE_IMAGE_TYPE`: it is not a PNG or JPEG image (decided from its bytes).
- `MODEL_SIDE_IMAGE_BUDGET_EXCEEDED`: its larger dimension exceeds `limits.textureMaxPx`,
  or the `textureMaxPx` of a profile tier that draws it.

`output.tiers` names must exist in the profile's tiers, else `MODEL_PROFILE_INVALID`.
A tier listed there draws exactly the images its entry declares; any other tier draws
the top-level images. The browser matches the tier name the world passes to `loadModel`
by equality, so `output.tiers` keys (and the profile's tier names) must be those names:
a world that passes `context.qualityTier` names its tiers `low`, `medium` and `high`. A
name the world never passes, such as `phone`, is never drawn, and that device silently
downloads the top-level images. `output.textureMaxPx` is the greatest dimension of the embedded and
all side images; the default and tier budgets of the embedded images are checked as
before. Separate LOD files must keep their images embedded (`MODEL_GLB_INVALID`).

Side images go through the same delivery and integrity checks as the `.glb`: `build`
copies each one into `reviewed/` as `<assetId>.<sha256>.<png|jpg>`, `check` compares
those bytes, and the `models.json` entry rewrites every declared path to its reviewed
name, keeps its `sha256`, and adds `uris`, mapping each `.glb` image `uri` to its reviewed
file. World content loads the entry with `context.loadModel(gltf, url, entry, tier)`
([scene contract](../../../apps/web/docs/scene.md)), which requests only the images that
tier draws.

Mixed-world `build` validates both kinds, packs only strips, and copies approved
models into reviewed `<assetId>.glb` files with a `models.json` delivery index.
Declared sibling levels ship as `<assetId>.lod-<index>.glb`; the index rewrites their
paths to reviewed basenames and retains hashes, counts and tier selections.
The licence report includes both kinds. Model-only builds do not require a sprite
style profile; their presentation is owned by world content.
The world-content renderer loader loads these GLBs and their animation
clips. The model journeys (`test/model-assets.journey.test.ts`) generate throwaway rigged
fixtures and validate their bytes through the CLI. No binary model fixture is committed.

## Audio

A world may put `kind: "audio"` version-3 manifests in `assets/manifests/<assetId>/audio.json`
(issue 474; shapes and refusal codes in the
[audio contract](../../asset-formats/README.md#audio-assets)) and declares
`reference/audio-target.json`, for example the fixture's:

```json
{
  "version": 1,
  "ceilings": {"integratedLufs": -14, "truePeakDbtp": -1},
  "tiers": {
    "low": {"voices": 4, "decodedBytes": 4194304},
    "medium": {"voices": 8, "decodedBytes": 8388608},
    "high": {"voices": 16, "decodedBytes": 16777216}
  }
}
```

These are the fixture's own decisions, not platform defaults. `validate`, `check` and `build` read
each declared master and rendition with the pinned [music-metadata](https://github.com/Borewit/music-metadata)
reader in a child process under the same 60-second deadline as model inspection, and refuse with the
`AUDIO_*` codes: the hash of every file, its codec, sample rate and channels, the duration of the
master (its frame count over its rate, within 1 ms) and of every rendition, loop points inside the
master and, rescaled and offset, inside every rendition, the declared loudness
and true peak against the world's ceilings, and every variant set across the world (`validate` of one
manifest skips the variant-set check, which needs the others). Files outside the world are refused
with `ASSET_PATH_INVALID`. A file's frames are its header's sample count, else its container's
duration at its sample rate (FLAC's STREAMINFO and MP4's media header give a duration only); a file
whose container gives neither is refused `AUDIO_DECODE_FAILED`. An Ogg Opus rendition's rate is
48000 whatever input rate its `OpusHead` records, since Opus counts its frames in 48 kHz granules and
always decodes at 48 kHz (RFC 7845). An `.m4a` is AAC-LC only when the pinned
[mp4box.js](https://github.com/gpac/mp4box.js) reads its audio track's codec as `mp4a.40.2`, since
music-metadata reports any `mp4a` entry (MP3 in MP4, AAC Main) as AAC. The inspection child's output
allowance grows with the number of files (1 KiB each), so it never caps how much audio a world ships.

`build` ships only the renditions of deployable audio manifests, as `<assetId>.<sha256>.<ogg|m4a>`,
never the master, so a world needs no WAV at runtime. It writes `audio.json`: `version: 1`, the
profile's `tiers`, each asset's rate, channels, duration, loudness, loop, variant-set subject,
accessibility label and renditions (paths rewritten to their reviewed names), `variantSets` (each
subject's member asset ids in declared order) and `presentations`, each pack presentation's `audio`
binding with its `pack`. A binding naming no deployable sound or set is refused with
`AUDIO_BINDING_UNKNOWN`. `check` compares those bytes like the rest of `reviewed/`, and the licence
report lists audio with family `audio`.

The fixture's clips are generated test tones (`worlds/fixture/tools/generate-audio.mjs`, ffmpeg with
libopus and its AAC-LC encoder): a 3 s soundtrack looping between frames 24000 and 120000, three
0.12 s footsteps in the `fixture-footstep` variant set and a 0.3 s eat sound. Their integrated
loudness is the ebur128 measurement, which reads −70 LUFS for clips shorter than its 400 ms gate.
