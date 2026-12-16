# CPU target differential testing

## Reproduction and scope

Run from the shared checkout root with Node 26.15.0 and Naga 30.0.1. The files are in the scratch directory next to this journal. No dependencies were installed. The JS and Wasm targets in `original/` are individual pre-change source files from b195bbdfc, loaded with the same parser as the patched targets. The orchestrator picked up the changes in 0beac4320 and 4ea6b8c2b during testing. The latter moved the public API to `typegpu/cpu`, so the boundary and generator checks were repeated against that entry point.

```sh
F=<scratch>/fuzz-cpu
OLD=1 node "$F/fuzz.mjs" 25000 8719
node "$F/fuzz.mjs" 25000 8719
node "$F/build.mjs" boundary
node "$F/gen.mjs" && node "$F/build.mjs" axis
```

The seeded generator combines 765 targeted cases with 25,000 random typed functions. Some templates repeat with different test inputs. Each job gets its own reproducible input seed, including after a compile failure. Naga bulk validation runs before parseWgsl. All 25,765 jobs validated, covering 9,265 distinct sources. Each completed job runs 64 inputs per variant. The sources include f32, u32, i32, bool, 2–4 lane vectors, square and rectangular matrices, structs, arrays, local pointers and side effects, nested projections, short circuiting, switch with continue, bounded for/while/loop and continuing, compound assignments, swizzles, arithmetic, shifts, conversions and bitcasts. Naga rejects multi-lane swizzle writes, so generated WGSL uses single-lane writes. Multi-lane assignments run in the TypeGPU corpus and target tests. Inputs include min/max integers, zero divisors, INT_MIN / -1, shifts 31–33, both signed zeros, normals and subnormals, representable neighbors of powers of two, random bit patterns, infinities and NaNs. The latter probe consistency outside portable finite-math guarantees.

The harness extracts and checks the intersection of the builtin tables. All 65 were executed. JS-only packing and Wasm-only copysign are outside this comparison.

```
abs acos acosh all any asin asinh atan atan2 atanh bitcast ceil clamp cos cosh
countLeadingZeros countOneBits countTrailingZeros cross degrees determinant
distance dot dot4I8Packed dot4U8Packed exp exp2 extractBits faceForward
firstLeadingBit firstTrailingBit floor fma fract frexp insertBits inverseSqrt
ldexp length log log2 max min mix modf normalize pow quantizeToF16 radians
reflect refract reverseBits round saturate select sign sin sinh smoothstep sqrt
step tan tanh transpose trunc
```

## Oracle and results

The comparison uses deep strict equality with signed zeros distinct. Integer and bool lanes must match exactly. Finite f32 lanes have a **0 ULP** bound including division, sqrt, conversion and all transcendentals. Both backends use the same host Math implementations with f64 arguments and round to f32 on return, so there is no reason to admit a one-ULP difference between them. This is a differential bound. [WGSL `15.7.4](https://www.w3.org/TR/WGSL/#floating-point-accuracy) permits wider error for many operations including division and sqrt. NaNs compare by class, with payloads only checked when observed as integers via bitcast. An expected out-of-bounds trap counts as agreement if both targets throw. The relaxed JS mode is measured independently because it uses doubles.

| Run | Compiled and executed | Compared input sets | JS exact vs Wasm differences | Wasm compilation failures | Scalar vs SIMD differences |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original | 25,734 | 1,646,976 | 2,750 | 31 | 0 |
| Patched | 25,765 | 1,648,960 | 0 | 0 | 0 |

149 distinct source texts failed originally. The patched run made 6,595,840 calls, including 482 input sets with matching traps. Relaxed JS differed from exact JS 305,863 times, all in programs containing floating-point types. No integer-only or boolean-only mismatches. Logs are `before-audit.log` and `after-audit.log`. Pilot runs are excluded.

## Triage and fixes

Paths refer to packages/typegpu/src/wgsir. Counts are input sets classified by the generator's outer test family. Rows for nested and bitcast expressions record secondary observations of the same issues.

| Family | Original discrepancies | Cause and resolution | WGSL |
| --- | ---: | --- | --- |
| Abstract expressions | 1,840 plus 31 compile errors | Wasm propagated f32 through AbstractInt division and bitwise operands, including projections, and rounded AbstractFloat too early. Both JS bitwise arithmetic and Wasm could narrow wide abstract shifts to 32 bits. Evaluate literal arithmetic before conversion in js/abstract.ts:6,56, flattenJs.ts:371 and wasm/compile.ts:359. Keep integer opcodes for unresolved integer expressions and take shift signedness from the shifted operand at wasm/compile.ts:379. Examples include f32(5 / 2) = 2, 16777217.0 - 16777216.0 = 1 and f32(1 << 32u) = 4294967296. | [Type conversion](https://www.w3.org/TR/WGSL/#conversion-rank), [arithmetic](https://www.w3.org/TR/WGSL/#arithmetic-expr), [shifts](https://www.w3.org/TR/WGSL/#bit-expr) |
| Out-of-bounds access | 482 | Scalarized JS selected the last element, large arrays could return undefined or grow. Check indices before projecting the underlying place in flattenJs.ts:243, including runtime storage lengths. Both targets trap. | [Invalid references and dynamic errors](https://www.w3.org/TR/WGSL/#out-of-bounds-access) and [indexing](https://www.w3.org/TR/WGSL/#access-expr) |
| Scalar length and distance | 14 + 14 | Wasm squared before taking the square root, causing avoidable overflow and underflow. Use abs for one lane and abs of the rounded difference for distance at wasm/ops.ts:241,267. | [length](https://www.w3.org/TR/WGSL/#length-builtin), [distance](https://www.w3.org/TR/WGSL/#distance-builtin) |
| Boolean conversion | 10 | JS truthiness treated NaN as false. Use comparison with zero for floating operands in js/numeric.ts:19. | [bool constructor `17.1.2.2](https://www.w3.org/TR/WGSL/#bool-builtin) |
| degrees and radians | 51 + 69 | JS used a double factor, Wasm f32. Round the factor to the target type before multiplying in js/numeric.ts:323. | [Accuracy `15.7.4](https://www.w3.org/TR/WGSL/#floating-point-accuracy) |
| fma | 22 | JS rounded after a double intermediate. Use two ordinary target-precision operations in js/numeric.ts:320, allowed by WGSL and consistent with Wasm. | [fma `17.5.32](https://www.w3.org/TR/WGSL/#fma-builtin) |
| round, sign and modf | 10 + 20 + 63 | JS lost the negative zero for round(-0.5). JS sign preserved -0 and NaN while Wasm returned +0. Wasm forced an extra sign onto modf.fract. Keep -0 for this tie, use +0 for sign of zero or NaN, and compute fract by subtraction. See js/numeric.ts:107,304 and wasm/ops.ts:243. | [Floating-point evaluation](https://www.w3.org/TR/WGSL/#floating-point-evaluation), [round](https://www.w3.org/TR/WGSL/#round-builtin), [sign](https://www.w3.org/TR/WGSL/#sign-builtin), [modf](https://www.w3.org/TR/WGSL/#modf-builtin) |
| frexp and ldexp | 61 + 24 | For infinities and NaNs, frexp now preserves the input and returns exponent 0 in js/numeric.ts:133 and wasm/ops.ts:206. Keep exact subnormal decomposition. Clamp the scale exponent to ±512 in js/numeric.ts:331 as in Wasm to avoid 0 × Infinity for huge exponents. | [frexp](https://www.w3.org/TR/WGSL/#frexp-builtin), [ldexp](https://www.w3.org/TR/WGSL/#ldexp-builtin) |
| Nested expressions and bitcast observations | 56 + 14 | Signed-zero differences from round, modf and sign propagated into arithmetic and observable integer bits. Replaying all cases after the preceding fixes resolved them. | [Bit reinterpretation](https://www.w3.org/TR/WGSL/#bitcast-builtin) |

The [integer arithmetic rules](https://www.w3.org/TR/WGSL/#arithmetic-expr) specify dividend and zero remainder at runtime for division by zero or signed minimum divided by -1. [Runtime concrete shifts](https://www.w3.org/TR/WGSL/#bit-expr) mask the count modulo 32. [Float-to-integer conversions](https://www.w3.org/TR/WGSL/#floating-point-conversion) clamp to the destination range and truncate toward zero, with NaN mapped to 0 on both CPUs. These behaviors already matched. The chosen CPU behavior for invalid dynamic indices is a JS RangeError or a Wasm RuntimeError. The harness compares the trap, not the exception class. Signed zeros, non-finite math, and unfused fma are consistency choices within the latitude of the spec.

## Regression and boundary coverage

- Seven new tests and additional assertions in tests/internal/flattenJs.test.ts:525,533,561,648,660 and tests/internal/flattenWasm.test.ts:591,596,606,750,768.
- 42 minimized WGSL-string tgpu.fn cases through unstable_compileToJs and unstable_compileToWasm with SIMD disabled and enabled. All 126 checks passed against explicit expected results, including vector classes and traps. See boundary.ts and boundary.log.
- The second axis generated 696 unique 'use gpu' functions using the TypeGPU esbuild plugin. Inputs are small signed integers and dyadic f32 values, with bounded products, branching, loops, comparisons, vector methods and swizzle assignments. All 56,376 direct-vs-compiled comparisons passed. No generator repro. See gen.mjs, axis.ts and axis.log.
- Before edits, 3,669 tests passed in 226 files. After edits, 3,676 passed in 226 files with pnpm vitest run --project='!browser' from packages/typegpu. The four CPU suites passed all 174 tests. pnpm exec tsc --noEmit -p packages/typegpu/tsconfig.json, type-aware oxlint, oxfmt --check and git diff --check passed.
- Limits remain. The targets still reject parsed wide integers outside their safe literal range. The shared arithmetic folder handles scalar and vector arithmetic, not all WGSL constant builtins or arbitrary-precision evaluation. The tests compare the CPUs, so a bug shared by both can escape detection. There was no GPU reference run.

