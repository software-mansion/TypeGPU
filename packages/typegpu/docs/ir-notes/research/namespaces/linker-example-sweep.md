# Linker sweep over the docs examples

> Agent report, as delivered, for the first combined version at `9099c3484`. Bugs A and B below were fixed afterwards, see `../namespaces.md` for the numbers after the fix.

Branch `ir-linker-example-sweep`, head `4683072ee`, on top of `9099c3484`. Nothing under `packages/*/src` was changed.

Tags: **[run]** = I ran it and saw the result. **[read]** = from reading code or docs. **[inferred]** = my conclusion, not checked directly.

## How it was run

- **Hook [read/run].** `apps/typegpu-docs/tests/individual-example-tests/utils/linkerSweep.ts`, called from `utils/baseTest.ts` only when `LINKER_SWEEP` is set.
  - It wraps `createRenderPipeline`, `createComputePipeline` and `createGuardedComputePipeline` on the prototype that roots and `root.with(...)` share, so pipelines made through slot bindings are caught too.
  - It also wraps each pipeline core's `resolveAndCreateShaderModule`, to capture the pipeline's own resolution: its code, layouts, catch-all, immediate and logs.
  - Pipelines an example created but never used are resolved after the example runs, with `core.unwrap()`.
- **Link options [read].** Same as the pipelines: `names` is `root.nameRegistrySetting`, and `enableExtensions` comes from the root's features. Links have no `minify`, `target` or generator option. No example sets those for its pipelines (grep).
- **Examples without a test of their own [run].** `linker-sweep-untested.test.ts` runs these with the common mocks only. Without `LINKER_SWEEP` its tests are skipped.
- **Commands.**
  - Sweep: `LINKER_SWEEP=1 LINKER_SWEEP_OUT=<scratch>/dumps timeout 580 pnpm exec vitest run --project='!browser' --testTimeout=120000 apps/typegpu-docs/tests/individual-example-tests/`
  - Compile every module with Naga and Chrome: `node validate.mjs <scratch>`
  - Build every compute pipeline in Chrome with the layouts each output reports: `node pipelines.mjs <scratch>`
  - The scripts, the page and the dumps were kept in the session's scratch folder. They are not in the repository.
- **Without `LINKER_SWEEP` [run].** The example tests still pass: 64 files pass, 1 skipped.
- **Chrome [run].** Headless system Chrome on Apple `metal-3`, through playwright-core 1.63.0 (an existing copy in the npx cache). Every feature the adapter has was requested.
  - Negative controls were rejected by both Naga and Chrome: a type error, and two variables at one binding.
  - No Chrome process was left running.

## Counts [run]

| | Count |
|---|---|
| Example directories | 100 |
| Ran | 86: 62 through their own tests, 24 through the untested file |
| Ran, but created no TypeGPU pipeline | 10: 7 `threejs/*`, `monocular-light-injection`, `buffer-write-benchmark`, `wgsl-resolution` |
| Skipped | 14 (they don't load under the generic mocks, see below) |
| Pipelines | 330 (110 render, 135 compute, 85 guarded compute), in 76 examples |
| Distinct modules | 740 (1,734 module slots: own, check 1, 2, 3 and 4) |

| Check | Pass | Fail | Notes |
|---|---|---|---|
| 1. One pipeline, one link | 330 | 0 | Code byte-identical. Layouts at the same indices, catch-all index and entries, `usedImmediate` and whether `logResources` is defined all match. |
| 2. All pipelines in one link | 267 | 63 | 60 go past WebGPU default limits that the pipeline alone fits (bugs A and B). 3 are Naga feature gaps that the pipeline's own code hits too. |
| 3. Per-stage outputs | 411 | 3 | The 3 are the same Naga feature gaps. |
| 4. Incremental | 343 | 63 | Same 63 as check 2. Describing everything again changed nothing in all 76 examples. 315 of 330 outputs are text-identical to check 2; 15 differ only in `@group` numbers (explained below). |
| 5. Naga | 736 | 4 | Rejected for `subgroups` (2 mnist modules) and the `buffer` type (2 packed-shapes modules). The pipelines' own modules fail the same way. |
| 5. Chrome, `createShaderModule` | 740 | 0 | |
| Chrome, compute pipeline creation with the reported layouts, default limits | own 220, check 2: 166, check 4: 166 | own 0, check 2: 54, check 4: 54 | At the adapter's max limits, 35 still fail in each of checks 2 and 4. |

The checks also verify, for every output of checks 2 to 4, that:
- every `@group(g) @binding(b) var` sits at an entry of the matching kind in the layout the output reports at `g` (3,082 declarations, no mismatch);
- a variable has the same `@group`/`@binding` in every output it appears in (no mismatch);
- no slot holds different variables in different outputs (none found).

The same layout checker reported nothing on the 330 own resolutions, as a sanity check.

### Skipped examples [run]

| Example | Why it didn't load |
|---|---|
| `rendering/caustics-gl`, `simple/texture-gl`, `simple/triangle-gl`, `rendering/suika-sdf`, `tests/texture-mipmaps`, `tests/texture-write-3d` | `OffscreenCanvas is not defined` (jsdom). The `*-gl` ones are GLSL anyway. |
| `image-processing/selfie-segmentation`, `simple/mesh-skinning` | Binary model or asset parsing on mocked fetch |
| `image-processing/background-segmentation` | `Unknown Error: 9629144`, thrown while loading (cause not looked into) |
| `rendering/os-awards` | `Size and workgroupSize cannot contain zeroes` (mocked sizes) |
| `rendering/pom` | Texture write size mismatch with mocked images |
| `rendering/triplanar-mapping` | Model loading |
| `threejs/compute-cloth`, `threejs/compute-geometry` | Three asset loading |

## Failures

Checks 2 and 4 fail on exactly the same outputs, so they share one row. "Chrome" is pipeline creation with the output's reported layouts at default limits. Render pipelines were not built, so those rows are inferred from the layouts.

| Example | Pipelines or stages | Cause | Chrome |
|---|---|---|---|
| algorithms/genetic-racing | simulatePipeline; reductionPipeline, finalizeReductionPipeline (compute) | 5 and 6 bind group slots (max 4) | rejected [run] |
| algorithms/jump-flood-distance | createDistanceField (guarded) | 5 bind group slots | rejected [run] |
| algorithms/jump-flood-distance | distancePipeline (render) | 6 bind group slots | not built [inferred] |
| algorithms/sort | 3 compute pipelines | 6 bind group slots | rejected [run] |
| tests/sort | pipeline (compute) | 6 bind group slots | rejected [run] |
| tests/sdf-docs-examples | finalizePipeline (compute) | 6 bind group slots | rejected [run] |
| simulation/fire-text | pressurePipeline, gradientPipeline, stampPipeline, particleComputePipeline (compute) | 5 to 7 bind group slots | rejected [run] |
| simulation/fire-text | particlePipeline and 3 unnamed render pipelines | 8 and 9 bind group slots | not built [inferred] |
| simple/ripple-cube | 9 guarded pipelines | 19 uniform buffers visible to compute (max 12) | rejected [run] |
| simple/ripple-cube | rayMarchPipeline (guarded) | 8 bind group slots, and 19 uniforms | rejected [run] |
| simple/ripple-cube | renderPipeline (render) | 5 bind group slots | not built [inferred] |
| tests/log-test | 12 of 14 guarded pipelines | 14 uniform buffers visible to compute (max 12) | rejected [run] |
| rendering/global-illumination | 19 compute pipelines | 5 storage textures visible to compute (max 4; this adapter allows 8) | rejected at default, accepted at max [run] |
| algorithms/mnist-inference | 2 compute pipelines, and their 2 stages (check 3) | Naga doesn't support `enable subgroups` | module compiles in Chrome; own code fails Naga the same way [run] |
| simple/packed-shapes | 1 render pipeline, and its fragment stage (check 3) | Naga doesn't know the `buffer` type (`buffer_view`) | module compiles in Chrome; own code fails Naga the same way [run] |

Every pipeline in this table builds in Chrome when it's resolved on its own [run, compute only].

## Bugs

Both are committed as `it.fails` tests at the end of `packages/typegpu/tests/link.test.ts`, in commit `4a178b2d8`. Without `.fails`, they fail on the asserted values [run].

### A. Link-wide group numbers go past `maxBindGroups`

- **Input.** Five compute functions, each reading one of five unpinned bind group layouts, linked together. Then the output of the fifth.
- **What came out [run].** The fifth function's variable is at `@group(4)`, and `usedBindGroupLayouts` has 5 slots, 4 of them holes. Naga accepts the module, but no device with default limits can make the pipeline layout. Chrome reports `bindGroupLayoutCount (5) is larger than the maximum allowed (4)` on the examples.
- **What should have come out.** Alone, each function uses `@group(0)`. An output whose pipeline needs one layout should fit in 4 slots.
- **Cause [read].**
  - `numberOnTable` (`core/resolve/bindingTable.ts`, `nextFree` over the whole table's `taken` set) gives every layout an index that is unique across the link.
  - `output()` in `link.ts:507-510` places the layouts at those indices, so an output's slot count is the link's highest index plus one.
  - This isn't listed under costs in `namespaces.md`. The existing test "numbers groups once for the whole link, with holes" shows the behaviour on 2 layouts.
  - One way to fix it [inferred]: let layouts that never appear in the same output share an index, or number per output.
- **Examples hit.** 20 outputs in 7 examples.

### B. The shared catch-all layout goes past per-stage limits

- **Input.** 13 guarded compute pipelines with empty bodies, linked together. Each has its own size uniform, which is an automatic binding. Then the output of the first.
- **What came out [run].** Its catch-all layout has 13 uniform entries visible to compute. Chrome rejects pipelines like this in `log-test`: `The number of uniform buffers (14) in the Compute stage exceeds the maximum per-stage limit (12)`.
- **What should have come out.** Alone, the pipeline has 1 entry.
- **Cause [read].**
  - `output()` returns `this.#bindings().catchall` (`link.ts:511-515`), which is the whole link's catch-all group.
  - That group's layout has every automatic binding of every item, with visibility merged from all uses (`numberOnTable(..., whole = true)`, `layoutEntryForUses`).
  - `namespaces.md:129` lists this as a known cost. The sweep shows real examples hit it: `log-test`, `ripple-cube` and `global-illumination` at default limits, and the first two even at this Mac's maximum limits.
- **Examples hit.** 41 outputs in 3 examples.

Check 3 outputs carry the same link-wide numbers and the same catch-all, so they would hit A and B too [inferred]. I only built pipelines for checks 2 and 4. The check 3 modules compile [run].

## Differences that aren't failures

- **Check 2 vs 1, order only [run].** 147 outputs in 33 examples. They have the same declarations, with name suffixes and binding numbers erased, but in a different order.
  - [read] Outputs list records in the link's commit order, so a declaration shared with an earlier pipeline comes where that pipeline put it.
- **Check 2 vs 1, `tests/log-test` [run].** 13 outputs differ beyond order.
  - Log IDs are numbered across the link. Alone it's `log1` with `.id = 1`; in the link it's `log2_1` with `.id = 2`. The `_1` is there because `log2` is a WGSL builtin.
  - With log IDs, suffixes, numbers and order erased, the declarations are the same.
  - [read] `namespaces.md` lists baked log IDs as a known cost.
- **Check 4 vs 2, `@group` numbers only [run].** 15 outputs in `algorithms/sort`, `react/confetti`, `rendering/point-light-shadow` and `simulation/gravity`. Everything else is the same text.
  - [read] One link numbers pins, then the catch-all group, then other layouts (`bindingTable.ts`).
  - Incrementally, the first described pipeline can have only an explicit layout. That layout takes group 0, and the catch-all gets the next free index later. This follows from "numbers fixed at first commit" (`namespaces.md`, rule 6).
  - Both versions compile and are self-consistent [run].
- **Shader modules not made by a TypeGPU pipeline [read].** 17 modules in 8 examples, not checked:
  - `rendering/disco`'s "Test Resolution" button already calls `unstable_link` (3 modules).
  - `mnist-inference` calls `tgpu.resolve` directly (2).
  - The rest have no label. [inferred] They come from texture helpers: mipmaps and `texture.write` with `fit: 'stretch'`.
- **Catch-all layout objects.** A new one is made per resolve, so in check 1 they're compared by entries, not identity.

## Timing [run]

52 examples have more than one pipeline, 306 pipelines in total, summed over all of them:
- N separate `tgpu.resolve` calls: **342 ms**
- one `unstable_link` plus N outputs: **242 ms** (about 0.7x)

Largest examples:

| Example | Pipelines | Separate | Link |
|---|---|---|---|
| global-illumination | 33 | 38.0 ms | 23.8 ms |
| radiance-cascades-drawing | 34 | 25.5 ms | 17.7 ms |
| log-test | 14 | 4.5 ms | 4.6 ms |

Caveats:
- One run per example, measured right after the example's own resolves, so caches are warm.
- The machine was shared and busy: load average 6 to 70 during the session. An earlier run gave 431 ms vs 279 ms.

## Not verified

- **Render pipeline creation.** Only modules were compiled for render pipelines. The 6 render rows in the table are inferred from their layouts.
- **No bind groups created, nothing drawn or dispatched.** In particular, I didn't check that the link's shared catch-all bind group can be bound to every pipeline.
- **One browser and backend.** Chrome on Metal only. Limits were checked against WebGPU defaults for `maxBindGroups` and the five per-stage counts only. Dynamic offsets, `maxBindingsPerBindGroup` and inter-stage limits were not checked.
- **Skipped and pipeline-less examples.** 14 examples didn't load. 10 more created no TypeGPU pipeline, so `@typegpu/three` (7 three.js examples) and the GLSL target were not exercised.
- **`names: 'random'`.** Every example uses strict names [inferred from grep].
- **Late pipelines.** Pipelines created after each test's wait window weren't captured.
- **Text parsing.** Name and binding agreement across outputs, and layout-vs-code agreement, come from regexes over the WGSL text. Records are shared objects within a link, so their names agree by construction.
- **Strict mode.** `LINKER_SWEEP=strict`, which fails the tests on any failed check, wasn't run. It would fail on bugs A and B, and on the two Naga feature gaps.
