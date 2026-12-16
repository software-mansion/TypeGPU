# Round four WGSL lowering, finding 9

Paths are relative to packages/typegpu. Logs, standalone probes, emitted shaders and Naga reports are in SCRATCH/review4-lowering.

## Cause and fix

Lowering wrote fixed names to the originating flatten state's weak map only. A second state renamed the declaration to x_0 and left literal x in the raw template. Cached fragments could skip the parse that collected those names entirely.

- src/wgsir/parseWgsl.ts:70,182–187,209–216 retains the string-keyed parser globals in each fragment's scope, including the inherited scope of nested declarations. Walking unit.roots would also see unrelated generated dependencies with name hints.
- src/wgsir/parseWgsl.ts:312–333 collects the same literal names from new and cached scopes. It excludes the synthetic template declaration. A raw template needs this even if lowerRaw was called without a namespace. A namespace can also emit a declaration in one module and use its literal name in a later module, so waiting until we see a template would be too late.
- src/wgsir/index.ts:842 adds optional Module.fixedNames. src/wgsir/flattenWgsl.ts:641–645 reads it directly in place of the previous namespace lookup. The namespace still has its original metadata for parsed enables. The module references the same map. Existing reservation order, claims, rollback and generated naming stay in the flattener. A standalone reprint of a namespace-lowered lowerWgsl module now preserves anonymous fragment names too. Structured template functions and generated dependencies still get generated names.
- The ordinary target allocates no new map and imports no parser. The other edits I made in the shared flattener wrapped two concurrent directive lines to match oxfmt. No snapshot changed.

## Regressions

tests/wgslFunctions.test.ts:178–222 adds four tests. Cold and cached nested fragments include an alias, multiple declarations and a generated constant also named x. A third test exercises direct lowerRaw without a state. All three failed first in red.log. A first fix only attached fixed names to modules with templates. The fourth test showed that this still broke replaying an already-emitted declaration followed by a raw template into one fresh state (red-replay.log). The focused rerun passed all 213 tests across the WGSL functions, parser and flattener suites (green.log).

## Validation

- Ran check.sh with the original Vitest probe harness and a fresh copy of the checkout sources in scratch. See probe-final.log, compare.log, HEAD/*.json and full/HEAD/*/naga.txt. The ten changed lowerRaw cases cover standalone, cache hit, prepass, prior failed input, multiple declarations, nested, alias, snippet, enable and generated-name collision. All validate, as do the corresponding full lowerWgsl controls. Of 36 lower4 entries, 34 validate as supplied. Both unchanged collide controls concatenate two separate strict namespaces defining x. Naga correctly rejects the duplicate. All four constituent shaders validate separately. A further 360/360 combinations in extra validate across 15 declaration shapes, 12 cache/lowering histories including cloning and repeated lowering, and strict/random output.
- Round three repeat (52), fragments (88), variants (26) all passed Naga. Minimal 9, 10 and 12 passed. The four named enable cases contain one enable each. Both mixed random target orders and seq-random-1 use x. Text, value and indirect snippet cases return the parameter. All four suites matched the archived round-three output. Unrelated minimal 4 still produces a binding collision, and 7b still rejects different structs sharing the name Pair.
- fuzz.cjs 15000 145871 passed all 15,000 parse/print/reparse and Naga checks, zero failures. report.mjs passed repeated lowering for 266/266 documentation functions and 96/96 modules. Fixture counts match the earlier corpus, 224/284 functions, 189/228 modules, 10/10 declarations, 39/39 text templates and 26/39 complete WGSL templates. Both bundle examples executed, with zero parser files in default resolve and five in the opt-in build (fuzz.log, corpus.log, bundle.log).
- summary.log records successful package tsc runs for typegpu and typegpu-gl, test:circular-deps, type-aware oxlint and oxfmt on all four touched files. No diff whitespace errors. The first root Vitest run saw 15 concurrent failures in four other files, and the first tsc saw the in-progress conversion test. The next root run passed 360 files, 4,850 tests, 2 skipped (full2.log).
- Final root rerun after formatting and concurrent edits passed all 360 files, 4,851 tests passed and 2 skipped (full3.log).
