# Release checks journal

- Base for API diff: merge-base a2754f0c8 (main tip 26b847dc5 has moved on). Throwaway worktree at SCRATCH/rc/base.

## Baseline (before fixes)
- test:types: PASS (19 projects, exit 0)
- build (all packages): PASS
- test:style: FAIL — oxlint 55 warnings + 1 error (fnCore.ts misplaced oxlint-disable for no-non-null-assertion); oxfmt: 19 files unformatted
- test:circular-deps: FAIL — 1 cycle: typegpu-gl glsl/flattener.ts <-> glsl/builtins.ts
- ENABLE_ATTEST unit: 353/354 files, 4637 passed, 3 failed (all GL e2e.test.ts, in-flight uncommitted GL work), 2 skipped
- TEST_BUILT+ATTEST: 306/307 files, 3869 passed, 2 failed (same GL e2e), 4 skipped

## Fixes
- fnCore.ts disable directive moved onto the `returnType!` line (the only lint error). (got committed by orchestrator in db655d150)
- oxfmt on non-contended files: fnCore.ts, tgpuResolve.ts, accessor.ts, wgsir/index.ts
- oxlint --fix (no-unnecessary-type-assertion) on stringifySnippet.ts, moduleRoots.ts, serializers.ts, irPurity.test.ts, wgslGenerator.ts, flattenWgsl.ts; lexer.ts spread -> Array.from
- Shims: tgpu.resolve `unstable_shaderGenerator` (deprecated, mapped to ctx `generator`); init/initFromDevice `unstable_shaderGeneratorClass` + root['~unstable'].shaderGeneratorClass (deprecated, instantiated per pipeline resolution); @typegpu/gl `dualGlOptions()` (deprecated, per-stage ShaderTarget over flattenGlslStages). Tests: packages/typegpu/tests/deprecatedGeneratorOptions.test.ts, packages/typegpu-gl/tests/dualGlOptions.test.ts
- circular dep: moved `Helper` + `unsupported` from typegpu-gl glsl/flattener.ts into new glsl/helper.ts (flattener re-exports them); builtins.ts imports values from helper.ts, type GlslFlattener only from flattener. dpdm: no cycles.

## API audit notes
- d.ts entry files index/data/index/std/index/common/index identical between merge-base and branch.
- Public additions: unstable_compileToJs, unstable_compileToWasm (+Options types), tgpu['~unstable'].resolveToIR, ResolutionResult.module, TgpuResolveOptions/InitOptions.unstable_target, root['~unstable'].target.
- ResolvedDeclaration: interface -> alias of FlattenedDeclaration (same shape).
- Deprecated public ShaderGenerator/WgslGenerator: interface changed fundamentally (IR) — not shimmable.
- Dead-declaration drop doesn't change usedBindGroupLayouts (probe: 1 layout on both sides for comptime.test case).
- ShaderTarget type only in ~internal though it's in public option types -> recommend exporting the type.

## Treeshake (tsdown, branch vs merge-base)
- 337/360 increased, 22 unchanged, 1 decreased; median +13.6%. tgpu.init +3.8% (273.6->284.0 kB), tgpu.resolve +5.9%, tgpu.fn +17.9% (49.4->58.2 kB), d.f32 +21.5%, d.unstruct +71.6% (1.78->3.06 kB).

## Debris
- No _probe_* dirs, no stray configs. All new test utils referenced. tsc --noUnusedLocals clean on typegpu.
- ~internal exports `withNode`, `attributesOf` have no consumer outside typegpu/src (left in place, harmless).

## After
- test:types PASS; ENABLE_ATTEST unit: 357/357 files, 4667 passed, 2 skipped; circular-deps PASS.
- built: could not get a clean rebuild — concurrent mid-edit TS errors (resolutionCtx.ts FixedBindingConfig.attribute, then flattenWgsl.ts `#pending`); rerun once engineers settle.
- style: 41 lint warnings (all typegpu-gl flattener/stages/e2e/webglReplay) + 1 error and 3 warnings from another agent's packages/typegpu/tests/_tmp_rf/*; 22 files unformatted (GL package + resolutionCtx/wgslGenerator/flattenWgsl/flattenJs/wgsir index/parse/types/parseWgsl + _tmp_rf).
- base worktree removed.
