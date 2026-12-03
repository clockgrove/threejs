# Clockgrove Three.js client

The Three.js player client for [Clockgrove](https://github.com/clockgrove/clockgrove) worlds: a React shell and a Three.js renderer that watch a world in the browser, show who is where and what is happening, and ask why. It talks to a running world only through Clockgrove's scene protocol and its TypeScript client SDK.

Clockgrove itself is an engine with no UI, renderer or art. This repository is downstream of it: it pins one engine commit and builds against that commit's `packages/client` and `packages/contracts`. The engine never depends on this repository.

**Status:** in active development, with no release. Pull requests from outside contributors are not accepted before 1.0; issues are welcome ([CONTRIBUTING.md](CONTRIBUTING.md)).

## What is here

| Path | What it is |
| --- | --- |
| `apps/web` | The client: shell, scene state, renderer adapter, text path, audio ([apps/web/README.md](apps/web/README.md)) |
| `packages/asset-formats` | The asset formats this client reads: asset, model and audio manifests, style profiles, materials and pack presentation, with their decoders |
| `packages/assets` | The asset pipeline (`clockgrove-assets`): validates source art, packs atlases, builds the reviewed output and licence report ([packages/assets/README.md](packages/assets/README.md)) |
| `worlds/fixture` | The art of the engine's fixture world: manifests, sources, reviewed output, the renderer content fixture and generator tools. The world itself (packs, `runtime.json`, `shell.json`) is the engine's and is read from the pinned checkout |
| `tests` | Browser journeys (`tests/e2e`, `tests/accessibility`, `tests/ci`) and the visual capture suite (`tests/visual`) |
| `DESIGN.md` | The shell's design tokens; `apps/web/src/world-shell-tokens.css` is generated from it |

## Requirements

Linux with Node.js 24.21.0 and pnpm 12.9.1, both exact (`mise install` provides them from `mise.toml`, or use Corepack). The browser journeys and `pnpm dev:world` also need PostgreSQL 18.6 with pgvector 0.8.7 and the pinned Playwright Chromium; the engine's toolchain script installs them on Ubuntu 26.04:

```bash
bash scripts/clockgrove.sh toolchain postgresql pgvector browser-deps browser
```

## Quick start

```bash
git clone https://github.com/clockgrove/threejs.git
cd threejs
corepack enable
bash scripts/clockgrove.sh fetch          # the pinned engine, into .clockgrove/
pnpm install --frozen-lockfile --ignore-scripts
pnpm check                                # Biome, type-check, boundaries, build, budgets, design tokens
pnpm test                                 # unit and contract tests
```

`scripts/clockgrove.sh fetch` clones the engine at the commit in `CLOCKGROVE_COMMIT` into `.clockgrove/` (ignored by Git) and installs its locked dependencies. Run it before `pnpm install`: the workspace links `@clockgrove/client` and `@clockgrove/contracts` from that checkout.

### Watch a local world

```bash
pnpm dev:world
```

starts a disposable local world from the pinned engine's fixture pack, with its own PostgreSQL, and serves this client against it. It prints the world's URL and a sign-in credential, and removes everything on Ctrl-C. `pnpm dev:world --pack <pack> --shell <shell.json> --assets <reviewed-directory>` runs another world's pack with its shell and art.

### Browser journeys

```bash
CI=true pnpm test:browser
```

runs the client's journeys in headless Chromium against a world the pinned engine boots: arrival, conversation states, research, the text path without a canvas, and renderer content on both WebGPU and WebGL2 under SwiftShader. `CI=true` is the explicit opt-in; the suite refuses to run without it. Pull requests do not run these on every push; `.github/workflows/browser.yml` runs them nightly, on dispatch, and on a pull request when it gets the `browser` label.

## The engine pin

`CLOCKGROVE_COMMIT` holds one full engine commit SHA. Everything that needs the engine (`pnpm install`, the tests, CI) uses that commit, fetched by `scripts/clockgrove.sh`. To move to a newer engine:

1. Put the new full SHA in `CLOCKGROVE_COMMIT` and run `bash scripts/clockgrove.sh fetch`. If the engine's `package.json` pins another Node.js, the fetch says so: update `mise.toml`, `package.json` `engines` and the `node-version` in `.github/workflows/` to match.
2. Run `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm check`, `pnpm test` and `CI=true pnpm test:browser`.
3. Fix what the engine changed. The scene-protocol examples the client's tests start from (`apps/web/test/fixtures/scene-*.json`) are copies of the engine's protocol examples, decoded with the pinned decoder; when the protocol changes, copy the new ones from the engine's `packages/contracts/test/fixtures/realtime-projection/`.
4. Open one pull request with the pin and its fixes.

## Help, security, contributing and licence

- Questions and bugs: [issues](https://github.com/clockgrove/threejs/issues).
- Security: report privately, as [SECURITY.md](SECURITY.md) describes.
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).
- Licence: [MIT](LICENSE). Licence metadata for every file is in [REUSE.toml](REUSE.toml).
