# @clockgrove/assets

The deterministic asset pipeline: it validates reviewed source art (sprite strips, glTF models and
audio) against a world's style and target profiles, packs strips into atlases, and builds the
reviewed output and licence report a world ships. The formats it reads are defined in
[`@clockgrove/asset-formats`](../asset-formats/README.md).

```sh
pnpm --filter @clockgrove/assets run check   # CI gate, also part of `pnpm check`
pnpm --filter @clockgrove/assets run build   # fixture reviewed output and license report
```

The `clockgrove-assets` executable (`bin/clockgrove-assets.mjs`) has three commands: `check`,
`build` and `validate <manifest>`. Each runs on the fixture world, or on another world's directory
with `--world <dir>` ([external world commands](docs/pipeline.md#external-world-commands)).

Art lives outside the package: `worlds/fixture/assets/manifests`, `worlds/fixture/assets/source`,
`worlds/fixture/assets/reviewed`, `worlds/fixture/assets/license-report.md`. Packs bind stable IDs
to assets in `worlds/fixture/reference/presentation.json`.

The public API (among others `encodePng`, `validateSource`, `buildAtlases`, `licenseReport`,
`validateModel`, `readApprovers` and `approverRefusal`) is exported from `src/index.ts`.

## Subsystem contracts

- [Asset pipeline](docs/pipeline.md): steps, layout, validator rules, packing, deploy gate,
  capture approval, external worlds, materials, models and audio.
