# ir-v2 on main 70edd1efe: report

Checkout `/Users/iwo/.t3/worktrees/wigsill/f0b4d455-e128a18c55d1fbaf`, local branch `ir-v2-main`, branched from `ffe1a478d`. Nothing was pushed. No PR or issue was touched. No subagents were used.

`<M>` below is my scratch folder `/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-f0b4d455-e128a18c55d1fbaf/fe061385-95c5-483d-aa0f-b30d04a5d9a5/scratchpad`. `<V>` is `<scratch>/v2` from the brief.

## Summary

- All five `pnpm test` commands pass on the final head. The numbers are under Checks.
- The IR validator ran on 3,056 modules in 259 of 415 test files, with 0 rejections. It is now registered in all 415 files.
- Corpus gate against `<V>/corpus-3/base`: 1,217 identical, 896 equivalent, 416 canonical, 744 accepted, 494 added, 25 unexplained.
  - 26 rows changed verdict compared with the pre-merge capture.
  - Every one is explained below by the `main` commit that changed the test or the behaviour.
  - I added no ledger rows, as the brief asked. `check.py` therefore exits 1 on those 25 rows.
- Naga rejects nothing it accepted before.
- Resolve entry, esbuild brotli: 90,589 → 91,171 (+582). Rolldown brotli: 60,246 → 60,213 (−33).
- Data entry, esbuild brotli: 11,271 → 11,100. Rolldown brotli: 10,590 → 8,875.
- Resolve time is within noise once both run orders are measured: about +2%.
- The `tgpu.simulate` removal is in two commits of its own, `8cfb80eed` (tests) and `fab0e3d2d` (source).

## Commits (oldest first)

| Commit | What |
|---|---|
| `57c1e6436` | Merge `feat/ir-scaffold` (main `70edd1efe` + 5 scaffold commits), the textual resolution of the 47 conflicts. |
| `3983ca33c` | Port a2ae68ef6: `atomicStoreMin`/`atomicStoreMax` on `atomic<vec2u>`. |
| `0158732a3` | Port 2083f3cf2: template literals in `console.log`. |
| `ec155fe93` | Port 54aa85bad: using the whole entry input as a value throws. |
| `28ced0dfb` | Port 239f79ded + 148506ab0: argument errors name the culprit types; `firstLeadingBit`, `dot` and `textureStore` reject bad arguments. |
| `f674a7fc5` | Port 0616742b7: snapshot only, the IR already ignored inherited properties. |
| `696adcfc9` | `@typegpu/geometry` tests from main c96f4da21, snapshots updated where equivalent. |
| `bfc29b284` | vaporrave, probability and mesh-primitives example snapshots, updated where equivalent. |
| `815413342` | Port d34b7cf20: vertex inputs keep their location; checked against `MAX_VERTEX_ATTRIBS`. |
| `66faf6889` | Port 2052407c0 + 8bd5334bf: GLSL entry functions are `main`; only a stage declares them. |
| `7e9053237` | Port c11cef31e: no struct name inference in raw WGSL headers. |
| `7a17c43c3` | Port 70edd1efe: `struct.test` uses `d.WgslStruct`. |
| `4dff5fca1` | oxfmt on the five files the merge and the ports left unformatted. |
| `8cfb80eed` | Simulate removal (1/2): tests without `tgpu.simulate`. |
| `fab0e3d2d` | Simulate removal (2/2): execution modes are a string, not state objects. |
| `f9d6e080a` | docs: `ir-generation.md` notes template literals, the entry input, and GLSL `main` naming. |
| `1ae52f025` | `@typegpu/geometry`'s test project (new from main) gets the IR validator setup file. |
| `971f49a20` | `GATE: ir-v2 on main 70edd1efe, all checks pass` (empty). |

The merge commit does not type-check or build on its own. `main`'s text merged cleanly into `std/atomic.ts` and `tgsl/generationHelpers.ts` (old-generator helpers without their imports), and commits 2 and 3 replace it. The brief allows a merge commit that fails tests. To measure the merge's bundle size and time, I added the two missing imports outside the branch.

## The 47 conflicts

1. `apps/typegpu-docs/src/content/docs/apis/utils.mdx`: main's new "Type guards" section, then ir-v2's "Linking several modules". Main's "Shared resolution namespaces" heading is dropped, because ir-v2 removed namespaces.
2. `apps/typegpu-docs/tests/individual-example-tests/vaporrave.test.ts`: main's version (main changed the example). The snapshots were later updated as equivalent in `bfc29b284`.
3. `packages/typegpu-gl/src/glslGenerator.ts` (DU): deleted; ported in `815413342` and `66faf6889`.
4. `packages/typegpu-gl/src/tgpuRootWebGL.ts`: ir-v2's imports and pipeline plus main's `CanvasPresenter` and `createStandInRoot` (53390fe22). The pipeline gets `(gl, program, glsl, offscreen, presenter, vao)`. The vertex-attribute check comes in `815413342`.
5. `packages/typegpu-gl/tests/glslGenerator.test.ts`: ir-v2's.
6. `packages/typegpu-gl/tests/textureSamplerPairing.test.ts`: ir-v2's.
7. `packages/typegpu-gl/tests/textureSampling.test.ts`: ir-v2's.
8. `packages/typegpu-gl/tests/uniforms.test.ts`: hand-merged to main's `main` → `main_1` rename in ir-v2's text.
9. `packages/typegpu/docs/ir.md` (AA): ir-v2's.
10. `packages/typegpu/skills/typegpu/references/advanced.md`: `~unstable` "holds `declare`, `rawCodeSnippet` and `immediateVar`". No namespace, no simulate.
11. `packages/typegpu/src/core/buffer/bufferBinding.ts`: ir-v2's, without the `schemaCallWrapper` import. Main's removal of `simulateMode` merged cleanly.
12. `packages/typegpu/src/core/function/entryInputRouter.ts` (DU): deleted; ported in `ec155fe93`.
13. `packages/typegpu/src/core/function/fnCore.ts`: ir-v2's. The `FnExternals` `args` → `in` rename from c11cef31e merged cleanly.
14. `packages/typegpu/src/core/function/tgpuFn.ts`: ir-v2's.
15. `packages/typegpu/src/core/resolve/externals.ts`: ir-v2's, with `fnExternals.args` → `fnExternals.in`.
16. `packages/typegpu/src/core/root/rootTypes.ts`: the `'~unstable'` Pick is `createCommandEncoder | createRenderBundleEncoder | nameRegistrySetting | target`; main removed `pipe`/`with`.
17. `packages/typegpu/src/core/simulate/tgpuSimulate.ts` (UD): deleted, as main did.
18. `packages/typegpu/src/data/atomic.ts`: main's imports (`Atomic, I32, U32, Vec2u`).
19. `packages/typegpu/src/data/matrix.ts`: ir-v2's.
20. `packages/typegpu/src/data/numeric.ts`: ir-v2's.
21. `packages/typegpu/src/data/unstruct.ts`: main's (adds `isRuntimeSized`, 2310e8478).
22. `packages/typegpu/src/data/vector.ts`: ir-v2's.
23. `packages/typegpu/src/data/vertexFormatData.ts`: ir-v2's.
24. `packages/typegpu/src/data/wgsirNode.ts` (AA): ir-v2's.
25. `packages/typegpu/src/internal.ts`: ir-v2's.
26. `packages/typegpu/src/resolutionCtx.ts`: ir-v2's.
27. `packages/typegpu/src/std/atomic.ts`: ir-v2's. Main's old-generator `atomicStoreMin/Max` text, which merged in cleanly, was rewritten in `3983ca33c`.
28. `packages/typegpu/src/std/bitcast.ts`: the deprecated `bitcastU32toF32`/`U32toI32`/`F32toU32` are removed (2dba6de10), with their unused imports.
29. `packages/typegpu/src/std/bufferView.ts`: ir-v2's, plus main's `isRuntimeSized` check.
30. `packages/typegpu/src/std/environment.ts`: `getTargetShaderLanguage` is a pure `comptime` that reads `targetLanguageSlot`. Main dropped the simulate branch, and there is no `getExecMode` import.
31. `packages/typegpu/src/std/extensions.ts`: ir-v2's, with main's message ("cannot be called directly, only during shader generation").
32. `packages/typegpu/src/std/numeric.ts`: ir-v2's; behaviour ported in `28ced0dfb`.
33. `packages/typegpu/src/std/operators.ts`: ir-v2's; behaviour ported in `28ced0dfb`.
34. `packages/typegpu/src/std/texture.ts`: ir-v2's; the `textureStore` check is ported in `28ced0dfb`.
35. `packages/typegpu/src/tgpuUnstable.ts`: only `declare`, `immediateVar` and `rawCodeSnippet` remain. The deprecated aliases (70edd1efe), simulate and namespace are gone.
36. `packages/typegpu/src/tgsl/consoleLog/logGenerator.ts`: ir-v2's. Template literals are ported in `0158732a3`.
37. `packages/typegpu/src/tgsl/conversion.ts` (DU): deleted; its changes are ported in `28ced0dfb`.
38. `packages/typegpu/src/tgsl/shaderGenerator.ts` (DU): deleted.
39. `packages/typegpu/src/tgsl/wgslGenerator.ts` (DU): deleted; template literals (`0158732a3`) and smallest i32 (already agreed, see below) were ported.
40. `packages/typegpu/src/types.ts`: ir-v2's. Main's clean merge removed `SimulationState` and `'simulate'`. Main's `FunctionArgument.ioSchemaKey` is removed in `815413342`.
41. `packages/typegpu/src/wgsir/index.ts` (AA): ir-v2's, plus the scaffold's `atomicKind` comment for `atomic<vec2u>`. The node type already existed.
42. `packages/typegpu/tests/autoname.test.ts`: moved out of `tests/internal` by main 2f6541a29. Main's content, with ir-v2's imports (`getName` from `typegpu/~internal`, `unstable_linker`).
43. `packages/typegpu/tests/internal/externals.test.ts`: ir-v2's imports. The "automatic externals" describe is removed, as main removed it in c11cef31e.
44. `packages/typegpu/tests/internal/wgsir.test.ts` (AA): ir-v2's.
45. `packages/typegpu/tests/rawFn.test.ts`: 'replaces references when one struct is named in wgsl' is dropped (main removed it in c11cef31e). ir-v2's own tests are kept and adapted in `7e9053237`.
46. `packages/typegpu/tests/std/numeric/intdiv.test.ts`: main's (main's messages, ported in `28ced0dfb`).
47. `packages/typegpu/tests/wgsir.test.ts` (AA): ir-v2's, plus the `d.atomic(d.vec2u)` node expectation from the scaffold.

## What was ported per main commit, and where

- **4447a8c5e** (remove `tgpu.simulate`): taken by the merge (conflicts 11, 17, 30, 35, 40). ir-v2's own leftovers are removed in `8cfb80eed` and `fab0e3d2d`; see the simulate section.
- **2083f3cf2** (template literals in `console.log`): `tgsl/gen/templateLiteral.ts` is new: a `TemplateLiteral` box of its parts, whose value is known when every part is.
  - `tgsl/gen/expressions.ts` has `templateLiteral()`, and `tgsl/gen/generator.ts` dispatches `NODE.templateLiteral`.
  - `tgsl/consoleLog/logGenerator.ts` flattens template boxes into separate arguments.
  - `TemplateLiteralExpression` is removed from `tgsl/generationHelpers.ts`.
  - The four new `consoleLog` snapshots were updated as equivalent-canonical.
- **148506ab0 + 239f79ded** (argument errors): `std/signatures.ts` has `unsupportedTypes()`, which names the culprit types or says the types "cannot be used together", and `unifyRestrictedSignature()`.
  - `core/function/signatureFamilies.ts` wraps `add`/`mul`/`div` in `arithmetic()`. Errors read "Cannot apply operator to X and Y: …". `div` is restricted to floats.
  - `core/function/callArguments.ts` turns a string argument into the "has no shader representation" error after overload selection.
  - In `std/numeric.ts`:
    - float reductions report `unsupportedTypes`
    - `dot` unifies over float, i32 and u32 vectors and throws main's exact message
    - `firstLeadingBit` uses the integer signature
    - `intdiv` lists `i32, u32, abstractInt`
  - `std/texture.ts`: `textureStore` throws a `WgslTypeError` on `'read'` storage textures.
  - The `dot` and `firstLeadingBit` snapshots changed in parentheses only.
- **2310e8478** (reject runtime-sized unstructs): merged cleanly (conflicts 21, 29); main's tests pass.
- **a2ae68ef6** (`atomic<vec2u>`): `std/atomic.ts` has `atomicStoreMin`/`atomicStoreMax` as `dualImpl`s over `atomic<vec2u>`. Scalar atomics reject it with main's message.
  - The `enable atomic_vec2u_min_max` directive was already on the IR (scaffold).
- **275a2d3d2** (buffer regions): merged cleanly (data layer); tests pass.
- **0616742b7** (inherited properties): the IR already used own properties. Only `function.test.ts`'s snapshot changed, in parentheses only.
- **b37fc7ecd** (smallest i32): no change needed. `wgsir/flatten/wgsl.ts:243` already prints `i32(-2147483648)`, and main's `numeric.test.ts` "smallest i32" snapshot passes unchanged.
- **7f59f142a, b07adc507** (pure annotations): merged cleanly. `getTargetShaderLanguage` keeps `/* @__PURE__ */`.
- **c11cef31e** (no struct name inference): `core/resolve/rawSource.ts` `aliases()` binds a header type only where it spells the struct's own name. That is the case main still resolves (its header check compares the spelled name with the resolved one).
  - `tgsl/gen/raw.ts` adds "They are different types with the same name" to the mismatch error.
  - ir-v2 tests that existed only for inference are removed (listed in the commit). Tests that used inference in passing get `$uses`.
  - `ir.md` and `ir-generation.md` are updated.
  - Removing every binding broke main's own `function.test` ('preserves nominal struct identities…') and 39 ir-v2 tests, so own-name binding stays.
- **2dba6de10, 58e0c7044, 2289d41dc, 70edd1efe** (removals): bitcasts (conflict 28), `bufferUsage` types and `writePartial` merged cleanly.
  - `rootTypes` and `tgpuUnstable` are conflicts 16 and 35. `struct.test` is fixed in `7a17c43c3`.
  - No ir-v2 references to the removed APIs remain (tsc is clean).
- **54aa85bad** (`EntryInputRouter`): `tgsl/gen/functions.ts`. The entry-input parameter is a Proxy over a `wholeInput` whose `[$resolve]` throws main's `WgslTypeError`. Field reads and destructuring still work.
- **7f10f53de** (guarded pipelines, tree-shaken infix): merged cleanly (`core/root/init.ts`); its tree-shaking test passes.
- **2052407c0, 8bd5334bf** (GL `main`, declarations named): in `typegpu-gl/src/glsl/printer.ts`, `main` is always reserved.
  - `glsl/target.ts` prints a stage's entry function as `main`. Without a stage, it leaves entry functions and their IO variables out.
  - `declarations.test.ts` is adapted to ir-v2's linker (no namespaces).
- **d34b7cf20** (vertex input locations): `glsl/target.ts`'s `GlslProgram.vertexInputs` (name, location, type) comes from the lowered IO. `tgpuRootWebGL.ts` checks it against `MAX_VERTEX_ATTRIBS`.
  - `vertexInputs.test.ts` is adapted to IR type nodes.
  - Main's `entryFnIoSchemaKey.test.ts` is removed with `FunctionArgument.ioSchemaKey`. It subclassed `WgslGenerator` through `unstable_shaderGenerator`, which ir-v2 removed. Its behaviour (an aliased destructured input keeps its schema key) is asserted by `vertexInputs.test.ts` 'records destructured inputs under their schema key, not their alias'.
- **53390fe22** (presenter): conflict 4.
- **26b847dc5** (unplugin obfuscation): merged cleanly; tests pass.
- **c96f4da21** (geometry 3D mesh, not in the brief's list): its tests hold old-generator text. Snapshots updated as equivalent in `696adcfc9`. Its new vitest project lacked the validator setup file (`1ae52f025`).
- **8140c65cf, db2e6f1a8, 020289652** (vaporrave, probability): example snapshots updated where equivalent (`bfc29b284`).
  - vaporrave resolves its catch-all bindings in a different order, so `memoryBuffer` and `sphereParamsUniform` swap bindings 1 and 2. The layout is built in the same order, so the program is consistent.

## What the removal of `tgpu.simulate` changes

### Workarounds removed, with their place on `ffe1a478d`

From main 4447a8c5e, taken by the merge:

- `core/simulate/tgpuSimulate.ts` (94 lines): the API itself.
- `types.ts:181-199`: simulate-mode docs and `'simulate'` in `ExecMode`. `types.ts:209-229`: `SimulationState` (buffers, private and workgroup var maps) and its place in `ExecState`.
- `tgsl/makeDereferenceable.ts:65-70` and `:89-100`: the simulate branches of the `$` getter and setter, including the fallback to the normal setter. `:139-143`: the deprecated `simulateMode` option.
- `core/buffer/bufferBinding.ts:163-178`: buffer usages read and write the simulation's buffer map.
- `core/variable/tgpuVariable.ts:121-132`: private and workgroup vars lazily initialized in the simulation's var maps. `:137-145`: error messages pointing to `tgpu.simulate()`.
- `std/environment.ts:59`: `getTargetShaderLanguage` returned `undefined` under simulate. It is now a plain `comptime` read of `targetLanguageSlot`.
- `std/extensions.ts:11`: message pointing to simulate.
- `tgpuUnstable.ts:6`: the export.

On ir-v2, beyond main (`fab0e3d2d`):

- `types.ts:201-207,229`: `NormalState`/`CodegenState` classes and the `ExecState` union. These were state objects only because simulate needed a mode that carried state. The mode is now the string `'normal' | 'codegen'`.
- `execMode.ts:58-61`: the shared `topLevelState` object. `getExecMode()` returns `resolutionCtx?.mode ?? 'normal'`.
- `resolutionCtx.ts:165-193`: the mode stack holds strings, and `pushMode('normal' | 'codegen')` builds no object. Callers in `callArguments.ts`, `accessor.ts` and `schemaCalls.ts` follow.
- `makeDereferenceable.ts`: the `switch` over `mode.type` with `assertExhaustive` becomes one codegen-or-normal branch.

Tests (`8cfb80eed`):

- `fix-d.pointers.test.ts:15-29`: `threeWays` is now `twoWays` (direct call and generated JavaScript).
- `internal/jsTarget.test.ts:33,50`: the simulate oracle is dropped.
- `fix-d.hoisting.test.ts:41-43` and `fix-d.copies.test.ts:36-37`: `expectSameAsSource` compared `compileToJs` with simulate. Those functions use private variables, which a direct call can't run.
  - The values simulate gave are now `toMatchSnapshot()` values in `tests/__snapshots__/fix-d.{hoisting,copies}.test.ts.snap`, recorded on `ffe1a478d`, where each equalled the generated JavaScript.
  - One recorded value was wrong. Simulate wrote into a private variable's initial value, so an earlier simulation in the file leaked into a later one ('assigns with += on a swizzle of an element chosen by a variable' gave 11). The generated JavaScript, compiled after it, read the same polluted initial value. I wrote 10, worked out by hand from the source.
- `fix-d.hoisting.test.ts:486-487`: the 1203 comment is gone. The value is kept, with "`pairs[0].a` (2) times `b` (1 + 5)".

Main's own simulate tests went with 4447a8c5e (`simulate.test.ts`, parts of `bufferBindings`, `variable`, `comptime`, `environment`, `tgslFn`). No `review-d.*` or `gen/*` test used simulate on `ffe1a478d`.

### Lines and bytes, measured for that step alone

Lines in `src`:

- Main's step on pre-merge ir-v2: about +16 / −207. The diff counts are +9 / −177 for `tgpuSimulate.ts`, `types.ts`, `makeDereferenceable.ts` and `tgpuVariable.ts`. Main's own counts add +7 / −30 for the five hand-resolved files (`bufferBinding.ts`, `resolutionCtx.ts`, `environment.ts`, `extensions.ts`, `tgpuUnstable.ts`).
- ir-v2's step (`fab0e3d2d`): +27 / −64 in 7 files.
- Tests (`8cfb80eed`): +16 / −34 in tests, plus 64 snapshot lines.

Brotli bytes, with minified bytes in parentheses:

| Step | esbuild resolve | esbuild data | Rolldown resolve | Rolldown data |
|---|---|---|---|---|
| main's removal applied to `ffe1a478d` (worktree `<M>/simtry`, not on the branch) | −377 (−1,638) | 0 | −192 (−545) | 0 |
| ir-v2's removal (`4dff5fca1` → `fab0e3d2d`) | −157 (−213) | −44 (−47) | −97 (−217) | −17 (−63) |

### What got simpler

- There is one mode axis with two values, and no state rides on it. A `$` access asks only "am I generating?".
- No resource keeps a second, CPU-side store keyed by the simulation. Variables, buffers and accessors have just a codegen behaviour and a plain-JS behaviour, which mostly throws.
- `getTargetShaderLanguage` is a plain slot read.
- No test relies on an oracle that runs the source under a fake GPU state. The JS-target tests compare the generated JavaScript with the direct call, and for private-variable programs with pinned values.
- No generator branch in `tgsl/gen/*`, `core/function/*` or `core/resolve/*` distinguished simulation on `ffe1a478d`, so nothing there changed.

### What remains only because a GPU function can be called as plain JavaScript

- The `'normal'` mode itself and `pushMode('normal')` in comptime calls, accessors and schema calls (`callArguments.ts:250`, `accessor.ts:152`, `schemaCalls.ts:57`, `resolutionCtx.ts:390`). JavaScript evaluated during generation (comptime, lazy, schema calls) needs to see plain values.
- `normalMode` getters and setters on 15 resources (`makeDereferenceable`). Most throw `IllegalVarAccessError`; `d.ref` and constants return values.
- `inCodegenMode()` branches in `texture.ts:811,893`, `externalTexture.ts:68` and `data/assignInfixOperators.ts:24`.
- The CPU implementations of std functions (`normalImpl` in `core/function/dualImpl.ts`).
  - They are still reachable: from a direct call, and from constant folding when all arguments are known at generation time (`cpu` on the typed callee, unless `noComptime`).
  - None of them was reachable only through simulate. Atomics, barriers, `workgroupUniformLoad`, textures, derivatives, subgroups and `discard` have string implementations that throw outside codegen, and did so under simulate too.
  - The share kept only for simulation is 0.
- The `tsover` operator globals (`__tsover_add`, …) and the runtime vector and matrix arithmetic.

### Is `compileToJs` the replacement?

For pure functions and for functions with private variables, yes. `compileToJs(fn, { buffers })` from `typegpu/cpu` runs the generated JavaScript of one invocation. It is what `fix-d.*` now uses.

What it lacks against simulate:

- There is no way to read a private or workgroup variable's state after a call. Private globals belong to the compiled instance and are not exposed.
- Buffers are passed as a plain record keyed by the emitted name, not by the `TgpuBuffer` object. The caller has to know the emitted name.
- One call is one invocation. There are no workgroups, no barriers between invocations, and no per-dispatch state.
- It runs the generated code, not the source, so it cannot serve as an independent oracle for the generator.
- It needs `new Function` (CSP). `jsTarget` gives the source for CSP users.
- Raw WGSL needs `lowerRaw` passed in.

I did not build any of this.

## Checks (final head)

| Command (each in `timeout`) | Result |
|---|---|
| `pnpm run test:types` | exit 0, 37 s. The overload transform has 0 errors, every workspace package `test:types` is done, and `apps/typegpu-docs` has 0 errors. |
| `pnpm run test:style` | exit 0, 7 s. oxlint: 0 warnings, 0 errors (1,423 files, then 5 template files). Prettier on `.astro` files passes. oxfmt `--check` passes on 1,784 files. |
| `pnpm run test:unit-and-attest` | exit 0, 31 s. 415 files passed. 5,406 tests passed, 1 expected fail, 2 skipped, 1 todo. |
| `pnpm run test:built-unit-and-attest` | exit 0, 52 s including the package builds. 358 files passed. 4,483 tests passed, 1 expected fail, 4 skipped, 1 todo. |
| `pnpm run test:circular-deps` | exit 0, 2 s. dpdm: no circular dependency. |

**IR validator.** I made a temporary wrapper around both setup files (not committed) that logs each call and rethrows.

- First run: registered in 411 of 415 files. The four `@typegpu/geometry` files were missing, because main's new vitest project for that package had no setup file. Fixed in `1ae52f025`.
- Rerun: registered in 415 of 415 files. It validated 3,056 modules in 259 files, with 0 rejections. Built-mode geometry tests pass: 4 files, 36 tests.

**Corpus gate.** Seeded capture (`<M>/tools/capture.sh`, Math.random seeded as in `final-gates.md`), 415 files passed during capture, then `compare.ts <V>/corpus-3/base <M>/corpus-post --json` and `<V>/acceptance/check.py`.

| | identical | equivalent | canonical | accepted | added | unexplained |
|---|---|---|---|---|---|---|
| pre-merge (`ffe1a478d`, `<M>/compare-pre.json`) | 1,238 | 900 | 416 | 744 | 379 | 0 |
| final (`<M>/compare-post.json`) | 1,217 | 896 | 416 | 744 | 494 | 25 (6 changed GLSL, 4 different, 15 missing) |

The 744 accepted rows are the same rows with the same classes.

**Naga** (`validate.ts`). Pre-merge corpus: 7,134 entries; 24 unsupported, 436 partial, 69 invalid. Final: 7,334 entries; 24, 436, 67.

- No entry that existed before has a different Naga result.
- Two entries of new tests are rejected:
  - externals 'allows passing return type in externals' is main's rename of 'allows redundant external colliding with return type'. The code is identical, and it was rejected before too.
  - atomic 'emits atomicStoreMin and atomicStoreMax on atomic<vec2u>': Naga does not know `enable atomic_vec2u_min_max`.
- Four rejected entries are gone with their tests (c11cef31e).

## Corpus rows that changed verdict, with their cause

The 115 new "added" rows are main's new tests and renamed tests. For each rename below, I checked that the new key's code equals the old row's code.

Missing (15), all with a cause:

- `tests/internal/autoname.test.ts` × 2 ('autonames functions with illegal WGSL characters', 'shellless name carries over to WGSL'): main 2f6541a29 moved the file to `tests/autoname.test.ts`. Same code under the new key.
- `tests/internal/externals.test.ts` 'allows redundant external colliding with argument type' / '… with return type': main c11cef31e renamed them 'allows passing argument/return type in externals'. Same code.
- `tests/internal/externals.test.ts` 'allows for nested external name collision': removed by main c11cef31e.
- `tests/rawFn.test.ts` 'accepts the automatic struct alias $', '$T', 'Typ$e': renamed 'accepts the struct external …' with explicit `$uses` in my port of c11cef31e (`7e9053237`). Same code.
- `tests/rawFn.test.ts` 'adds return type struct definitions…', 'automatically adds struct definitions of argument types…', 'replaces references when adding struct definitions…', 'replaces references when one struct is named in wgsl': removed by main c11cef31e.
- `tests/rawFn.test.ts` 'binds automatic argument and return aliases inside snippets and leaves fields alone', `tests/rawSource.test.ts` 'binds only automatic header aliases in shared nested snippets…' and 'raw lexical scopes > binds only the store and element type…': ir-v2 tests of inference only, removed in my port of c11cef31e.

Changed GLSL (6): `typegpu-gl/tests/constant.test.ts` × 2, `variable.test.ts` × 2 and `glslGenerator.test.ts` × 2. A non-entry function named `main` now prints as `main_1`. Cause: main 2052407c0 reserves `main` for the entry function. Main's own snapshots of these tests say `main_1`.

Different (4):

- `probability.test.ts` rows 16 and 17: `randBernoulli` uses `select(0f, 1f, u < p)` instead of `step(u, p)`. Main 020289652 changed `@typegpu/noise`.
- `vaporrave.test.ts` row 0: `memoryBuffer` is `array<vec3f, 512>` instead of 343. Main db2e6f1a8 changed the perlin cache to `d.vec3u(8)`.
- `computePipeline.test.ts` 'enables language extensions…': the test now also enables `atomic-vec2u-min-max`, and the first differing directive is `enable atomic_vec2u_min_max;`. Main a2ae68ef6 changed the test.

Identical → equivalent (1, still clean): `rawSource.test.ts` 'binds snippet aliases using the lexical scope at each insertion'. Its input changed in my port of c11cef31e (explicit `$uses`).

## Size before and after

`node <V>/size-speed/bench/bundle-size.mjs <checkout> --label <name>`, three repetitions, identical per revision. Brotli bytes, with minified bytes in parentheses.

| | esbuild resolve | esbuild data | esbuild all | Rolldown resolve | Rolldown data | Rolldown all |
|---|---|---|---|---|---|---|
| `ffe1a478d` (before) | 90,589 (335,871) | 11,271 (43,563) | 101,810 | 60,246 (214,689) | 10,590 (41,753) | 97,837 |
| final (`fab0e3d2d`; later commits don't touch src) | 91,171 (337,253) | 11,100 (43,010) | 102,719 | 60,213 (214,692) | 8,875 (35,064) | 98,564 |
| main `70edd1efe` (brief) | 73,957 | 15,647 | | 43,333 | 13,375 | |

Cost per step on the resolve entry (brotli, esbuild / Rolldown). Each commit was measured in turn, in `<M>/simtry`:

| Step | esbuild | Rolldown |
|---|---|---|
| merge (main's unported changes: simulate deleted, removals, buffer regions, pure annotations …) | +154 | −353 |
| atomic `vec2u` (a2ae68ef6) | 0 (all entry +86) | 0 (all −25) |
| template literals (2083f3cf2) | +95 | +132 |
| whole entry input rejected (54aa85bad) | +54 | +82 |
| argument errors (239f79ded + 148506ab0) | +272 | +236 |
| c11cef31e plus the GL ports (the GL ports don't touch typegpu) | +164 | −33 |
| ir-v2 simulate removal | −157 | −97 |
| total | +582 | −33 |

- The data entry fell with the merge: esbuild −82, Rolldown −1,698. That is main's removals and b07adc507. The argument-error commit added +58 to esbuild data with identical minified bytes, so it is brotli variance from ordering.
- The ported feature with the largest cost is the argument messages, +272 B. Main's messages name each culprit type, and dot, intdiv and the arithmetic families need their own wording.

## Resolve time before and after

`buildwl.mjs --build` for `ffe1a478d` (`wl/irm-pre`) and the final source (`wl/irm-post`), then `inter3.mjs`, 12 rounds, one process at a time. The machine was shared (load 4–9). Both builds produce identical shaders.

`inter3` favours whichever variant comes first in the list, in time and allocation. Comparing the same two builds in both orders shows it:

| Order | Particles: post vs pre, paired median per run | Procedural: post vs pre, paired median per run |
|---|---|---|
| pre first (runs 1–3) | +6.4%, +0.6%, +3.5% | +6.1%, +10.8%, +13.4% |
| post first (runs 4–6), pre vs post | −0.4%, −0.3%, +0.4% | +4.8%, +6.3%, +6.9% |

- Averaging the two orders gives about +2% on both workloads. A six-build run (`irm-bis1`) gave post at +1.9% on Particles and +3.0% on Procedural against pre, with no commit standing out.
- Allocation also follows position, by about +0.35 MB for the second variant. In the same position the two builds are within 0.5% of each other.
- I read this as within noise and below the 5% threshold. It is not a tight bound.

## Left open

- The 25 unexplained gate rows need ledger entries if the gate is to exit 0. The causes above are the text for them. I did not add them, per the brief.
- `compileToJs` lacks variable-state readback, buffers keyed by object, and workgroup semantics to replace simulate fully (see above).
- The merge commit alone does not build (see Commits). Bisecting across it needs commits 2 and 3.
- The size growth on the resolve entry is +582 B esbuild, mostly the argument messages. The following size task may want to share message helpers between `signatures.ts` and `signatureFamilies.ts`.
- Worktrees `<M>/pre` and `<M>/simtry` are removed. The wl builds `irm-*` in `<V>/size-speed/bench/wl` and the bundle results `irmain-*` in `<V>/size-speed/bench/results` are left for reference.

## Hurdles

- Main's text merged cleanly into files that are no longer on the code path (`std/atomic.ts`, `generationHelpers.ts`, `types.ts`'s `ioSchemaKey`). After the merge, 360 test files failed to load until the atomic and template-literal ports landed.
- c11cef31e cannot be ported literally. Main still resolves a header that spells the struct's own name, which is binding by name. Removing every binding broke main's own test.
- Simulate was not a faithful oracle. It mutated private-variable initial values across calls, and the generated JavaScript compiled after it inherited them. Recording its values needed JS-first runs and one correction.
- The `inter3` position bias (above) makes a single-order run read as a 6–13% regression.
- The vaporrave catch-all binding order differs from main's. It is consistent within the program but visible in the snapshot.

## Where the brief was wrong or incomplete

- c96f4da21 (geometry 3D mesh) is not in the list of commits that change what tests expect. Its tests needed IR snapshots, and its new vitest project needed the validator setup file.
- 8140c65cf, db2e6f1a8 and 020289652 (examples and noise) also change test expectations. They are why four corpus rows differ.
- 2052407c0/8bd5334bf: main's GL tests assume shared resolution namespaces, which ir-v2 removed (1ef839a1c). The four namespace-throw tests became one linker test ('gives each stage every declaration it needs, in either order').
- "Remove struct name inference" (c11cef31e): main keeps own-name binding, see Hurdles.
- The 1203 note says simulate evaluated the target's index twice. Simulate also leaked private-variable writes between calls, which made one recorded value wrong.
- The simulate list names `review-d.*.test.ts` and `gen/*`. None of them used simulate on `ffe1a478d`.
- The brief asks for resolve time "within noise" with `inter3.mjs`. A single order is biased by about 6% toward the first variant, so both orders are needed.
- "The IR validator runs on every module": it did not on main's new geometry project until `1ae52f025`.
