# Review D numbers

Local branch `ir-v2-fix-d-numbers`, head `caebaca08`. Started at `c56cf0283`. Merged the review tests and `ir-v2` through `feb523bcf`. The last merge check was up to date. No push, PR or issue.

## Findings

- **D01.** Overload selection saw only AbstractInt and u32. It lost the sign of a named constant. `operandTypes` now tests whether a named operand fits the unsigned peer before unifying types. An out-of-range name participates as i32, as in the old generator. This restores `u32(i32(x) + a)` and `i32(x) > a`. Wrapping -1 first would change comparisons, max and remainder. In-range names stay bare. Two names keep their abstract precision. Literals keep their existing rule. Tests cover both orders, unary minus, complement, differences, remainder, comparisons, max, select, ternaries, arrays with dynamic and constant indices and nested integer builtins.
- **D02.** WGSL cannot convert a constant outside the destination range, even inside a constructor. `checkMaterialization` reads constant initializers or uses `typing.constantInt`, now also for abs, min, max and clamp. Out-of-range integers take the literal conversion and warning path. A named -1 returned as u32 becomes `4294967295u`. This repairs invalid output from both generators. Tests cover the warning, return, struct field, parameter, assignment, compound assignment, array, vector component, explicit conversion, omitted default, 3e9 as i32 and a literal that selects i32 for its peer.
- **D03.** A finite double can exceed the WGSL literal range. `checkNumber` validates the target range during generation, including promoted doubles and operands materialized by their peers. A failure includes the function, value and type. Tests cover the promoted f32 product, `x * 1e39`, an overflowing f16 product and a named f16 operand just above 65504. Old output could be invalid. The test module hook now catches this before the printer on the unfixed branch.
- **D04.** The function-body scan ran after integer conversion had replaced infinity with zero. The generator now checks the result of each expression before its parent consumes it. Numeric casts check the input before wrapping. This restores the Finite Math error. Tests cover an i32 parameter and i32 and u32 returns with infinity or NaN.

The value check covers literals and the expressions the IR integer evaluator can resolve. It does not interpret arbitrary raw WGSL or implement a full WGSL constant evaluator.

## Checks

- All 14 numeric review tests pass. The focused run with precision and WGSL generator tests passed 156/156. Naga 30.0.1 accepted all 10 emitted modules via `validate.ts` (`numbers-naga.json`). Four tests exercise errors. There were no GLSL changes.
- Full non-browser Vitest and corpus runs each had 5,176 passes, seven failures, one expected failure, two skipped and one todo. The brief said only the numbers tests would fail on merge. The review branch also brought in D05–D10. The remaining seven are D05–D07 hoisting, D08 copies, D09 JS and GLSL and D10 GLSL. Those belong to the places task. The initial capture had all twelve review failures. No timing failure.
- TypeGPU tsc, oxlint, type-aware oxlint, oxfmt and git diff checks passed. No snapshots changed. The new checkout needed a frozen install because the offline store missed a tarball. Both merge conflicts involved generator imports.

## Corpus

`before` is the unfixed review merge at `82d8f61dc` (3,496 entries). `after` is the final head (3,502). `delta.txt` lists every changed key. The only changed shader bodies are the three rejected D01 and D02 shaders above. The D04 call to `id(0i)` disappeared because it now throws. Seven new test shaders cover operator expressions, common types, representable names, nested builtins, stores, large constants and a literal peer. The nine rawFn rows and one targetOptions row differ only in randomized suffixes. I checked consistent renaming throughout each source. All other entries match byte for byte, including the docs.

Against `corpus-3/base` at `f68ea99c7`, the gate exited 0 with no new ledger rows. There were 1,238 identical, 900 equivalent, 416 canonical equivalents, 314 added and 744 already accepted. No shared key gained a Naga rejection. The whole capture has 3,008 WGSL entries, with 2,480 accepted, 436 partial, 24 unsupported and 68 invalid. The invalid entries include existing negative fixtures. See `compare.json`, `gate.log` and `naga.json`.

The direct comparator exits nonzero on expected changes. In `delta.json` it marks all three repairs newly Naga-valid. It also reports 11 identical records as parse errors. Eight belong to the Three directive test with an empty record. Three belong to the JS target test with JavaScript source. The raw entry comparison includes code, metadata and dependencies and confirmed equality for all eleven.

## Size

Brotli bytes from the supplied bench. The second baseline isolates the task after the concurrent gates and size merges. I measured `af4e04919`, which differs from `feb523bcf` only in the journal.

| Entry | Starting head | Updated base | Final | Change vs updated base |
| --- | ---: | ---: | ---: | ---: |
| esbuild resolve | 89,963 | 90,074 | 90,208 | +134 |
| Rolldown resolve | 59,701 | 59,678 | 59,853 | +175 |
| esbuild data | 17,596 | 11,271 | 11,271 | 0 |
| Rolldown data | 16,448 | 10,590 | 10,590 | 0 |

Both resolve bundles also meet the 300 B budget against the starting head (+245 B and +152 B). The data reduction came from the merged schema work. Bench labels are `d-num-before`, `d-num-upstream` and `d-num-after`.
