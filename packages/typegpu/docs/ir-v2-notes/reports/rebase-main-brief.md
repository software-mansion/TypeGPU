# Task: bring `ir-v2` onto the latest `main`

You work on TypeGPU's `ir-v2` branch. On it the shader generator was rewritten around an intermediate representation (IR):
JavaScript functions are walked into IR nodes (`packages/typegpu/src/tgsl/gen/*`), a flattening pass and a printer turn a
module of nodes into WGSL (`packages/typegpu/src/wgsir/flatten/*`), and other targets are lowering passes plus a printer
(`packages/typegpu/src/wgsir/passes/*`, `packages/typegpu-gl/src/glsl/*`, `packages/typegpu/src/wgsir/js/*`). The old string
generator (`tgsl/wgslGenerator.ts`, `tgsl/shaderGenerator.ts`, `tgsl/conversion.ts`, `packages/typegpu-gl/src/glslGenerator.ts`)
is deleted on this branch. Read `packages/typegpu/docs/ir.md`, `packages/typegpu/docs/ir-generation.md` and the verdict and
plan sections of `packages/typegpu/docs/ir-v2-notes/report.html` first.

`ir-v2` started from `feat/ir-scaffold`, which started from `main` 58 commits ago. `feat/ir-scaffold` has just been rebased
onto the latest `main` (`70edd1efe`) and is now `8b3c641d0`: `main` plus five scaffold commits. Your job is to bring `ir-v2`
up to that.

`<scratch>` is
`/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-0ec59958-6e7340dc08233f12/5d18c1a3-73c3-4dd7-90ff-abf3c6f3d2e9/scratchpad`.

## How

1. Branch `ir-v2-main` from your checkout's HEAD (`ffe1a478d`).
2. `git -c rerere.enabled=false merge --no-ff feat/ir-scaffold`. I tried it: 47 files conflict. The list is at the end.
   Do not rebase the 772 commits. One merge commit with the textual resolution, then ordinary commits for the porting.
3. Port what `main` changed in code that no longer exists here. Five files that `main` modified are deleted on `ir-v2`
   (`tgsl/wgslGenerator.ts`, `tgsl/shaderGenerator.ts`, `tgsl/conversion.ts`, `core/function/entryInputRouter.ts`,
   `packages/typegpu-gl/src/glslGenerator.ts`). Git will offer to keep main's version. Do not keep them. For each, read what
   `main` changed (`git diff a2754f0c8 70edd1efe -- <file>`) and implement the same behaviour in the IR generator, where it
   belongs. The same holds for every other generation change on `main` whose text merged cleanly into a file that is no
   longer the code path.

   The commits of `main` that change generation or what a test expects of it (`git log a2754f0c8..70edd1efe` has all 58):

   - `4447a8c5e` remove unstable `tgpu.simulate` (see the section below)
   - `2083f3cf2` template literals in `console.log`
   - `148506ab0` reject invalid arguments to `firstLeadingBit`, `dot`, `textureStore`
   - `239f79ded` explain when arguments to std functions have no common type
   - `2310e8478` reject runtime-sized unstructs
   - `a2ae68ef6` `atomic<vec2u>` with `atomicStoreMin` and `atomicStoreMax`
   - `275a2d3d2` buffer regions
   - `0616742b7` ignore inherited properties when resolving captured names
   - `b37fc7ecd` valid WGSL for the smallest i32 (this branch already prints `i32(-2147483648)`: check that both agree)
   - `7f59f142a`, `b07adc507` pure annotations on auto-named definitions, bundlers can drop unused `tgpu` definitions
   - `c11cef31e` remove struct name inference
   - `2dba6de10` remove deprecated bitcasts, `58e0c7044` remove deprecated `bufferUsage` types, `2289d41dc` remove
     `writePartial`, `70edd1efe` remove deprecated types and unstable methods
   - `54aa85bad` prevent resolution of `EntryInputRouter`
   - `7f10f53de` guarded pipelines crash when infix operators are tree-shaken
   - `2052407c0`, `8bd5334bf`, `d34b7cf20`, `53390fe22` `@typegpu/gl`: entry functions reported as `main`, every GLSL
     declaration named in `resolveWithContext`, vertex inputs keep the location TypeGPU assigned, all draws of a frame
     presented as one image
   - `26b847dc5` unplugin: obfuscation of already built sources

   **`main`'s tests are the acceptance of the port.** They arrive with the merge. A test from `main` that fails after the
   merge names a behaviour to port. Never weaken an assertion from `main`. An inline snapshot from `main` holds text of the
   old generator, and the new generator prints equivalent text with other names, order and parentheses: such a snapshot is
   updated only when the new text is equivalent, one explicit file per command, file before flag
   (`node_modules/.bin/vitest run path/to/file.test.ts -u`), with `git status` after and the diff read. A different meaning,
   a dropped error or a less specific message is a defect to fix, never a snapshot to update. The equivalence tool is
   `packages/typegpu-testing-utility/wgsl-equiv` (README there): `compare.ts --file=` compares two shader texts.

4. Where `main` removed an API or a type, remove it here too, with the tests and helpers that only existed for it.

## `tgpu.simulate` is gone, and the user wants to know what that changes

`main` removed `tgpu.simulate` in `4447a8c5e` (18 files: `core/simulate/tgpuSimulate.ts`, the simulate mode in
`makeDereferenceable.ts`, `bufferBinding.ts`, `tgpuVariable.ts`, `types.ts`, `std/environment.ts`). On `ir-v2`, code was
written around it. Remove it here as `main` did, and then go further: **find everything on `ir-v2` that exists because
simulation existed, and remove or simplify it.** Places to look, not a complete list:

- The execution modes in `types.ts` and `resolutionCtx.ts` (`normal`, `codegen`, `simulate`), `getExecMode`, mode stacks.
- `makeDereferenceable.ts`, `bufferBinding.ts`, `tgpuVariable.ts`, accessors and slots that answer differently per mode.
- CPU implementations of std functions and operators (`dualImpl`, the `CPU implementation` field of std descriptors,
  `data/vectorOps.ts`, `numberOps.ts`, `matrix` ops): which of them are still reachable without simulation (constant
  folding at generation time, `comptime`, plain JavaScript calls outside a shader) and which were reachable only through it.
  Do not remove something a user can still call. Do say what share was kept only for simulation, if any.
- The generator: any branch, fact or check in `tgsl/gen/*`, `core/function/*` or `core/resolve/*` that distinguishes
  simulation, or that exists so that a function can run on the CPU and on the GPU with the same observable behaviour.
- The JavaScript target (`wgsir/js/*`, entry `typegpu/cpu`, `compileToJs`): its tests compare three ways, the function
  called directly, the generated JavaScript, and `tgpu.simulate`. The third leg is gone. Keep the first two. Decide whether
  `compileToJs` now is what a user should reach for where they used `simulate` (private variables, buffers), say what it
  lacks for that, and do not build it.
- Tests under `packages/typegpu/tests` that call `tgpu.simulate` or `tgpu['~unstable'].simulate`
  (`fix-d.*.test.ts`, `review-d.*.test.ts`, `gen/*`, `internal/jsTarget*.test.ts` and others). A test that used simulation
  as an oracle for JavaScript semantics keeps its other assertions and loses that one, or gets the plain JavaScript result
  as the oracle. A note from an earlier task: `simulate` evaluated the index of a compound assignment's target twice, and a
  test pins the real JavaScript result (1203) with a comment about it. That comment goes with it.

Write a section **"What the removal of `tgpu.simulate` changes"** in your report: the workarounds that existed for it, with
file and line of what you removed, the lines and the bundle bytes it saves on the resolve path and on the data-only path
(measure before and after that step alone), what got simpler in the design, and what is still there only because a GPU
function can also be called as plain JavaScript.

## What has to hold at the end

On your final head, all of these, and say the exact numbers:

- `pnpm run test:types`, `pnpm run test:style`, `pnpm run test:unit-and-attest`, `pnpm run test:built-unit-and-attest`,
  `pnpm run test:circular-deps` (the five commands of the root `pnpm test`) pass. If `pnpm run` misbehaves in your
  checkout, run the scripts' command lines from the root `package.json`. Wrap every test run in `timeout`.
- The IR validator still runs on every generated module in tests (setup file, see
  `packages/typegpu/docs/ir-v2-notes/reports/final-validator.md`) with zero rejections.
- The shader corpus gate. The baseline `<scratch>/v2/corpus-3/base` holds every shader the old generator printed before
  `main` moved. Capture, compare and gate as `packages/typegpu/docs/ir-v2-notes/reports/acceptance-brief.md` and
  `fix-d-brief-common.md` describe (`<scratch>/v2/acceptance/check.py`, ledgers beside it). Captures are repeatable only
  with `Math.random` seeded for the ten records with random names: `reports/final-gates.md` and `reports/size-2.md` say how.
  Before the merge the gate exits 0 with 1,238 identical, 900 equivalent, 416 canonical, 744 accepted, 0 unexplained.
  After the merge some rows change because `main` changed the test or the behaviour. Every row that changes its verdict is
  explained in your report by the `main` commit that caused it. Do not add ledger rows for them without that explanation.
- Naga accepts what it accepted before (`validate.ts` of the equivalence tool), new tests of `main` included.
- Bundle sizes before and after (`node <scratch>/v2/size-speed/bench/bundle-size.mjs "$PWD" --label <name>`), all six
  numbers. For orientation: `main` at `70edd1efe` is 73,957 (esbuild) and 43,333 (Rolldown) B brotli on the resolve entry,
  15,647 and 13,375 on the data entry. `ir-v2` before the merge is 90,589 and 60,246, and 11,271 and 10,590. A following
  task will work on size. Here, do not grow the resolve entry by more than what the ported features need, and say what
  each ported feature cost.
- Resolve time (`buildwl.mjs` and `inter3.mjs` in the same folder, see `reports/speed-2.md`): within noise of before.

## Working rules

- Commit locally on `ir-v2-main`. Never push. Never open or edit a PR or an issue.
- One merge commit for the textual resolution (it may fail tests), then one commit per ported behaviour or group, then
  cleanup commits. Keep the history linear after the merge commit: no further merges.
- Do the work yourself. Start no subagents.
- Use the binaries in `node_modules/.bin`. A new checkout may need `pnpm install --frozen-lockfile --prefer-offline`.
- The docs folder `packages/typegpu/docs/ir-v2-notes/` is a journal of earlier work. Do not rewrite it. Update
  `docs/ir.md` and `docs/ir-generation.md` where behaviour changes.

## Report

`<scratch>/rebase/merge/REPORT.md`, short direct sentences, no filler: how each of the 47 conflicts was resolved in one
line each, what was ported for each `main` commit above and where, the simulate section, the checks with their numbers,
the corpus rows that changed with their cause, size and time before and after, what is left open, hurdles, where this
brief was wrong.

## The 47 conflicted files of my trial merge

```
UU apps/typegpu-docs/src/content/docs/apis/utils.mdx
UU apps/typegpu-docs/tests/individual-example-tests/vaporrave.test.ts
DU packages/typegpu-gl/src/glslGenerator.ts
UU packages/typegpu-gl/src/tgpuRootWebGL.ts
UU packages/typegpu-gl/tests/glslGenerator.test.ts
UU packages/typegpu-gl/tests/textureSamplerPairing.test.ts
UU packages/typegpu-gl/tests/textureSampling.test.ts
UU packages/typegpu-gl/tests/uniforms.test.ts
AA packages/typegpu/docs/ir.md
UU packages/typegpu/skills/typegpu/references/advanced.md
UU packages/typegpu/src/core/buffer/bufferBinding.ts
DU packages/typegpu/src/core/function/entryInputRouter.ts
UU packages/typegpu/src/core/function/fnCore.ts
UU packages/typegpu/src/core/function/tgpuFn.ts
UU packages/typegpu/src/core/resolve/externals.ts
UU packages/typegpu/src/core/root/rootTypes.ts
UD packages/typegpu/src/core/simulate/tgpuSimulate.ts
UU packages/typegpu/src/data/atomic.ts
UU packages/typegpu/src/data/matrix.ts
UU packages/typegpu/src/data/numeric.ts
UU packages/typegpu/src/data/unstruct.ts
UU packages/typegpu/src/data/vector.ts
UU packages/typegpu/src/data/vertexFormatData.ts
AA packages/typegpu/src/data/wgsirNode.ts
UU packages/typegpu/src/internal.ts
UU packages/typegpu/src/resolutionCtx.ts
UU packages/typegpu/src/std/atomic.ts
UU packages/typegpu/src/std/bitcast.ts
UU packages/typegpu/src/std/bufferView.ts
UU packages/typegpu/src/std/environment.ts
UU packages/typegpu/src/std/extensions.ts
UU packages/typegpu/src/std/numeric.ts
UU packages/typegpu/src/std/operators.ts
UU packages/typegpu/src/std/texture.ts
UU packages/typegpu/src/tgpuUnstable.ts
UU packages/typegpu/src/tgsl/consoleLog/logGenerator.ts
DU packages/typegpu/src/tgsl/conversion.ts
DU packages/typegpu/src/tgsl/shaderGenerator.ts
DU packages/typegpu/src/tgsl/wgslGenerator.ts
UU packages/typegpu/src/types.ts
AA packages/typegpu/src/wgsir/index.ts
UU packages/typegpu/tests/autoname.test.ts
UU packages/typegpu/tests/internal/externals.test.ts
AA packages/typegpu/tests/internal/wgsir.test.ts
UU packages/typegpu/tests/rawFn.test.ts
UU packages/typegpu/tests/std/numeric/intdiv.test.ts
AA packages/typegpu/tests/wgsir.test.ts
```

The `AA` files are the scaffold's own files, which `ir-v2` developed further: take `ir-v2`'s version and re-apply what the
rebased scaffold added on top (`git diff 7036dcd12 8b3c641d0` shows it beyond what `main` brought: the IR node for
`atomic<vec2u>`).
