# gen-gl: `@typegpu/gl` as an IR target

Branch `ir-v2-gen-gl`, worktree `<worktree>`, head `ce3985c7a`.

The last merge of `ir-v2` was a fast-forward to `0a77eb940`. `ir-v2` had already taken this branch in
through gen-packages, so the only commit ahead of `ir-v2` is `ce3985c7a`, the abstract array fix below.

## What I built

- **`glslTarget`** (`packages/typegpu-gl/src/glsl/target.ts`). A `Target` with `languageKey: 'glsl'`.
  Its `flatten` lowers the module copy-on-write, then calls `flattenWith(glslPrinter, …)`.
  - The lowering runs `lowerRaw` → `lowerEntryIo` → `pairTextureSamplers` → `removePointers` →
    `lowerGlslBuiltins`.
  - It composes each pass's original→copy map, so declarations are reported to the linker under
    the nodes it asked for.
  - It keeps the original→lowered map in the flatten state, so a later linker request reuses
    earlier lowerings: a helper shared by two requests is printed once.
  - Texture/sampler pairs found by earlier requests are kept in the state too.
  - `glLinkOptions()` returns `{ unstable_target: glslTarget }`. There's no generator subclass:
    `glslGenerator.ts` (1,534 lines) is deleted.
- **GLSL printer** (`glsl/printer.ts`, 1,015 lines) and **GLSL-only lowering** (`glsl/lower.ts`,
  260 lines). The lowering covers the texture Y flip helper, the remainder helper and pack/unpack.
- **Shared passes** in `packages/typegpu/src/wgsir/passes/`, exported only through
  `typegpu/~internal`. Each pass returns a new module (the input when nothing changed) plus the
  copies of its module-scope declarations.

| pass | lines | what it assumes | v1 code it would have replaced (GLSL / JS / WASM, `S/ref/...`) |
|---|---|---|---|
| `rewrite.ts` (`Rewriter`) | 142 | Nodes are immutable tuples. Each node is rewritten once (memoized), so shared declarations stay shared. Explicit stack, no JS recursion. | Generic. Each v1 flattener walked children by hand. |
| `entryIo.ts` (`lowerEntryIo`) | 276 | Entry points have stage attributes. Each module has at most one vertex entry, which is what shares varyings with the fragment input at the same `@location`. The target spells builtins through `options.builtin`. | GLSL `stages.ts` (~110–300: in/out declarations, `main`, return assignment). JS and WASM had no entry IO in v1 (no CPU harness), so nothing there. |
| `samplers.ts` (`pairTextureSamplers`) | 120 | Textures and samplers are module-scope variables, external names, or raw expressions without holes. One sampler per texture. Earlier pairs come in as `previous`. | GLSL `flattener.ts` 185–200 (sampler aliases per texture, linker session) and `builtins.ts` ~543 (`sampledTexture`). JS rejected texture builtins (`flattenJs.ts` 427); WASM had none. |
| `pointers.ts` (`removePointers`) | 122 | The target passes `byReference` parameters by reference (GLSL `inout`). Index expressions that could change between the `let` and a use are hoisted; stable ones are not. | GLSL `flattener.ts` 810–821 and 900–925 (pointer `let` aliases, `inout`). JS `flattenJs.ts` 131 and 340–360 (pointer-taking functions specialized at call sites). WASM addresses memory natively, so it would keep its pointers. |
| `index.ts` | 21 | — | — |

## Checks run and results

- **GL tests.** `packages/typegpu-gl/tests`: 14 files, 189 passed, 2 skipped, 1 todo. Together with
  `wgsirPasses` and `wgsirParse`: 15 files, all pass. At the start, none of the 13 GL test files
  loaded.
- **New tests.** `packages/typegpu/tests/internal/wgsirPasses.test.ts` (8 tests: Rewriter, entry
  IO, sampler pairing, pointers). Four in `@typegpu/gl`: a lowered helper printed once across two
  linker requests, raw WGSL linked as GLSL, struct properties evaluated in source order, and
  abstract array conversion.
- **Full unit suite** on `0a77eb940` (`--project='!browser'`, examples excluded): 314 files, 247
  passing, 67 failing; 4,409 tests passed, 530 failed.
  - I reran the 67 failing files with my two core commits (`logGenerator.ts`, `lowerRaw.ts`)
    reversed. The same tests failed, except one: `wgsirFlattenState` "names 5,000 locals… in
    linear time". That is a timing test; it passed 3 of 3 times when run alone.
  - The failures are `ir-v2`'s: `typegpu` core, `typegpu-three`, `-sdf` and `-algorithm`
    snapshots.
- **Types.** `tsc -p packages/typegpu`: 1,961 errors at the start (1 in my files), 3 now (0 in my
  files). `@typegpu/gl` tsconfig: 231 → 0.
- **ESM.** `bundle-size.mjs --label gen-gl` passes (strict self-contained ESM, both bundlers agree
  on the WGSL). Result in `S/generator/bench/results/bundle-gen-gl.json`.
- **Default WGSL path.** The WGSL app bundle contains no parser (marker check in `gl-size.mjs`).
- **GLSL compiler: ANGLE.** I used the Chromium headless shell from Playwright with
  `--use-angle=swiftshader` (WebGL 2, GLSL ES 3.00), script `validate-glsl.mjs`. naga 30 isn't
  usable: its GLSL front end rejects `#version 300 es` and combined samplers.
  - Base corpus: 223 compile, 30 fail. New corpus: 246 compile, 23 fail.
  - No shader that compiled in base fails now.
  - Failures common to both: test artifacts (a function named `main` returning float, undeclared
    raw names `palette`/`tex`, partial linker records) and arrays of arrays, which ES 3.00 lacks
    and v1 didn't reject either.
  - Failures only in the new corpus: partial records from the new linker tests.
- **Checklist P2/P3** (parser rows, `S/tests/CHECKLIST.md`). Checked on the IR parser with a
  temporary test, now removed.
  - P2: local array annotations survive (`let b: array<f32, 2> = a;`).
  - P3: `array(array(1), array(2.5))` infers `array<array<abstract-float, 1>, 2>`.
  - P2 through the **GLSL** target printed `float b[2] = a;` over an `int[2]`. ANGLE rejects it
    ("cannot convert from 'highp array[2] of int' to 'highp array[2] of float'"). Fixed in
    `ce3985c7a`: abstract arrays now convert element by element, there's a test, and ANGLE accepts
    the output.
  - Neither row has a test in `wgsirParse.test.ts`; that's the parser package's to add.

## Corpus (GLSL against `S/corpus-3/base`, byte for byte)

`compare.ts`, strict: identical 82, changed GLSL 139, kind or language 103, missing 104,
equivalent 4 (the WGSL entries), added 17. The counts are skewed because v1 recorded two resolve
records per pipeline and the IR records one.

So I paired records myself (`classify-gl.mjs`: pipeline tests pair only vertex/fragment records)
and classified each pair by the first normalization after which it matches:

| class | count |
|---|---|
| identical | 72 |
| whitespace | 23 |
| declaration order | 5 |
| parentheses | 9 |
| literal spelling | 3 |
| generated names | 3 |
| entry return blocks | 35 |
| other | 63 |
| missing | 1 (renamed test) |
| added | 17 (new tests) |

The 63 "other", reviewed by hand (`show.mjs`):

- **Each stage holds only what its entry reaches.** v1 put every declaration in both stages.
- **Helper bodies differ.** pack/unpack, remainder via `trunc`.
- **Impure struct properties** are evaluated in source order through `let`s.
- **Pointers alias without copies** (`return boid.pos;`), and stable indices aren't hoisted.
- **v1 bugs, now fixed.**
  - A raw WGSL `@vertex fn` leaked into the GLSL.
  - `return value` appeared in `void main`.
  - An empty `Boid()` constructor.
  - An int LOD in `textureLodOffset`.
- **Names.**
  - Varying declaration order.
  - `_arg_0` → `input_1`.
  - `inverseSqrt_1` → `inverseSqrt`: WGSL-reserved names are no longer renamed in GLSL.
  - `fn_1` → `fn`.
- **Errors and messages.**
  - Reserved `gl_` names now throw at flatten time: "Identifiers starting with 'gl_' are reserved
    in GLSL".
  - The multiple-samplers message changed. The `select` error now comes from the core.
  - The struct warning says `Box` instead of `struct:Box` (core).

The naga check of the candidate's WGSL entries: 0 unsupported, partial or invalid.

## Sizes (app bundle, minified / brotli, bytes)

| entry | before `f68ea99c7` | after `ce3985c7a` | delta |
|---|---|---|---|
| rolldown GL app | 322,095 / 77,370 | 368,005 / 97,388 | +45,910 / +20,018 |
| rolldown WGSL app | 180,811 / 46,131 | 200,846 / 56,191 | +20,035 / +10,060 |
| esbuild GL app | 382,427 / 94,317 | 420,457 / 114,315 | +38,030 / +19,998 |
| esbuild WGSL app | 304,406 / 75,859 | 328,200 / 87,305 | +23,794 / +11,446 |

- **What the GL package adds over the WGSL app:** 141,284 / 31,239 before, 167,159 / 41,197 after.
- **Raw WGSL functions cost the GL bundle the parser.** Measured as the difference from a build
  with `lowerRaw` stubbed (`gl-size.mjs --stub-raw`):
  - rolldown: 22,840 min / 6,158 brotli.
  - esbuild: 22,798 / 6,648.
  - So about half of the GL-over-WGSL growth is the parser. The rest is the printer and passes
    replacing a generator subclass that reused the WGSL generator.

## Timing (300 functions in call chains of 10, all roots; GLSL)

15 interleaved rounds of 20 each, medians per round, p10/p50/p90. Measured before the last
fast-forward; the merge changed nothing on this path. v1 overflowed its stack on one chain of 300,
hence the chains of 10.

- **resolve, two runs.**
  - Run 1: v1 9.07/9.32/10.29 ms, IR 8.60/9.18/10.21 ms; paired difference −10.7/−1.6/+6.1%.
  - Run 2: v1 9.83/11.30/12.10 ms, IR 9.95/10.93/11.99 ms; paired difference −15.7/+1.3/+12.5%.
  - That is a tie within the noise.
- **GLSL flatten alone:** 4.80/5.26/5.78 ms. The lowering is 3.39/3.63/3.95 ms of that. The WGSL
  flatten of the same module takes 0.86/0.95/1.10 ms.
- **Per pass:** lowerRaw 0.41, lowerEntryIo ~0, pairTextureSamplers 0.83, removePointers 0.82,
  lowerGlslBuiltins 0.93 ms. Each walks the whole module.
- **Output size:** 302 functions both ways; v1 71,443 bytes, IR 69,079 bytes.

## Hurdles

- **Passes copy declarations, so the linker lost them.** It threw "The target did not return a
  record for a generated declaration".
  - Fix: every pass returns its copies, the target composes them, and records are reported under
    the originals.
  - Raw WGSL needed the same from `lowerRaw` (an optional `origins` map).
- **Entries got copied by later passes.** The target finds entries again from the lowered roots'
  stage attributes instead of keeping the first references.
- **Conversions.** Same-type conversions had to be elided (`ivec2(ivec2(…))`, `vec4(position)`).
  References to abstract declarations had to convert when their context wants another type
  (`clamp(int, float, float)`). For arrays this needs the element-by-element form.
- **Samplers from `rawCodeSnippet`.** They arrive as external names or raw expressions, not
  variables, so pairing keys by name and text too.
- **console.log under GL** produced nothing. The core's null log generator now returns a
  `/* console.log() */` raw expression for non-WGSL languages, and the GLSL printer warns once
  with v1's message.
- **Merging.** `rerere` was shared between worktrees. Both of my merges ran with it off, and I read
  my files' diffs afterwards: clean.

## Changes outside my files

- `packages/typegpu/src/internal.ts` (+17/−1, `19ffbfef9` and later). Exports for `~internal`: the
  wgsir namespace, typing, `sourceOf`, `entryPointOf`, `flattenWith`, `describeIrNode`,
  `FlattenState`, `lowerRaw`, `resourceNode`, the passes, and the types `PrintContext`,
  `NamingRules`, `FlattenedDeclaration`.
- `packages/typegpu/src/tgsl/consoleLog/logGenerator.ts` (+8/−3, `5843d1dce`). For non-WGSL
  languages, the null generator returns a raw comment expression; WGSL behavior is unchanged.
- `packages/typegpu/src/wgsir/lowerRaw.ts` (+10/−1, `b0526ff2e`). An optional `origins` parameter
  that records which parsed declaration replaced which raw one.

## Blocked by another package

Nothing. `it.todo('links a GLSL function reading storage under its original identity')` waits for
the GLSL storage lowering, which isn't on this base.

## Left undone

- **Arrays of arrays** aren't rejected with a clear error. ES 3.00 has none, and ANGLE reports
  them; v1 didn't reject them either.
- **One walk instead of three.** Fusing the `Rewriter` walks of `pairTextureSamplers`,
  `removePointers` and `lowerGlslBuiltins` would save about 1.6 of the 3.6 ms lowering on the
  300-function module.
- **The `'item'` IO hint.** Entry IO keeps the default hint for unnamed IO; names like `input_1`
  instead of v1's `_arg_0` follow from it.
- **Timing** wasn't repeated after the final fast-forward.
- **P2/P3 tests in `wgsirParse.test.ts`** (parser package).

## Where the contract, the decisions or the work package was wrong

- **"Passes as copy-on-write rewrites" was missing a requirement.** Each pass also has to report
  its copies, because the linker keys records by node identity. That map is now part of each
  pass's result, plus `Rewriter.declarations()`.
- **Raw WGSL doesn't stay in the parser package.** Raw code under GL has to go through
  `lowerRaw`, so the parser is in every GL bundle that has a raw WGSL function (about 6 KB
  brotli). The WGSL path stays parser-free.
- **The byte-for-byte corpus can't line up for pipelines.** v1 recorded two resolve records per
  pipeline and the IR one, so `compare.ts` counts 104 missing and 103 kind changes for what are
  mostly matching shaders. I added pairing and classification on top.
- **naga isn't a GLSL ES 3.00 validator** (see Checks); ANGLE was the usable one.
- **"Text of v1 messages" doesn't carry over:** some messages now come from the core (`select`,
  struct warnings).
