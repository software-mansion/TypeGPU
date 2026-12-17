# TypeGPU IR port of std calls and constructors

Branch `ir-v2-gen-std-ops` at `3761b31b9c7296aa1b1fd5b2f8562f16895fe460`. The early operator and constructor gate is `3de085d73`. The last integration merge includes `ir-v2` through `3c45b5426`, the parser shift rule, review B, resources, raw, functions, std-rest and resolution. I also pulled in expression and statement work. Later merges used rerere disabled and I checked the owned diffs.

## What moved

The std overloads now take and return IR types. The schemas resolve once at the constructor boundary. Their GPU path uses `constructorSignature` and `callTyped`. Operators and infix methods share the typed path. CPU implementations remain usable directly. The old 507-line schema conversion module, 89-line infix dispatch, deprecated call helpers and last unused generation helper stubs are gone. No importers remain. The shared typing module no longer has the unused tag-compatibility escape hatch.

`callTyped` validates the descriptor's argument count before evaluating its signature, converting, folding or emitting a call. It converts literals before CPU folding, including integer wraparound and half precision. It checks buffer parameter layout separately from type conversion. Struct conversions match members by name, preserve destination order and avoid duplicating effectful sources. Explicit constructors convert mixed subvectors, preserve copy ownership even for named scalars and materialize the selected precision of named abstract floats or integer angles before trigonometric lowerings. An indexed unsigned shift assignment now evaluates its index once. The WGSL printer handles very long min/max chains iteratively.

## Counts

| Measure | Contract c7238c12d | Port |
|---|---:|---:|
| tsc errors, original scope including wgsirTyping | 179 | 0 |
| tsc errors, with internal/generationHelpers | 180 | 0 |
| tsc errors across typegpu | 501 | 3 |
| Original 65 Vitest files passing | 39 | 60 |
| Tests passing / collected | 486 / 624 | 644 / 656 |
| Helper, new generator and review B files | separate | 3 / 3 files, 24 / 24 tests |

Two baseline files could not load. The cases changed as snippet tests were ported and helpers restored. The helper file later accounted for 25 errors on integration as the old APIs disappeared. Its expression-branch port landed concurrently. I combined the two versions to cover node shapes, origins, boxed identities and known construction. The remaining 3 errors are test reads of `origin` in `tests/switch.test.ts` and `tests/tgsl/shellless.test.ts` (two).

The contract diff across the 15 production paths in section 7 is +515 / −1,223 lines. Across those paths, shared typing and the test selection it is +1,169 / −1,935 in 36 changed files. These are integrated checkout counts including changes by others. See `production-port`, `stats-port` and `env` here.

### Typing line count

Against `f68ea99c7`, 944 local lines of typing and conversion became 509, a reduction of 435 (46%). 853 marked old lines disappeared and 421 marked new lines were added. Against the contract the corresponding counts are 805 deleted and 370 added, including one deletion in the adjacent `data/vector.ts`. Thus about 804 of the 1,223 deletions in the section 7 production paths concern typing or conversion. The old and new totals include unchanged syntax. A few unchanged lines moved into or out of a marked region.

`lines.cjs` and `contract-lines.cjs` use the TypeScript AST to mark signature functions, signature fields, builtin overload arguments, conversion helpers and type selection in call dispatch. They count whole physical lines including braces, and all of `std/signatures.ts` and `tgsl/conversion.ts`. They exclude unrelated CPU implementations and the printer. See `lines-port.tsv` and `contract-lines.tsv`. This is a scoped estimate. The earlier 405-line comparison covered a narrower rule set. Shared `wgsir/typing.ts` already existed at both baselines and grew from 959 to 1,041 lines, including other packages' additions. Even charging the entire 82-line increase here leaves 353 fewer lines across these two scopes. The inventory's warning about retaining schema plumbing was warranted. Argument conversion is still substantial even with overload choice shared.

## The 208 disagreements

I replayed each input in `typing-final/disagreements.json` against the current IR implementation. `disagreements.mjs` produced `decisions.tsv` in this directory, one row per case with old answer, expected node answer, observed answer and detail. All 208 matched.

| Cases | Decision |
|---:|---|
| 111 | Reject tag-only conversions. These were 62 pointer pairs, 28 arrays, 15 implicit pointer pairs, 4 arrays to pointers and 2 atomic pairs. |
| 8 | No common type for incompatible implicit pointers in both orders, alone or with an additional scalar. |
| 5 | No ordinary conversion for a buffer view. At the call boundary 3 buffer prefixes fit. The 2 array-to-buffer pairs have different access modes. The current layout predicate alone accepts all five, so the caller also checks access. |
| 84 | Reject malformed matrix products. Each operand order had 12 wrong component types, 6 wrong dimensions and 24 wrong on both counts. |

`tests/wgsirTyping.test.ts` and `tests/internal/getBestConversion.test.ts` now exercise the node decisions directly. The old schema comparator is gone. `tests/gen/stdOps.test.ts` covers bad matrix dimensions and the buffer seam through shader generation. No valid-call snapshot was changed to accept any of the 208 old decisions. No related expected-failure marker remained to flip.

## Review B finding 5

I reproduced the extra argument bug at `4c63bb694` (`arity-fail`). The review regression now passes. Fixed and bounded descriptors check both ends, including nonempty variadic reductions. `builtin` derives the count from a static signature or defaults to unary for dynamic families. Multiargument families supply it. Texture ranges span the public overloads. They do not prove that a particular texture kind supports every count within that range. Constructors check their own shapes, and custom dual implementations can supply their own signature logic. Defaults for user functions are handled by the function generator.

`check-arity.mjs` probes lengths 0 through 5 except the correct length with an unusable context. All 535 calls over 107 fixed-arity exports threw the expected count error before conversion. I also tested too few arguments to clamp, too many literal arguments to length and an empty max. I did not replay the outside review's entire 8,699-case run.

The isolated cost covers the descriptor data, defaults and runtime check together. I ran the same bundle script immediately before and after `48989d92d`. Labels are `std-ops-arity-base` and `std-ops-arity-after`.

| Entry | Minified bytes added | Brotli bytes added |
|---|---:|---:|
| esbuild data | 399 | 48 |
| esbuild resolve | 662 | 120 |
| Rolldown data | 391 | 102 |
| Rolldown resolve | 508 | 132 |

## Bundles

I ran `node "$S/generator/bench/bundle-size.mjs" "$PWD" --label std-ops-port` and the same script with `std-ops-before` on the contract. The numbers are minified bytes / Brotli bytes. See `generator/bench/results/bundle-std-ops-{before,port}.json` under the shared scratch folder. The only difference from measured commit `420e9a486` is the gen-stmt report.

| Entry | Contract | Port | Change in Brotli bytes |
|---|---:|---:|---:|
| esbuild data | 66,610 / 17,779 | 56,646 / 15,358 | −2,421 |
| Rolldown data | 64,074 / 16,732 | 54,342 / 14,404 | −2,328 |
| esbuild resolve | 277,628 / 71,512 | 328,005 / 87,282 | +15,770 |
| Rolldown resolve | 131,474 / 36,106 | 200,654 / 56,241 | +20,135 |

The data entry recovered more than the reported 1.8 kB contract increase. The separate `data.cjs` esbuild probe attributes 6,856 minified bytes to shared typing and 3,146 to callArguments. Neither deleted path appears. The probe uses a slightly different entry wrapper, so the script above controls the totals. The previous typing-final standalone esbuild estimate was 9,894 / 3,337 bytes for the rules. Only a subset survives the data entry. Resolve now contains the other merged packages' generator, resource, layout and lowering code. The contract still threw on those paths. The net increase cannot be attributed to the std port alone or used as an end-to-end saving.

## Typed-call benchmark

`bench.mjs` builds the archived `f68ea99c7` sources and current sources into separate production ESM modules in the same Node v26.15.1 process. The duplicate-version warning is expected. Both call the real GPU implementation on prebuilt nonconstant arguments in initialized contexts. The script checks old output types and new result types, node kinds and casts, and retains results in a ring. It alternates AB and BA, six warmups then 24 pairs of 80,000 calls per case. `bench.json` contains the raw pairs. Times are median ns per call with p10–p90 in parentheses. Speedup is the median paired ratio.

| Call | Old | IR | Speedup |
|---|---:|---:|---:|
| add(f32, i32) | 804 (771–875) | 180 (173–197) | 4.47× (4.27–4.63) |
| add(f32, f32) | 375 (334–408) | 158 (147–170) | 2.39× (2.15–2.55) |
| sin(i32) | 1,186 (1,068–1,318) | 478 (400–543) | 2.59× (2.36–2.83) |
| vec2f(f32, i32) | 602 (584–638) | 132 (127–149) | 4.57× (3.94–4.73) |

The old path builds snippets and WGSL strings. The new path stops after building the typed expression. This measures overload selection, conversion and result building. It excludes flattening, complete resolution and compiler time. The earlier typing-only replays reported 2.99–3.14× and 3.46–3.53×. The shared machine is noisy. The prior run (`bench-final.log`) saw 4.16×, 2.23×, 2.36× and 3.26× on the preceding tree.

## Corpus and checks

`check.zsh port` bundles and imports strict ESM and runs `tsc --noEmit -p packages/typegpu`. Strict linking passed, with the three unrelated test errors above. `final.zsh port` runs both test selections, the arity and disagreement audits, corpus capture, comparison and Naga validation, timing and bundles. All test and benchmark commands used timeouts. `oxfmt --check` and `oxlint` passed on all 34 surviving changed paths in scope. `git diff --check` was clean. Searches found no imports of the deleted conversion, dispatch or snippet helper functions.

The 65-file capture against the matching slice of `corpus-3/base` contains 144 WGSL entries on both sides, 132 distinct per side. 62 are byte-identical. The comparator found 129 equivalent including identical, 14 different and one annotation difference. No missing or added entries. No new Naga rejections. Three previously invalid entries now validate. The separate validator reports one existing Naga frontend limit on the 3,000-argument max, three standalone matrix fragments and two deliberately undefined fallback calls in dualImpl tests. See `compare-port.log`, `candidate-port-naga.json` and `diffs.py port`.

| File under tests | Entries flagged | Explanation |
|---|---:|---|
| numeric.test.ts | 2 | f16 is now enabled for shaders that require it. Both now validate. |
| std/bitcast.test.ts | 1 | The minimum signed integer prints as `i32(-2147483648)` and now validates. |
| std/boolean/isCloseTo.test.ts | 1 | The private u32 has an explicit zero initializer, equal to its default. |
| std/numeric/add.test.ts | 4 | The test helper now resolves a real return value instead of an empty body for type inspection. All assertions pass. |
| std/transpose.test.ts | 1 | A redundant matrix type annotation is inferred. |
| tgsl/conversion.test.ts | 6 | Five type-inspection helper returns as above. One i32 array now spells its concrete literal suffixes. |

The five failing files are the table above except add. Twelve assertions still compare old snapshots, including unsupported/unknown input wording, conversion warnings and a missing-property diagnostic. The warning spy can retain previous output after a failed assertion. No remaining failure in this selection is a NotPortedError. The per-file corpus rule bars refreshing these snapshots. I refreshed only clean files, one at a time with the file before `-u` and status after each. These were allEq, div, inverseSqrt, mod, not, bitShift, intdiv, mix, mul, vector and rotate.

Other checks during development included direct gate tests, shift and mixed comparison shaders, known composites, buffer fits/overflow, explicit subvectors, conversion before folding, struct reordering, arity, helper origins and copied scalar references. The targeted wide max, mutable-list conversion and P1 private initializer checks pass. The original parser test file had gone, so P1 now lives in wgsirTyping. The indexed unsigned shift test failed before the fix and passed afterward. The 37-case shift selection passed. Initial partial test runs hit unported dependencies and outdated helper imports. The final selections supersede those runs. A separate reference-file run exposed the scalar copy issue. Both valid scalar-copy paths passed after the fix. That file still had 11 snapshot mismatches, a missing error for a returned ref and a shell-less implicit pointer losing its reference in a call. I left those to the expression/function owners. See `test-overlap` and `test-copies`.

## Changes outside my files

- `src/tgsl/gen/generator.ts` exposes the effect walk and buffer layout check in two CONTRACT commits. This keeps those implementations off the data-only path. No new effect kind was needed.
- `src/data/vector.ts` dropped obsolete schema plumbing. `src/data/halfBits.ts` factors the existing half conversion out of numeric so literal conversion can use it without an initialization cycle.
- `src/data/assignInfixOperators.ts`, `src/tgsl/accessProp.ts` and `src/tgsl/gen/calls.ts` bind GPU callables for external and generated methods and remove the special dispatch. `src/tgsl/gen/expressions.ts` shares operator type selection. Merge resolution guards boolean Tinyest expressions before indexing in calls and expressions.
- `src/tgsl/gen/construct.ts` preserves copied named constants. In `src/data/ref.ts` I combined the expression owner's constant and pointer checks with the statement owner's copy handling. `src/tgsl/gen/statements.ts` uses compound right shift on an unsigned target to avoid duplicating a dynamic index.
- `src/std/array.ts`, `atomic.ts`, `bufferView.ts`, `copy.ts`, `discard.ts`, `subgroup.ts` and `texture.ts` supply arities. Buffer views preserve their indices. `src/std/derivative.ts` uses the shared diagnostics. The owner's version of the buffer type name in `src/tgsl/gen/typeName.ts` prevailed.
- `src/tgsl/generationHelpers.ts` lost unused snippet stubs. `src/wgsir/flatten/wgsl.ts` avoids overflowing the printer stack on long min/max chains while retaining operand order. `tests/gen/stdOps.test.ts` covers the integrated paths independently.

## Blocked by another package

The previous function, statement and expression gates no longer block this selection. The wider package still has the three test errors and separate reference failures described above. `data/snippet.ts` still has other importers, including `internal.ts`, `types.ts`, `tgsl/gen/facts.ts` and `tgsl/stringifySnippet.ts`. No std-ops path needs it.

## Left undone

I did not refresh the twelve snapshots in files with flagged corpus entries, run the whole monorepo, browser or example suites, or benchmark end-to-end resolution. The second typing review `ir-v2-fix-a2` at `26d58043a` was outside `ir-v2` at the last merge. I did a scratch build with its stricter rules, layout and constructor adapter (`a2.mjs`, `preflight`, `decisions-a2.tsv`). The 208 ordinary decisions and six representative calls passed. This was a compatibility probe only. On integration keep the generator's common type, access and address helpers, and route callable schemas through `castConstructorSignature`, which delegates to its new strict `constructorSignature`. Use the raw candidate list for its revised `findBest`. Its layout predicate rejects the two access mismatches itself. The current replay's extra five-layout-acceptance assertion will need adjusting.

## Hurdles

The worktree needed dependencies and the Bun binary after a script-free install. Concurrent ports moved helper signatures and test coverage, and the shared rerere cache could lose changes. I reconciled the helper tests and checked the owned merge diffs. One intermediate commit (`85c9929fc`) got ahead of a running type check and exposed two inference errors. The next merge (`585009716`) supplied the signature annotation. The final owned count is zero. Runtime checks found issues that types missed, notably double evaluation of an indexed shift target, a cast after folding instead of before it, and losing the addressable copy of a scalar.

## Where the contract, the decisions or the work package was wrong

The signature family alone cannot distinguish legal argument counts. A unary and a ternary builtin can share the same type rule. Arity belongs on the descriptor. The buffer exception also needs a call-boundary layout and access check, separate from ordinary type equality. Bound JS vector methods can escape before shader generation, so deleting infix dispatch needed changes at both binding sites. A same-type constructor can change ownership even if no conversion is needed. A named abstract constant can pick a different lowered overload unless the selected precision is made explicit. Finally, the test file gate combines output spelling, diagnostic snapshots and helper-generated shaders. A correct enable directive or a better type-inspection helper can prevent unrelated snapshot updates in the same file.

