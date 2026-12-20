# World presentation inputs

This client owns the shell; the Clockgrove engine owns the renderer-neutral scene protocol. A world owns its name,
wordmark, design tokens, copy, atlas binding, scene presentation rules and model configuration.
These inputs do not grant authority or change canonical simulation state. Existing observation,
conversation and command grants still apply.

## Versioning and composition

The initial shell contract is version 1. A composition root supplies a world's JSON input;
client modules never import a world directory. Omitted shell input selects the neutral
platform theme. The fixture world demonstrates the same shell with its own name and copy.
A world's DESIGN.md is implemented as tokens in its shell input, not as a platform stylesheet.
Renderer material and presentation bindings remain independent of React and Three.js types. Optional
scene content uses a separate renderer contract, described below; it does not widen presentation v1.

Presentation records and runtime model inputs are supplied separately from browser branding. Credentials
are environment references resolved by provider adapters and never belong in world JSON or the
browser. World identifiers remain stable in durable history; changing visual branding does not
rename world objects.

## Dependency direction

Worlds may consume this client; application source never imports a world. A composition root
supplies a world's inputs through the environment variables below. The engine's fixture world is
the deliberate test-world exception: its art and presentation records are this repository's
`worlds/fixture` (the records in `worlds/fixture/reference/presentations.json`, since the engine's
feed names no assets), and its packs and `runtime.json` are read from the `clockgrove` package's bundled examples
(`node_modules/clockgrove/examples/reference` and `examples/fixture`). Its Assetgrove hand-off (`worlds/fixture/handoff`) and presentation records are the defaults when
no input names a world.

## Browser shell v1

Set `CLOCKGROVE_WORLD_SHELL` to the absolute path of a JSON document before starting Vite or
building the web app. The same input is compiled into the browser and used for the HTML title.
Without it the shell uses its neutral default, with no atlas. Set `CLOCKGROVE_WORLD_ASSETS`
to the root of the world's Assetgrove hand-off, which the `assetgrove` CLI writes. Vite serves it
as is, and every served URL is a path relative to that root: the atlas index `atlas/sprites.json`
and its page PNGs, each sprite's manifest `manifests/<assetId>/<animationFamily>.json`, each
sound's manifest `manifests/<assetId>/audio.json` and the audio renditions under
`source/<assetId>/`. Frame positions live only in the atlas index; a sprite's manifest describes
the asset (frames, anchor, bounds, footprint, semantic and accessibility label) and carries no atlas
position. An explicit path must name an existing directory; relative paths resolve from
Vite's working directory. Without this input the shell serves the fixture's hand-off,
`worlds/fixture/handoff`. Set `CLOCKGROVE_WORLD_PRESENTATION` to the world's
`runtime.json` (or any JSON document `{"presentationVersion": 1, "presentations": [...]}` of the
records described under [Presentation records](#presentation-records)); only `presentationVersion` and
`presentations` are compiled into the browser. Vite refuses a malformed record at startup, naming
the field (for example `presentations[0].activity.moving`). Without it the client uses the
fixture's records, `worlds/fixture/reference/presentations.json`. Use absolute paths when invoking pnpm from another repository.
For example, from an external world repository beside a checkout of this repository at an exact commit:

```sh
CLOCKGROVE_WORLD_SHELL="$PWD/worlds/sample/shell.json" \
CLOCKGROVE_WORLD_ASSETS="$PWD/worlds/sample/handoff" \
CLOCKGROVE_WORLD_PRESENTATION="$PWD/worlds/sample/runtime.json" \
  pnpm --dir ../threejs --filter @clockgrove/web dev
CLOCKGROVE_WORLD_SHELL="$PWD/worlds/sample/shell.json" \
CLOCKGROVE_WORLD_ASSETS="$PWD/worlds/sample/handoff" \
CLOCKGROVE_WORLD_PRESENTATION="$PWD/worlds/sample/runtime.json" \
  pnpm --dir ../threejs --filter @clockgrove/web build
```

The document has these required fields:

| Field | Meaning |
| --- | --- |
| `shellVersion` | Exactly `1`; unsupported versions fail composition. |
| `name`, `wordmark` | Plain text title and shell heading. |
| `copy.worldLabel`, `copy.chooseWorld`, `copy.stopped` | Plain text world selector and error labels. |
| `copy.provisioning`, `copy.ready` | Plain text readiness messages, preserving each world's place terminology. |
| `tokens` | CSS property/value map; only versioned `--cg-v1-*` token names are accepted. Missing properties inherit neutral defaults. The prefix is the initial token ABI, independent of the world's identity. |
| `scene.atlases` | `true` to load every atlas page the hand-off's `atlas/sprites.json` index lists, and each sprite's manifest; `false` for neutral geometry without an atlas. |
| `scene.accent`, `scene.panel` | Integer RGB colors used by renderer selection graphics. |
| `scene.text` | Renderer label color. |
| `scene.camera` | Optional renderer-neutral `{ minZoom, maxZoom }` for the fixed isometric camera. Both factors must be finite and positive (the 640-pixel logical width divided by `minZoom` must also stay finite), with `minZoom <= 1 <= maxZoom`. Omission preserves 0.75–2. Initial framing remains zoom 1; no rotation is exposed. |

A deep-zoom world may set `scene.camera` to `{ "minZoom": 0.1, "maxZoom": 24 }`.
At the current 12.5 logical pixels per metre and 400-pixel logical view height, a 0.5 m
vertical mesh then fills 150 pixels (37.5% of the height); these example limits are a
presentation choice for issue #184’s overview-to-close-up experience, not simulation data.
The same input applies to the local shell and explicitly composed renderer content.
Viewport raster density is renderer policy: the output requests host dimensions times DPR,
with bounded effective scale per quality tier. Camera limits remain logical zoom factors
independent of backing resolution; the logical camera contains its original 640×400 view while expanding width or height to match viewport aspect; see the [scene tier policy](../../apps/web/docs/scene.md).

The shell does not interpret HTML in names or copy. Presentation data is trusted deployment
configuration, rather than player-authored content. Static asset publication is the
composition root's responsibility. The renderer verifies each atlas page's image digest
before using it, as described in the [scene contract](../../apps/web/docs/scene.md).

## External local session

Install a checkout of this repository at an exact commit beside the world, as its
[README](../../README.md#try-it) describes. The local runtime also needs
PostgreSQL 18 with pgvector on `PATH`, as the `clockgrove` package's README asks. From the world repository:

```sh
node ../threejs/scripts/dev-world.mjs \
  --pack worlds/sample --shell worlds/sample/shell.json --assets worlds/sample/handoff
```

Supply all three options together. Paths resolve from the caller's working directory, so the
world remains outside the checkout. The command runs the `clockgrove` package's local world command
(`clockgrove world dev`), which provisions the selected pack in disposable
PostgreSQL and starts the runtime, then serves the web shell against it with the selected theme
and static assets. It reads optional `runtime.json` beside the pack's manifest,
serializing `model` into the runtime binding described below. With `--pack` it sets
`CLOCKGROVE_WORLD_PRESENTATION` to that file, replacing any value already set, so the web client
derives the world's look from its `presentations`; without `--pack` the web client uses this
repository's records for the reference fixture. An omitted runtime file uses neutral presentation and the
generic model defaults.

The shell is served from its own origin, which the world names (`--client-origin`); nothing is
proxied. Open the printed URL and paste one of the two printed tokens into the sign-in field, both
taken from the engine's local world ready line (`owner.credential`, `player.credential`); the shell
keeps it in memory only: `owner` grants observe, inspect, command, clock, operate,
repair and purchase; `player` grants observe and command. The world is disposable and its runtime
listens on loopback only. Ctrl-C stops the session and removes its database and runtime storage;
the existing four-hour session bound also stops it. This local composition is a development
session, not a production deployment. A direct Vite invocation above serves/builds only the
browser shell; it does not provision a runtime or configure authentication.

For Raccoon World's repository layout, run the complete session from its checkout:

```sh
node ../threejs/scripts/dev-world.mjs \
  --pack worlds/raccoons --shell worlds/raccoons/shell.json --assets worlds/raccoons/handoff
```

The selected pack's adjacent `runtime.json` supplies its presentation records. `--assets` names
that repository's Assetgrove hand-off root; pull its Git LFS objects before starting the session. To check the themed shell build in its
CI job after the engine's [pinned conformance recipe](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/packages/simulator/docs/conformance.md#world-repository-ci-recipe):

```sh
CLOCKGROVE_WORLD_SHELL="$PWD/worlds/raccoons/shell.json" \
CLOCKGROVE_WORLD_ASSETS="$PWD/worlds/raccoons/handoff" \
CLOCKGROVE_WORLD_PRESENTATION="$PWD/worlds/raccoons/runtime.json" \
  pnpm --dir ../threejs --filter @clockgrove/web build
```

This build checks browser composition; use the local session to observe the authenticated
runtime, theme and presentation together. Inside this repository the fixture development
command is `pnpm dev:world`; `--hours` or `CLOCKGROVE_DEV_WORLD_HOURS` bounds its session.
The world maintainer owns adding these commands to the external repository's workflow.

## External visual captures

Use this repository's capture suite, from a checkout at an exact commit, to render the selected
world's runtime, shell and assets together:

```sh
node ../threejs/scripts/capture-world.mjs \
  --pack worlds/sample --shell worlds/sample/shell.json \
  --assets worlds/sample/handoff --out tests/visual
```

This needs the same pinned native-runtime and browser toolchain as the visual suite, in addition
to the checkout's frozen dependencies. The world repository needs no npm installation. All paths
resolve from the caller's working directory; the explicit world inputs remain outside the checkout.
The command reads optional adjacent `runtime.json` for the selected pack. Use `--actor <id>` and
`--object <id>` when the world requires particular rail subjects; the selected actor needs recorded
Why evidence. Otherwise suitable projected entities are selected from the world.

Both WebGPU and forced WebGL2 run the same states and three viewports as the fixture caller,
including each dusk/rain quality tier, entity rails, recorded Why, recovery and text access.
The world's output directory holds the PNGs, digest reports and `approved-captures.json`.
Approval requires a person or an agent acting on the owner's explicit delegation; capture runs
and CI never approve. Changing an image invalidates its prior digest approval. See the
[visual review workflow](../../tests/visual/README.md) for command results and review details.

## External renderer composition

A world can compose the product renderer directly in its own page, without a running world session,
database or sign-in. This is renderer content **version 1**, separate from shell/presentation v1:
worlds accept coupling to the Three.js version (currently **0.187.0**) of the exact commit of this
repository they pin. Packs declare no models and the client does not load model URLs from pack data. See the
[scene contract](../../apps/web/docs/scene.md#world-scene-content-v1) for supported materials,
coordinates, adaptation inputs, failure categories and resource ownership.

Install the pinned checkout's frozen dependencies first. Use its rendering library through
[`renderer-content.ts`](../../apps/web/src/renderer-content.ts), including its curated context or
static `THREE`/`TSL` exports; do not install another Three copy in the world. A composition root can
also pass `content` to the live `WorldApp` as an optional prop alongside its `signIn`, the game's credential provider.
The shell JSON, grants and renderer-neutral presentation records remain unchanged. Omitted content
preserves the existing rendering path. Optional content-light descriptors and shadow participation
are visual composition data owned by that separate content seam; they grant no world authority.
The renderer validates and bounds them by quality tier, shares their illumination with content
and ground, and owns GPU lights and shadow resources. See the
[content lighting policy](../../apps/web/docs/scene.md#content-lights-and-shadows) for units,
limits, retirement and phone-tier behavior.

The in-repository offline example runs from this repository:

```sh
CLOCKGROVE_WORLD_SHELL="$PWD/worlds/fixture/renderer/shell.json" \
  pnpm --filter @clockgrove/web exec vite ../../worlds/fixture/renderer \
  --config vite.config.ts
```

Open the printed URL. The [fixture page](../../worlds/fixture/renderer/index.html) reads its committed
[snapshot](../../worlds/fixture/renderer/snapshot.json), generates a looping skinned mesh and normal/depth
mapped sprite in code, and offers time, weather, reduced-motion, quality and zoom controls. Its explicit shell
input sets a 0.1–96 zoom range (portrait close-ups need about 74× for a 0.5 m subject) without changing the platform default. No binaries,
credentials or canonical commands are involved. Its diagnostic capture helpers are fixture code,
not additional product renderer API.

For a separate world repository beside `../threejs`, add a `vite.config.ts` that reuses the pinned
web configuration. This retains its backend-compatible loader handling and resolves imported source
against that checkout's own dependency installation:

```ts
import { fileURLToPath } from "node:url";
import { mergeConfig } from "../threejs/apps/web/node_modules/vite/dist/node/index.js";
import platform from "../threejs/apps/web/vite.config.ts";

const world = fileURLToPath(new URL(".", import.meta.url));
const pinned = fileURLToPath(new URL("../threejs", import.meta.url));
export default mergeConfig(platform, {
  root: world,
  publicDir: `${world}/public`,
  server: { fs: { allow: [world, pinned] } },
});
```

Its HTML imports its own `main.ts` and contains a `#scene` element. A minimal content module can use
only the library supplied at composition:

```ts
import type { RendererContent } from "../threejs/apps/web/src/renderer-content.ts";

export const content: RendererContent = {
  version: 1,
  create({ THREE, place }) {
    const root = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1, 2, 1).translate(0, 1, 0),
      new THREE.MeshStandardNodeMaterial({ color: 0x889955 }),
    );
    const anchor = new THREE.Group();
    anchor.add(body);
    place(anchor, { x: 0, y: 0 });
    root.add(anchor);
    return { root, update(frame) { body.rotation.y = frame.timeMs / 1000; } };
  },
};
```

`main.ts` decodes an actual committed `SceneProjection` JSON snapshot, including its compatibility
and scope fields, with the decoder of the engine's client SDK (`@clockgrove/client` from npm, which the world installs). It supplies that read-only snapshot and its content
to the adapter:

```ts
import { decodeSceneProjection } from "@clockgrove/client";
import { ThreeWorldSceneAdapter } from "../threejs/apps/web/src/renderer.ts";
import committed from "./snapshot.json";
import { content } from "./content.ts";

let snapshot = decodeSceneProjection(committed);
const adapter = new ThreeWorldSceneAdapter(
  document.querySelector<HTMLElement>("#scene")!,
  () => {
    adapter.loadSnapshot(snapshot);
    document.body.dataset.ready = "true";
  },
  () => { document.body.dataset.ready = "unavailable"; },
  point => {
    console.info(point);
    if (point.name === "renderer_content" && point.category === "ready")
      document.body.dataset.content = "ready";
  },
  content,
);
// Local capture controls change a copy of visual inputs; they issue no simulation command.
export function chooseEnvironment(simulationTime: bigint, rainIntensity: number) {
  snapshot = { ...snapshot, simulationTime, weather: { rainIntensity } };
  adapter.loadSnapshot(snapshot);
}
adapter.setReducedMotion(true);
window.addEventListener("pagehide", () => adapter.destroy(), { once: true });
```

Run the pinned Vite CLI from the world repository:

```sh
node ../threejs/apps/web/node_modules/vite/bin/vite.js --config vite.config.ts
```

For compressed assets, call `await context.loaders({ basis: "/decoders/basis/", draco:
"/decoders/draco/" })` inside `create`. Serve the Draco WASM wrapper/decoder files from the pinned
installation's `apps/web/node_modules/three/examples/jsm/libs/draco/gltf/` at the world-owned
`draco` URL. KTX2 uses the renderer's shared loader, whose Basis transcoder is built into the app
from the same pinned `three`, so the `basis` URL is not read and needs no files. KTX2 support is
detected against whichever backend the renderer selected; the GLTF loader is wired to KTX2, Draco and
the same pinned Meshopt decoder. No external decoder CDN or second rendering library is needed. The composition root owns
publication and access to these static assets.

A browser automation tool can wait for both the page's ready marker and `data-content="ready"`,
wait for a rendered canvas, and
capture `page.locator("canvas").screenshot({ path: "frame.png" })`. Choose environment before
capture and enable reduced motion for repeatable stills. Use ordinary animation frames when
capturing motion. A canvas screenshot captures the product camera, lights, grade, bloom and tier;
it does not need the authenticated local-session command above.

### One picture

A scene is one picture. The cast and the set share lights, shadows, indirect light, fog and the grade
on every quality tier. Rim light is presentation data with a per-tier budget, which is none on every
tier today. No screen-space filter applies to the set and not the cast: painterly worlds carry
painterliness in their textures. The rule is world-agnostic and names no cast or species. The
renderer's grounding, shadow and budget rules are in
[Grounding and one picture](../../apps/web/docs/scene.md#grounding-and-one-picture-266).

Lamps belong to the same picture. The brightest of a world's content lamps (its content `lights`) is
the key lamp, the key at dusk. At the tiers whose lamp budget holds a map, it casts shadows for cast
and set alike; below, every contact shape, the cast's and the set's, takes the same cheap stand-in,
a soft shadow on the floor pointing away from the lamp. No tier's budget holds the map until the
owner's quality lab measures its frame cost at the top tier, so today every tier draws the stand-in. The rules are in
[Lamp shadows](../../apps/web/docs/scene.md#lamp-shadows-266).

Occlusion is part of the same picture: it is depth-true by default, so a character behind a trunk
is hidden like anything else behind it. Only the selected (or followed) character is revealed, after
a short dwell. World content says what may fade (canopies, roofs: `kind: "fade"`) and what never
does (trunks, posts, walls: `kind: "solid"`) through its `occluders`, each with the plain-text label
the text path uses ("Ada is behind the cedar."). The rules are in
[Occlusion and reveal](../../apps/web/docs/scene.md#occlusion-and-reveal-266).

## Surface treatments (#267)

A world remembers what its actors do to it as graded surface state: pack-declared zones whose
channels (wear, mud, depth…) sit in named, overlapping bands and keep a short ring of recent marks
([surfaces](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/packages/domain/docs/surfaces.md)). That state is canonical; its look is a *derived
look*, computed from state and presentation data, never stored; an *ephemeral reaction* (a branch
swaying as an actor brushes past) is the renderer's alone and never state. The test for canonical
state: an actor could notice it later, or the human could ask why it is there. A presentation binds
it through its optional `surfaces` field:

| Field | Contract |
| --- | --- |
| `decals` | `{low, medium, high}`: the most close-range mark decals the world draws at each quality tier, integers 0–256 |
| `zones` | `[{zoneId, label}]`: the zones the world shows, each with the plain-text label the text path names it by ("The cedar's bark"); unique ids |
| `treatments` | `[{channel, band, phrase, tiers}]`: one per channel band the world draws, unique per pair. `phrase` completes a zone's label into a sentence ("is scratched"); `tiers` holds `low`, `medium` and `high`, each `{tint, opacity, marks}`: an RGB hex tint, its opacity from 0 to 1, and whether the zone's recent marks show as decals at close range on that tier |

Omitting the field keeps the presentation's encoding and draws no surface. The engine never reads
these records, and pack conformance does not check them. The decals must hold every mark: at each
tier, the summed `markCapacity` of the labelled zones having a channel with a treatment that draws
marks on that tier must fit that tier's `decals` (`surfaceDecalRefusal` in
`@clockgrove/asset-formats`). The web client, which loads the records itself, applies that
check to the scene it draws, summing the `markCapacity` the feed gives for each projected labelled zone, and refuses a
presentation that cannot hold them with a `ContractDecodeError` naming `surfaces.decals.<tier>`
(`SURFACE_DECAL_BUDGET_EXCEEDED`): it draws no look, and its 3D view reports its assets unavailable. The zone and mark
budgets are the pack's own (`SURFACE_BUDGET_EXCEEDED`, [SDK refusal codes](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/packages/world-pack-sdk/docs/refusal-codes.md)).
No budget is met by dropping a mark.

The web client draws the derived look as floor-lying tint layers and, at close camera zoom, mark
decals within the tier's budget, and lists each zone's sentence in the text path
([web scene, surfaces](../../apps/web/docs/scene.md#surfaces-267)).

The runtime projects the facts into the scene's optional `surfaces` field
([realtime projection](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/docs/protocols/realtime-projection.md)), the same way for the live scene and a flashback
frame: the rain the world holds against its schedule, if any (a simulated value), and for each
declared zone in the policy's order whose host is in the scene (a projected object, or a region in a
projected frame, given by its frame and two-axis bounds), each channel settled at the scene's
simulation time under that hold, with its band set, the zone's `markCapacity`, and `marks`, a copy
of the zone's ring, oldest first (who, when, where, how hard). A mark's `actorId` is the marking
actor when the scene projects it and null otherwise: a scene never names an entity it does not
project. The scene reader loads the installed behaviour policy whenever the world has surface state.

The web client derives the look from those facts and these records (`lookScene` in
`apps/web/src/scene-look.ts`): it shows each zone the presentation labels, in feed order;
`treatments` lists the treatment of each current band that has one, in channel then band order;
the text path's `sentence` is null when no current band has a treatment, else
`<label> <phrase>, <phrase>.`, or `<label> <phrases>; most recently by <actor>.` when the zone's
newest mark names a projected actor, named by its presentation binding's accessibility label, else
its scene label, for example "The cedar's bark is scratched; most recently by Keeper, a resident."
When that actor is not projected the sentence names no one; who left the mark is the journal's
answer under its own authority. Every value is a function of state and these records, so replay and
catch-up draw the same picture. The reference fixture binds its cedar bark, fence path, porch boards
and garden bed in `presentations.json` and `runtime.json`.

## World audio (#474)

A world's audio is presentation data, like its art: a looped soundtrack and character sounds tied to
what its actors do. Each sound is an audio manifest in the world's Assetgrove hand-off,
`manifests/<assetId>/audio.json`, naming its Opus and AAC renditions and its `loop`. The pack's
presentation binds them through its optional `audio` field
([pack presentation](../../packages/asset-formats/README.md#asset-manifests-and-pack-presentation)): a `soundtrack` and
pack-declared actor `events`, each fired by the actor's committed state rather than by its art:
`move` while its movement is active, optionally repeating every `everyMs` simulated milliseconds from
the movement's start, or `arrive` once as it comes to stand at its selected action's target, either
optionally limited to selected-action kinds (`actions`, for example `["seek-food"]`). Each plays a
sound or a variant set (named in `audio.variantSets`) with a drop `priority`. An actor makes its sounds whether or not its world's
atlas holds a `walk` or `eat` strip for it. Nothing in the binding names a species or world. The
fixture binds a `step` event (`move`, every 400 ms, the `fixture-footstep` set) and an `eat` event
(`arrive` on `seek-food`, `fixture-eat`).

The browser builds its audio index from these presentations and each named sound's
`audio.json`, read from `CLOCKGROVE_WORLD_ASSETS`; the per-tier voice and decoded-memory budgets
are the client's own. The journal carries no audio: a sound is an ephemeral
reaction, never state.

The runtime carries only facts: each projected actor's movement (with its `status`, start and end)
and its activity (`action`, and `atTarget` once it stands at the action's target)
([realtime projection](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/docs/protocols/realtime-projection.md#snapshots-and-ordered-patches)). The web client
resolves the installed pack's binding against those facts into the soundtrack and one cue per actor
and event whose trigger holds, carrying the simulated moment it began and, for a repeating `move`
event, its interval and end ([presentation records](#presentation-records)). The browser
([web scene, world audio](../../apps/web/docs/scene.md#world-audio-474)) plays every cue moment that
falls between two committed projections it applied, so a replay of the same projections plays the
same sounds at the same simulated moments, whatever patches carried them. A world whose presentations
name no sound plays nothing and shows no mute control. The text path is unchanged.

## Environment bands (#97)

A scene's weather may carry the world's environment: its `phase`, `lightBand` and
`temperatureBand`, names the world pack chooses, with its day length and time of day. Their look is
presentation data, bound through the presentation's optional `environment` field:

| Field | Contract |
| --- | --- |
| `lightBands` | `[{band, daylight}]`: each light band the world draws, unique names, with its daylight from 0 (night) to 1 (full day) |
| `temperatureBands` | `[{band, tint}]`: each temperature band the world draws, unique names, with its RGB hex grade tint |

Omitting the field, or a band, keeps the presentation's encoding and gives that band no look of its
own. The engine never reads these records. The fixture hall draws its light bands `dark` (0), `dim`
(0.35) and `bright` (1) and its temperature bands `mild` (`#ffffff`) and `cool` (`#dde8ff`).

## Presentation records

A world's presentation records are a JSON array, the `presentations` of its `runtime.json`. Each
record contains `presentation` (the versioned `PackPresentation` document), `drawable` (available
`assetId/animationFamily` pairs) and `activity` (the families whose strips
follow actor activity and the `moving`, `shelter`, `arrived`, `seeking` replacement families). The
runtime never reads them. The web client loads them (`CLOCKGROVE_WORLD_PRESENTATION`, above),
validates each `presentation` with `decodePackPresentation` from
[`@clockgrove/asset-formats`](../../packages/asset-formats/README.md#asset-manifests-and-pack-presentation)
and refuses a malformed record naming the field.

The client derives the look in `apps/web/src/scene-look.ts` from the record whose
`presentation.pack.id` is the feed's `pack.id`; no pack or no record means no look:

- Bindings: each projected object the presentation binds gets its asset, accessibility label and
  `sway`. When the binding's family is one of `activity.families`, its family follows its activity:
  `moving` while its movement is active, `shelter` on a `seek-shelter` activity, `arrived` on any
  other activity once at its target, `seeking` before; none on `stay` or without an activity. A
  family the record's `drawable` lacks keeps the binding's own family.
- Effects and lighting: a puddle at the floored midpoint of every route, a lantern or window at its
  projected object's pose; every scene with a record is lit (`defaultSceneLighting`, below), so
  content lights, shadows, lamps and day and night do not depend on the art.
- Sound cues: a `move` event cues every projected actor with a movement, from its start until it
  ends; an `arrive` event cues an actor whose movement completed at its activity's target. An
  event's `actions` limit it to those activities. Cues follow event order, then the feed's entity
  order.
- Transient cues: `presentation.cues`, carried as `cueBindings`, bind each engine cue kind to an
  effect the renderer bursts at the cue's position and a sound world audio plays there. The fixture
  binds `particle` to `rain`, `splash` to `puddle`, `footstep` to `fixture-footstep-1` and `sound`
  to `fixture-eat`; `emote`, `hover_hint` and `animation_transition` are unbound. An unbound cue
  plays nothing.
- Surfaces: as [above](#surface-treatments-267).

## Runtime inputs

`WORLD_MODEL_CONFIG` binds a JSON object with `alias`, `modelName`, `identity`, `sceneLabel`, `commandPrefix`
and `aliases`. The alias definitions retain the model gateway's provider-neutral route,
credential-reference, token-limit, timeout and price contract. `identity` supplies the world's
actor identity, and `sceneLabel` supplies its place label; platform instructions still protect grants and treat retrieved text as untrusted.
The command prefix preserves a world's command idempotency identity across deployments.
An optional `context` object sets the world's actor context budget (`tokenBudget`, 256 to 65,536
estimated tokens, 4,096 by default) and history window (`historyWindow`, 1 to 64 messages, 16 by
default). A value out of range refuses the configuration
([context settings](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/docs/protocols/context-assembly.md#world-context-settings)).
Omitted model configuration uses the generic actor defaults.

`WORLD_APPROVER` binds the world owner's approver of protected external writes that route to an
operator, `{"principal":"<id>"}` or `{"role":"<role>"}`; absent, such a write is refused
`approver_unconfigured` ([runtime runbook](https://github.com/clockgrove/clockgrove/blob/ff58e189b0df9316ae3a77c5bcf1a40c42c5192d/docs/runbooks/runtime.md)). Any other value refuses the
composition.

The reference world's `runtime.json` groups these as `presentations`, `model` and `approver` and
carries `presentationVersion: 1`. Deployment tooling serializes `model` and `approver` into their
runtime bindings and gives the web client the file for its `presentations`; the platform does not
discover or import this file. The native test composition does this for the explicitly selected
pack; the reference world's `approver` names `principal-runtime`, the operator that composition
provisions. The fixture intentionally needs no presentation records, proving that a world can use neutral geometry and ordinary projection labels.
An atlas-free scene still draws geometry, renders frames and supports canvas picking; readiness
does not require an atlas texture when `scene.atlases` is `false`.

### Continuous time of day

The web client's `SceneLighting.environment` carries finite `daylight` in [0,1], RGB hex
`ambientColour`, nonnegative finite `ambientIntensity`, and RGB hex `backgroundColour`,
`fogColour`, `gradeColour`, derived from the feed's clock and weather, independent of renderer APIs.
Omitting the field preserves legacy consumers' binary environment. The renderer applies grade to
scene pixels before the low-tier label composite; the optional environment also lets the text path
report lamps through dawn/dusk consistently with their fading visible effects.

`defaultSceneLighting(simulationTime, weather, effects)` in `apps/web/src/scene-look.ts` is the
web client's pure presentation default for every looked scene and offline compositions. It uses a canonical 86,400,000 ms period (the existing
scene clock convention), normalized for negative times, smooth daylight transitions centred on
06:00 and 18:00, warm horizon colours, and inverse-daylight lamp intensity. It never reads wall time.
The two-hour transition and colour palette are visual policy decisions for #184, not simulation
rules or hardware performance claims.
Content shares the scene's continuous ambient and directional lights through its attached root,
without a per-world renderer branch. It also shares the scene's real depth (#266): `place` anchors
content at the floor's real world-space depth and scales its local axes 12.5 on all three, so a
pinned world whose models were authored against the earlier 0.01 local depth scale rechecks them
on updating its pin ([scene: real depth](../../apps/web/docs/scene.md#isometric-rules-92)). Its `update` frame retains the existing time/weather fields.
