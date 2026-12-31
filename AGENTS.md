# Clockgrove Three.js client: contributor and agent instructions

These rules apply to human and agent contributors alike. [README.md](README.md) says what this repository is and how to run it.

## This repository is public

- Never commit credentials, tokens, personal data or private source, and never put them in an issue, a pull request or a log you publish. Use synthetic values in tests and reproductions.
- File every issue with Pendulum's `pendulum file-issue` (the `pendulum-file` skill): it sets the native issue type (`Feature`, `Task` or `Bug`) and exactly one of `P0`, `P1`, `P2`, refuses an issue without both and verifies both once filed.
- Everything committed here is published under the MIT licence; [REUSE.toml](REUSE.toml) gives every file its licence and copyright, and `reuse lint` checks it. Code, data or art that is not original work of this project needs an annotation there naming its source and licence.

## A client, nothing upstream

- This repository is a client of [Clockgrove](https://github.com/clockgrove/clockgrove). It holds the browser client, the MCP App that sends a photo or recording into a world, the formats the client reads, the test world's Assetgrove hand-off and the client's tests. It never holds engine code, engine tests or world rules.
- The engine never depends on this repository. Nothing here may be needed by the engine to build, test or run.
- Tests here prove the client's behaviour. A test that proves what the engine does belongs in the engine.

## Use the engine only from npm

- The client builds only against the engine's published SDK, `@clockgrove/client` from npm, at one exact version (`package.json`, `apps/web` and `packages/asset-formats`).
- The browser journeys, the visual captures and `pnpm dev:world` run the engine's published toolchain, `clockgrove` from npm, and its Wrangler peer, each at one exact version in the root `package.json`.
- There is no engine checkout. Never point at a branch, a tag, a commit or a local engine clone.
- Move a version in its own pull request, with the fixes it needs ([CONTRIBUTING.md](CONTRIBUTING.md), "The engine: its SDK and its local world").
- Node.js and pnpm versions satisfy the published packages' `engines`: `mise.toml`, `package.json` `engines` and the workflows' `node-version` match each other.

## Talk to the engine only through its client SDK and the protocol

- Application code imports the engine only as `@clockgrove/client`, the npm package, which carries the protocol's types and decoders, and talks to a running world only over the scene protocol and the HTTP routes the client SDK wraps. When the client needs a protocol type or decoder the SDK does not export, ask the engine's owner to add it; never copy it here. `tools/web-boundaries.mjs`, run by `pnpm check`, enforces the shell's and renderer's import boundaries.
- Never import engine source: not `packages/contracts`, `apps/runtime`, not `packages/application`, `persistence`, `kernel` or test helpers, and no engine checkout. A world for the browser journeys, the visual captures and `pnpm dev:world` is started the way any client starts one: run the `clockgrove` package's local world command, `clockgrove world dev --ephemeral --port 0 --seed <text>` (`tests/support/local-world.mjs`), read its ready line from stdout, use its owner's or player's credential over the protocol, and stop it with SIGTERM (it exits 0). State the protocol cannot create is not seeded by any other way.
- Read the engine's bundled example packs from `node_modules/clockgrove/examples/reference` and `node_modules/clockgrove/examples/fixture`; never copy them here. Its art and presentation (the Assetgrove hand-off `worlds/fixture/handoff`, `worlds/fixture/renderer`, the presentation files and the presentation records `worlds/fixture/reference/presentations.json`) belong to this repository: the engine's feed names no assets.
- The shell takes every token from one credential provider, the game's sign-in, and hands it to `@clockgrove/client`; it never signs anyone in, sends cookies or reads a token from the URL. It is served from its own origin, which the world names with `--client-origin`; nothing proxies the world.

## Art comes in through Assetgrove

- The client draws and plays the world from its Assetgrove hand-off: the fixture world's is `worlds/fixture/handoff`, and an external world's is the root `CLOCKGROVE_WORLD_ASSETS` names. Nothing else here holds or builds art.
- New art comes in only through `assetgrove` (`@clockgrove/assetgrove` 1.8.4, profile `.assetgrove/profile.json`), which writes the hand-off; never edit it by hand. Its binaries are Git LFS. CI's fast tier runs `assetgrove atlas check` and `assetgrove library check` on it ([CONTRIBUTING.md](CONTRIBUTING.md#art)).

## Copy formats, never import them

- A file format this client reads or writes is owned here, in `packages/asset-formats`, even when the engine has a copy: the engine refers to assets by opaque id and may drop or change its copies at any commit.
- When a format needs a decoding helper `@clockgrove/client` exports, use it; when the SDK does not export it, copy it into `packages/asset-formats`.
- No backward compatibility before 1.0: change a format, schema or contract in place, with no migration code, compatibility shim or old-version test.

## Tests

- Run one test from the root with `pnpm test:one apps/web/test/boundaries.test.mjs -t "rejects private"` (prefix browser journeys with `CI=true`).

- Keep only tests that prove a behaviour a person can see or rely on, through the real path. No fakes of GitHub or of the engine's services, no duplicate coverage.
- No test file runs longer than 60 s (`scripts/test-file-limit.mjs`, loaded by every test config).
- Pull requests run the fast tier: `pnpm check`, `pnpm test`, `reuse lint` and the `assetgrove` checks (`.github/workflows/ci.yml`). Browser journeys need PostgreSQL 18 with pgvector and the pinned Chromium; they live only in `tests/ci/vitest.browser.config.ts` (`scripts/check-browser-tests.mjs` refuses Playwright anywhere else) and run in `.github/workflows/browser.yml`: nightly, on dispatch, and on a pull request labelled `browser`.
- Visual captures (`pnpm capture:world`, `tests/visual/README.md`) are approved by a person, or by an agent on the owner's recorded delegation in `approvers.json`; `scripts/check-goldens.mjs`, run by `pnpm check`, refuses any other approver. CI never approves a capture.

## Workflows

- Pin every GitHub Action by full commit SHA with its version in a comment.
- Never use `pgrep -f` or `pkill -f`; stop the processes you started by their process group or PID.
- Run `pnpm format`, `pnpm check` and `pnpm test` before you push, and `CI=true pnpm test:browser` when you change what a journey covers.
- A change adds no entry to a file that unrelated changes also add to when the item can carry it itself. A list that must exist is sorted and checked against what it lists.
