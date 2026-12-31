<img src="assets/icon.png" width="120" height="120" alt="A smiling clover with three leaves">

# Clockgrove for the browser

[![CI](https://github.com/clockgrove/threejs/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/threejs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**A Three.js client for [Clockgrove](https://github.com/clockgrove/clockgrove) worlds: watch a persistent world live, talk to the people in it, and ask why anything happened.**

A Clockgrove world keeps running whether or not anyone is watching. Rain fills the water bowl. An inhabitant gets wet, gets hungry, walks to the feeder. Every one of those facts comes from a deterministic simulation and is written to a journal, with its cause.

This repository is the window onto that world. It opens a live connection to a running world, draws it with Three.js on WebGPU or WebGL2, and keeps it in step as the world changes. You can pick any inhabitant, follow what it is doing and talk with it. Behind every event is a **Why**: the recorded command, decision and evidence that produced it, read from the world's journal, not made up by the browser.

## What you get

- **A live world view.** The client streams the world's scene as snapshots and ordered patches, buffers gaps, asks for what it missed and reconnects on its own. A world that is briefly behind or ahead after a deploy is handled, not crashed on.
- **Why, Flashback and the timeline.** Step back through recent events, open the recorded cause of any of them, or replay a moment picture-in-picture with what was true then.
- **Conversations.** Private, durable conversations with a world's inhabitants, plus public speech in the scene.
- **A complete text path.** Everything works without a canvas: keyboard, screen reader, 200% text and reduced motion. If the GPU or the art fails, the world stays usable as text.
- **Both renderers, checked in CI.** WebGPU and WebGL2 draw the same content, under scene budgets for frame time, first render and texture memory.
- **Art from Assetgrove.** The client draws and plays a world's [Assetgrove](https://github.com/clockgrove/assetgrove) hand-off: its sprite atlas, animation manifests and audio renditions, each with its licence and provenance checked by `assetgrove` before it comes in.

## How it fits

```text
 your world pack ──▶  Clockgrove engine  ◀── scene protocol ──▶  this client (browser players)
                      simulation, journal,                       clockgrove/console (world owners)
                      runtime, AI agents                         clockgrove/godot   (Godot games)
```

The engine has no UI. Clients like this one connect to it through its published protocol and its TypeScript client SDK, and nothing else. The engine never depends on a client, so you can replace this one, fork it for your game, or write your own.

## Try it

You need Linux (or any machine workerd runs on), [Node.js 26.15.0](https://nodejs.org/) with Corepack, and, to run a world locally, PostgreSQL 18 with pgvector 1.0.x or 0.8.6+ on `PATH`, as the [`clockgrove`](https://www.npmjs.com/package/clockgrove) package's README asks. [mise](https://mise.jdx.dev/) installs the right Node.js and pnpm from `mise.toml`. On Ubuntu, install `postgresql-18` and `postgresql-18-pgvector` from the [PostgreSQL apt repository](https://wiki.postgresql.org/wiki/Apt) and put `/usr/lib/postgresql/18/bin` on `PATH`.

```bash
git clone https://github.com/clockgrove/threejs.git
cd threejs
corepack enable
pnpm install --frozen-lockfile --ignore-scripts      # the engine's SDK and local world from npm: @clockgrove/client, clockgrove and its Wrangler peer
pnpm exec playwright install --with-deps chromium    # for the browser journeys and the visual captures
pnpm dev:world
```

The client installs the engine's SDK from npm as `@clockgrove/client` and builds only against what it publishes, and nothing needs an engine checkout. The local world that `pnpm dev:world`, the browser journeys (`pnpm test:browser`) and the visual captures (`pnpm capture:world`) start is the `clockgrove` package's `clockgrove world dev --ephemeral`, at the exact version in `package.json`.

`pnpm dev:world` starts the engine's local world (its fixture world, in a disposable database: a den, a porch, a cedar and three inhabitants) and serves this client against it. It serves the client from its own origin, which the world names (`--client-origin`), and prints the address to open and an owner and a player token to paste into the sign-in field; they are new every run, and the client keeps them in memory only. Ctrl-C stops everything and cleans up after itself. No account, API key or cloud resource is involved. `--pack`, `--shell` and `--assets` run another world's pack with its shell and its Assetgrove hand-off, and `--seed` makes its start repeatable.

After signing in and opening a world, choose **Pictures and sound** to request both for this turn without changing saved preferences. The client joins as a visitor if the world requires it. The world supplies text, pictures and playable audio through the client SDK. Closing the dialog or leaving the world discards the result. Worlds without media can return an empty turn.

## Status

This is early, pre-1.0 software. There is no release and no npm package yet, and the fixture world's art is placeholder art for testing. Issues are welcome. Pull requests from outside contributors are not accepted before 1.0.

## Find your way around

| Path | What it is |
| --- | --- |
| [`apps/web`](apps/web) | The client: the React shell, scene state, the Three.js renderer behind one adapter, the text path and audio |
| [`packages/asset-formats`](packages/asset-formats) | The formats the client reads (the hand-off's sprite atlas, sprite and audio manifests, presentation) and their decoders |
| [`packages/send-media`](packages/send-media) | An MCP App any world can include: a player sends a photo or recording into it from their chat |
| [`worlds/fixture`](worlds/fixture) | The fixture world's Assetgrove hand-off (`handoff`), its presentation and the renderer content fixture |
| [`tests`](tests) | Browser journeys and the visual capture suite |
| [`DESIGN.md`](DESIGN.md) | The shell's design tokens |
| [`docs/adr`](docs/adr) | Why the renderer is Three.js |

## Develop

```bash
pnpm check                  # format, types, import boundaries, build and scene budgets
pnpm test                   # unit and contract tests
CI=true pnpm test:browser   # browser journeys in headless Chromium, against a local world
```

Pull requests run `pnpm check` and `pnpm test`. The browser journeys run nightly, and on any pull request labelled `browser`. The client builds against the published `@clockgrove/client` version in `package.json`; its local world runs the `clockgrove` version in `package.json`. [CONTRIBUTING.md](CONTRIBUTING.md) says how to move either.

The fixture world's art comes in only through [`assetgrove`](https://www.npmjs.com/package/@clockgrove/assetgrove) (`@clockgrove/assetgrove` 1.8.4, profile [`.assetgrove/profile.json`](.assetgrove/profile.json)), whose hand-off lands in [`worlds/fixture/handoff`](worlds/fixture/handoff), its binaries in Git LFS. Pull requests also run its `atlas check` and `library check` on it. [AGENTS.md](AGENTS.md) has the rules for human and agent contributors alike.

## Help, security and licence

- Questions and bugs: [issues](https://github.com/clockgrove/threejs/issues).
- Security: report privately, as [SECURITY.md](SECURITY.md) describes.
- Licence: [MIT](LICENSE).
