# GLSL target (`@typegpu/gl`) on the IR

## What was built

- `packages/typegpu-gl/src/glsl/`:
  - `flattener.ts`: the IR → GLSL ES 3.00 flattener (names, types, declarations, statements, expressions).
  - `builtins.ts`: the one table for every WGSL builtin.
  - `polyfills.ts`: the bit and packing helpers.
  - `names.ts`: GLSL reserved words.
  - `stages.ts`: `glslTarget` (stage-less, for `tgpu.resolve(..., glOptions())`) and `flattenGlslStages(module)`. `flattenGlslStages` names both stages in one pass, tree-shakes per stage, and returns `{ vertex, fragment, manifest }`.
- The root (`tgpuRootWebGL.ts`):
  - generates the IR once and flattens both stages;
  - binds uniforms leaf by leaf and textures from the manifest;
  - finds the resources by node (`resources.ts`, a `WeakMap` filled in `[$resolve]` through `ctx.gen.declareGlobalVar`).
- `glslGenerator.ts` is deleted. `@typegpu/gl` now has no hooks into generation.
- Tests: every piece of GLSL the tests produce is compiled, and every pair of stages is linked, by a real WebGL 2 implementation.
  - It's Chromium's headless shell through ANGLE on SwiftShader, Playwright's binary or `CHROME_HEADLESS_SHELL`. See `tests/utils/glslCompiler.ts` and `tests/utils/setup.ts`.
  - The check runs in each file's `afterAll`, about 0.4 s per file.
  - Without a binary it warns and skips.

## Plumbing edits in packages/typegpu

1. `src/internal.ts`: exports `parseRawDecl` (and its siblings) from `wgsir/parseWgsl.ts`, and `bannedTokens`, `builtins`, `sanitizePrimer` and `templateEnumerants` from `nameUtils.ts`. The GLSL flattener avoids the same names the WGSL one does, so the names in both outputs match.
2. `src/resolutionCtx.ts`: the log generator that allocates buffers is used only when the target is WGSL. Other targets get the placeholder comment. Before this, the WebGL root's fake root made `console.log` try to create GPU buffers.
3. `src/tgsl/consoleLog/logGenerator.ts`: `LogGeneratorNullImpl` warns "only supported when resolving pipelines" only for WGSL. The GL flattener warns its own message when it meets the `/* console.log() */` placeholder.

## Capability table

| Feature | Old (`GlslGenerator extends WgslGenerator`) | New (IR flattener) | Test |
|---|---|---|---|
| WGSL leaking into GLSL (`vec4f`, `fn`, `@`…) | Leaks wherever a hook was missing | Every node kind is handled or throws `WebGLFallbackUnsupportedError` naming it | `flattener.test.ts` "lowers every numeric builtin without leaking WGSL" |
| Builtins | Partial and scattered over overrides | One table (`builtins.ts`): renames, custom lowerings, explicit "unsupported" entries with reasons | same, and "throws naming the builtin…" |
| Polyfills (countOneBits, reverseBits, extract/insertBits, pack4x*, modf/frexp, quantizeToF16, `%` on floats) | Packing only | Emitted on demand, once | "emits polyfills once…", "lowers modf and frexp…" |
| `d.ref` / pointer params | Unsupported | `inout` params for function/private pointers; aliases with hoisted indices for local pointers | "turns a d.ref argument into an inout parameter", `implicitPointer.test.ts` |
| Sized array params/returns, zero values | Invalid `float[2][2]`, `Boid()` | `T[N]` params/returns; arrays of arrays become wrapper structs `{ T v[N]; }`; zero values spelled out | "passes and returns sized arrays…", "generates proper array constructor…" |
| Boolean vectors, `select` | `!` on vectors, `==` on vectors | `not()`, `equal`/`lessThan`…, `select` via `mix` (float), ternary (scalar cond) or a component-wise helper | "uses not() and the comparison functions on vectors" |
| MRT and `frag_depth` | Location 0 only | `layout(location=N) out` per output, `gl_FragDepth` | "writes several color attachments and the depth" |
| Per-stage tree shaking | Both stages carried everything | Each stage only has what its entry function reaches | "leaves out of each stage what only the other stage uses", `textureSampling.test.ts` |
| Identifier hygiene | Threw on `gl_` names; didn't check GLSL keywords on members | Reserved words, `gl_`, `__` and GLSL builtin names renamed; struct members too (`input` → `input_1`) | "renames what GLSL reserves", the three `gl_` tests |
| Raw-WGSL functions (`tgpu.fn(...)\`(x: f32) -> f32 {...}\``) | Pasted WGSL into GLSL | Parsed into IR and flattened | "flattens them to GLSL" |
| Raw-WGSL entry functions in the WebGL root | Worked through the generator | Parsed, then recognized as entry functions | `webglFallback.test.ts` "compiles GLSL shaders…" |
| Uniforms of any host-shareable type | f32 / vecNf / matrices | Structs, arrays, int/uint vectors, all matCxR, uploaded leaf by leaf (matrix padding removed) | "uploads uniforms of any host-shareable type leaf by leaf" |
| Varyings | Matched by name, qualifier mismatches failed to link | Matched by location; the vertex stage decides the qualifier; integers are `flat` | `varyings.test.ts` |
| Sampler precision | `sampler2D` defaulted to lowp; 3D/array samplers had no precision (didn't compile) | Always `highp` | `textureSampling.test.ts` |
| `textureSampleLevel` with an offset | `textureLodOffset(t, c, 1, off)`, an int LOD that doesn't compile | float LOD in GLSL's argument order | "preserves level and offset…" (compiled) |
| Validated by a real compiler | No | Yes, every output in the suite | `tests/utils/setup.ts` |

Not done: `drawBuffers` in the root for more than one color attachment. The shaders support MRT, but the root still attaches one target.

## Test status

- `pnpm vitest run --project='!browser' packages/typegpu-gl packages/typegpu-three`: 210 passed, 2 skipped (pre-existing skips).
- All GLSL compiled and linked for real.
- `tsc --noEmit -p packages/typegpu-gl/tsconfig.json` and `oxlint` on the package are clean.

## Snapshot change categories (all in packages/typegpu-gl)

1. **Entry functions are ordinary functions** called from a synthesized `main()`, which reads inputs and writes outputs. Old: the body was inlined into `main` with `{ ...; return; }` blocks.
2. **Stage outputs from `resolveGlsl` start with the header** (`#version 300 es`, precisions).
3. **Per-stage tree shaking**: the vertex stage no longer contains the fragment's textures, uniforms and helpers.
4. **Samplers are `highp`.**
5. **Arrays of arrays are wrapper structs**, and zero-value struct constructors list every member (`Boid(vec3(0), vec3(0))`, not `Boid()`). The old output was invalid GLSL ES 3.00.
6. **`textureLodOffset`'s LOD is a float.** The old output passed an int, which doesn't compile.
7. **`gl_` names are renamed** (`_gl_color`) instead of rejected.
8. **Errors raised while flattening have no resolution trace** (`select()` with a vector condition, sampler pairing). Flattening runs after resolution, so the stack of resolved items is gone.
9. **Texture/sampler pairing error text** is now a `WebGLFallbackUnsupportedError`.
10. **Core changes seen through GL**:
    - the `⚠️ [suspicious] ` logger prefix;
    - struct returns evaluate in declaration order, with core's warning. The test is now "warns when properties with side effects are out of declaration order".
11. **Empty switch default**: the IR always has a `default:` clause (WGSL requires one). An empty one is dropped, so `switch (x) { default: }` prints as an empty switch.
12. **Shared uniform naming across separate `tgpu.resolve` calls** is gone. The test now resolves both stages together, where the shared name is guaranteed by the single naming pass.

## Lines of code and hooks

- Deleted:
  - `glslGenerator.ts`, 1534 lines with 13 `override`s of `WgslGenerator` methods;
  - the fixed-entry and cross-stage name allocation in the root and textures;
  - `dualGlOptions`.
- Added:
  - `src/glsl/`, 2414 lines: flattener 1383, builtins 540, stages 323, polyfills 115, names 53;
  - `resources.ts`, 22 lines.
  - `tgpuRootWebGL.ts` went from 609 to about 614 lines (leaf setters replace the old per-type setters), `webglTexture.ts` from 473 to 448, `glOptions.ts` from 28 to 20.
- Generation hooks used by GL: 13 → 0. The only touch points with core are `ShaderTarget`, `ctx.gen.declareGlobalVar` and node identity.
- Test infrastructure: `glslCompiler.ts` (159 lines) and `setup.ts` (20). New capability tests: `flattener.test.ts` (12 tests).
- The new code is bigger, because it now does what the old code left to luck or to the WGSL generator: the builtins table, polyfills, pointers, arrays of arrays, MRT, per-stage shaking and naming.

## Hurdles

- **Raw nodes don't say what language they're in.**
  - `rawCodeSnippet` and the `tgpu.resolve` template hold target-language text: three.js passes GLSL through them.
  - `tgpu.fn` and `tgpu.declare` hold WGSL.
  - At first I parsed all of them as WGSL, which broke `@typegpu/three`: `rawCodeSnippet('')` during analysis, and GLSL templates.
  - Final rule: raw expressions and statements are emitted as is with holes flattened; raw declarations are parsed.
- **Raw-WGSL entry functions** are `rawDeclKind` roots, so the stage finder has to parse them before it can see `@vertex` or `@fragment`.
- **GLSL ES 3.00 rules the IR doesn't model**:
  - no arrays of arrays;
  - no implicit int → float;
  - `!` is scalar-only and `==` on vectors gives one bool;
  - texture offsets must be constant;
  - the LOD/bias/offset argument order differs per function.
  The order bug was invisible until real compilation ran.
- **Names**: WGSL builtin names (e.g. `countOneBits`) are avoided too, so the names match the WGSL output. That gives `countOneBits_1` helpers.
  - Intrinsic struct hints (`__frexp_result_f32`) fail `sanitizePrimer`'s validation and became `item` until leading `__` was stripped first.
- **Varyings** must agree on qualifiers across stages. Users often leave out `d.interpolate` on the fragment side, so the qualifier is decided by location, once.
- **Core moved underneath**: `exprStmtKind` and the block-comment flag on `commentKind` both appeared mid-task. The type checker caught the first, a test the second.

## What the IR made easy

- **Per-stage tree shaking and shared naming fall out of the design.** I flatten twice from one module with one naming state, and each output replays only the declarations its entry reaches.
- **Node identity** lets the root map flattened uniforms and textures back to resources with a `WeakMap`. No naming conventions or fixed entries are needed.
- **Pointers are explicit** (`addressOf`/`deref`, address spaces on `ptr` types), so `inout` versus alias versus copy is a local decision.
- **Exhaustiveness is checkable**: one `switch` per node family, and an unknown kind throws. A grep over `wgsir` kinds shows only attribute kinds GLSL ignores (group, binding, workgroup_size) unhandled.
- **The WGSL parser** turns raw WGSL into the same nodes, so WGSL-implemented functions work in GL for free.

## What the IR is missing or makes awkward

- **No language tag on raw nodes** (see Hurdles). A `[rawExprKind, type, parts, language]` field, or separate kinds for "target text" and "WGSL text", would remove the guesswork.
- **Abstract literals are left to the target.** GLSL needs `1.0` where WGSL takes `1`, so the flattener threads an `expected` type through expressions. A concretization pass in the IR (or concrete types on literals) would remove that.
- **Struct construction order.** The IR has no "evaluate in this order, then construct" form, so source order is lost for every target (core now warns about it).
- **Errors raised while flattening have no resolution context.** Nodes don't carry the resolution path or the source item, so error messages lost their trace.
- **Intrinsic struct names** are spec spellings (`__frexp_result_f32`) that need cleaning for any non-WGSL target.
- **The switch default is always present**, synthesized and user-written alike, so a target can't tell them apart.

## What I'd design differently from scratch

1. Tag raw code with its language, and parse WGSL raw code once in core, not in every target.
2. Concretize abstract numerics in the IR before flattening; every non-WGSL target needs it.
3. Make entry-function IO a first-class node: inputs and outputs with locations, builtins and interpolation. Then a stage lowering doesn't dig through struct member attributes and return attributes.
4. Give the IR a "sequence then construct" expression (or let-bindings) so evaluation order survives.
5. Keep a source reference on nodes (resource or function name) for flattening errors and for maps back to resources.
6. Give `ShaderTarget` optional capability flags (`supportsLogging`, `supportsStorage`), so core never checks `languageKey === 'wgsl'`.
