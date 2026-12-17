# std-rest on the IR

Local branch `ir-v2-gen-std-rest` at `d7ddcc5e9da589597be57e50e45698cf3f6706e9`. The last merge brings in the first three package reports from `ir-v2`. It changed only documentation. The verified source tree is the one at `4b75d570a`.

## Implementation

- Texture sampling, loads, dimensions, queries and gathers share signature families on IR types. Depth, external, sampled and storage textures derive their results from the texture node. The TypeScript overloads still describe the public API.
- Atomics, subgroups, array lengths and views use typed calls. View alignment, stride and size checks still need the host layout. The WGSL printer derives the view template from its result pointer. Address-of uses the IR storage owner. Passing a pointer does not require taking its address again.
- Matrix transforms and fixed lengths use an IR helper for inputs whose effects would otherwise repeat, disappear or run out of order. Other lowerings emit constructors, operators and builtin calls directly.
- Language and extension queries read their slots. Public reflection uses canonical scalar, vector and matrix schemas plus the schemas read while generating the current item. It follows aggregate fields to retain user schema identity. It creates a public schema for a computed pointer or inferred array when needed. Intrinsic result structs remain observable before materialization.
- Log writers and serializers are typed declarations built in code. The serializer cache belongs to the generator and is weakly keyed by the resolved data buffer. The linker shares a generator per root across nested requests. The slot partitions memo entries. Each log reports its id, decoding metadata and writer declaration. Selected declarations determine the output metadata. Both buffer bindings replay on hits. The CPU decoder and size guard count the words actually emitted, including half packing and the absence of gaps between aggregate members.

## For gen-stmt

`Generator.statement` routes expression statements to `expressionStatement` in `tgsl/gen/statements.ts`. Check a generated `builtinCallKind` named `discard` before ordinary call emission and append `ir.discardStmt`. This handles aliases. The descriptor has a void result and effects. The new alias test guards against emitting a function call or an extra terminator.

`std.copy` uses the same `copyOf` marker as a schema copy. Let the binding own a copied reference, even if the source is a constant. Do not classify scalar constructors of literals as copies. Doing so turned a textureGather component from const to let and Naga rejected it. The final run passes that check. Iteration over a view reads the pointee and keeps the pointer binding immutable.

## For resolution

The logging defect in checklist 2.8 is fixed. The original expected failure in `tgsl/consoleLog.test.ts` now runs normally and checks both generated code and log metadata. A rootless call emits nothing. Resolving the pipeline from the same linker selects another helper with a real writer. The resolution branch's independent assertions on record identities are included too.

I found one logging `it.fails` in the linker regression pack. The two observations in `tests-linker/REPORT.md` are missing code and missing decoding data in that same case. The separate failed-request root test in `review-b.link.test.ts` already ran as an ordinary test. It passes, as do the two GC cases (3.8), nested resolve (4.10) and the lazy crossing roots (K2). No further resolution fix is needed for those checks. Retain the per-linker weak map of generators, generator slot key, effect replay and projection by writer identity. A log counter allocated separately by each nested request can reuse a live id.

## Counts and verification

- `pnpm exec tsc --noEmit -p packages/typegpu` went from 86 errors in the owned paths at c7238c12d to zero. There are 28 errors elsewhere, all in tests (25 in internal/generationHelpers, one in switch, two in tgsl/shellless). See `base-tsc` and `tsc`.
- The assigned non-browser Vitest run covered 15 files and 140 tests. The baseline had 2 green files, 39 passes, 100 failures and one expected failure. The final ordinary run has 8 green files, 103 passes and 37 snapshot mismatches, with no other failures. See `base-test`, `final.json` and `capture8.log`. Intermediate runs exposed missing statement support, a vector reference error, premature materialization of frexp, incorrect pointer iteration, and a copied constant treated as immutable. All of these paths now run.
- Focused Vitest run of gen/stdRest, gen/stdOps, gen/logEffects and internal/deserializeAndStringify passed 28/28. A separate logging and checklist selection passed 22/22 across seven files, with some overlap. See `focused` and `extras`. These include IR validation, traversal for raw nodes, replay, nested ids, writer-only projection and decoding. An exploratory run of ref and copy before the final expression merge had 24/43 passing, 16 snapshot differences and three other failures in ref. The copy diagnostic was subsequently fixed and now differs in trace shape only. I did not rerun the entire ref suite.
- The strict Node ESM bundle linked and ran. A private copy of the supplied bundle harness ran three repetitions at f1f648911. Brotli bytes for resolve, data and all were 86485, 15290 and 96209 with esbuild and 55424, 14366 and 92335 with Rolldown. No variation between repetitions. See `bench/results/bundle-final.json`. These are integrated sizes at that checkpoint. The final strict ESM check ran again after the last source merge. Targeted oxlint passed on 27 files, and git diff --check passed on owned source. I did not run browser tests, hardware execution, the full monorepo suite or a performance benchmark.
- `git diff --stat c7238c12d` over the owned std files, stdLowering and consoleLog gives 19 files, +790 and -840. A lexical estimate found 413 removed lines mentioning a schema, type, signature, snippet, primitive, vector, matrix, pointer, conversion or unification. This includes serializer declarations and is an estimate of typing-related lines, not a count of conversion rules. Eight test files changed by +260 and -24.

## Corpus and Naga

I selected the assigned paths from corpus-3/base, captured with SHADER_CORPUS_CONTINUE=1, and ran compare.ts and validate.ts. The final files are `base`, `candidate8`, `compare8` and `naga8.json`. The initial incomplete capture contained 42 entries. The final capture has 94 entries (85 distinct), against 84 (78 distinct). No baseline keys are missing. Comparison reports 59 equivalent, 18 different, 3 unreachable in old, 1 annotation, 1 kind or language change, 10 added and 1 different record group. Record groups count separately from individual keys.

Naga reported no new rejection in the comparison. The standalone validation lists 8 unsupported shaders (seven buffer views and one quad), 7 partial linker records and 2 invalid shaders. The two invalid cases already failed in the baseline. One takes a workgroup pointer parameter, the other supplies no vertex position. Record fragments need their dependencies. Both full linker outputs validate.

## Left undone

I updated only derivative and environment, one file per command after clean comparisons and Naga checks, and checked git status each time. The 37 mismatches below are left untouched because comparison did not clear the whole file.

| File under tests | Failing tests | Difference preventing acceptance |
|---|---:|---|
| std/atomic.test.ts | 1 | Existing pointer instead of address-of-dereference. |
| std/bufferView.test.ts | 6 | Two pointer simplifications and a phony assignment for an unused result in the capture test. |
| std/comptime.test.ts | 2 | An unused binding disappears after the comptime query. |
| std/copy.test.ts | 4 | Two concrete array element literals and a redundant global constant annotation omitted. |
| std/range.test.ts | 6 | A statement terminator after a raw line comment in four cases. |
| std/typeOf.test.ts | 6 | A struct and an atomic binding read only for reflection are no longer reachable. |
| tgsl/consoleLog.test.ts | 12 | Six omitted no-op statements, two workgroup sizes with the trailing unit dimensions omitted, and the repaired rootless regression. The real writer adds ten records and shifts the old output index. |

## Blocked by another package

No assigned test hits NotPortedError. The remaining differences need corpus review before snapshot updates. The raw comment terminators are in gen-raw and statement printing. The annotations, workgroup dimensions, pointer simplifications and unreachable declarations cross the typing, function, resolution and printer boundaries. The rootless regression intentionally changes what the linker emits. Reproducing the old fallback would reintroduce the defect.

## Changes outside my files

- `core/resolve/effects.ts` types log use with writer identity and types the generator slot. `types.ts` exposes the current probe sets on ResolutionCtx for public reflection. Both changes were committed as contract changes.
- `resolutionCtx.ts` and `core/resolve/link.ts` bind the generator, delegate logging, share it across nested requests and project uses into resources. Resolution owns the integrated code.
- `core/function/callArguments.ts` allows a lowering to return a Value for a boxed copy, preserves intrinsic result nodes until storage, and checks access in the buffer layout path. An initial buffer prefix rule in `wgsir/typing.ts` was removed when std-ops wired the existing layout predicate into typed calls.
- `tgsl/gen/typeName.ts` prints buffer sizes in diagnostics. `wgsir/flatten/wgsl.ts` prints a buffer view template from the result node. `tgsl/gen/statements.ts` handles discard and owns copies of constants. `tgsl/forOfUtils.ts` iterates through view pointers. `data/ref.ts` permits addressable vectors and keeps copies independent when taking a reference.
- Added gen/stdRest and gen/logEffects. The buffer view capture asserts on IR type tuples, typeOf accepts printer parentheses, and the internal decoder has a stride regression. The logging test was converted from expected failure to a passing regression.

## Hurdles

The offline install lacked @types/bun. A frozen online install worked without a lockfile change. Early tests reached other packages' stubs, so the first tests exercised individual generation and linker layers. Merging brought two independent rootless fixes, a shared layout check and new declaration handling. I combined the logging assertions and removed the redundant conversion rule. A later replay of a merge resolution was checked against the tested tree. After the coordination note I disabled rerere for further merges and inspected the owned diff. The last merge contained docs only.

## Where the contract, decisions or work package was wrong

The original lowering type excluded the boxed copy needed to keep copy semantics without wrapping all expressions. Eagerly concretizing every builtin return erased the abstract frexp record before typeOf could inspect it. Buffer parameter size is already a layout predicate and does not belong in type equality. Finally, the old corpus for a fixed expected failure cannot be equivalent by construction. The new writer has declarations and resources the old output lacked. It needs an explicit baseline decision.
