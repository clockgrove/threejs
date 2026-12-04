# @clockgrove/asset-formats

The file formats a world's art is described in, and their strict decoders: asset manifests for
sprite strips, 3D models and audio, the world asset style profile, lit material declarations, the
model and audio target profiles, and pack presentation. The asset pipeline
([`@clockgrove/assets`](../assets/README.md)) reads them to validate and build a world's assets;
the web client reads pack presentation and the reviewed delivery records when it loads a world.

Every decoder is in `src/` and exported from `src/index.ts`. The package is browser-safe: it
imports only the engine's published client SDK, `@clockgrove/client` (its decoding helpers,
`ContractDecodeError`, `SceneCompatibilityError` and opaque ids) and has no filesystem, network or
renderer dependency. Decoders refuse unknown fields, missing fields, unsupported versions and
invalid values with a `ContractDecodeError` carrying the exact field path, and freeze what they
return. The engine never reads these files: a scene refers to assets only by opaque id.

```sh
pnpm --filter @clockgrove/asset-formats run test
```

## Asset manifests and pack presentation

`src/asset-manifest.ts` defines asset-manifest version 3, the version a scene snapshot's
`compatibility.assetManifestVersion` names. One `AssetManifest` describes one sprite strip,
identified by `assetId` and `animationFamily` (`idle`, `walk`, `sniff`, `eat`, `play`, `shelter`,
`static`, `loop`). It records `source` (kind, path
`assets/source/<assetId>/<animationFamily>.png`, creator, tool), the SPDX `license`, `provenance`
(described below), `review`
(status `pending`, `approved` or `rejected`, the human reviewer's login and time, both null exactly
when pending), `semantic` (role, entity, archetype), `frames` (width and height up to 2048 px, count up to
32, and a duration exactly when animated), `anchor`, `footprint` in millimetres, opaque `bounds`, an
optional `palette`, the source `contentHash` and an `accessibilityLabel`. The `palette` lists the
unique lowercase `#rrggbb` colours the source uses in the order the manifest's writer gives them
(Assetgrove's `manifest` hand-off preset writes it from the world's template); it is absent when the
world's style profile does not constrain colour. A manifest describes the asset, not where a build
put it: it carries no atlas position. Atlas positions live only in the atlas index the asset build
writes, so a manifest that carries `atlas` is refused as `manifest.atlas: unknown field`.
`decodeAssetManifest` refuses unknown fields, missing structural fields and non-kebab-case ids.
Only version 3 is accepted. Simulation-pack versions and hashes are independent of these formats.
The 2048 px frame envelope is WebGL's guaranteed minimum texture size; each world's style profile
and the atlas strip budget impose tighter limits.

### Generated provenance

Every provenance record keeps `prompt` (generation prompt or serialized generator parameters,
or null) and `references`. A generated asset also records non-empty `model`, `provider`, `route`
and `providerTermsVersion`, plus `outputGrant`. Reference entries are lowercase SHA-256 hashes
of the input references. An empty references array records that no references were used; it does
not replace the prompt or parameters. Authored and imported assets keep the prompt/references
shape without generated fields.

`outputGrant` uses [Assetgrove issue 47](https://github.com/clockgrove/assetgrove/issues/47)'s field
names directly:

| Field | Meaning |
| --- | --- |
| `license` | SPDX identifier granted by the provider, or `LicenseRef-<provider>-<plan>` for other terms |
| `plan` | Provider plan or route used for this output |
| `commercial` | Boolean: whether the grant permits commercial use |
| `relabel` | Boolean: whether ownership permits declaring the target's own licence |
| `attribution` | Required credit line when the grant requires one; optional otherwise |

The manifest's top-level `license` remains the licence the asset declares. Complete generated
provenance permits MIT only when the commercial provider grant permits relicensing, including
provider ownership terms recorded as a `LicenseRef-<provider>-<plan>`. A
`CC-BY-4.0` grant keeps `CC-BY-4.0` and requires a non-empty attribution; it cannot be declared MIT.
Provider grants may use `AND` expressions: every conjunct applies. A grant that disallows
relabelling permits a declared licence equal to one of its conjuncts when every conjunct is a
permitted licence and every other conjunct is obligation-free (`CC0-1.0`), so the declared licence
never drops another conjunct's terms: `CC-BY-4.0 AND CC0-1.0` may be declared `CC-BY-4.0`, but
`CC0-1.0 AND MIT` cannot be declared `CC0-1.0`. A CC-BY conjunct requires licence retention and credit even when the grant
claims `relabel: true`.
Non-commercial and provider-retained grants are refused. The pipeline never silently relabels an
asset. Missing or partial generated provenance is refused by the deploy gate with a stable reason;
malformed field types remain decoder errors. Human review remains a separate requirement.

Generated deploy refusals are:

| Code | Reason |
| --- | --- |
| `GENERATED_PROVENANCE_INCOMPLETE` | Missing prompt, model, provider, route, terms version, grant or required grant fields |
| `OUTPUT_GRANT_NOT_PERMITTED` | Commercial use is false, or the grant permits neither relicensing nor a permitted licence |
| `OUTPUT_GRANT_LICENSE_MISMATCH` | Declared licence is not a conjunct of a grant that disallows relabelling, drops another conjunct's obligations, or a CC-BY grant claims MIT |
| `OUTPUT_GRANT_ATTRIBUTION_REQUIRED` | A CC-BY-4.0 grant has no required credit line |

`assetDeployRefusals` is the deploy gate. It returns `REVIEW_NOT_APPROVED` unless the review is approved,
`REVIEWER_NOT_HUMAN` for a `[bot]` reviewer, and `LICENSE_NOT_PERMITTED` unless the license is `MIT`,
`CC0-1.0` or `CC-BY-4.0` (issue 813 decision: the repository license for original work, and the two
redistributable Creative Commons licenses). The committed negative fixtures
`test/fixtures/asset-manifest/unreviewed.json` and `unlicensed.json` each fail it.

`PackPresentation` (`presentationVersion: 1`) is a world pack's presentation metadata, stored as
`worlds/<dir>/reference/presentation.json` beside, not inside, the pack source. Its reader
(`decodePackPresentation`, the surface and audio decoders and `surfaceDecalRefusal`) is
`src/presentation.ts`. It declares `assetManifestVersion: 3` and names the pack's id and
version. Its `bindings` have the `PackPresentationBinding` shape (the scene feed carries no bindings) and bind each stable object ID
at most once. A binding with `sway: true` declares that its object sways in the wind; without it the
object stands still, whatever its asset is named (the renderer reads nothing else). Its `effects` bind the scene roles `path`, `rain`, `puddle`, `lantern`, `window` and
`selection` to manifests, optionally at an object. Its optional `audio` (issue 474) binds the pack's
sounds: an optional `soundtrack` `{assetId}` and `events`, each a pack-declared actor event
`{event, on, actions?, everyMs?, assetId | variantSet, priority}` with a unique kebab-case `event` name,
exactly one of a sound's `assetId` and a variant set's `subject`, the trigger `on` read from the
actor's committed state and never from its art (`move` while its movement is active; `arrive` once as
it comes to stand at its selected action's target), an optional non-empty `actions` list of
selected-action kinds (`stay`, `seek-food`, `seek-shelter`, `seek-water`) the event is limited to, for
`move` only an optional repeat interval of at least 50 simulated milliseconds from the movement's
start, and a drop `priority` from 0 to 100 (higher
survives; the soundtrack ranks above every event). Sounds are presentation only: never simulation
state, never journaled. The web client derives the cues from the feed's movement and activity facts
and plays them ([world audio](../../docs/protocols/world-presentation.md#world-audio-474)). The web client validates the
presentation when it loads a world and refuses a malformed one naming the field
([presentation records](../../docs/protocols/world-presentation.md#presentation-records)); the asset pipeline
([pipeline](../assets/docs/pipeline.md)) builds through it. Pack
conformance does not read it.

`src/presentation.ts` also decodes the material delivery records (`decodeSceneMaterialDelivery`,
`SCENE_MATERIAL_VERSION`) the asset build writes and the web client selects from.

## 3D model assets

`ModelAssetManifest` (`src/model-asset.ts`) adds `kind: "model"` at
asset-manifest version 3. `decodeAnyAssetManifest` dispatches this kind and `kind: "audio"`, and
otherwise uses the strip decoder; `AssetManifest` and `decodeAssetManifest` remain the strip APIs.
Models share `assetId`, `source`, `license`, `provenance`, `review`, `semantic` and
`accessibilityLabel` with strips, and use the same `assetDeployRefusals` licence and human-review
gate. They have no frame grid, atlas, pixel bounds or palette. The gate identifies them as
`<assetId>/model`.

Their `output` uses the Assetgrove hand-off field names: `path`, `mediaType`
(`model/gltf-binary`), `extension` (`glb`), `sha256`, `triangles`, `textureMaxPx`, `materials`,
`bones`, `lods`, `clips`, `bounds` and optional `rig`. `output.path` equals `source.path`: a safe
world-relative `.glb` path without empty, `.` or `..` segments. Each clip has a unique `name`,
a finite non-negative `durationMs`, a boolean `loop`, and optional boolean `generated`.
`bounds` contains three-coordinate finite `min` and `max` vectors in metres, glTF's native
length unit; each minimum must be at most its maximum. A rig, when present, has `template`
and lowercase `sha256`. Props need not declare a rig. All hashes are lowercase SHA-256.
Loop and generation flags are application metadata, since glTF has no intrinsic loop flag.
Any clip with `generated: true` requires `source.kind: "generated"` and the same generated-asset
provenance and output-grant checks as a generated model.

`ModelTargetProfile`, decoded by `decodeModelTargetProfile`, is world-owned presentation data
in `reference/model-target.json`. Its shape is `{ version: 1, limits, tiers? }`. `limits`
contains non-negative integer upper bounds named `triangles`, `textureMaxPx`, `materials`,
`bones` and `lods`; `tiers`, if supplied, is a non-empty map from tier names to complete sets of
the same bounds. Validation applies the default limits to level zero and each supplied tier
independently to its selected levels (level zero when no rendition is declared), including
when a tier is named `default`. The chain length is checked against each `lods` budget.

`output.triangles` is the triangle count at level zero (full detail), never the sum of LODs.
Optional `output.levels` is an ordered array from full to lowest detail, with exactly `lods`
entries. Every entry declares `triangles`; embedded `MSFT_lod` entries have no other fields.
For separate files, every entry also has a safe world-relative `path` and lowercase `sha256`.
Paths are unique; level zero's path and hash equal `output.path` and `output.sha256`.
Each file is a single-level GLB and is inspected and hash-checked, including unselected levels.
A declared count differing from inspection is `MODEL_METRIC_MISMATCH`.

Optional `output.renditions` maps profile tier names to nonempty arrays of distinct zero-based
level indices, for example `{"phone": [1, 2]}`. Unknown tiers and missing indices are refused.
Each selected level must fit all of that tier's budgets. Separate files supply their own
texture, material and bone facts; embedded levels share the GLB's resource metrics.
A single-level manifest omits these fields.
There are no platform budget defaults, world-specific rig names or character rules. A world's
encode pipeline may supply PNG, JPEG or KTX2 textures and plain or meshopt-compressed geometry;
these encoding choices do not change the metric field names or impose a hand-off conversion.

Look-dev images may sit beside the `.glb` instead of inside it, with Assetgrove's hand-off
fields. Optional `output.sideImages` is `"beside"` or `"embedded"`; an embedded model declares no
side images. Optional `output.groom` (for example one map per season), `output.textures` (base
colour, tint) and `output.eyes` are each one image `{path, sha256}` or a non-empty map of plain
names to images, at most two levels deep (`groom.winter`, `groom.winter.density`). Optional
`output.tiers` maps profile tier names to `{groom?, textures?, eyes?}` of the same shapes: the
side images that tier draws. A tier without an entry draws the top-level images, so an entry that
omits `groom` keeps that tier from loading fur maps. Paths are safe world-relative paths; one
path has one `sha256` wherever it is declared, and no side image is the model itself.
`modelSideImages(output)` lists every declared image with its field path (`groom.winter`,
`tiers.low.textures.baseColor`) and tier. The `.glb` refers to each image by a `uri` relative to
its own directory; validation is described in the asset pipeline's
[glTF models](../assets/docs/pipeline.md#gltf-models) section.

## Audio assets

`AudioAssetManifest` (`src/audio-asset.ts`, issue 474) adds `kind: "audio"` at
asset-manifest version 3; `decodeAnyAssetManifest` dispatches it. Audio shares `assetId`, `source`,
`license`, `provenance`, `review`, `semantic` and `accessibilityLabel` with strips and models, and the
same `assetDeployRefusals` gate, which names it `<assetId>/audio`. Its `output` carries the field
names of Assetgrove's audio hand-off ([assetgrove#553](https://github.com/clockgrove/assetgrove/issues/553)):

| Field | Contract |
| --- | --- |
| `path`, `mediaType`, `sha256` | The master: a safe world-relative `.wav` (`audio/wav`) or `.flac` (`audio/flac`), equal to `source.path`. Validated, never shipped |
| `sampleRate`, `channels`, `durationS` | The master's rate and channel count (positive integers) and its length in seconds |
| `loudness` | `integratedLufs` and `truePeakDbtp`, finite numbers as Assetgrove measured them |
| `loop` | Optional `startFrame` and `endFrame` in master sample frames (`startFrame < endFrame`), with optional `bpm`, `bars` and `beatsPerBar` |
| `variantSet` | Optional `subject` (kebab-case) and `members`: every member's master path, distinct, this clip's own included |
| `renditions` | One or more, at most one per media type: `audio/ogg; codecs=opus` (`.ogg`) or `audio/mp4; codecs=mp4a.40.2` (AAC-LC, `.m4a`), each with `path`, `sha256`, `sampleRate`, `channels` and `paddingStartFrames`, the frames its decoded output carries before the master's frame 0 |

`decodeAudioTargetProfile` reads a world's `reference/audio-target.json` (`version: 1`): the loudness
`ceilings` (`integratedLufs`, `truePeakDbtp`) and, for each quality tier `low`, `medium` and `high`,
the playback budget `{voices, decodedBytes}`: the most sounds playing at once, the soundtrack
included, and the most decoded PCM bytes held (float32, frames × channels × 4).

`audioAssetRefusals(manifest, files, target)` compares a decoded manifest with what was read from its
files and with the ceilings; `audioVariantSetRefusals` checks the sets across a world. Each refusal
names its code, `<assetId>/audio` and the manifest field:

| Code | Reason |
| --- | --- |
| `AUDIO_SOURCE_REQUIRED` | A declared master or rendition file is missing |
| `AUDIO_DECODE_FAILED` | A file is not readable audio, its container gives no frame count, or inspection did not finish |
| `AUDIO_HASH_MISMATCH` | A file's bytes do not match its `sha256` |
| `AUDIO_FORMAT_MISMATCH` | Its codec, sample rate or channel count differs from the declaration; an `.m4a` reports `mp4a.40.2` only when its AudioSpecificConfig's object type is 2 (AAC-LC); an Ogg Opus file's rate is 48000 whatever its `OpusHead` input rate |
| `AUDIO_DURATION_MISMATCH` | The master's frames over its rate differ from `durationS` by more than 1 ms (`AUDIO_DURATION_TOLERANCE_S`); or a rendition, after its `paddingStartFrames`, holds fewer frames than `durationS` at its rate less 1 ms, or more than that plus 1 ms and 2048 frames (`AUDIO_RENDITION_TAIL_FRAMES`: AAC priming and final-packet padding) |
| `AUDIO_LOOP_OUT_OF_RANGE` | `loop.endFrame` lies past the master's last frame, or, rescaled to a rendition's rate and offset by its `paddingStartFrames`, past that rendition's last frame |
| `AUDIO_LOUDNESS_EXCEEDED` | `integratedLufs` is above the world's ceiling |
| `AUDIO_TRUE_PEAK_EXCEEDED` | `truePeakDbtp` is above the world's ceiling |
| `AUDIO_VARIANT_SET_MISMATCH` | A listed member is not a manifest declaring the same set and members |
| `AUDIO_PROFILE_REQUIRED`, `AUDIO_PROFILE_INVALID` | The world's audio target profile is missing or malformed |
| `AUDIO_MANIFEST_PATH` | The manifest is not `assets/manifests/<assetId>/audio.json` |
| `AUDIO_BINDING_UNKNOWN` | A presentation's audio binding names no deployable sound or variant set |

Loudness is checked as declared; the pipeline does not re-measure it. The pipeline's use of these is
described in its [audio](../assets/docs/pipeline.md#audio) section.

## World asset style profile

`AssetStyleProfile` (`src/asset-style-profile.ts`) is standalone presentation data, decoded by
`decodeAssetStyleProfile`. A world stores `reference/asset-style.json` beside
`reference/presentation.json`; it is not a simulation-pack resource and does not participate in
the pack content hash. `styleProfileVersion` is `1`.

| Field | Values |
| --- | --- |
| `alpha` | `{ "mode": "binary" }` or `{ "mode": "soft", "boundsThreshold": 16 }`; soft threshold is an integer from 1 through 255 |
| `colour` | `{ "mode": "unrestricted" }` or `{ "mode": "palette", "colours": ["#202020", "#808080"], "strictness": "exact" }` |
| `edge` | `unrestricted`, `transparent-pixel` or `transparent-border` |
| `sizes` | All four keys `actor`, `object`, `terrain`, `effect`, each with integer `maxWidth` and `maxHeight` |

Binary alpha means 0 or 255 and uses 255 for bounds. Soft alpha allows every byte value;
bounds include pixels whose alpha is at least `boundsThreshold`. Palette colours are
non-empty, sorted, unique lowercase `#rrggbb` values. Strictness applies to the whole world,
not to each asset: `subset` allows the world's assets to use any subset of the declared colours;
`exact` also requires every declared colour to appear in at least one of the world's assets.
Each asset may use any subset of the palette under either strictness. Colour membership
concerns every pixel with nonzero alpha, including antialiased pixels below the bounds threshold.
`transparent-pixel` requires at least one fully transparent pixel in each non-terrain strip;
`transparent-border` requires all border pixels of
each frame to be fully transparent, including terrain. `unrestricted` adds no edge constraint.

Role limits apply to frame dimensions. `object` covers props and `terrain` covers environment
art. Widths are in 1..1024 (the issue-813 atlas shelf budget); heights are in
1..2048 (WebGL's guaranteed minimum texture size). These are the platform envelope, not a
world's mandatory values. These are per-frame limits; a source strip is
`frames.width * frames.count` wide. The packer wraps a strip wider than 2048 px onto further rows,
and continues one whose rows pass 2048 px onto further pages, each frame keeping its own rectangle
and page, so every strip within these limits and the 32-frame manifest limit builds. It uses a 1024 px baseline shelf width, widening a logical group for larger
strips and splitting it into pages no taller than 2048 px; see the
[packing contract](../assets/docs/pipeline.md#packing). The fixture profile declares
256 by 256 for every role (the issue 813 pixel-art decision), binary
alpha, transparent-pixel edges and an exact two-colour palette. All 36 fixture strip
manifests declare that same palette.

The asset source validator and the `clockgrove-assets` CLI enforce this profile. Palette profiles keep
manifest palette inventory checks, in any order, and a manifest without a palette lists none of
its colours; unrestricted colour profiles do not require a palette in the manifest. Missing world profiles are refused with `STYLE_PROFILE_REQUIRED`,
malformed ones with `STYLE_PROFILE_INVALID`; rule failures use `STYLE_ALPHA`, `STYLE_PALETTE`,
`STYLE_EDGE` and `STYLE_SIZE`. Manifest version 3 admits frames up to the 2048 px platform
envelope; the fixture's pixel-art profile supplies its 256 px limits. Worlds outside this
repository run the same checks through the
[external-world commands](../assets/docs/pipeline.md#external-world-commands).

## Lit material source declarations

`AssetMaterial` (`src/material.ts`), decoded by `decodeAssetMaterial`, is a renderer-neutral source
contract with `materialVersion: 1`. It describes lossless maps supplied by a world; neither the
pipeline nor the client derives maps or generates higher-resolution renditions. An optional
`AssetManifest.material` binds it to the owning semantic role and frame metadata.
Presentation bindings carry delivery references through `PackPresentation` and the scene wire
protocol. A flat sprite manifest and profile declare no material.

A material has a `renditions` array, ordered by increasing `density`: `1` and `2` are required, and `4` is optional (issue 66's pixel-density choices). Each rendition has `channels`, with
required `albedo` and optional `normal`, `height`, `emissive`, `roughness`, `wetness`, `wind`,
`flow`, `ao` and `translucency`. Every rendition declares the same channel set. Each channel
source is `{ "path": "assets/source/example/idle-normal.png", "sha256": "<64 lowercase hex digits>" }`.
Paths are world-relative PNG paths under `assets/source/`, without absolute paths, backslashes,
traversal or empty segments. The hash identifies the exact source bytes. Compressed source files
are not part of this contract: compressed delivery belongs to the atlas build.

Channels share the owning asset's frame grid and bounds, scaled by density. Source media are
lossless RGBA8 PNGs. Image acceptance checks the declared hashes, dimensions, coverage, value
ranges and adjacent-frame stability, including the last-to-first loop seam. Contract decoding
checks declarations; the asset pipeline inspects the actual images before building delivery.

An optional `AssetStyleProfile.material` declares the world's policies:

```json
{
  "materialVersion": 1,
  "roles": {
    "actor": { "albedo": { "encoding": "srgb", "min": 0, "max": 255, "maxFrameChange": 32 } },
    "object": { "albedo": { "encoding": "srgb", "min": 0, "max": 255, "maxFrameChange": 0 } },
    "terrain": { "albedo": { "encoding": "srgb", "min": 0, "max": 255, "maxFrameChange": 0 } },
    "effect": { "albedo": { "encoding": "srgb", "min": 0, "max": 255, "maxFrameChange": 64 } }
  }
}
```

All four roles are required. Each role requires `albedo` and may declare the other named channels.
Every policy declares `encoding` (`srgb` or `linear`), inclusive RGB byte bounds `min` and `max`,
and `maxFrameChange`, all integers in `0..255`, with `min <= max`. The byte envelope comes from
RGBA8; the illustrated bounds and change limits are example world choices, not platform defaults.
RGB ranges apply where alpha is nonzero. The temporal policy compares pixels where either
adjacent frame has nonzero coverage and means the maximum absolute RGB byte change at corresponding pixels between
adjacent frames, including the last-to-first loop seam. Alpha represents coverage and is checked separately against albedo. The profile supplies the same explicit limit to producers
and consumers; the pipeline refuses an over-limit source rather than repair it.

The material and policy decoders reject unknown fields and malformed declarations and freeze
their results. A style profile without `material` declares no material policies.
The atlas build packs supplied channel images at each density, emitting deterministic KTX2
textures (Basis Universal UASTC, format `ktx2-uastc`) that clients transcode to the compressed
format their GPU samples, and lossless PNG fallbacks. Delivery metadata identifies content hashes
and frame rectangles. Clients select renditions by device pixel ratio and the bytes they fetch and
upload for the format they load, and
renderers may consume only albedo while keeping the other channel references for capable
adapters. No per-asset compressed inputs are accepted.
