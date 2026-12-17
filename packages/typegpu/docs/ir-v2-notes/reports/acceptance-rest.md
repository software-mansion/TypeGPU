# Shader acceptance for acc-rest

Local branch `ir-v2-acc-rest` began at `0c8a692be`. The final capture is `accepted/` at `f305cf599248a384f9aeedc545965e84d5d7b00d`, including `ir-v2` through `fffedfd9d`. The comparison is `accepted-compare.json`. The area contains 170 test files. The full baseline has 484 entries in this area.

| Result | Before | After |
| --- | ---: | ---: |
| Identical | 243 | 246 |
| Equivalent | 147 | 154 |
| Equivalent under canonical rules | 51 | 51 |
| Different | 34 | 32 |
| Missing | 9 | 1 |
| Added | 131 | 140 |
| Tests passed | 2,151 | 2,275 |
| Tests failed | 115 | 1 |

The gate exits 1. Of 33 different or missing entries, the ledger explains 32. The only other row is F5's `std/bitcast.test.ts`, “works for primitives” #1. It is also the only failing test. The old token `2147483648i` overflows before negation. Naga rejects the old shader and accepts `i32(-2147483648)`. The F5 report confirms this choice. The numeric owner needs to record this decision and update that snapshot. I left both untouched as requested.

Naga 30.0.1 still accepts all 427 baseline entries that it accepted before. Another 19 pass now. The missing key was already invalid. The 15 rejected additions are ten isolated linker records, four uses of the unsupported buffer type and one inspection fixture in gen/resources. The inspection helper intentionally replaces the return expression, leaving an empty body with a non-void signature. See `base-naga.json`, `accepted-naga.json` and `accepted-validation.txt`. TypeScript passed for typegpu and the testing utility. The changed sources and tests passed formatting and lint checks.

## Defects fixed

- `3b556aec6` in `src/tgsl/gen/facts.ts` derives a view pointer's origin from its address space and access. Named views were mistaken for temporary values. Both runtime-offset and ragged-record loops resolve again. A new gen/stdRest test checks writes through vector elements.
- `df5eeae49` in `src/tgsl/gen/resources.ts` and `src/core/variable/tgpuVariable.ts` restores the byte-buffer checks lost from the old generator. The wgslBuffer tests reject private buffers, unsized uniforms and unsized workgroup buffers.
- Merged F5 and shared changes `351cdce21` and `7b071fcf1`. The latter two restore comptime arguments and resource traversal order. The former also restores the std/range error expectation.

## Nine missing keys

- Two std/bufferView loops are back after the origin fix. Their bindings, offsets, loop bounds and accesses compare cleanly.
- Five switch examples inferred both an integer and void. Naga rejected all five old functions. I added a return after each switch and a separate rejection test for the original incomplete default path. The cases are “allows non-comptime const tests”, “allows return”, “handles nested switch statement”, “does not prune when any of the values is not comptime-known” and “does not strip when it should not strip”.
- The wgslBuffer f16 test stopped at an earlier error snapshot. I verified the same size check and updated the shorter trace. The enabled resolve is back.
- tgslFn “resolves a function with a pointer parameter” #1 passed function memory to a storage parameter. It now checks the precise rejection. The storage function itself is still generated at #0.

## Canonical rules

Commit `5a3c92669` changes the testing utility's wgsl-equiv README, canonical.ts and checks.ts. Both rules operate on bound syntax. The [WGSL specification](https://www.w3.org/TR/WGSL/) gives the following guarantees.

- `pointer-roundtrip` uses §§8.14–8.15 for a bound pointer identifier. It explains std/atomic and the uniform buffer pointer test. Changing the binding or using a scalar fails.
- `private-zero` uses §7.3 for uninitialized private i32 and u32 variables. It explains std/boolean/isCloseTo. A different signedness, nonzero value or workgroup storage fails.

All 204 focused checks passed. The full proof in `proof.json` caught 10,753 of 10,753 mutations. All 2,727 self and renamed comparisons passed.

## Ledger

The file `../ledger-acc-rest.json` lists individual keys. Each example below is index 0 unless noted. Classes with one entry have a distinct cause.

| Class | Count | Hand checks |
| --- | ---: | --- |
| rest-swizzle | 7 | Plain assignment snapshots the vector before the first store. The compound assignment reads its left side once. The mutable buffer writes the same two lanes. |
| rest-discard | 6 | metadata ident, serial immediate round trip and texture depth view #1 all evaluate the original expression once. Both switch array captures keep the same index and constant origin. |
| rest-switch-result | 5 | Non-comptime selector, explicit empty default and nested switch keep the same cases and now return -1 if no case returned. |
| rest-dead-code | 4 | Wrong breaks drops the unreachable assignment. Matching branch and default fallback drop an unreachable return. Conditional breaks still retain a switch. |
| rest-unroll | 4 | Ephemeral vector, named primitive array and buffer iteration preserve index order. Each iteration binds its scalar once. |
| rest-reflection | 3 | std/typeOf struct and atomic comparison still obtain the same schemas. std/comptime runtime length still returns false. The unused type or resource disappears. |
| rest-f16 | 1 | The slot-selected f16 return now enables f16. |
| rest-void | 1 | The smaller buffer parameter test still calls smaller with the same pointer. A void call is a statement. |
| rest-pointer-space | 1 | The tgslFn pointer call now reports both address spaces. |

## Test review and snapshots

All 81 review-a tests passed before and after. All 134 gen tests now pass. In gen/functions the destructured parameter was renamed to _arg_0 and the outer specialization keeps the bare root name. Both old expectations predated F2. Two more expectations predated F5's abstract literal defaults. Their operations still select f32.

Switch had 31 failures. The common text changes are parentheses around the selector, standalone default clauses and compact empty bodies. Case order is unchanged. The generator keeps nested and conditional exits, removes statements after an unconditional exit, and can omit the last break in a case. In swizzleAssignment two const fixtures were actually constant. Changing those bindings to let exercises the intended runtime diagnostics.

I refreshed 98 shader snapshots in 20 separate runs and read each diff. Files below are relative to packages/typegpu/tests, without the .test.ts suffix.

- data/alignmentOf, data/sizeOf, gen/functions, internal/metadata, internal/renderPipeline
- std/atomic, std/boolean/isCloseTo, std/bufferView, std/comptime, std/transpose, std/typeOf
- slot, struct, switch, swizzleAssignment, tgpuGenericFn, tgslFn, unroll, variable, wgslBuffer

I checked diagnostics by hand. Missing and malformed metadata still fail before resolution. All three metadata versions resolve the same external. The new traces identify the offending field, pointer or specialization. Location conflicts still name the same keys and location. The exact variable strings now infer types only from concrete initializers.

I skipped F5's two internal/dualImpl fallback rows and both switch comparisons with a < 3. They compare clean after merging F5. Its internal/capturedSnippets and std/copy snapshots came in through that merge. std/bitcast remains with F5. Other files needed no snapshot refresh.

## Changes a user can see

Buffer views work in for-of loops again. Byte buffers require a supported address space and an explicit size outside storage. Passing a function pointer to a storage parameter or omitting a return path now fails during generation. Unused reflection resources disappear. Slot-selected half precision enables f16. Multi-lane writes and unrolled scalar reads evaluate their source once.

## Hurdles

The checkout lacked dependencies. I cloned the existing installed directories locally with relative workspace links. The initial failure and corpus counts matched the brief. The numeric exclusion conflicts with the zero-exit requirement until the F5 owner enters the minimum-i32 decision. The merged F5 branch documents that decision but left the snapshot and ledger open.
