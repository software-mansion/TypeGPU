# Raw WGSL generation

Branch `ir-v2-gen-raw`, head `3c77df0e144dfab50f50b32a42f6a05b95a96cce`. Local commits only. The gate is `e564cdbd5`. Contracts are `0e5b2c0c7` and `25c74a54d`.

All nine assigned files pass, 235 tests. The final corpus has all 278 baseline entries and no new Naga rejections. The stock comparator still reports differences described below. A second comparison on reviewed copies matches all 241 shaders and 37 records.

## Implementation

- Raw functions use a raw declaration with a self hole, attribute nodes, the shell's type nodes, and the original body with holes. A small reader accepts tokenized header types, including type holes, literal counts, pointers, compound types and shorthand. It compares with `typesEqual`. Nominal struct identity survives aliasing, compact syntax, a linker and random naming. Error diagnostics are the only place that spells types for comparison failures.
- Templates are anonymous raw roots. Their identity excludes the tail from generated declarations. A declaration is also an explicit root. A reference to it produces a zero-width use edge, including in otherwise discarded header material. Snippets use typed raw expressions. They may also supply incomplete fragments, so a raw caller inserts their parts and binds free aliases at this occurrence, without editing a cached node.
- The front end records directives, source comments, locals, declared and free identifiers during tokenization and lexical analysis. Directives and raw scope replay through the context. Unnamed externals get a module-local path hint. An unused getter stays unread. String injection is rejected. No generation import of the WGSL parser or lowerRaw. No string stitcher, resolvable string, snippet wrapper, global snippet map or shader-name substitution.
- `tests/gen/raw.test.ts` adds nine checks covering self and use holes, identity, lowerRaw and validation, shared snippets, linker prelude records, header recursion, unused getters, entry attributes, duplicate directive comments and trailing line comments.

## Counts

`tsc --noEmit -p packages/typegpu` went from 16 errors in the owned generator files to zero. Whole project 501 to 46, all remaining errors are in other tests. The initial nine files had 1 passing file, 8 failing, 23 tests passing, 208 failing and 4 expected failures. All nine pass at head with no expected failures. Three declaration regressions now assert successful folding with effects retained. The loose-schema regression came through the resources merge.

`git diff --stat c7238c12d -- <paths>` is in `stat.txt`. The eight source files total +521 / -332, including shared changes to tgpuResolve and rawSource. The three text-substitution files lose **180 lines**. Externals loses 124 and gains 145 for node binding. Stitch loses all 40, resolvableString all 16. Net -35 across the three. I counted 14 removed lines touching type or schema work during generation, including typed snippet construction, resolving automatic aliases, header type rendering and consuming typed snippets. See `removed-type-lines.txt` for the precise count, excluding type-only imports and comments.

## Corpus and decisions

I copied only the nine assigned paths from `S/corpus-3/base` into `base` here. Eight have entries. Captures used SHADER_CORPUS_CONTINUE=1, the shared corpus config, --update=none and three workers. Comparison used the shared compare.ts with --stack-size=6144. Validation used validate.ts against unmodified output, compared by file, test and index with S/corpus-3/base-naga.json.

- `head-compare.log` has 186 equivalent, 32 annotation, 4 unreachable in old, 19 different, 30 equivalent WGSL records and 3 different record groups. Group counts do not count individual records. There are no missing entries, extra entries or record dependency discrepancies. Old and new each have 228 resolves, 2 pipelines, 11 outputs and 37 records.
- `head-naga.json` has 23 invalid and 21 partial, zero unsupported, zero newly rejected. The corpus includes incomplete templates, negative cases and isolated records. This does not claim that every shader is valid.
- `audit.py head` creates separate copies for a second pass. `head-checked.log` reports **241 equivalent, 37 equivalent WGSL records**. The baseline, normal capture and comparator were left intact. The script documents the exact reviewed cases. It is local evidence for this subset, not a general equivalence algorithm.
- Redundant concrete const annotations disappear for typed literals, bool and vec2u constructors. A module keeps its own external hints instead of permanently renaming a resource on the first resolve (decision 8). The test checks both modules and a fresh standalone resolve.
- Four unused array-returning functions disappear when length folds. Their explicit declarations, directives and comments survive. The audit checks that no call remains before dropping the exact obsolete helper. Repeated enables coalesce, including a list of extensions. Enables move ahead of diagnostics. Raw directives are separate from declarations. Comment checks run on the original output.
- The printer uses one workgroup component for trailing ones. In the minification tests the inner i32 function returns 1i, and the two unused bitwise and logical expressions with constant operands are const. In nested linker tests the two boolean constants produce a constant local, a trailing line comment gets a line break, and a return of 2 + 0 has i32 context. The three record groups contain the same changes or redundant annotations. The audit restricts these rewrites to the named cases.
- Checked the above before refreshing inline snapshots, one file at a time with the file before -u, then git status. No snapshots were refreshed for the unrelated printer failure below.

## Bundle cost

Ran `node S/generator/bench/bundle-size.mjs "$PWD" --label gen-raw-final`. Three production browser ESM builds per tool, zero byte spread. Both bundlers linked and imported the bundles. Measured the same dist twice more with copies in `bench/` that intercept only one JS module, without editing dist. One substitutes throwing entry points for the three raw generation functions. The other removes only the rawSource implementation and its private helpers, leaving public symbols and alias checks. The tokenizer remains shared by the minifier and printer. The controls reject optional parse/lowerRaw imports. Results are in `S/generator/bench/results/bundle-gen-raw-final.json` and `bench/results/bundle-gen-raw-final-{stub,frontend}.json`.

| Default resolve | esbuild bytes | esbuild Brotli | Rolldown bytes | Rolldown Brotli |
| --- | ---: | ---: | ---: | ---: |
| Head | 323282 | 86107 | 196022 | 54996 |
| Without generation entry points | 310518 | 81633 | 183644 | 50990 |
| Whole raw path delta | 12764 | 4474 | 12378 | 4006 |
| Without front end only | 317209 | 83918 | 190076 | 52908 |
| Front end delta | 6073 | 2189 | 5946 | 2088 |

The old +1858/+1528 Brotli measured replacing a scanner on the string generator. The new +2189/+2088 isolates the front end against a stub. The larger +4474/+4006 also includes signature checking, node generation and external binding. Shared code stays in both controls. These deltas have different baselines and are not additive. Before, gate and nodes runs also passed strict linking. Their full sizes include concurrent ports, so I used the same-build controls for attribution. No timing claims.

## Changes outside my files

- `src/core/resolve/effects.ts`, `src/tgsl/gen/facts.ts`, `docs/ir-generation.md` and `src/wgsir/index.ts` add rawScopeProbe, externalHintProbe, per-function origin for raw expressions and module metadata for precomputed identifiers and name hints. Resolution extended this with per-fragment directive information. The generator needs the facts on a memo hit as well as a fresh resolve.
- `src/core/function/fnCore.ts` passes the shell, stage, names and external map to rawFunction. `src/resolutionCtx.ts` assembles the metadata, rejects direct strings and filters tails and empty fragments. `src/tgsl/gen/statements.ts` checks the supplied constant origin for an opaque raw initializer. Without this, the local was always let and two regression tests failed.
- `src/wgsir/typeNames.ts` extracts simple/composite type spelling tables from `src/wgsir/parse/parser.ts`. Parser and printer recognize structured attribute holes. `src/wgsir/tokenize.ts` reports a trailing line comment. Generated expressions terminate it at the fragment boundary. `src/wgsir/flatten/{shared,wgsl}.ts` consume the metadata, preserve comments when configured enables overlap source directives, avoid duplicate separators for empty fragments and print attribute nodes.
- `tests/gen/slice.test.ts` now tests a working template in place of a placeholder failure. `tests/internal/rawSource.test.ts` asserts directive nodes. The nine assigned tests include resolve and minification, shared with resolution. The new node tests are separate from the historical corpus. Merges followed the owner on autoStruct, vector and matrix implementations. No unrelated package was ported here.

## For the flattener

I merged ir-v2 including `368d0a336`. The common tokenizer now handles the review's CR, Unicode and hexadecimal cases. A prelude reached by use appears in linker dependencies, tested in gen/raw. Generated parts carry rawNames and generated expressions terminate trailing line comments, so they bypass fallback lexing. Hand-built IR still gets the fallback lexer. If a transform replaces the parts array it must also discard or recompute the metadata. No extra fix requested for P06–P08 or S03–S04.

## Checks and hurdles

- The offline install missed the Bun tarball. The frozen install with network access worked. Initial type, test and bundle logs are here. Early incremental type checks were red on unported siblings. The last type-aware oxlint run passed on 18 source and test files with zero warnings. Formatting and targeted git diff --check passed.
- Parser, gate, lexical, entry and comment runs passed 122, 8, 158, 8 and 233 tests respectively. The focused order run failed on the bare declaration before gen-stmt merged. The focused origin test passed after the constant-origin fix. Iterations run1 through run9 had 107, 100, 94, 88, 74, 51, 39, 34 and 30 failures on changing subsets as gates landed. The last 30 were snapshots. See the named logs. Captures 1 to 5 grew from 201 to 278 entries. Earlier gaps came from entry points, statements and assertions interrupting loops. Logging records had an extra direct edge to SerializedLogData, already reachable through the storage buffer. The resolution merge including fd2d167da fixed this. Candidate and final head comparisons agree.
- The final corpus capture ran all 235 tests successfully. `accepted.log` has 251/251 across the nine files plus gen/raw, gen/slice and gen/linker. `final.log` adds tokenizer, parser, meta, flattener and flatten state, yielding 564/565. The extra failure is described below. I did not run the whole monorepo, browser/GPU tests or a timing benchmark.

## Blocked by another package

No assigned test is blocked. Entry points initially needed gen-fn, local declarations and bare declare statements needed gen-stmt, and record edges needed resolution. All of these paths are now exercised. At this head TypeScript still reports 46 errors in tests/gen/expressions, internal/capturedSnippets, internal/generationHelpers, switch, swizzleAssignment, tgsl/shellless and tgsl/wgslGenerator. No source or owned-test errors remain.

## Left undone

One additional snapshot in `tests/internal/wgsirFlatten.test.ts:33` expects an explicit array type in the every-kind fixture. Gen-stmt's concretize change in `wgsir/flatten/wgsl.ts` infers the same array of two f32s from the initializer. This is outside the raw package and its corpus. I left the snapshot to its owner. No parser is enabled on the default path. Raw expressions remain conservatively effectful per the current contract, including when a caller supplies the legacy false flag.

## Where the contract, decisions or work package was wrong

The two-argument rawFunction stub did not supply the shell or stage it said to check. The initial contract also relied on the flattener lexing fragments, while decision 9 excluded a second scan. Capturing names by parts identity reconciles those requirements. A raw expression is not always a complete expression when injected into a template. A snippet can be half a header or a constructor token. Treating every reference as a named declaration would print nonexistent names for anonymous fragments and lose snippet scope. Finally, the stock comparator treats redundant concrete annotations, default workgroup dimensions and duplicate enables as differences. Report its unmodified counts alongside reviewed equivalence, especially when comparing snapshot updates across packages.
