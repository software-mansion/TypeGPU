> Copied from the task's scratch folder. Links to logs, bundles and scripts point at files that stayed there.

# Giving up the four imitation behaviours

Branch `ir-v2-below-imitation`, four commits on `ir-v2-small` (`fe2c9d06f`):

| Commit | Behaviour | App min / brotli | Resolve min / brotli |
| --- | --- | --- | --- |
| (start) | | 286,273 / 77,072 | 152,727 / 46,261 |
| `09c3c6df6` | Late struct names | 285,808 / 76,894 (−465 / −178) | 152,261 / 46,017 (−466 / −244) |
| `b225b7923` | Root name priority | 285,710 / 76,828 (−98 / −66) | 152,163 / 46,019 (−98 / +2) |
| `811cd22c2` | Local `const` and cast spelling | 285,248 / 76,695 (−462 / −133) | 151,702 / 45,832 (−461 / −187) |
| `84c7e5b9e` | Conservative `var` promotion | 284,814 / 76,561 (−434 / −134) | 151,268 / 45,759 (−434 / −73) |
| **Total** | | **−1,459 / −511** | **−1,459 / −502** |

The typical app is still above `main` (277,201 / 66,688): 7,613 B minified and 9,873 B brotli over.

Captures are in `<below>/imitation/<name>` (corpus) and `<name>.log`. `<name>.mapped` is the same capture with renamed
test titles mapped back to their baseline titles (`mapnames.sh`, `renames.tsv`), so the comparison pairs them. Each
`<name>.json` compares against `<lean>/print/before`. Each `<name>.delta.json` compares against the previous behaviour.
`spelling.diff.txt` and `promotions.diff.txt` hold the text diffs of every changed entry.

## The comparison baseline is not "clean"

`compare.ts <lean>/print/before <lean>/print/before` already ends with `Corpus different`: 11 entries are `record
error` (8 linker records in `typegpu-three/tests/review-b.three.test.ts`, 3 in `typegpu/tests/internal/jsTarget.test.ts`;
the WGSL record parser can't read them). Every comparison below has exactly the same 11 keys as record errors and
nothing else that is unexplained. In every comparison, `validation` is `{}`: no entry gains a Naga rejection. No
canonical rule was needed anywhere: every entry the tool accepted is `identical` or plain `equivalent` (renamed bound
identifiers). The entries it calls `different` are argued below. The GLSL entries (`typegpu-gl`, `typegpu-three`) are
byte-identical in every capture.

## Late struct names (`09c3c6df6`)

**Removed.** `structNamesOf` (`core/resolve/resolveData.ts`, 33 lines) and its imports (`AnyData`, `getName`,
`ProbeSets`). The `names` parameter of `templateNames`. `Module.structNames` (`wgsir/index.ts`). Its carry in
`wgsir/passes/rewrite.ts`. Its use in `hintOf` (`wgsir/flatten/shared.ts`) and in `generate` (`resolutionCtx.ts`). The
paragraph and the interface field in `docs/ir.md`. 87 lines out, 15 in.

**Kept.** `schemaReadProbe` and its report in `resolveData`: `std/reflection.ts` (`publicSchema`) reads it for public
reflection and log decoding. Its doc comment now says so. The `docs/ir.md` example that says a late name stays
`undefined` is now simply true.

**What a user sees.**

```ts
const S = d.struct({ x: d.f32 }).$name('Foo');
tgpu.resolve([S]);
S.$name('Bar');
tgpu.resolve([S]); // before: "struct Bar { x: f32, }"   after: "struct Foo { x: f32, }"
```

**Corpus.** 2 entries changed, both `equivalent` (struct renamed consistently). One of them only after rewriting its
test (below): the old template spelled `-> New`, which no longer exists, and Naga rejected it (`no definition in scope
for identifier: New`). With the template spelling `Old`, the two texts differ only by the bound struct name.

**Tests.**
- Deleted `tests/gen/resources.test.ts` "refreshes nested struct hints on a memo hit without mutating earlier modules".
  It only exercised `structNamesOf` and `Module.structNames`.
- Rewritten `tests/struct.test.ts` "uses the name given after an earlier resolve", now "keeps the name a struct had
  when its node was first read" (`struct Foo`).
- Rewritten `tests/struct.test.ts` "uses the name given to a nested struct after its parent was resolved", now "keeps
  the name a nested struct had when its parent was resolved". The template spells `Old`. It still covers
  `templateNames` (a template spelling a member's struct by name).
- Rewritten `tests/gen/resources.test.ts` "refreshes parameter names and registers immediates reached through cached
  code", now "keeps cached parameter names and …". It expects `struct Before` after the rename. The immediate checks
  are unchanged.

## Root name priority (`b225b7923`)

**Removed.** `Module.namePriority` (`wgsir/index.ts`). Setting it in `generateModule` (`resolutionCtx.ts`) and in the
linker (`core/resolve/link.ts`). Reading it in `flattenWith` (`wgsir/flatten/shared.ts`: names are allocated in
`order`). Remapping it in `flattenLowered` (`wgsir/passes/flattenLowered.ts`), together with the `copies` map, which
only served it. The bullet in `docs/ir.md`. 41 lines out, 26 in (mostly snapshots).

The brief's patch only touched `resolutionCtx.ts` and `shared.ts`. The linker and `flattenLowered` also set it. With
`flattenWith` no longer reading it, those were dead, so they went too.

**What a user sees.** A root that shares a hint with something it reaches takes the suffix instead of the dependency.
The perlin-noise example (a guarded compute pipeline wraps the user's `mainCompute`):

```wgsl
// before
fn mainCompute_1(x: u32, y: u32, z: u32) { … }
@compute @workgroup_size(8, 8, 4) fn mainCompute(@builtin(global_invocation_id) id: vec3u) { … mainCompute_1(id.x, id.y, id.z); }
// after
fn mainCompute(x: u32, y: u32, z: u32) { … }
@compute @workgroup_size(8, 8, 4) fn mainCompute_1(@builtin(global_invocation_id) id: vec3u) { … mainCompute(id.x, id.y, id.z); }
```

**Corpus.** 27 entries changed. 17 are `equivalent` (bound renames). 10 are `different`, all for one reason: the
comparison keeps entry-point names fixed, and here an entry point changes its name.
- `apps/typegpu-docs/.../perlin-noise.test.ts` (above).
- `tests/link.test.ts` "numbers the layouts an item uses together apart …": the 7 record sets and 2 outputs. The
  uniform `a` of layout `onlyA` now keeps `a` and the compute entry becomes `a_1` (same for `b`). The bodies, bindings,
  dependencies and the order of records are the same:
  ```wgsl
  // old: @group(1) @binding(0) var<uniform> a_1: f32;   @compute @workgroup_size(1) fn a()   { let x = s + a_1 + auto_1; }
  // new: @group(1) @binding(0) var<uniform> a: f32;     @compute @workgroup_size(1) fn a_1() { let x = s + a + auto_1; }
  ```

These are the same shaders for every TypeGPU consumer. `computePipeline.ts` creates its stage as `compute: { module }`,
and `renderPipeline.ts` creates `vertex` and `fragment` as `{ module, … }`. Neither passes `entryPoint`, so WebGPU picks
the module's only entry point for the stage and never sees the name. `tgpu.link` hands entry points out as records
(`entryPoints[].record.name`), so the new name comes with them. The tool keeps entry names fixed because a host *may*
name them. See "For the maintainer".

**Tests.**
- Rewritten `tests/link.test.ts` "commits nothing when a describe fails". `C` (hint `'A'`) calls the helper `A`. The
  helper now gets `A` and `C` gets `A_1` (the expectations swap). The test still proves the failed attempt took no
  names (otherwise they would be `A_2`/`A_3`). The comment says so.
- Rewritten `tests/internal/wgsirFlattenState.test.ts` "distinguishes an inferred call result from a type spelled or
  requested by the caller". It no longer passes `namePriority`. The root shares the hint `fetchResult` with its
  callee and now expects `fetchResult_1`. The test's subject (`inferredTypes`, `deps`) is unchanged.
- Snapshots (names only): `typegpu-geometry/tests/bake.test.ts` (2), `tests/mutabilityTracking.test.ts` (1),
  `tests/gen/functions.test.ts` (1), `apps/typegpu-docs/.../perlin-noise.test.ts` (1).

## Local `const` and cast spelling (`811cd22c2`)

**Removed.** `refersToLocalConst` and its use in `constLocal` (`tgsl/gen/statements.ts`, 23 lines). `inferredFromPeer`
and its call in `callTyped` (`core/function/callArguments.ts`, 39 lines). Nothing else read them. `recordedOrigin`,
`checkMaterialization`, `componentOf` and `isFloatScalar` all have other readers.

**What a user sees.**

```wgsl
// before                                   // after
const startCompression = 0.76;              const startCompression = 0.76;
let dd = 1f - startCompression;             const dd = 1f - startCompression;
return 3 * (1 << (level - 1u));             return 3i * (1 << (level - 1u));
return f32(half) + offset;                  return f32(half) + f32(offset);   // const offset = 1;
```

**Corpus.** 19 entries changed, all `different` (17 plain, 2 linker record sets in `tests/resolve.test.ts` "should
allow for nested use of a linker"). The tool has no rule for `let` → `const`, and its `materialization` rule covers an
abstract *float* acquiring `f32()`, not an abstract integer. Why each is the same shader:
- **`let x = e` → `const x = e`** (15 entries, counting the two linker record sets). `e` is already a const-expression (that is why the generator now makes
  it a `const`), so the value is the same. In every case the type is the same too, or the local is unused:
  `1f - edgeContrib`, `1f - startCompression`, `edgeContrib * 0.024f + zContrib * 0.17f` (f32: `1f` fixes the
  operation type, and `+`, `-`, `*` are correctly rounded in WGSL at both stages); `a + 1i`, `a|2i` (i32);
  `flag && flag_1`, `c||false` (bool); `array<i32, 2>(1i, 2i)[i]` with `const i = 0` (i32). Where the initializer is a
  bare abstract `const` (`const a = i`, `const x = COLLISION_1`, `const x_1 = y`, `const foo = boo`), the old `let`
  was i32 and the new `const` stays abstract. Every use converts it back to the same value: `return x_1` in an `-> i32`
  function, `f32(foo)` of `1`/`2`, or no use at all (`a` in array.test.ts, `x` in nameClashes.test.ts).
- **`3 * (1 << (level - 1u))` → `3i * …`** (2 entries: precision.test.ts and the circles example). A shift with a
  runtime right operand makes its abstract left operand `i32`, so the product was already `i32 * i32`. `3i` spells it.
- **`f32(half) + offset` → `f32(half) + f32(offset)`** (2 entries, `tests/review-c2.extensions.test.ts`). `offset` is
  `const offset = 1` (abstract int). Next to an `f32` it converts to `1.0f` either way.

**Tests.**
- Rewritten `tests/gen/precision.test.ts` "keeps a runtime shift concrete without suffixing its left operand or its
  peer", now "keeps a runtime shift concrete and suffixes its peer" (`return 3i * (1 << (level - 1u));`).
- Snapshots: `tests/array.test.ts` (2), `tests/minification.test.ts`, `tests/resolve.test.ts`, `tests/unroll.test.ts`,
  `tests/internal/capturedSnippets.test.ts`, `tests/tgsl/nameClashes.test.ts`, `tests/tgsl/wgslGenerator.test.ts`, and
  the circles, jelly-slider and tonemapping examples (1 each). Each diff holds only `let` → `const` or `3` → `3i`.
- `tests/review-c2.extensions.test.ts` matches `/offset = 1/` and did not need a change.

## Conservative `var` promotion (`84c7e5b9e`)

**Removed.** `$writesArgument` (`tgsl/gen/hooks.ts`) and setting it on `d.ref` (`data/ref.ts`) and `tgpu.unroll`
(`core/unroll/tgpuUnroll.ts`). `rootIdentifier`, the local `markMutated`, the `$writesArgument` check in `call`, and the
now unused `NODE` import (`tgsl/gen/calls.ts`). The loop-header check in `forOfStatement` and the `rootIdentifier` import
(`tgsl/forOfUtils.ts`). 72 lines out, 29 in (mostly snapshots).

**Kept, by design.** `refCall` (`tgsl/gen/ref.ts`) still calls `ctx.fn.markWritten(value)` before it takes an address,
so `d.ref(x)` on a local still makes it a `var` through the node-based path. `FnScope.markWritten` and
`FnScope.markMutated` stay. No case needed the syntax scan: no capture gained a Naga rejection, and no `let` has its
address taken.

**What a user sees.** An array, vector or struct that a `for...of` loop or `tgpu.unroll` only reads stays a `let`:

```wgsl
// before                                      // after
var arr = array<f32, 3>(1f, 2f, 3f);           let arr = array<f32, 3>(1f, 2f, 3f);
var res = 0f;                                  var res = 0f;
for (var i = 0u; i < 3u; i += 1u) {            for (var i = 0u; i < 3u; i += 1u) {
  let foo = arr[i];                              let foo = arr[i];
```

**Corpus.** 22 entries changed, all `different`, all `var x = init` → `let x = init` and nothing else (17 in
wgslGenerator.test.ts, 3 in unroll.test.ts, 2 in the fluid-double-buffering example). The tool has no `var`/`let`
rule. It is the same shader: the local is never assigned, never has its address taken, and is only read, through
constant indices (unroll) or a runtime index (`arr[i]`). WGSL allows indexing an array value at runtime, and Naga
accepts every one of these modules.

**Tests.** None existed only to pin this behaviour, so none was rewritten or deleted. Snapshots:
`tests/tgsl/wgslGenerator.test.ts` (17), `tests/unroll.test.ts` (3), the fluid-double-buffering example (1).

## Knock-on removals

- Late names: `ProbeSets`, `AnyData` and `getName` imports in `resolveData.ts`. The `templateNames` parameter. The
  carry in `rewrite.ts`.
- Priority: the linker's and `flattenLowered`'s copies of the field, and the `copies` map in `flattenLowered`.
- Promotions: the `NODE` import in `calls.ts`. The export of `rootIdentifier`, which `forOfUtils.ts` imported.
- Checked and kept, because they have other readers: `schemaReadProbe` (reflection), `recordedOrigin`,
  `checkMaterialization`, `typing.componentOf`, `typing.isFloatScalar`, `ir.isValueDecl`, `FnScope.lookup`.
- Tried and dropped: inlining `FnScope.markMutated` into `markWritten`, its only caller now. The corpus was unchanged,
  but the app went 284,772 / 76,645, which is −42 B minified and +84 B brotli (the same in two builds). I left it as it
  was.

## Checks

1. **Output.** Final capture (`final`) against `<lean>/print/before`: 3,587 identical, 19 equivalent (no rules), 41
   different and 9 different record sets (all argued above: 10 entry-point renames, 19 spelling, 22 `var` → `let`), the
   same 11 record errors as the self-comparison, no new Naga rejection. The final capture is identical to the
   `promotions` capture. GLSL is byte-identical.
2. **Snapshots.** I updated them one file at a time with `-u`, after checking that file's comparison, and read every
   diff. They contain only renamed functions or structs, `let` → `const`, `3` → `3i`, and `var` → `let`. Where the tool
   says `different`, I made the argument above before updating.
3. **Suite, development.** `vitest run --project='!browser'`: 415 files passed, 5,405 tests passed, 1 expected fail,
   0 failed. It was 5,406 before; I deleted one test.
4. **Suite, production.** 244 failed. That is exactly the union of `<lean>/prod-base-failures.txt` (129) and
   `<lean>/integ/prod-new.txt` (115). No failure falls outside the lists, and every listed test still fails.
   (`final.prod.json`)
5. `pnpm run test:types`, `pnpm run test:style` and `pnpm run test:circular-deps`: all exit 0 on the head.
6. **Sizes.** See the table at the top. My baseline run reproduced the brief's starting point exactly.
7. **Other consumers.** The linker, parser, GLSL target, JS target and IR validator tests are part of the green suite.
   The `apps/` example snapshots are updated as listed.

## For the maintainer

- **Entry-point names.** Without root priority, an entry point loses its plain name to anything it reaches with the
  same hint (a helper, a binding). TypeGPU's own pipelines never pass `entryPoint`, so nothing inside TypeGPU breaks.
  A user who takes `tgpu.resolve` output into their own `createComputePipeline({ compute: { module, entryPoint:
  'main' } })` would break when `main` calls a helper also named `main`. Linker users get the name from the record.
  If that matters, an entry-points-only priority is cheaper than the general one.
- **A cheaper mechanism for late names exists, but it isn't cheap enough.** I tried one: `$name` on `struct` and
  `unstruct` writes the new hint into the cached node (`node[1] = name`, through the own `'~wgsir'` value or the sealed
  map). It brings back the old texts: the base `struct.test.ts` passes, and the resources test sees `struct After`
  again. It costs +108 B minified / +123 B brotli on the app (removal saved 465 / 178), and +108 / +40 on resolve. It
  also patches a node shared by earlier modules and memoized declarations, which breaks "nodes are never patched"
  (decision 7). The deleted test, which checked that earlier modules don't change, could not hold. Not built.

## Hurdles and corrections to the brief

- I started on branch `remove-ir-v2-imitation`, not `ir-v2-small`. It pointed at the same commit (`fe2c9d06f`), so
  `ir-v2-below-imitation` branches from `ir-v2-small`'s head as intended.
- "Every entry must be identical, equivalent, or equivalent under canonical rules" cannot hold literally. The baseline
  compared with itself is already `Corpus different` (11 record errors). I used "the same record errors and nothing
  else" as the bar.
- The brief lists `schemaReadProbe` under late struct names. Public reflection (`std/reflection.ts`) reads it, so it
  stays.
- The priority patch misses the linker (`link.ts`) and `flattenLowered`, which also set `namePriority`.
- No canonical rule covers the changes three of the behaviours make: entry-point renames, `let` → `const` with a
  const-expression initializer, an explicit conversion of an abstract-int `const`, and `var` → `let` for a local that is
  never written. Each entry the tool calls `different` is argued above. A rule for each would make these comparisons
  mechanical.
- Renaming a test changes its corpus key, so it shows as missing plus added. I compared copies with the renamed titles
  mapped back (`mapnames.sh`).
- The brief's starting test count (5,406 passed) drops to 5,405 because one test was deleted.
