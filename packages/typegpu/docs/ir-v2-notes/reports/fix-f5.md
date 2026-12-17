# F5 — Numeric operands in the IR

Branch `ir-v2-fix-f5`. Head `4a946b64e5386f6496edfd92d65bc71b20c3ec8e`. Started at `259c471c8`. Merged `ir-v2` through `4b064be6b`. The standalone core commit is `99495f7a3` (`SHARED:`). The branch is local.

## Rule

In `packages/typegpu/src/core/function/callArguments.ts`, `callTyped` tries the CPU fold first. On an unfurled abstract call, a literal paired with an abstract name gets its selected default type. That literal selects the precision, including in comparisons. A concrete peer can supply the conversion of a name. Two abstract names keep their abstract result. A float operation on integer names needs a float operand, as in `f32(a) / b`. Explicit casts still work.

`convertNode` leaves abstract floats bare in a typed destination. `foldOnCpu` keeps a promoted literal or the double produced by the fold. `literalValue` rounds it when consumed as f32. Fully concrete arithmetic still rounds intermediate results. In `tgsl/stdLowering.ts` a power rewrite that removes the exponent preserves the precision it supplied. Each nested min or max has the type of its own operands. The GLSL printer concretizes an abstract builtin result when choosing the argument component. A new test demonstrates WGSL `max(scalar, limit)` and GLSL `max(float(scalar), limit)`. Before that printer fix, the GLSL call mixed int and float. The existing saturate test also passes with `clamp(float(scalar), 0.0, 1.0)`.

The old generator at `f68ea99c7` gave references to local constants concrete types internally, but emitted the original initializer. It converted a peer literal against that reference. The reference itself already held text. This explains `let b = (a + 1i)` in the old capturedSnippets capture. F5 gives `let b = a + 1i`. The old shift path converted only the count and returned the left operand type. WGSL makes a shift with a runtime count concrete. `tgsl/gen/expressions.ts` records that type, so the in-range peer of this shift can remain bare too. The old fallback emitted its original literal. Omitted parameters used ordinary const declarations. `tgsl/gen/functions.ts` now keeps literal defaults abstract and materializes nonliteral let defaults. All eight fallback and default rows match.

## Checks on the precision examples

The six affected assertions in `tests/gen/precision.test.ts` now check bare names with typed peers, bare all-name builtin arguments and arithmetic, and the unsigned shift count. The added cases cover two names and the IR type, nested operations, both operand orders near 2²⁴, folded thirds, a subsequent f32 subtraction, named integer division, runtime shifts, exponent elimination and a variadic prefix. The original test names and call order remain intact.

Naga 30.0.1 accepted `precision.wgsl`, `clouds.wgsl` and `rounding.wgsl`. They check the original five F1 inequalities, the Hable product, a rounding boundary, the shift, a folded third and the four numeric decisions below. Naga rejected `invalid-min.wgsl` as expected. `builtin.wgsl` also checked that abstract builtin results can convert to f16.

## Remaining decisions

The 33 keys are in `final-33.tsv`. Five match byte for byte, 13 match strictly and nine more match under the existing canonical rules. Of the six remaining rows, four have a numeric difference.

- Clouds #1 keeps 0.4950000047683716. Naga evaluates the unfolded vec3f product at f32 precision. The old CPU multiply used a double factor and gave 0.4949999749660492.
- Multiplication with a u32 #0 keeps the result of `10f * 0.001f`. Naga proves the printed 0.010000000474974513f equals 0.010000000707805157f and differs from the old 0.01f. The i32 identity case is clean.
- extensionEnabled #0 keeps 6.6015625f. Each f16 sum rounds before widening. The old 6.599609375f fails the equality check.
- bitcast #1 keeps `i32(-2147483648)`. The positive token in `-2147483648i` exceeds i32.
- Circles #0 has the original `3 * (1 << (level - 1u))`. The two independent vertex builtins appear in reverse order. The attributes still map to the same parameters.
- Lines-combinations #0 has the original `r * c`. It has the same builtin order difference. In separate diagnostic copies, swapping only those parameters back made both files compare clean (`order.py`, `*-order.log`). The acceptance numbers use the untouched captures.

## Where the design made this likely

The first contract said to choose a result type in one place. A result annotation cannot change the child operation that WGSL evaluates. The second version forced every argument concrete. That also changed operations whose actual overload had always been abstract. The contract should require the type at every node to agree with WGSL overload resolution on the emitted children. Preserve the old evaluation precision at each intermediate. Emit only the operands needed to select it. Check again when a lowering splits a call or removes an operand. A target without abstract numbers must choose its own concrete representation.

## Comparison with the captured old generator

The baseline is `../corpus-3/base` (3,298 entries). The starting comparison is `../corpus-4/259c471c8-compare.json`. The final comparison includes the intervening merges. I used the repository tool unchanged. I joined its results by file, full test name and index in `compare.py`. No clean entry regressed. Before integration the intermediate capture already gained 27 clean entries with zero losses (`thirdcap-summary.txt`).

| Canonical verdict or group | Start | Final |
| --- | ---: | ---: |
| Identical | 1,213 | 1,235 |
| Equivalent | 891 | 897 |
| Equivalent only with canonical rules | 398 | 403 |
| Total clean | 2,502 | 2,535 |
| Different | 255 | 227 |
| Missing | 177 | 123 |
| Changed GLSL | 119 | 139 |
| Kind or language changed | 79 | 108 |
| Record dependencies | 10 | 10 |
| Different records | 156 | 156 |
| Added | 273 | 300 |
| Docs clean of 281 | 256 | 269 |
| TypeGPU clean | 1,853 | 1,868 |

The docs have 12 remaining differences. The TypeGPU package has 215 different, 19 missing, 13 different records, five kind or language changes and 255 additions. Full strict and canonical counts are in `final-summary.txt`. The comparator still exits nonzero on outstanding differences. Jelly-switch, jelly-slider and tonemapping all compare clean under the existing canonical rules.

I ran the full capture with SHADER_CORPUS_CONTINUE=1 and `timeout 900 node_modules/.bin/vitest run --config packages/typegpu-testing-utility/wgsl-equiv/corpus.config.mts --project='!browser' --maxWorkers=4 --update=none`. The capture suite had 4,760 passes, 397 failures, one expected failure, two skipped and one todo. It includes the docs. I used `timeout 600 node --stack-size=6144` with the tool's compare.ts and --json. I ran validate.ts under timeout 300.

Naga accepted 2,443 of 2,965 WGSL entries before and 2,458 of 2,983 after. No previously accepted entry disappeared or failed. Docs stayed at 267 of 281. TypeGPU went from 1,948 of 2,332 to 1,962 of 2,349. All 20 precision captures passed. Unsupported stayed at 22 and invalid at 67. Partial rose from 433 to 436. All three new partial keys are isolated resource linker fragments in the merged review-c2.resources R04 tests. Two lack a definition for used. One has an incomplete global declaration. See `final-naga-summary.txt` and `final-naga.json`.

## Unit tests and acceptance

Both runs used `timeout 1500 node_modules/.bin/vitest run --project='!browser' --exclude '**/individual-example-tests/**' --reporter=json` with separate output files. The starting failures match the supplied list by name, including duplicates. The lists below preserve full names.

| Unit suite | Passed | Failed | Pending | Todo | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Before](before.txt) | 4,658 | 403 | 2 | 1 | 5,064 |
| [After](final-unit.txt) | 4,720 | 362 | 2 | 1 | 5,085 |

[50 failures cleared](final-unit-fixed.txt) and [nine appeared](final-unit-new.txt). Seven of the nine are already in the integrated 0fdb71aa8 failure list. Compared with that list this branch clears 16 and adds two. All nine are snapshots.

- The GLSL auto-struct entry and the four textureSampling cases (laid-out and fixed resources, each in GLSL and WGSL) use the merged parameter name _arg_0 in place of input or input_1.
- The destructured-parameters case in gen/functions has the same rename. The recursive specialization case switches which function gets outer and outer_1. Both changes came from the merge.
- F5 changes two shell-less default cases in gen/functions. Resolving directly with all parameters omitted now emits `const a = 2` and `a * 0.5f` in place of `2i` and `f32(a) * 0.5f`. The optional case declares `by = 1` in place of `1i`. All 24 keys for this test file are additions against the old baseline. There is no clean file comparison to authorize a snapshot update.

Three of five edited unit files passed before. All six pass now, including the new GLSL test. A focused precision, stdOps and integrated expressions run passed 33 tests. The refreshed files plus focused checks passed 99 tests across 20 files. The GLSL regression and saturate passed together. See `fourth.log`, `verified.log` and `gl-after.log`.

Both previously rejected a2-integrated.expressions cases pass. All eight previously rejected docs examples reach snapshot checking without IR errors. Box-raytracing, game-of-life, jelly-knob-lifecycle, jelly-slider, jelly-switch and tonemapping pass. The run in `a2-docs.log` still has two snapshot failures. Lines-combinations differs in vertex builtin order. Cubemap-reflection differs in pointer printing (`arrayLength(prevVertices_1)` versus `arrayLength(&(*prevVertices))`), names and the restored `triBase + 1i`. Their whole-file baseline comparisons are red. I left both snapshots intact.

## Changes outside my files

The numeric fix also touches tgsl/gen/expressions.ts for runtime shifts, tgsl/gen/functions.ts for omitted parameters, tgsl/stdLowering.ts for operations that change their operands and the GLSL printer for target-specific materialization. A new typegpu-gl test checks both targets. No shared contract, schema, comparator or canonical rule changed.

I refreshed 13 example files and four unit files. Each had a clean comparison first. Each update used `timeout 180 node_modules/.bin/vitest run path/to/file.test.ts -u --project='!browser'` followed by git status. See `merged-verdicts.log`, the individual update logs and `snapshot-status.log`. The complete diff against ir-v2 spans 24 files, +824 / −702. Five production files account for +106 / −45. Of the 45 removed lines, 24 mention a type or conversion identifier. None carry schema code.

## Other checks

- `timeout 180 node_modules/.bin/tsc --noEmit -p packages/typegpu` went from three pre-existing .origin errors in switch and shellless to zero after integration. The edited files had zero before and after. The typegpu-gl check also passed.
- oxfmt --check passed on all 24 files. oxlint found zero errors and one existing warning for unused isNegativeLiteral in the GLSL printer. git diff --check passed.
- The esbuild ESM link with external packages passed using packages/typegpu/src/index.js. My first attempt named a nonexistent index.ts.
- No prove.ts run was needed. No equivalence rule changed.

## Hurdles

The checkout lacked dependencies. I cloned the installed dependency directories locally with relative workspace links. A first attempt to preserve abstract types lost the GLSL cast. A broad integer suffix change regressed previously clean comparisons. I narrowed the rule to a shift with a runtime count and an in-range peer. Rounding every promoted value at emission also changed literal spelling. Reading the concrete value at the next fold keeps both the spelling and the arithmetic. The shared core commit isolates the change for other branches.

## Where the brief was wrong

The oklab source uses `f32(1) / 3`. That is a mixed expression, so handling only an abstract fold followed by a cast would miss it. Clouds is one of several justified numeric differences. The u32 multiplication example also differs by one f32 step. An intermediate precision change need not survive the final conversion in every jelly expression. The Hable product in precision.wgsl gives a concrete inequality.

## Blocked by another package

No implementation dependency remains. The two docs snapshots above still need the independent vertex ordering and pointer differences resolved or accepted. Their comparisons prevent updating them under the F5 rule.

## Left undone

I did not refresh any file with a red or missing baseline comparison. I did not run browser or GPU rendering, a standalone GLSL compiler, size measurements or performance tests. The numeric checks use Naga constant evaluation and the GLSL checks inspect generated source.
