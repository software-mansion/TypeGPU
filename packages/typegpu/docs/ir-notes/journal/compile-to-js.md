# compileToJs: running TypeGPU functions on the CPU through the IR

Baseline before any change (packages/typegpu, `pnpm vitest run --project='!browser'`): 220 files, 3525 tests, all passing. tsc clean.

## Probe: generator IR through the JS target, unchanged

Pipeline: `resolveToIR([fn])` -> `lowerRaw` -> `compileJs`. Before touching anything, these already ran and matched the direct CPU call: scalar `tgpu.fn`, shell-less 'use gpu' callee + `tgpu.fn` callee (3 exported fns from one root), i32 `/` (TypeGPU emits `i32(f32(a)/f32(b))`), normalize/cross/swizzle/`.mul`, struct in/out, `tgpu.const`, WGSL-string fn called from 'use gpu' (incl. one taking a struct declared via `$uses`), `d.ref` + pointer-taking shell-less fn, privateVar, swizzle assignment (`r.xy = r.yx`), integer wrap, ternary/`std.select`, bitcast, nested struct + array member, switch, `tgpu.slot`, `tgpu.unroll`, while/break, bool vectors, f16 vectors, array return.

So the "generator-produced IR" was already almost entirely digestible. The things the parser-IR tests hadn't exercised:

1. **TypeGPU matrices at the boundary.** `mat3x3f` instances have 12 numeric indices (column padding). The JS boundary reads `arg[i]` for i < 9, so `transpose(m) * v` came out wrong ([1,0,6] instead of [1,4,7]). Not an IR problem, a host-representation problem. Fixed with boundary hooks (below).
2. **console.log outside pipelines.** The generator emits a raw statement `/* console.log() */;` (the fallback), and the WGSL parser rejects a comment-only statement ("expected identifier, found end of input"). Should be a `commentKind` node, not raw text. Owner: tgsl/consoleLog. Repro: `tgpu.fn([d.f32], d.f32)((x) => { console.log('x', x); return x; })` -> resolveToIR -> lowerRaw throws.
3. Textures/derivatives fail with "textureSample is not available on the CPU" (first one hit). Fine for compileJs, but for a user-facing API I want the whole list at once, with the function names. Done in compileToJs as a pre-pass.
4. Uniform buffers: "Missing CPU buffer for u". compileJs supports buffers by emitted name or by GlobalVarDecl identity. Neither is reachable from TypeGPU objects without resolution internals (the decl for a buffer usage is created per resolution). Left out of compileToJs, rejected with a clear message.

## Decision: boundary hooks in flattenJs (not a wrapper around compileJs's exports)

Alternatives weighed:
- (a) Wrap the plain-array export: `(...args) => toTgpu(f(...args.map(fromTgpu)))`. Zero changes to the target, but every call allocates the intermediate result array plus the TypeGPU instance, and the arg converters run per call through closures. Also wouldn't fix mat3x3 input padding without converting matrices to arrays first (another allocation).
- (b) Have flattenJs import TypeGPU classes. Rejected: the target must stay TypeGPU-runtime-free (journal target-js.md), and the WASM target will want the same hook.
- (c) **Chosen:** codegen hooks `Boundary { read(type, arg) => lane exprs, build(type, lanes) => expr }` in `JsOptions.boundary`, plus `host` that the factory receives as `$host`. Only vectors and matrices are hookable: structs are plain objects and arrays are JS arrays in both TypeGPU and the target, so recursion stays in layout.ts. Cost: one `new $host.vec3f(a, b, c)` per vector in the result, nothing else.

TypeGPU vectors extend Array with numeric getters, so the default `arg[i]` read works for them and for plain arrays. Matrices read `arg.columns[c][r]`. Non-square matrices (no TypeGPU class) fall back to arrays.

## Decision: API shape

`unstable_compileToJs(fn, { exactF32?, vectors? })`, a top-level named export of `typegpu`, returning a function with the TgpuFn's own call signature (`InferImplSchema`).

Alternatives weighed:
- `tgpu['~unstable'].compileToJs` (first version). **Rejected after measuring**: everything reachable from the `~unstable` namespace object is kept by esbuild for any `import tgpu from 'typegpu'` or `import { tgpu }`. esbuild bundle of a plain `tgpu.resolve` app: 368,535 B with it on `~unstable`, 320,510 B as a named export (no parser, no JS target in the output, checked by grepping for their error strings). Using it costs +48,016 B (368,526 B). Script: `bundle.mjs` in my session scratchpad (esbuild from apps/treeshake-test, `typegpu` mapped to src/index.js).
- Separate entry point (`typegpu/cpu`). Cleanest for bundles, but needs package.json exports, build config, publishConfig: plumbing across files I don't own for an unstable API. Named export tree-shakes just as well (sideEffects: false).
- Name: `unstable_` prefix, consistent with `unstable_target` / `unstable_minify` options. The stable name would be `compileToJs`.
- Input: `TgpuFn` only. Shell-less functions have no argument types; the error tells you to wrap (`tgpu.fn([d.f32], d.f32)(myFn)`), which already works for 'use gpu' functions. `tgpu.fn(callback)` generic fns get the same message. Entry functions are rejected by `isTgpuFn` (the IR would have builtin params with no JS meaning; `tgpu.simulate` covers that use).
- Return: a bare function, not `{ fn, code, ... }`. Matches "same call signature". Recompiling per call of compileToJs is the user's choice (cache it yourself); each compilation has fresh private-variable state, which is a feature (tested).
- `vectors: 'typegpu' | 'arrays'` instead of `typedArrays: boolean` passthrough. Default is TypeGPU instances because that's what the direct call returns, so the compiled function is a drop-in replacement (tests compare constructors).
- `exactF32` default true: follow WGSL, not the direct call. `false` = doubles, but returned vectors still get `Math.fround` per lane so a `vec3f` never holds non-f32 values.
- Buffers: rejected. Mapping a TypeGPU buffer/layout entry to the module's `GlobalVarDecl` needs resolution internals (decls are per resolution). Recommendation below.
- GPU-only resources: a pre-pass over the lowered module (so WGSL-implemented functions are covered too) collects every `texture*`/`dpd*`/`fwidth*`/barrier/subgroup/quad/atomic builtin with the function it's in, and every texture/sampler/buffer global, and throws once with all of them. The JS target would only report the first.
- Pointer-taking root: the JS target silently doesn't export those (they only exist at call sites). compileToJs checks and says so.

## Hurdle: boundary cost of TypeGPU instances

First benchmark: compileToJs with TypeGPU vectors was only 5x faster than the direct call for `transform` and `vectors: 'arrays'` was *slower*. Profiling with micro tests:
- Reading `v[0]` on a TypeGPU vector or matrix: ~165 ns/call for a vec3 arg. Numeric indices and `x/y/z/w` are getters on the prototype (an Array subclass with holey elements), which V8 treats as slow element accessors. Fixed: read own fields `e0..e3` (`(arg.e0 ?? arg[0])`, so plain arrays still work), matrices `arg.columns[c].e{r}` (also skips the mat3x3 padding).
- `new Vec3fImpl(x, y, z)`: ~200 ns in a process that uses several vector types. The constructor calls `this.castElement()` per component, a getter that allocates `{ elementSchema }` each time, and the schema cast is a callable-schema call. Fixed for the compiled boundary: one generated factory per class, `Reflect.construct(Array, [n], Class)` + `v.e0 = ...` (lanes are already the right type), verified once against the real constructor (prototype, own keys, values) with a fallback to `new Class(...)` if the shape ever differs. ~76 ns. Matrices still use their constructor.
- Not fixed (not my files): `VecBase.castElement`/`[$internal]` allocating per component makes every TypeGPU vector op slow, direct CPU calls included. Recommend caching the element schema on the prototype.

## Semantics: where compileToJs and the direct call differ (compileToJs follows WGSL)

- f32: every op rounds (`x + 1e-8 - x` is 0, direct gives 1e-8; `floor(f32(-1.7) * 10)` is -17, direct gives -18).
- Integer intermediates wrap: `div(a * b, 2)` with 65536*65536 is 0 (direct: -2^31). u32 `(1 - 2) >> 1` is 0x7fffffff (direct: 0xffffffff, JS `>>` is arithmetic on a negative double).
- Private variables work and persist across calls (direct call throws outside `simulate`). Slots work, including `.with(slot, value)` (the direct call throws "Cannot access tgpu.slot's value outside of resolution").
- std functions without a CPU implementation run fine (trunc, ldexp, quantizeToF16, modf, frexp, countOneBits, firstLeadingBit, extractBits, insertBits, determinant, faceForward, dot4U8Packed): values hand-checked, tested.
- console.log: the generator now emits `[commentKind, 'console.log()', true]` outside pipelines (it emitted a raw `/* console.log() */;` that the parser rejected at the start of this work; someone fixed it meanwhile). compileToJs drops it. Could forward to the JS console if the IR kept the arguments.

## WASM target with generator-produced IR

Same probe suite through `lowerRaw` -> `instantiateWasm` (plain arrays at the boundary), compared with `unstable_compileToJs(fn, { vectors: 'arrays' })`. 26/27 OK: f32/i32/u32 arithmetic incl. wrap, std.div/mod, bit ops, vectors, swizzles, bool vectors, mat4x4*vec4, mat3x3 transpose, mat2x2 result, if/else/ternary, switch, for/continue, while/break, nested struct in/out, local arrays + dynamic index + for..of, array-of-vec return, nested tgpu.fn + shell-less + slot + const, d.ref pointer args, privateVar, std scalar/vector math, f16 vectors, bitcast, WGSL-string function called and as root, unroll.
- FAIL: swizzle assignment (`r.xy = r.yx`, `vec.xy += 1`): "A WGSL swizzle assignment must select one component". TypeGPU emits multi-component swizzle assignment (tests/swizzleAssignment.test.ts), the JS target handles it. Repro: `tgpu.fn([d.vec4f], d.vec4f)((v) => { const r = d.vec4f(v); r.xy = r.yx; return r; })`. For the WASM agent.
- Not adding `unstable_compileToWasm`: instantiateWasm's wrapper detects flat matrices by `typeof seq[0] === 'number'` and then requires length 9 for mat3x3, which TypeGPU's padded mat3x3f (length 12) fails; and the wrapper allocates per call anyway. It needs the same boundary hooks as the JS target first, inside flattenWasm.ts (not mine). Once that exists, compileToWasm is ~20 lines on top of compileToJs's module/validation code.

## Benchmark

`node compile-to-js-bench.mjs` (bundles an entry with esbuild + unplugin-typegpu, runs each workload/variant in its own process). Node 26.15.0, arm64 (Apple M5 Pro). Median of 9 batches of ~100 ms after 300 ms warmup. B/call is V8 total_allocated_bytes per call and includes the harness's argument array. Error is max relative difference from the direct call over 256 inputs (f32 rounding; `shade` has `pow(x, 32)` which amplifies it).

| Workload | Variant | calls/s | vs direct | B/call | max rel. error vs direct |
|---|---|---:|---:|---:|---:|
| shade | direct | 238,573 | 1.00× | 9229.5 | 0.0e+0 |
| shade | compileToJs | 8,779,176 | 36.80× | 220.2 | 3.2e-4 |
| shade | compileToJs exactF32:false | 9,767,533 | 40.94× | 192.1 | 1.1e-4 |
| shade | compileToJs vectors:'arrays' | 40,977,562 | 171.76× | 116.1 | 3.2e-4 |
| attract | direct | 6,811 | 1.00× | 365584.8 | 0.0e+0 |
| attract | compileToJs | 1,290,436 | 189.45× | 240.2 | 1.5e-5 |
| attract | compileToJs exactF32:false | 2,134,862 | 313.42× | 192.9 | 7.9e-6 |
| attract | compileToJs vectors:'arrays' | 1,788,974 | 262.64× | 137.0 | 1.5e-5 |
| transform | direct | 69,792 | 1.00× | 19978.9 | 0.0e+0 |
| transform | compileToJs | 6,547,975 | 93.82× | 415.9 | 2.4e-7 |
| transform | compileToJs exactF32:false | 8,542,159 | 122.40× | 208.3 | 6.1e-7 |
| transform | compileToJs vectors:'arrays' | 14,562,583 | 208.66× | 303.8 | 2.4e-7 |

- shade: ray-sphere + Phong, one pixel per call. attract: 32-iteration loop of vec3 inverse-square attraction. transform: three mat4x4f * vec4f + perspective divide.
- The `vectors: 'arrays'` variant gets the same inputs as plain arrays (flat Float32Array matrices). Feeding it TypeGPU instances instead makes it slower than the default (slow element getters, above).
- Before the boundary fixes, `transform` compileToJs was 361,922 calls/s (5×) and 'arrays' with TypeGPU inputs 199,342.

## Recommendations for a from-scratch IR with first-class non-WGSL targets

1. The host representation of values is part of each target's ABI, not of the IR, but every target needs the same hook: "how does a vec/mat/struct cross into the host". Define it once (read lanes / build value), with TypeGPU's classes as one implementation. The JS target now has it; WASM needs it.
2. Keep "function is CPU-runnable" as an analysis over the IR (which builtins/globals are reachable, per function), shared by targets and API layers, instead of each backend throwing on the first unsupported node.
3. Resources need stable identity across resolutions (a buffer usage -> the same decl, or a decl -> its TypeGPU object), otherwise CPU targets can't bind host data to globals. That's the one thing that kept buffers out of compileToJs.
4. Debug output (console.log) should be an IR node with arguments, so CPU targets can implement it, rather than a comment.
5. Generated IR was already fine for the JS target; the remaining friction was all at the boundaries (host classes, resources, debug output), not in expressions or control flow. The JS target needed no change for generator IR except the boundary hook.
