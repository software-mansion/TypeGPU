# F1 — numbers, conversions and std

Branch `ir-v2-fix-f1`. Head `954f1dfb78bc3e11a3403a7327363b72ba287a38`. Started on `43d0cf4c1`. All paths below are relative to this report or to the checkout. The baseline for shaders is `../corpus-3/base` from the old generator. The baseline for failed tests is the start of the fix wave, a different revision.

## Unit suite at handoff

The [529 original failures](before.txt) are copied verbatim from the supplied status file. The [448 failures after integration](combined-after.txt) include [74 newly failing names](combined-new.txt). [Every new failure has an explanation](new-reasons.md). [155 failures cleared](combined-fixed.txt). These lists include changes from merged branches. They preserve both occurrences of an identical short-circuit test title and ignore trailing whitespace for the comparison.

I used the full non-browser, non-example runs below, then reran every test except the shared nested-struct case after integration. The last run in `merged.json` has 4,596 passing and 447 failing, with no files failing to load. `combine.py` adds the prior failed result for the 31-struct graph from `head.json`. This was a schema-only test that failed repeatedly with STACK_TRACE_ERROR. The subsequent edits to local declarations, returns, JS and GLSL targets do not change this graph. The combined result is 4,596 passing and 448 failing. Two pre-existing pending tests are outside those counts. The last package export merge prompted pnpm to try replacing node_modules. I used the installed Vitest and tsc binaries directly. No dependencies changed in that merge.

Of the newly failing names, 41 are new outside-review assertions. Another 19 GL cases encounter the stricter binding validator, five direct swizzle writes and one f32 increment encounter the new lvalue and increment checks, and one is the graph above. Seven involve F1 changes. The two GL warning expectations conflict with the original wording. Five are intentionally unrefreshed precision or explicit-conversion snapshots in dualImpl, jsMath, extensionEnabled and nameClashes. The snapshot rule and details are below. F2's returned-object fix cleared the two JS struct return failures seen before the final merge.

I froze the integration at F2 `5ecfd3ea6`. F2 subsequently changed the two R04 review tests in `91e88cbfd` and merged F3 in `c2483e152`. The unroll and swizzle results here predate that separate batch. Check the original unroll file again when combining those branches because the lowering changed.

## 1. Precision

I ran the four supplied reproductions before editing the generator. All four failed (`before.log`). Naga accepted `../ir-v2-gen-packages/precision.wgsl` with the five inequality assertions. The expressions were valid WGSL either way. The f32 values differed.

`core/function/callArguments.ts → callTyped` chose abstract argument types. Once a named constant prevented folding, it concretized the return type alone. WGSL chooses the overload from the operands. In `5fa294370` the chosen argument types are materialized when materializing an abstract numeric result, before calling either the builtin or the custom lowering. Each argument uses its own selected type. This matters for shifts, integer-to-float promotions and `ldexp`. A fully abstract expression that folds in JS stays abstract. Intrinsic result structs remain observable. An argument unrelated to the result, such as a texture level, keeps its own signature.

`foldOnCpu` rounds concrete scalar f32 and f16 inputs and intermediate results. `tgsl/gen/expressions.ts → binary` routes known numeric comparisons through overload conversion too. Pure JS checks on nonnumeric values still fold. `statements.ts → assignment` already converts the RHS against the compound operator signature. Its nested operations go through the same typed call path. The shift tests check the memory access itself.

All four examples and the extra named, builtin, nested compound, bitwise, shift, scalar-rounding and comparison cases in `tests/gen/precision.test.ts` now pass. See `before-all2.log`, `before-comparison.log`, `gen-after.log` and `diag4.log`. `half.wgsl` independently checks the f16 sum with Naga.

### Docs and numerical differences

I recaptured the four individual tests using `SHADER_CORPUS_CONTINUE=1`, the corpus config, and `--update=none`. I compared each file separately with `node --stack-size=6144 packages/typegpu-testing-utility/wgsl-equiv/compare.ts` and validated the captures with `validate.ts`. All nine docs captures validate. Six compare clean across the four files. The first capture differs in each of the last three files. See `docs-check-final.log`, `accepted-naga.json` and `docs4.log`.

| File | Repaired operation | Remaining difference |
| --- | --- | --- |
| box-raytracing | `1f / f32(gamma)` | Clean. Refreshed. |
| jelly-switch | `0.4f + f32(groundRoundness)` | The old shader adds two named constants in abstract precision. The new one adds them in f32. |
| jelly-slider | `1f - f32(edgeContrib)` and `f32(edgeContrib) * 0.024f` | Same distinction for thickness minus roundness. |
| tonemapping | `1f - f32(startCompression)` in Neutral | Hable used abstract arithmetic between named constants. |

`extra.wgsl` checks the remaining constant pairs directly. Naga confirms equal rounded results for the two ground expressions, `eta * eta`, `c * b` and `dd * e`. Hable's `dd * f` changes from 0.05999999865889549 to 0.06000000238418579 and `e / f` from 0.06666667014360428 to 0.06666666269302368. These are real changes versus the old shader. I kept the requested selected precision even when *both* operands are named. I did not normalize these differences or update the three snapshots. There was no rendered-image comparison.

### Where the port's design made this defect likely

The design gave the choke point responsibility for a result type and a lowering. It needed an explicit invariant that WGSL overload resolution on the emitted operands must recover the same signature, including the precision of every intermediate. A concrete type stored at node index 1 cannot impose the precision of a child expression in WGSL. A validator can accept both programs. The test matrix should include one literal plus one named constant in either order, two named constants, all literals, nested expressions and a value near a rounding boundary. Include operations with a separate argument type and generation-time observation. Merely checking the returned type misses the error.

## 2. Four triage groups

Numbers below are zero-based within each group in `../equiv-canon/501d2badf-triage.json`. See `audit.py` and `audit.txt` for representative old and new sources.

| Group and keys | Decision |
| --- | --- |
| Literal 0, 3–59, 61–68, 72–73, 75–76, 84, 99–103 | In-range constant index spelling. Other changes behind those first differences include the two jelly examples (4–5) and the extra test-helper return (84). |
| Literal 1 | Gamma division changed meaning. Fixed above. |
| Literal 2 | The circles shift and product select a concrete integer operation. Preserve that selection. A general rewrite across an abstract shift can change overflow or sign behavior. |
| Literal 60 | Picking an element by a known index skipped conversions dictated by the other elements. Fixed in `8e1f17c67`, `expressions.ts → index`. Numeric shader operands use the common type before the array disappears. Pure JS literal indexing and picking references remain available. The old array test and the new 16777217 case flip (`before-pick.log`, `pick.log`). |
| Literal 69–71, 74, 77 | Named integer arithmetic or bitwise operations lost the concrete peer. Fixed by materializing the selected integer signature. |
| Literal 78–79, 90 | Exact f32 returns. Spelling. |
| Literal 80–81, 98 | Small integer comparisons give the same result here. Both inputs can remain abstract when the selected result is bool. No rule equating comparison overloads. |
| Literal 82–83, 85–89 | Exact scalar literals in vector compound assignments. The destination already fixes the component. |
| Literal 91–96, 97 | Shell-less default parameters now have a concrete integer type matching a supplied parameter. The small values here give the same results. Keep const types distinct. A defaulted mutable 0 (97) is i32 either way. |
| Constructor 0–6, 8 | Explicit f32 conversion of a named value where another operand or a formal already fixes f32. Key 2 also has interface changes (F2), key 6 includes the tonemapping changes above. |
| Constructor 7 | `-2147483648i` parses as negation of an unrepresentable i32. `i32(-2147483648)` is valid. Keep the repair visible. |
| Constructor 9 | Sin of a named integer lost the required f32 cast. Fixed through `callTyped`. |
| Array 0–23 | Both sources have explicit array types. Typed elements on one side enabled removal of only that constructor head by the earlier rule. 23 i32 cases and one f32 case (8). Spelling under a fixed element type. |
| Stage 0–2, 3 | Taking the address of a let was invalid. The new var is a repair. Key 3 is an unused literal from raising to the zeroth power. No observable change here. Never merge let, var and const generally. |

### Equivalence rule and tests

`wgsl-equiv/canonical.ts → materialize` and `types.ts → typing` implement the `materialization` rule. A direct integer index or unannotated let/var can default to i32. A typed vector, array, function parameter, f32 return, independently concrete arithmetic peer or known compound target can force the conversion. The checker verifies integer range and binary32 exactness from rational literals. A named abstract float in an f32 context can have an explicit f32 conversion. An abstract integer binding must have a direct, in-range literal initializer to gain an explicit i32 conversion. No inference from an outer return into arithmetic.

`checks.ts` tests positive pairs and negative controls for each family. Rejected controls include `1.0 / gamma`, casting only the quotient, two named abstract operands, -0 vs -0f, non-exact decimal floats, 16777217, out-of-range integers, changed signedness, unknown calls and const materialization. See `checks2.log` and `proof2.json`. The rule and its limits are in the tool README.

## 3. Oversized i32

`functions.ts → inferReturnType` and `statements.ts → letLocal/constLocal` now use `callArguments.ts → defaultInitializer` for inferred integer materialization. WGSL cannot materialize 120000000000 as i32. Even an explicit shader cast can fail. The generator uses the existing TypeGPU integer conversion while the literal is available. The result is -259084288i with the conversion warning. This also covers a named constant directly initialized with the literal. Arbitrary constant-expression evaluation is outside this helper.

`CAPTURE` in `typegpu-testing-utility/src/capture.ts` was itself a typed call. Observation could materialize an abstract operand and change what the test saw. It now uses the internal GPU callable symbol and records the original IR. The generator numeric-literals test only asserted types, so it could pass with invalid WGSL. `large-before.json` has two Naga failures including that test and the new regression. `large-after.json` has zero across five captures. The type assertion and the new return/local test pass.

## 4. Constructors, mutable values and shifts

The starting branch already had the same-type shortcut to `copyOf` in `callTyped`, explicit component conversions and compound shifts in `statements.ts → assignment`. I added regressions in `tests/gen/stdOps.test.ts` (5fff0c67c). A mutated local copy of a vec4u argument owns its storage without a constructor. A mutable -1 defaults to i32 and the mixed vector has i32 components. An indexed signed shift executes a private counter increment exactly once and emits `>>= 4u`. The existing unsigned case also passes. No separate production change was needed here.

## 5. Diagnostics

`Generator.typedExpression`, `calls.convert`, `functions.returnValue` and condition generation pass the original tinyest expression to `convertNode`. `ctx.gen.describe` formats it only when needed. `diagnosticType` restores struct and array names in conversion, operator, array length and property diagnostics. `arrayOfValues` uses the winning conversion information to issue a single grouped implicit-conversion warning. `std/operators.ts → neg` and `createCallableSchema.ts → callableSchema` report unsupported operand types.

`diag-before.log` and `diag3.log` show the original conversions, bool constructor, return, if, while, for, ternary, short circuit and missing-property diagnostics flipping. `diag4.log` covers aggregate comparison, logical operands and length. The [fixed list](combined-fixed.txt) includes exact names, including both implicit-cast warnings, the missing-property test, UnknownData conversion, std.neg on an unsigned vector, and both RHS boolean errors. I kept informative changes for earlier arity/overload rejection, more specific pointer types, raw data that fails before reaching bool, and conversion errors inside a callee whose original argument source is unavailable. Reordering with side effects now preserves evaluation order, so the old warning about changing it would be false.

## 6. Docs type check

`std/typeOf.ts` now explicitly permits `Value | undefined` while looking up an optional own node. With the docs project's indexing settings the destructuring had inferred only Value. The line 60 error in `docs-types-before.log` is gone. The six remaining docs errors come from starlight-blog virtual modules and indexing. No runtime type behavior changed.

## 7. Unroll

There was no `reading '0'` failure in the starting suite. The normal marker already wrapped an IR value. I reproduced that exception by omitting the iterable in JavaScript. `core/unroll/tgpuUnroll.ts` asserted a missing argument to Value and later indexed undefined. It now checks arity before storing the iterable. `tests/gen/unroll.test.ts` covers this error and reading the marker outside a loop. See `unroll-before.log` and `gen-after.log`. The 33 original unroll tests pass after a clean comparison and snapshot refresh. The older report did not give a reproducer, so I cannot establish whether its crash was this path.


## Checks and boundaries

- `timeout 900 pnpm exec vitest run --project='!browser' --maxWorkers=4 --exclude '**/individual-example-tests/**'` with the JSON reporter. The full runs are `unit1.json` (4,439 passing, 508 failing), `unit-final.json` (4,554 passing, 468 failing) and `head.json` (4,564 passing, 459 failing). These are intermediate revisions including merges. See the final reconciliation below.
- `integrated.log` covers 13 files with the corpus hook. 119 tests passed. The three docs snapshot differences described above remain. `integrated-naga.json` covers 94 captured WGSL entries. Naga rejects the existing experimental `buffer<32>` syntax and the existing uniform array of u32 with insufficient stride. All docs and new F1 regressions validate. The broader exploratory `final-naga.json` has 473 entries with 7 unsupported, 1 partial and 10 invalid including deliberately incomplete test fragments. No per-file verdict reported a newly invalid docs shader.
- `last.log` covers 142 passing tests across 10 files after the F2 expected-type cleanup, including all 26 generator regressions in the precision, stdOps and unroll files. The 5,000-local naming assertion failed once on the shared machine in `head.json` and passed on rerun.
- `timeout 60 node packages/typegpu-testing-utility/wgsl-equiv/checks.ts` passed 195 checks plus verdict and record assertions. `timeout 600 node --stack-size=6144 packages/typegpu-testing-utility/wgsl-equiv/prove.ts ../corpus-3/base` used the absolute corpus path. The original and final mutation proofs match. All 2,727 self and rename/shuffle cases passed. Of 2,164 valid entries, 1,555 are distinct. All 10,753 mutations were caught, including eight discard substitutions for otherwise empty deletions. The final failure list is empty.
- `tsc --noEmit -p` passed for typegpu-testing-utility. TypeGPU has three old .origin test errors assigned to F2 and four mock tuple errors in the new C2 pipeline test. The docs project still has the six dependency errors. `oxfmt --check` passed on F1 TypeScript files. `oxlint` had zero errors and one existing function-scoping warning in `functions.ts`. `git diff --check` passed.
- Snapshot changes followed per-file comparisons against the original baseline. The seven clean files are box-raytracing, std/range, unroll, std/copy, internal/capturedSnippets, tgsl/assignment and std/numeric/intdiv. Each was updated separately with the path before `-u` and a status check. `integrated-verdicts.log` confirms the seven clean verdicts after refresh. The last two only update warnings. I checked the older wording against `f68ea99c7`.
- `verdicts.log`, `verdicts2.log` and `warnings-compare.log` record why other files kept their snapshots. Besides the three docs files, remaining differences include the synthetic fallback with no signature, explicit sin precision, f16 intermediate rounding, matrix folding, newly required f16 directives, a change to the test-helper return, altered reference and address behavior, abstract comparison operands, removed unused declarations, unsupported pointer expressions, and changed or missing GLSL. Two GL warning expectations still use the bare type name. The old WGSL and GL generators both used `struct:Name`. I kept that consistent wording and left the GL file alone because its comparison is red. `std/numeric/neg` has no captured shader entries. New generator cases have no old capture keys.
- I did not run browser projects, unrelated docs examples, real GPU rendering, size or speed experiments. I merged F2 through `5ecfd3ea6` and A2 through `24e126020`. Both review sets are present. The F2 integration also brought in the JS target and size trims. Other fixes still on independent branches are outside this result.

## Hurdles

The offline dependency store was incomplete and Bun needed its installer after the script-free install. Concurrent integration changed type contracts and the failure set. One intermediate proof stopped at the Naga subprocess timeout. The final proof completed. My first materialization pass converted an unrelated texture level to an integer, which Naga rejected in jelly-slider. Limiting the extra pass to the signature being concretized fixed it. Another trap was that a testing helper could itself select a numeric overload.

## Where the brief or the plan was wrong

Restoring the old output and always computing at the selected precision can conflict. It already let two named abstract operands compute in abstract precision. The five original expressions can be restored while other values in the same shader change. The matching rule must keep that visible. The same-type constructor and shift reports had already been overtaken by the std port. The old unroll crash description did not identify a case still failing in the starting suite. The missing argument was reproducible independently.
