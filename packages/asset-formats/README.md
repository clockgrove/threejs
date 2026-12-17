# @clockgrove/asset-formats

The file formats the client reads a world's art and presentation from, and their strict decoders:
the manifests and atlas index of a world's Assetgrove hand-off, and pack presentation. Assetgrove
(`assetgrove`) writes the hand-off (`worlds/<dir>/handoff`) from the world's target profile,
`.assetgrove/profile.json`; this package decodes the files exactly as it writes them. The fixture
world's presentation records are `worlds/fixture/reference/presentations.json`.

Every decoder is in `src/` and exported from `src/index.ts`. The package is browser-safe: it
imports only the engine's published client SDK, `@clockgrove/client` (its decoding helpers,
`ContractDecodeError` and opaque ids) and has no filesystem, network or renderer dependency.
Decoders refuse unknown fields, missing fields, unsupported versions and invalid values with a
`ContractDecodeError` carrying the exact field path, and freeze what they return. The engine never
reads these files: a scene refers to assets only by opaque id.

```sh
pnpm --filter @clockgrove/asset-formats run test
```

`test/handoff-manifests.contract.test.ts` decodes every committed manifest of the fixture hand-off
and its atlas index. It reads only JSON: the hand-off's PNG, KTX2 and audio media are Git LFS objects.

## Asset manifests and pack presentation

Both manifest kinds follow the profile's `manifest` template at asset-manifest version 3
(`ASSET_MANIFEST_VERSION`, the version a scene snapshot's `compatibility.assetManifestVersion`
names). A template key whose value is absent is omitted, never written as null. Every manifest
carries `assetManifestVersion`, a kebab-case `assetId`, `source` (`kind: "authored"`, the
repository-relative `path` of its source media, `creator`, optional `tool`), the SPDX `license`,
`provenance` (optional `prompt`, `references`), `review` (`status` `pending`, `approved` or
`rejected`; `reviewer` and `reviewedAt` both null exactly when pending; `notes`), an optional
`semantic` (`role` `actor`, `object`, `terrain` or `effect`; nullable `entity` and `archetype`),
the source's SHA-256 `contentHash` and an optional `accessibilityLabel` (the profile's template writes it only when the spec gives one).

`SpriteManifest` (`decodeSpriteManifest`, `src/asset-manifest.ts`) is
`manifests/<assetId>/<animationFamily>.json`, with no `kind`. Its `animationFamily` is one of
`idle`, `walk`, `sniff`, `eat`, `play`, `shelter`, `static` and `loop`. The client draws a sprite
from `frames` (`count`, `width`, `height`, `durationMs`), `anchor` (the frame pixel on the entity's
position), `footprint` (`width`, `depth` in millimetres) and opaque `bounds` within the frame, so a
sprite manifest requires them although the template may omit them. An optional `palette` lists
unique `#rrggbb` colours. A manifest carries no atlas position.

`AudioManifest` (`decodeAudioManifest`, `src/audio-asset.ts`) is `manifests/<assetId>/audio.json`,
with `kind: "audio"`. It records the master's sample `frames`, `sampleRate`, `channels` and
`durationS`; `loudness` (`measure`, `lufs` or null when too short to measure, `truePeak`); an
optional `loop` (`startFrame < endFrame <=` the master's frames, optional `bpm`, `bars`,
`beatsPerBar`); and its `renditions`, at most one per `format` (`opus`, `aac`): `mediaType`,
`codec`, `sampleRate`, `channels`, the encoder's `paddingStartFrames` and `paddingEndFrames`, the
`recipe` of steps (`op`, `params` of scalars), the `encoder` (name, version, vendor, licence,
optional `sha256`), an optional `tool` record, the rendition's `path` and `sha256`, the
`masterSha256` it was encoded from (the manifest's `contentHash`) and optional
`contentCredentials`, the path of its C2PA manifest.

`SpriteAtlas` (`decodeSpriteAtlas`, `src/sprite-atlas.ts`) is the hand-off's atlas index,
`atlas/sprites.json`, written by Assetgrove's `atlas-pack` preset in TexturePacker's multi-pack
layout. Each of its `textures` is a page: `image` (PNG) and optional `ktx2`, both relative to the
index, `format`, `size` `{w, h}`, `scale`, the page's `frames` (`filename`, `frame` `{x, y, w, h}`
within the page, `rotated`, `trimmed`, `spriteSourceSize`, `sourceSize`, an optional `duration` in
milliseconds, `sha256`) and `checksums`, one SHA-256 per page file. A sprite's key is
`<assetId>-<animationFamily>`: `animations` lists an animated sprite's frame filenames in play order,
and a single-frame sprite is the frame named by its key. `meta` names the writer (`app`, `version`),
its `maxSize` and `padding`, each sprite's content `sources` (`digitalSourceType`, `models`) and
`sprites`, each key's `assetId` and `animationFamily`. The decoder refuses a frame filename used
twice, an animation frame no page holds, and a key of `animations`, `meta.sprites` or
`meta.sources` that does not correspond.

`PackPresentation` (`presentationVersion: 1`) is a world pack's presentation metadata, kept
beside, not inside, the pack source. Its reader (`decodePackPresentation`, the surface and audio
decoders and `surfaceDecalRefusal`) is `src/presentation.ts`. It declares
`assetManifestVersion: 3` and names the pack's id and version. Its `bindings` have the
`PackPresentationBinding` shape (the scene feed carries no bindings) and bind each stable object ID
at most once to a hand-off asset and default family. A binding with `sway: true` declares that its
object sways in the wind; without it the object stands still, whatever its asset is named. Its
`effects` bind the scene roles `path`, `rain`, `puddle`, `lantern`, `window` and `selection` to
assets, optionally at an object. Its optional `surfaces` (issue 267) label graded zones and give
each channel band a tint, opacity and marks at the `low`, `medium` and `high` tiers, with a decal
budget per tier.

Its optional `audio` (issue 474) binds the pack's sounds: an optional `soundtrack` `{assetId}`,
optional `variantSets` (each a kebab-case set name mapped to a non-empty list of distinct audio
asset ids played interchangeably) and `events`, each a pack-declared actor event
`{event, on, actions?, everyMs?, assetId | variantSet, priority}` with a unique kebab-case `event`
name, exactly one of a sound's `assetId` and a declared `variantSet`'s name, the trigger `on` read
from the actor's committed state and never from its art (`move` while its movement is active;
`arrive` once as it comes to stand at its selected action's target), an optional non-empty
`actions` list of selected-action kinds (`stay`, `seek-food`, `seek-shelter`, `seek-water`) the
event is limited to, for `move` only an optional repeat interval of at least 50 simulated
milliseconds from the movement's start, and a drop `priority` from 0 to 100 (higher survives; the
soundtrack ranks above every event). Sounds are presentation only: never simulation state, never
journaled. The web client derives the cues from the feed's movement and activity facts and plays
them ([world audio](../../docs/protocols/world-presentation.md#world-audio-474)). The web client
validates the presentation when it loads a world and refuses a malformed one naming the field
([presentation records](../../docs/protocols/world-presentation.md#presentation-records)). Pack
conformance does not read it.

Its optional `cues` bind the engine's transient cue kinds (`PACK_CUE_KINDS`: `footstep`, `splash`,
`particle`, `sound`, `emote`, `hover_hint`, `animation_transition`), each at most once, as
`{cue, effect?, sound?}` with at least one of an `effect` `{assetId, animationFamily}` and a
`sound` `{assetId, priority}` (priority 0 to 100). The web client bursts the effect and plays the
sound at the cue's position; an unbound kind plays nothing
([presentation records](../../docs/protocols/world-presentation.md#presentation-records)).

Its optional `environment` (issue 97) gives the pack's environment bands their look: `lightBands`,
each `{band, daylight}` with a daylight from 0 (night) to 1 (full day), and `temperatureBands`,
each `{band, tint}` with an RGB hex grade tint; band names are unique per list
([environment bands](../../docs/protocols/world-presentation.md#environment-bands-97)).
