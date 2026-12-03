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

## Moving the engine pin

`CLOCKGROVE_COMMIT` holds one full engine commit SHA. Everything that needs the engine (`pnpm install`, the tests, CI) uses that commit, fetched into `.clockgrove/` by `scripts/clockgrove.sh`. To move to a newer engine:

1. Put the new full SHA in `CLOCKGROVE_COMMIT` and run `bash scripts/clockgrove.sh fetch`. If the engine's `package.json` pins another Node.js, the fetch says so: update `mise.toml`, `package.json` `engines` and the `node-version` in `.github/workflows/` to match.
2. Run `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm check`, `pnpm test` and `CI=true pnpm test:browser`.
3. Fix what the engine changed. The scene-protocol examples the client's tests start from (`apps/web/test/fixtures/scene-*.json`) are copies of the engine's protocol examples, decoded with the pinned decoder; when the protocol changes, copy the new ones from the engine's `packages/contracts/test/fixtures/realtime-projection/`.
4. Open one pull request with the pin and its fixes.

## Security

Report a suspected vulnerability privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue or pull request.
