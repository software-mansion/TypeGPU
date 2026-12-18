# Typing and typed calls

Local branch `ir-v2-small-typing` at `2c9f5c2fb84c4b6762ca34ebe8a7239bb169f49f` on `ffe1a478d`. The port branch `ir-v2-main` had no `GATE:` commit at handoff. These results precede that merge. Its string-argument diagnostic in `callArguments.ts` should stay just after signature selection.

The group fell from 21,405 to 16,908 bytes. It misses 9,000 by 7,908. Rolldown resolve saved 4,603 minified bytes and 841 Brotli bytes. No change to tests, snapshots or shader text.

## Design

- Callable schemas already know the result and component. Check widths while producing the parameter types. Keep same-shape conversions and the special array and struct diagnostics. The parser and validator still use the full WGSL constructor checker. Tree shaking removes it from resolve. The only shared change is the two-line import and call in `tgsl/gen/schemaCalls.ts` in `21d024bdf`.
- A seven-by-seven matrix holds packed scalar ranks and actions. It initializes on the first nonidentity scalar conversion. The order follows the contiguous scalar kinds. A loop walks matching array and vector or matrix shapes before looking up the component conversion. Nested conversions still use WGSL rules only. The overload search keeps the winning conversions and stops scoring a candidate when it cannot beat the previous one. Earlier candidates win ties.
- Arithmetic casts only scalar operands. The WGSL rule handles vector and matrix shapes once. A vector in a matrix product supplies one row on the left or one column on the right. The integer evaluator checks range once at the result of a binary operation.
- Typed calls scan for abstract names, literals and all-integer operands together. CPU folding and f16/f32 rounding stay in place. Size and alignment use one layout traversal with a flag so that alignment never reads an override-dependent size.
- Costs include a table tied to the scalar kind order, a labeled loop in overload ranking, and a narrower contract for schema calls. The schema caller diagnoses a nonscalar passed to a scalar constructor. General WGSL callers retain their own diagnostic.

## Steps

Bytes. RD means Rolldown and ES means esbuild. Only the group and the first resolve column are minified. The next four columns are Brotli. Time is paired change on Node against the starting IR, particles then procedural.

| Commit | Step | Group | RD resolve | RD resolve br | ES resolve br | RD data br | ES data br | Time |
|---|---|---:|---:|---:|---:|---:|---:|---|
| ffe1a478d | Baseline | 21,405 | 214,689 | 60,246 | 90,589 | 10,590 | 11,271 | reference |
| 21d024bdf | Schema constructors | 19,456 | 212,687 | 59,761 | 90,096 | 10,590 | 11,271 | −7.0%, +0.9% (one run) |
| 3aba636a1 | Operators and conversion | 17,751 | 210,970 | 59,504 | 89,819 | 10,521 | 11,198 | −6.4%, −4.2% (one run) |
| ebf8f948f | Buffer layout and typed calls | 16,992 | 210,158 | 59,393 | 89,683 | 10,521 | 11,198 | +3.1%, −6.4% (one run) |
| 2c9f5c2fb | Iterative shape matching | 16,908 | 210,086 | 59,405 | 89,642 | 10,521 | 11,198 | −11.75%, −5.19% (median of three) |

## Experiments and remaining cost

A vector overload string with digits for argument widths gave 212,786 / 59,813 RD resolve against 212,765 / 59,810 with the original width loop. It allocated a string per call. Kept a single width and conversion pass. A top-level rank table gave 212,449 / 59,750 but grew ES data from 11,271 to 11,384 Brotli. Lazy initialization and pure candidate factories removed this cost.

The premise that the generator loads most rules solely for validation did not hold. Compound assignments call the WGSL binary rule. Shifts need evaluation stage. Constant materialization, switch selectors and type equality need integer evaluation. Hoisting uses constructibility. The raw header reader checks spelling against the shell. The generator itself imports layout to decide whether a typed pointer is large enough for a buffer parameter. Removing layout needs a way for every buffer parameter producer to provide the check, including shells constructed from type nodes.

I parsed the plain Rolldown bundle with the TypeScript parser and minified statements with esbuild. Scaling within the attributed typing module gives rough costs of 3.1 kB operators, 2.0 kB conversions and equality, 1.9 kB categories and access, 1.6 kB evaluation, 0.75 kB concretization and constructibility and 0.63 kB constructors. The module totals 9,876 bytes. Typed calls add 4,891, layout 1,044, infix registration 636 and type nodes 461. The family registry has five keyed operators. The full parser builtin table is already absent. Even deleting all remaining operators, constructors and layout would miss the target. Further large savings need changes across the generator, such as specializing the set of supported operations when the plugin transforms shader functions. Dynamic shaders would still need a fallback.

The first combined ranker left a cycle of unused functions in eight std imports. They grew 251 to 253 bytes. An iterative matcher reduced std.abs from 25,277 to 24,235 bytes against 25,026 at baseline. It also removes recursion through arbitrarily deep matching array types. The 12-byte RD Brotli increase is within build noise.

## Verification

- Seeded captures at baseline and after each commit passed. Each recursive diff was empty across 272 files, 3,567 shader records and 414 describe records. The temporary setup used seed 117440512 per test in rawFn and targetOptions. No capture files were normalized.
- Compared 111,322 distinct typing queries with the original implementation, including invalid operators and exact error messages. Another 178,692 comparisons covered integer boundaries, constructor signatures, implicit pointer masks, candidate lists, alignment, byte size and buffer compatibility. No mismatches.
- TypeGPU tsc, style and circular dependency checks passed. The full corpus runs exercised the module validator, linker, parser, GLSL and JS targets. No validator rejections in successful generation.
- All exports decreased from 97,837 to 97,033 Brotli on RD and from 101,810 to 101,110 on ES. Minified sizes went from 375,793 to 371,176 on RD and 381,382 to 376,650 on ES.
- The named tsdown tree-shaking tests covered 358 entries. 175 shrank, 183 stayed the same and none grew. Total size decreased by 93,368 bytes across these entries.
- Unseeded non-browser Vitest passed all 405 files with 5,250 passes, one expected failure, two skipped and one todo. Two earlier runs on the layout step hit the five-second timeout in the probability example under load. The final run passed with default workers and unchanged timeouts. No test or snapshot edits.
- The final esbuild resolve entry went from 335,871 to 331,036 minified bytes. RD data decreased from 41,753 to 41,592 minified bytes and ES data from 43,563 to 43,338.

## Resolve timing

Each process interleaved base, v1, final and typ4. The table shows median milliseconds for final (starting IR) and typ4 (head). Each delta is the median of 12 paired round changes. A round used 300 particle resolves and 25 procedural resolves. Intermediate commits have one Node measurement each. Steps two and three shared a separate process with the starting IR.

| Process | Particles start | Head | Paired | Procedural start | Head | Paired |
|---|---:|---:|---:|---:|---:|---:|
| Node 1 | 0.2484 | 0.2148 | −14.18% | 10.2609 | 9.7217 | −6.66% |
| Node 2 | 0.2673 | 0.2198 | −11.75% | 14.8384 | 15.4629 | +3.47% |
| Node 3 | 0.3738 | 0.3749 | +1.86% | 14.2920 | 13.9803 | −5.19% |
| Bun | 0.3520 | 0.3143 | −12.24% | 7.3634 | 6.8726 | −3.82% |

Machine load varied. The procedural increase in the second Node process did not repeat in either other Node process or Bun. No repeatable slowdown above 2% on either workload.
