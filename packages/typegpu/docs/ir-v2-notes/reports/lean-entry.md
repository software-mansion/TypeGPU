> Copied from the task's scratch folder. Links to logs and scripts point at files that stayed there.

# Lean entry: report

Branch `ir-v2-lean-entry`, from 023dc4115. Head 47013514c. Not pushed.

| | app min | app brotli | resolve min | resolve brotli |
| --- | ---: | ---: | ---: | ---: |
| 023dc4115 | 306,010 | 81,938 | 163,620 | 48,540 |
| 47013514c | 302,977 | 81,266 | 163,366 | 48,472 |
| change | −3,033 | −672 | −254 | −68 |

Source: 11 files, +247 −319 lines, measured over 023dc4115..613d664f8. The last commit puts back 3 lines of fnCore.ts.

Each shell on its own, from a one-line import (`console.log(tgpu.<x>)`) through Rolldown:

| | before min / brotli | after min / brotli |
| --- | ---: | ---: |
| `tgpu.vertexFn` | 65,494 / 20,243 | 62,317 / 19,356 |
| `tgpu.fragmentFn` | 65,506 / 20,223 | 62,423 / 19,426 |
| `tgpu.computeFn` | 64,940 / 20,038 | 62,219 / 19,341 |
| `tgpu.fn` | 54,567 / 17,034 | 54,582 / 17,080 |

## 1. What changed

- **The render pipeline reads automatic IO off the entry nodes it already resolved** (known case 1). For automatic
  entry functions it used to walk the generated module again (`entryPointOf` from `wgsir/entryIo.ts` in an
  `onGenerated` hook) to recover the locations. Now `$resolve` takes them from the `FnDecl`s it gets from
  `ctx.resolve(autoFn)`: the vertex input locations from the parameters of the auto input struct, the fragment
  output location from the return attributes or the return struct's members. `wgsir/entryIo.ts` leaves the app
  bundle. It stays in the source because the JS target, `internal.ts` and the parser tests still use it.
- **One implementation for the three shells** (known case 1). `tgpuVertexFn`, `tgpuFragmentFn` and `tgpuComputeFn`
  each had their own copy of the same object: `$uses`, naming, `toString`, `$resolve`, the template strip, the
  `createFnCore` call. That copy is now `entryShell` in the new `core/function/entryFn.ts`. Each stage gives only an
  `EntrySignature`: how its return type and separated inputs follow from the context and the name. Generated code is
  the same, names included (`<name>_Output`, `<name>_Input`).
- **Entry IO checks that WGSL repeats are development-only** (known case 4). See section 3.
- **Wording-only checks and unreachable throws** (known case 3, partly). A string handed to `resolve` gets its
  explanation in development only. An automatic IO name clash is development-only. Internal errors of the item
  stack and a missing vertex input location are `invariant`s. `entry.ts` no longer checks for a missing workgroup
  size, since `createFnCore` already rejects it with its own message before generation starts.
- **A shell alone no longer bundles AutoStruct**. `entry.ts` recognised automatic structs with `instanceof
  AutoStruct`, which pulled the class (2.9 kB) into every program with a shell. It now checks the `type` tag, and
  `ioAttributesOf` moved from `autoStruct.ts` to `ioSchema.ts`.
- Clean-up: unused type imports after the shell merge, formatting.
- The raw string path of `createFnCore` is back as it was (see section 7).

Known cases that I left alone, and why:

- **Case 2, reachable resources walk**: not done, see section 5.
- **Case 3, the context**: the bigger simplification broke two tests that assert behaviour. See sections 4 and 5.
- **Case 5, constants, variables, declare, slots, buffer usages**: they already only describe themselves. Each hands
  an IR node or a binding use to the generator, and none has its own generation code. `tgpu.fn` alone measures +15 min and
  +46 brotli, which is about the noise of brotli; its own files are unchanged. Its size is `callTyped`, `rawSource`, `dualImpl` and the generator. The raw part belongs to
  ir-v2-lean-raw, and the rest is the code a function needs to be called and generated.
- **Case 6**: live entry parameters and discarded values are fine, as the brief said. I made no change there.

## 2. Steps

Sizes are as measured right after each commit. Lines are source lines added and removed by the commit.

| commit | what | app min | app brotli | resolve brotli | lines |
| --- | --- | ---: | ---: | ---: | --- |
| 023dc4115 | base | 306,010 | 81,938 | 48,540 | |
| 4fe5aa75c | pipeline reads auto IO off the entry nodes | 305,397 (−613) | 81,771 (−167) | 48,540 | +26 −34 |
| 035419ae3 | one implementation for the three shells | 304,712 (−685) | 81,752 (−19) | 48,540 | +112 −206 |
| 9b74cc0b1 | entry IO checks that WGSL repeats are DEV-only | 303,412 (−1,300) | 81,359 (−393) | 48,540 | +65 −43 |
| 640402cb4 | wording-only checks, unreachable throws | 302,969 (−443) | 81,288 (−71) | 48,419 (−121) | +22 −19 |
| 4f8daa10c | a shell alone no longer bundles AutoStruct | 302,962 (−7) | 81,266 (−22) | 48,419 | +21 −11 |
| 613d664f8 | unused type imports, formatting | 302,962 | 81,266 | 48,419 | +9 −14 |
| 47013514c | raw string path of createFnCore as it was | 302,977 (+15) | 81,266 | 48,472 (+53) | +2 −3 |

Commit 035419ae3 saves little brotli because the three copies compressed well against each other. It is still
94 lines less to read. Commit 4f8daa10c does little to the app, because the app has automatic entry functions and
needs AutoStruct anyway. It is for programs that use shells only: about −1.9 kB min and −0.5 kB brotli for
`tgpu.computeFn` alone. Resolve brotli at 47013514c measured 48,472 twice. It is +53 B over the commit before, for 15 minified bytes;
see section 7.

## 3. Behind `DEV`

Every gate is `if (DEV)` around code or a module-level function reached only from inside it. I checked the minified
app bundle: none of the gated messages is in it. How confirmed: I ran the test that covers each case in production
mode, wrote out the WGSL it generates (the validator hook off, as in an app), and ran Naga 30.0.1 on it. Those files
are in `<W>/prod-dump/`, the hand-written cases in `<W>/naga/`
(`<W>` = `/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-f045c12c-e0efcda697110978/bfb64938-508c-4322-ab69-6dc101bd2ba2/scratchpad`).

| what (where) | production behaviour | how confirmed |
| --- | --- | --- |
| two entry parameters with the same builtin (`checkEntryIo`, `tgsl/gen/entry.ts`) | WGSL generated, shader module fails | Naga on `prod-dump/F35.wgsl`: "Entry point compute at Compute is invalid, Argument 1 varying error" |
| vertex output without `position` (`checkEntryIo`) | same | Naga on `prod-dump/F36.wgsl`: "Entry point vertex at Vertex is invalid" |
| automatic output returned next to values of another type (`checkSingleReturnType`, `entry.ts`) | same | Naga on `prod-dump/mixed.wgsl`: "Returning Some(Handle([0])) where Some([1]) is expected" |
| two IO members at one location (`withLocations`, `core/function/ioSchema.ts`) | same; for vertex inputs WebGPU also rejects the vertex buffer layout | Naga on `prod-dump/dupLocShell.wgsl`, `prod-dump/dupLocPipeline.wgsl`, `naga/duplocfragout.wgsl`, `naga/duplocvertin.wgsl`: entry point invalid |
| two automatic IO members at one location (`AutoStruct` add, `data/autoStruct.ts`) | same | same files as the row above |
| automatic IO name clash (`AutoStruct` add) | the struct gets the member twice | Naga on `naga/dupmember.wgsl`: "redefinition of `position`" |
| integer varying without flat interpolation, vertex out and fragment in (`assertIntegerVaryingsInterpolated` in the signatures, `tgpuVertexFn.ts`, `tgpuFragmentFn.ts`) | same | Naga on `prod-dump/intVaryingOut.wgsl`, `prod-dump/intVaryingIn.wgsl`: entry point invalid |
| empty `vertexFn` output (`tgpuVertexFn.ts`) | an empty struct is generated | Naga on `prod-dump/emptyOut.wgsl`: "Type [0] 'v_Output' is invalid" |
| string passed to `resolve` (`resolutionCtx.ts`) | still throws, with the general "is not resolvable" message | production-mode test runs (rawFn, tgslFn string injection) |
| item stack internal errors (`resolutionCtx.ts`) | `invariant`: throws without the message | wording only |
| missing vertex input location (`core/vertexLayout/connectAttributesToShader.ts`) | `invariant`: throws without the message | wording only, internal |

New failures of the production-mode suite: 148 failed against the 129 of the base list. All 19 new ones are tests
that expect one of the errors above. None compares generated code.

| test | gate |
| --- | --- |
| `internal/renderPipeline.test.ts` > locations throws when fragment in duplicates locations | duplicate locations |
| `internal/renderPipeline.test.ts` > locations throws when fragment out duplicates locations | duplicate locations |
| `internal/renderPipeline.test.ts` > locations throws when vertex in duplicates locations | duplicate locations |
| `internal/renderPipeline.test.ts` > locations throws when vertex out and fragment in mix up locations | duplicate locations |
| `internal/renderPipeline.test.ts` > locations throws when vertex out duplicates locations | duplicate locations |
| `renderPipeline.test.ts` > resolve throws when a fragment shell input has an integer without interpolation | integer varyings |
| `renderPipeline.test.ts` > resolve throws when a vertex shell output has an integer without interpolation | integer varyings |
| `renderPipeline.test.ts` > correctly reports name clashes in fragment in | name clash (in tests the validator hook reports the repeated member) |
| `renderPipeline.test.ts` > correctly reports name clashes in vertex in | name clash |
| `renderPipeline.test.ts` > correctly reports name clashes in vertex out | name clash |
| `review-c1.entries.test.ts` > F35 rejects two live parameters with the same builtin | duplicate builtin |
| `review-c1.entries.test.ts` > F36 requires a position builtin even for nonempty vertex output | missing position |
| `tgslFn.test.ts` > throws when vertexFn with empty out | empty output |
| `rawFn.test.ts` > string injection is forbidden via direct externals | string to resolve (still throws, other message) |
| `rawFn.test.ts` > string injection is forbidden via indirect externals | same |
| `rawFn.test.ts` > string injection is forbidden via slots | same |
| `tgslFn.test.ts` > string injection is forbidden directly | same |
| `tgslFn.test.ts` > string injection is forbidden via indirect externals | same |
| `tgslFn.test.ts` > string injection is forbidden via slots | same |

The production run fixes no base failure. The timing test `names 5,000 locals in linear time` failed once in a full
production run and passed alone.

## 4. Tried, didn't pay

- **One location-assigning function** for `withLocations` and `AutoStruct`: −119 min, +29 brotli. Reverted. Patch:
  `<W>/tried-locations.patch`.
- **One base class for `AutoVertexFn` and `AutoFragmentFn`**: −153 min, +105 brotli. The class hierarchy costs more
  brotli than the copies it removes. Reverted. Patch: `<W>/tried-autoentry.patch`.
- **The context caches** (known case 3): drop the `stagedUses` identity cache of `withShaderStage`, merge the lazy
  cache into the item cache, and make the `reachableResources` loop simpler. App −201 min, −123 brotli. Resolve
  brotli +62. It broke two tests:
  - `review-c2.link.test.ts` > replaying a fixed binding records a single use per stage. The identity cache is what
    keeps one use per stage.
  - `link.test.ts` > rejects two layouts with one index that are used together later. The layout order in the error
    message comes from the source-order walk.

  Reverted. Patch: `<W>/tried-context-caches.patch`. Section 5 has the decision this needs.
- **Workgroup size checks behind DEV**: kept in production. `createFnCore`'s check also stops `[]`, `[64, undefined]`
  and arrays longer than three, which would otherwise generate valid WGSL (`(1, 1, 1)`, `(64, 1, 1)`, the first three
  values). Naga rejects the others (0, −1, 1.5, NaN, Infinity, 2^32), but one check covers all of them, so I left it
  whole.

## 5. For the maintainer to decide

- **Reachable resources through discovery** (known case 2). The flatten `Discovery` already walks everything a
  module reaches, so `reachableResources` could read the bindings off it. That needs `Module`, `flattenWith` and the
  validator to carry discovered bindings out, which are SHARED files. It also does not fit every target: the GLSL
  target flattens lowered copies and filters by stage, and the JS target lowers first. In those, what discovery sees
  is not what the pipeline binds. I didn't do it. Estimated 400–650 B, if someone wants a per-target hook.
- **The context caches** (section 4). They are worth −123 brotli only if one use per stage may be recorded more
  than once on replay, and the layout clash error may name the layouts in another order. Both are behaviours that
  tests pin today.
- **Duplicate pinned groups** stays in production. Without it the shader is valid and reads the wrong data.
- **AutoStruct `isComplete`** (F33) stays. Without it a member is silently dropped.
- **Duplicate key and missing property checks** for structs stay. A zero-argument constructor is valid WGSL, so
  without them the program is valid and wrong.
- **`$uses`, immediates and buffer address-space checks** stay: each stops a program that would otherwise run.
- **`wgsir/entryIo.ts`** no longer reaches the app bundle. It is still used by the JS target and the tests, and it
  belongs to ir-v2-lean-print, so I left it.

## 6. What must hold

All at 47013514c unless noted.

| check | result |
| --- | --- |
| corpus byte-identical (seeded capture, `diff -r` against the base capture) | identical after every commit (c1, c3, c4, c5, c6, 613d664f8, 47013514c; c2 together with c3) |
| development suite | 415 files; 5,406 passed, 0 failed, 1 expected fail, 2 skipped, 1 todo |
| production-mode suite | 5,259 passed, 148 failed: the 129 of the base list and 19 new ones, all in section 3 |
| `pnpm run test:types` | clean |
| `pnpm run test:style` | clean (it was not at 4f8daa10c: unused type imports, fixed in 613d664f8) |
| `pnpm run test:circular-deps` | clean |
| IR validator | zero rejections: the validator hook runs on every module in the suite, and the suite passed |
| other consumers | the linker, parser, GLSL target (typegpu-gl), JS target, validator and unplugin tests are part of the passing suite |
| resolve time | `buildwl.mjs` at 613d664f8, then `inter3.mjs`, see below |

Resolve time (Node, median, paired 10th / 50th / 90th percentile against the reference):

- Against `final`, 12 rounds: particles −4.0% (−11.2 / 2.5), procedural +7.0% (−0.2 / 21.5).
- Procedural looked worse, so I ran once more against `small` (the ir-v2-small build), with `final` alongside, 24
  rounds: particles lean-entry +3.4% (−6.9 / 34.1) and `final` +3.4% (−3.8 / 19.1); procedural lean-entry +0.2%
  (−19.4 / 7.0) and `final` −3.0% (−15.8 / 13.0).

The +7% did not repeat. `final` differs from `small` by as much as lean-entry does, so I read both runs as noise.
Allocation is the same or lower (procedural 15.65 MB against 15.77 MB). The workloads were built at 613d664f8. The
last commit only puts back one `throw`, so I did not build them again.

## 7. Hurdles, and where the brief was wrong

- **The raw string path**. Commit 640402cb4 turned the "Explicit return type is required for string implementation"
  throw in `createFnCore` into an `invariant`. That is the raw string path, which the brief gives to ir-v2-lean-raw,
  so 47013514c puts it back. It costs 15 minified bytes in the app and, by brotli's whims, 53 B of resolve brotli.
  It also keeps `invariant` out of a program that uses only `tgpu.fn`. If lean-raw has no plan for that line, the
  `invariant` form can go back in.
- **"Unify the three shells" brings bytes, not brotli**. The three copies were close enough that brotli already
  shared them: −685 min but −19 brotli. Both other unifications (section 4) cost brotli. The brotli in this branch
  came from DEV gates and from taking code out of the path altogether (commit 4fe5aa75c).
- **"Shells each grew 17 kB in tree-shake"**. They carry the generator (`entryFunction`, `rawEntry`) on purpose, so
  that a resolve-only bundle stays small. I got 2.7–3.2 kB min (0.7–0.9 kB brotli) off each (section 1, AutoStruct). The rest is the
  generator itself.
- **Reachability through discovery** is not the local change the brief implies (section 5).
- **Context, "one mechanism where two"**: `GenerationMemo`, `#capture` and the probe replay look like duplicates.
  Tests assert that they behave differently (one use per stage, layout order).
- **Flaky tests in full runs**: `wgsirFlattenState.test.ts` > names 5,000 locals in linear time, and
  `probability.test.ts`, timed out now and then in full runs and passed alone. Once a timeout left a corpus record
  missing; I captured that file alone and merged it, and the corpus was identical.
- **Seeing production output**: the suite's module hook runs the validator, which reports some of the gated cases
  before WGSL exists. To get the WGSL an app would see, my scratch test turned the hook off with
  `INTERNAL_setModuleHook(undefined)`. The scratch test was never committed.
- **`prod-base-failures.txt`** mixes path prefixes from two checkouts, so the comparison script has to normalise
  them before matching.
