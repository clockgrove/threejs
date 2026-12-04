# Contributing to the Clockgrove Three.js client

Until 1.0, this repository does not accept pull requests from outside contributors: the design is still changing quickly. Issues are welcome, and so are private security reports ([SECURITY.md](SECURITY.md)). The rules below are how the maintainers work, and they will apply to everyone after 1.0.

This repository is licensed under the [MIT License](LICENSE). Contributions are accepted under the MIT License: by opening a pull request you agree that your contribution is licensed under it, and you confirm that you have the right to license it so.

## Before you start

- Set up a checkout with the [Try it](README.md#try-it) steps.
- Read [AGENTS.md](AGENTS.md) for the repository rules. They apply to human and agent contributors alike.
- A change to the engine itself, its protocol or its fixture world belongs in [clockgrove/clockgrove](https://github.com/clockgrove/clockgrove), not here.

## Issues

Search the existing issues first. Each issue has a native issue type (`Feature`, `Task` or `Bug`) and, while open, exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the issue the pull request resolves, for example `Fixes #123`, and keep the pull request to that one outcome.
- Run `pnpm format`, then `pnpm check` and `pnpm test`, and `CI=true pnpm test:browser` when the change affects what a browser journey covers. Report the commands you ran and their results.
- Never include credentials, secrets, personal data or private source in an issue, a pull request or a commit.

## The engine: its SDK and its local world

The client uses the engine in two ways, pinned separately:

- **The SDK**, `@clockgrove/client` from npm, at the exact version in `package.json` (`apps/web` and `packages/asset-formats` too). It is all the client builds against: the scene protocol's types and decoders come from it. `pnpm install`, `pnpm check` and `pnpm test` need nothing else, so a fresh clone runs them without fetching the engine.
- **The local world**, the engine checkout at the commit in `CLOCKGROVE_COMMIT`, which `bash scripts/clockgrove.sh fetch` puts in `.clockgrove/`. Only the steps that start a world need it: `pnpm dev:world`, the browser journeys (`CI=true pnpm test:browser`) and the visual captures (`pnpm capture:world`). Nothing imports from it.

To move the SDK, set the new exact version of `@clockgrove/client` in each `package.json` that names it, run `pnpm install`, then `pnpm check` and `pnpm test`, and fix what changed. The scene-protocol examples the client's tests start from (`apps/web/test/fixtures/scene-*.json`) are copies of the engine's protocol examples, decoded with the SDK's decoder; when the protocol changes, copy the new ones from the engine's `packages/contracts/test/fixtures/realtime-projection/` at the commit that version was published from.

To move the local world's engine:

1. Put the new full SHA in `CLOCKGROVE_COMMIT` and run `bash scripts/clockgrove.sh fetch`. If the engine's `package.json` pins another Node.js, the fetch says so: update `mise.toml`, `package.json` `engines` and the `node-version` in `.github/workflows/` to match.
2. Run `CI=true pnpm test:browser`, and `pnpm check` and `pnpm test`.
3. Open one pull request with the pin and its fixes.

## Art

The fixture world's art is an [Assetgrove](https://github.com/clockgrove/assetgrove) hand-off in `worlds/fixture/handoff`, and the client reads nothing else: `atlas/sprites.json` and its pages, `manifests/<assetId>/`, and the audio renditions under `source/<assetId>/`. Its binaries are Git LFS, so run `git lfs pull` after cloning.

New or changed art comes in only through `assetgrove` (`npx @clockgrove/assetgrove@0.3.6 <command>`, profile `.assetgrove/profile.json`): stage, pick and approve it there, and commit the hand-off it writes. Never edit the hand-off by hand. CI's fast tier checks out LFS and runs `npx @clockgrove/assetgrove@0.3.6 atlas check --target . --profile .assetgrove/profile.json` and `npx @clockgrove/assetgrove@0.3.6 library check`.

## Security

Report a suspected vulnerability privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue or pull request.
