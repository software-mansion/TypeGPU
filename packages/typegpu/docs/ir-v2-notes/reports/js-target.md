# JavaScript target

Branch `ir-v2-js-target`, head `c872813404561be54eb8e2172562528a7498bb03`. Merged `ir-v2` at `73ed06f85` with rerere disabled. No generator changes.

## Did the second target reuse the first target's passes?

Yes. JS runs optional `lowerRaw`, `lowerEntryIo`, and `removePointers`, then `flattenWith` through the same `flattenLowered` wrapper as GL. It skips sampler pairing. Both use the same discovery, ordering, naming, transactions and declaration records. There is no JS generator or second declaration walker.

The pointer pass gave up nothing. It already marks by-reference parameters and captures dynamic indices for pointer aliases. JS implements those parameters with getter/setter references using the same `.$` property as a host `d.ref`. GL uses inout.

Entry IO had to give up deciding where every location lives. The new optional `access` callback returns a place per input or output. GL still uses shared stage variables. JS maps the places to properties on per-call input and output objects, including builtin inputs. Both reuse parameter reconstruction, early return lowering and output splitting. The pass also now handles a zero-initialized output struct (see Hurdles).

A shared helper now composes pass identities, applies name priority to the final copies and reports declarations, dependencies and inferred types under original identities. On a subsequent request it gives the current copies any already committed names before discovery. It does this in a fresh state layer. This replaced GL's target-local map and extra rewrite to reuse earlier copies. Reusing an old parameter node would lose the current pointer pass's by-reference flag. Failed requests leave nothing in the parent state.

Counting complete source files, 604 lines of lowering are shared (142 rewrite + 281 entry IO + 122 pointers + 59 flattenLowered). Another 67 lines extract IO. The shared flattener, state and child adapter are 632 + 141 + 8. That makes 1,452 common lines, excluding the IR, typing, metadata, optional parser and 248 lines of optional lowerRaw. This is code maintained in common, not executed-line coverage. JavaScript-specific code totals 716 lines including the opt-in entry.

## What to use

```ts
import { tgpu, d } from 'typegpu';
import { compileToJs } from 'typegpu/cpu';

const square = tgpu.fn([d.f32], d.f32)((x) => {
  'use gpu';
  return x * x;
});
const run = compileToJs(square);
run(3); // 9
```

The CPU entry exports the compiler and options. Only `typegpu/~internal` exports `jsTarget`, `createJsTarget`, `compileJs` for typed modules and `jsRuntime`. `tgpu.resolve([square], { unstable_target: jsTarget })` returns the declarations. They expect the runtime as `$`, the binding record as `$buffers` and specialization constants as `$overrides`. The convenience compiler uses strict `new Function` for trusted input. Pass `{ lowerRaw }` from the internal entry for raw WGSL. The default compiler imports no parser.

Buffers and overrides are records keyed by emitted name. Supply ordinary scalar, vector, matrix, array and struct values. Inputs are converted at instantiation. Read/write storage updates the supplied record. Private globals persist per instance. Entries take one object keyed by input member or parameter name and return an object. An unnamed result uses `value`, a void entry returns an empty object, and a discarded fragment returns undefined. The instance models synchronous execution, one invocation at a time.

## Verification

The committed JS suite plus the shared pass and GL suites pass (15 files, 210 passed, 2 skipped, 1 todo, `final-gl.log`). This includes direct calls and simulation on the increment from function.test, matrix product from infixOperators, nested dot2 from tgsl/shellless and the pointer update from tgslFn. Other tests cover parser opt-in, JS resolve and linking, rollback, nested aggregate copies before later argument effects, swizzles, rectangular matrices, stage IO, storage writes, early returns, discard, loops with continuing, select vs short circuit, wrapping, unsigned shifts, exact integer multiplication, rounding and builtin fallbacks. At 2^24, `x + 1 - x` returns 1 directly and 0 in JS shader code as required.

Random arithmetic comparisons use the existing mulberry32 generator, seed 42. Each of 100 programs unrolls a random sequence of six operations (sin, scale, abs of a difference, clamped sum). Ten inputs each in [-2, 2) gave 1,000/1,000 passes against both direct and simulated calls, absolute difference under 0.000005. The same source function runs all three ways.

### Libraries

`jsLibraries.test.ts` in this folder is the measurement harness. Copy it temporarily into packages/typegpu/tests/internal and run it with Vitest and OUT set to this folder. See `libraries.json`. It enumerates shelled shader functions, including the three Oklab clipping functions, Perlin and randf. For each of 74 functions it attempts 32 seeded cases. A seed function is checked via its next sample. Direct and simulated calls start from the same seed as generated code. For Oklab-to-RGB the inputs come from RGB-to-Oklab. The comparison takes the maximum over lanes and available references of abs(JS - reference) / max(1, abs(reference)), accepting at most 2e-5. The seven integer/hash and seed conversion helpers agreed exactly.

| Library | Selected | Direct calls | Simulation calls | Within tolerance / cases with a reference |
| --- | ---: | ---: | ---: | ---: |
| SDF | 28 | 864 | 864 | 864 / 864 |
| Color | 16 | 416 | 416 | 416 / 416 |
| Noise helpers | 7 | 224 | 224 | 224 / 224 |
| Perlin 2D | 3 | 0 | 96 | 76 / 96 |
| Perlin 3D | 2 | 0 | 64 | 38 / 64 |
| randf | 18 | 0 | 576 | 576 / 576 |
| Total | 74 | 1,504 | 2,240 | 2,194 / 2,240 |

73 compiled and ran on 2,336 inputs. 70 had references. All 1,504 three-way cases passed. Of 2,240 cases with any reference, 1,423 were exact. The 46 differences all came from computeJunctionGradient (20 in 2D, 26 in 3D). JS rounds the shader's 0.001 multiplier to f32 before multiplying by the coordinate. Simulation multiplies by a double, then rounds the vector. One bit of the result changes the hashed seed. Repeating the simulation with just the multiplier rounded first gives 64/64 matches across both gradient functions, maximum error 3.36e-7. The table keeps the unmodified reference.

Direct calls to slot-dependent Perlin and randf throw outside resolution. Simulation works. The three color functions oklabToRgb, adaptiveL05 and adaptiveL0Cusp use an accessor unavailable in both CPU references. JS ran those 96 inputs without a reference. The generator rejects sdgHexagon2d's vector ternary before flattening. I skipped it and left the generator alone.

### Random IR and static checks

`fuzz.mjs` uses randomModule(0) through randomModule(999), with lowerRaw, and compiles the printed code in a strict Function. 976 parsed successfully, 19 got the expected atomics rejection and 5 got the explicit abstract integer range error. This checks syntax only. The generated IR has no original JS function and includes unbounded loops, raw fragments and device features. The smaller unrolled corpus above gives the executable comparison.

The typegpu test-inclusive tsc run still has seven errors outside this change, four in review-c2.pipeline, one in switch and two in tgsl/shellless. Three were present before merging, the other four arrived with the review tests. No error in any changed file. Formatting passed on all 12 changed files. Oxlint on the changed TypeScript has zero errors and one existing warning on the entry IO sort. git diff --check passed.

## Measurements

### Size

Lines count the entire formatted file, including comments and blank lines. `measure.mjs` uses esbuild 0.25.12 transform, TS loader, minified ESM targeting esnext, then Node Brotli quality 11. Imports stay external in each row, so these show source costs in isolation. Compression of several rows together will differ.

| File | Lines | Minified bytes | Brotli bytes |
| --- | ---: | ---: | ---: |
| js/printer | 405 | 8,746 | 3,305 |
| js/runtime | 197 | 3,223 | 1,443 |
| js/target | 40 | 705 | 376 |
| js/compile | 40 | 640 | 377 |
| cpu entry | 34 | 331 | 209 |
| passes/entryIo before | 276 | 2,845 | 1,193 |
| passes/entryIo after | 281 | 2,888 | 1,206 |
| passes/flattenLowered new | 59 | 733 | 393 |
| passes/index | 22 | 454 | 188 |
| passes/rewrite unchanged | 142 | 1,299 | 604 |
| passes/pointers unchanged | 122 | 1,284 | 589 |
| v1 flattenJs | 619 | 10,437 | 4,198 |
| v1 js/abstract | 80 | 1,320 | 584 |
| v1 js/layout | 250 | 4,484 | 1,665 |
| v1 js/numeric | 356 | 7,380 | 2,946 |

The v1 comparison needs a caveat. Its 619 lines relied on 686 more JS-specific helper lines. It also offered memory layouts, optional rounding and typed array boundaries. The v2 runtime relies on existing TypeGPU constructors and std implementations. Including dependencies the v2 CPU entry alone bundles to 242,732 / 68,876 bytes (esbuild production ESM). The import smoke test succeeded. Its metafile has no lowerRaw or parse/ modules.

Production app sizes before and after are identical. `node S/generator/bench/bundle-size.mjs "$PWD" --label js-target` rebuilt tinyest and TypeGPU. All three repetitions match across the two commits, including gzip. Both ESM bundles loaded and agreed on WGSL. See before.json and after.json.

| Entry | esbuild min / Brotli | Rolldown min / Brotli |
| --- | ---: | ---: |
| Resolve | 328,200 / 87,310 | 200,846 / 56,188 |
| Data | 56,791 / 15,458 | 54,487 / 14,437 |
| All public default exports | 364,531 / 96,940 | 359,451 / 93,284 |

The treeshake-test app generated the named cases once, then ran `node runTests.ts named --tsdown` against each build. Matched by testFilename, 358/358 have identical minified size. No namespace or webpack run.

### Timing

`timing.mjs`, Node 26.15.1 on an Apple M5 Pro, built ES modules. I used the flattener test fixture proceduralModule(8), parsed the raw time prelude once and took the 255-function binary tree under the extra compute wrapper. Each sample flattens the same already-generated module into a fresh state. Four warm-up rounds, 15 measured rounds of 15 samples per target, reversing JS/WGSL order each round. The figures are nearest-rank p10, median and p90 of round medians. Function construction and execution are outside the timer. The JS was syntax-checked separately.

| Target | p10 / p50 / p90 ms | Output bytes |
| --- | ---: | ---: |
| JavaScript | 7.50 / 8.90 / 9.25 | 329,489 |
| WGSL | 3.07 / 3.42 / 3.49 | 142,446 |

See timing.json and timing.log. The machine is shared. The first run of this revision overlapped local type checks and was much noisier (JS 19.69 / 40.70 / 56.63, WGSL 4.47 / 7.54 / 21.93, timing-busy.json). I reran after all my other jobs finished. A preliminary run on the earlier implementation was 11.78 / 13.47 / 17.11 for JS and 4.24 / 4.46 / 5.02 for WGSL. Removing duplicate copies and simplifying direct compound assignments reduced emitted JS from 444,694 to 329,489 bytes. Load varies too much to attribute a speedup.

### Additional checks

TypeGPU's build tsconfig and the GL package type check passed. The final library rerun and a fixed-buffer smoke test passed (`smoke.log`). The latter uses a mock root to generate a function capturing a uniform and mutable buffer. With plain values supplied by the caller it matches simulation on the first invocation and persists the next write. The temporary test is saved here as jsBindings.test.ts. Importing the built CPU entry directly in Node also passed.

## Hurdles

- Random IR uncovered a bug shared with GL. The entry pass distributed the operands of an output constructor to its fields. A zero-initializing constructor has no operands. That produced undefined assignment sources in 32 of 1,000 modules. It now uses the existing temporary-struct path when the counts differ. A committed regression test checks the resulting object. The first random run also rejected discard. A fragment now catches a private discard sentinel so a helper can terminate the invocation.
- Some std entries are names and signatures with error strings in place of CPU implementations. Some provide only the scalar overload. The runtime has small fallbacks including bit operations, determinant, frexp and modf. Vector component-wise builtins can call the scalar implementation per lane. TypeGPU vectors already implement swizzles and numeric casting. Matrix indexing needs columns since the host matrix's numeric indices address flat storage.
- The initial color sweep gave arbitrary positive components to oklabToRgb. A negative base raised to a fractional power in the eager sRGB computation produced NaN, which the TypeGPU vector constructor rejects. The reported run uses Oklab values converted from in-gamut RGB. See libraries-original.json for the initial run. The explicit rounded-seed experiment above was needed to tell a real gradient error from a one-bit change in input.
- The first pointer test used the reserved WGSL name pass and failed in the parser. Renaming the helper fixed the test. Early tsc and lint runs found spread overload and non-null assertion errors in my files. I fixed those and reran both. The initial offline install lacked a cached dependency. The locked install and a later offline metadata refresh worked. The test generator needed local IPC for tsx.

## Where the plan was wrong

“Passes plus a printer” describes the compiler pipeline, but it does not cover the CPU execution environment. JavaScript has reference assignment, no shader scalar widths and no inout arguments. I kept copies, numerical operations, addressable places and aggregate construction at the JS representation boundary. WGSL and GLSL already implement their own value semantics. Introducing calls to JS runtime helpers as IR rewrites would leak this representation into the other targets. The shared passes solve the common structural problems. The JS printer spells short-circuit operators directly and emits select as an eager call. The extra runtime is 197 lines.

Passes need an identity contract across requests as well as within a request. Keeping the original declaration's committed name is enough for the next traversal. This lets a pass regenerate its own side tables consistently. Raw WGSL must first be parsed, but an explicitly supplied lowerRaw keeps that cost out of pure TGSL compilation. Finally, direct execution and simulate can share the same double-precision arithmetic, so agreement between the two is insufficient as a shader oracle.

## What I did not do

No WebAssembly, GPU execution, validation against a device, worker scheduling, shared workgroup simulation, barriers, subgroup operations, texture/sampler support, atomics, derivatives, byte-address buffers or binary host layouts. Unsupported builtins and resource types throw. Large abstract integers requiring bigint are rejected. The compiler expects valid typed IR and trusted code. It does not emulate robust out-of-bounds memory access or guarantee bit-for-bit GPU math, especially for compound std operations, non-finite inputs, abstract precision or hardware-specific rounding. This run checks selected pure core fixtures, exported library shaders and random programs, not every test or every overload. I did not run the full known-failing unit suite or change snapshots.
