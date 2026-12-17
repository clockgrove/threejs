# Visual goldens

[`golden-states.journey.browser.test.mjs`](golden-states.journey.browser.test.mjs) owns one
capture traversal for the fixture world and external worlds. Its fixed matrix is 1536×864,
1280×720 and 390×844 on WebGPU and forced WebGL2, with reduced motion for still captures:

- daylight/dry;
- dusk/rain at low, medium and high quality, plus the existing dusk/rain reference state;
- night/rain at low, medium and high quality;
- selected actor rail;
- event/Why inspector;
- selected inspectable object rail;
- disconnected/recovering;
- text access.

Daylight is 12:00, dusk 17:45 and 19:00, and night 22:00 on the HUD's 24-hour face, which scales
the world's environment day length; a world needs an environment policy for its clock. The
fixture caller also retains its tier qualification assertions. External worlds use their
own pack, shell, static assets and optional runtime presentation; they need not reproduce fixture
lanterns, puddles or atlas content. Capture success does not establish whole-wave qualification.

A capture's hash depends only on this repository's commit, the engine commit it pins and the
world. The shell renders each
wall-clock value, such as an action's recorded-at time, in a `[data-wall-clock]` element, and every
capture paints those as solid magenta boxes; the shell itself still shows the real time. A box is
as wide as its text in tabular numerals, so it is the same width on every run only while the value
keeps one length, as the shell's millisecond UTC timestamps do. A state framed on one region, such
as the event/Why inspector, places that region on a whole pixel, so content above it whose height
depends on timing cannot shift its text. Horizontally, the shell rounds the feed width and the
rail track down to whole pixels, because the scene column's left padding derives from the feed
width (`24vw` is 307.2px at 1280 wide) and the rail starts where the scene column ends (20% of
1536 is 307.2px). The text in both columns therefore starts on a pixel edge, and its antialiased
left edge cannot differ between runs; the capture asserts the framed region's left edge is whole.
The capture browser runs with `--disable-lcd-text`, so text gets grayscale antialiasing. Subpixel
(LCD) antialiasing paints a colour fringe one pixel outside a glyph's box. Chromium repaints only
the text's box when that text moves or goes away, so the fringe pixel kept what an earlier frame
rastered there, depending on timing. On CI, the column just left of the scene column's text
varied between runs. Grayscale antialiasing stays inside the glyph's box. The shell users see is
unchanged. The disconnected/recovering state holds the page clock
from before the socket drops until the shot, and waits on the shell's `data-scene-status`; the
shell's reconnect, which reports `connecting` and clears the scene, cannot run first.

## Fixture caller

After installing the native-runtime toolchain (`bash scripts/clockgrove.sh toolchain postgresql
pgvector`) and the pinned browser with its system packages (`pnpm exec playwright install --with-deps
chromium`; the pinned engine's toolchain script no longer has the `browser-deps` and `browser`
components), run from this repository:

```sh
node node_modules/vitest/vitest.mjs run --config scripts/capture-world.vitest.config.ts
```

Each backend's capture starts its own world with the pinned engine's local world command
(`node .clockgrove/scripts/dev-world.mjs --port 0 --seed golden-states`, through
[`tests/support/local-world.mjs`](../support/local-world.mjs)), drives its clock and weather
through `/v1/runtime/commands` and signs the shell in with the ready line's owner credential, and
stops the world with SIGTERM, checking it exits 0. The fixed seed starts the same world every run.
The suite runs through `scripts/capture-world.vitest.config.ts`, which no CI test run uses: the
suite is a capture tool run by hand, and the renderer claims CI checks live in
`tests/ci/renderer-content.journey.browser.test.mjs` (issue 619). It writes the full matrix to a
temporary directory, or to the directory `CLOCKGROVE_CAPTURE_OUT` names.
[`captures.json`](captures.json) is the native traversal report, including the WebGPU and WebGL2
tier comparisons, and [`webgl2/captures.json`](webgl2/captures.json) is the fallback report.
Fixture approvals are in [`approved-captures.json`](approved-captures.json). Its `review`
block names the approver: `{"kind": "person", "login"}` for a person listed in the root
[`approvers.json`](../../approvers.json), or `{"kind": "agent", "agent", "delegation"}` for an
agent citing the id of an owner's delegation recorded there (Kirk's standing delegation of
2026-11-16 is `kirk-2026-11-16-fixture-goldens`). `pnpm check` ([`scripts/check-goldens.mjs`](../../scripts/check-goldens.mjs)) refuses
the file offline with `GOLDEN_APPROVER_REQUIRED`, `GOLDEN_REVIEWER_NOT_HUMAN`,
`GOLDEN_APPROVER_UNRECOGNISED` or `GOLDEN_DELEGATION_UNRECOGNISED` when it names a bare
reviewer, a bot, an unlisted person or an agent citing no recorded delegation.

## External caller

Use a checkout of this repository at an exact commit, installed as its
[README](../../README.md#try-it) describes, with the same PostgreSQL, pgvector and browser
toolchain. The world needs no npm project. From its repository:

```sh
node ../threejs/scripts/capture-world.mjs \
  --pack worlds/sample --shell worlds/sample/shell.json \
  --assets worlds/sample/handoff --out tests/visual
```

All four options are required exactly once. Paths are relative to the caller, or absolute; the
output directory must lie outside the checkout. Inside the checkout the same tool is
`pnpm capture:world` with absolute paths. Use `--actor <id>` and `--object <id>` to choose
specific projected entities; the default selection uses suitable entities from that world.
The actor must have recorded Why evidence. Optional `runtime.json` in the pack directory is read by
the local world (`dev-world.mjs --pack <pack>`) and served as the shell's presentation. `--assets` names the world's Assetgrove hand-off root, with its Git LFS objects pulled. The suite never copies the
world into the checkout.

Output contains the named PNG captures and `captures.json` with SHA-256 hashes; forced WebGL2
captures live under `webgl2/`. `approval-status.json` records the digest review status. Approval belongs to `approved-captures.json` in the same output
directory. A successful command prints its progress and a final
`{"status":"ok","reports":[...]}`. Exit 0 means the capture run completed, not that review
approved it. Exit 1 denotes a capture validation failure, 2 invalid arguments or input locations,
and 70 an unexpected internal error; failure diagnostics go to stderr.

SIGINT, SIGTERM or SIGHUP asks the run to stop: the suite closes its browser and stops its local
world with SIGTERM, which removes its PostgreSQL cluster, as after a failure, and the command exits 128 plus the signal number. A run
that has not stopped 60 seconds later, or a second signal, ends the suite by force; the command
then stops every process and cluster the run started and removes its temporary directory. A run
past its 540-second bound is stopped the same way and exits 1.

## Review and approval

Inspect each PNG at its declared viewport and backend. A person approves it in a reviewed world
repository change. An agent may approve only on the owner's explicit delegation. Neither the
capture command nor CI may approve an image.

An external world's capture approvals use the fixture's `approvals` entries only, with paths
relative to the visual output directory. They carry no `review` block: `scripts/check-goldens.mjs`
judges an approver only in Clockgrove's own fixture record above, never in a world's capture
output, so the person's or delegated agent's approval of external captures is recorded in the
reviewed world repository change itself.

```json
{
  "approvals": [
    {
      "file": "daylight-dry@1536x864.png",
      "sha256": "sha256:<the exact capture digest>"
    },
    {
      "file": "webgl2/daylight-dry@1536x864.png",
      "sha256": "sha256:<the exact WebGL2 capture digest>"
    }
  ]
}
```

Copy the reviewed file's exact digest from the report. A matching file and digest is approved;
an absent approval or changed digest remains pending until reviewed again. Capturing overwrites
the named captures and reports, never the approval decisions. Commit the captures, hashes and
reviewed approvals in the world repository. Keep changes to the pinned commit of this repository
explicit: upgrading it, or the engine commit it pins, can change the resulting captures and require
renewed review.
