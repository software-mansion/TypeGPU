# Review 3 raw WGSL fixes

I started from fba1e0aa5. The initial focused Vitest run in raw-red.log reproduced #3, #11, #6 and #7 with seven failures. The tests for the non-WGSL target already passed. No existing snapshots changed.

## #3 and #11

The old regex only skipped whitespace, and treated a whole declaration as a directive. Templates were appended unexamined. The small rawTokens generator in src/wgsir/rawTokens.ts skips WGSL trivia, including nested block comments, and returns offsets into the original text. It has no imports. The raw path in src/wgsir/flattenWgsl.ts now extracts complete leading enable, requires and diagnostic directives after rendering external holes. It stops at the first other token. The prefix goes to the existing directive section with leading comments intact, and the untouched remainder stays at the original position. A non-WGSL target borrowing the printer retains its original template. The exported standalone printer and wgslTarget.flatten are still the same function.

The old version deduplicated the same declaration by identity but emitted multiple copies of the same extension supplied through different declarations or options. We now deduplicate extension names, including partial overlaps, and retain comments in repeated enables. The lowering engineer added state.enabled and fixed-name reservations to the same file. Their namespace tracking uses the local set of emitted extensions.

tests/declare.test.ts adds five cases covering a folded helper, nested comments, semicolons in comments, mixed declarations, templates, partial extension overlap and a non-WGSL target. The original review3/preamble probes emitted 135 programs. Naga accepted all 129 valid programs. Only the six deliberate conflicting diagnostics failed. The minimal probes 3, 11 and 11b passed.

## #6 and #7

The previous binder substituted every matching word unless preceded immediately by a dot. It stopped at snippet boundaries and silently overwrote a conflicting spelling. src/core/function/rawFnParts.ts now copies only the changed paths of raw expression and statement snippets per caller and never visits independent declarations. The text pass only binds constructors, annotations, array element types and pointer store types. Parameters, locals, comparisons, ordinary call arguments, comments and fields keep their spelling. Two distinct struct nodes claiming the same spelled type name fail during signature resolution. src/core/function/fnCore.ts passes the argument list to the binder. Naga also rejected the review's strict param control on main because it calls a shadowing parameter. We now diagnose that ambiguous constructor call consistently, including random naming and name clashes.

tests/rawFn.test.ts adds six cases, including a shared nested snippet used with two schemas, shadowing, compound types, member access and ambiguous signatures. Minimal probes 6 and 7 validate. 7b fails resolution as intended. All 39 emitted spell variants validate, including random, clashing and lowered constructors at both snippet depths. All four multi and four param cases reject at resolution. A further built-package shader in raw-extra.wgsl combines two callers, mixed enables, nested comments, a pointer, array, comparison and a local named Pair. Naga accepted it.

## Measurement and verification

The stock bench/bundle-size.mjs results are bench/results/bundle-raw-before.json and bundle-raw-after.json. The latter includes the other engineers' changes. For an isolated comparison, raw-bench.py uses the same resolve entry, bundled plugin configuration, import checks and compression on two scratch copies of the built JS. It emits changed files with the workspace TypeScript compiler and holds other changes at fba1e0aa5. The baseline matches the stock harness byte for byte. All three runs in raw-bench/results/bundle-{before,after}.json agree.

| Bundler | Minified before | Minified after | Brotli before | Brotli after | Brotli delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| esbuild | 325782 | 327383 | 81252 | 81879 | +627 |
| Rolldown | 195456 | 197043 | 50671 | 51304 | +633 |

The full non-browser Vitest suite required permission for headless Chromium. raw-elevated.log records all 360 files passing, 4825 tests passed and 2 skipped. The focused run was 98/98. An existing circular dependency came from be7b52b5c, where createCallableSchema imported helpers from dualImpl. The orchestrator moved those helpers to callArguments and the circular dependency check passed.

The review harness ran in review3/rawfix with a fresh copy of the package source. It uses review3/both, the original minimal, preamble, spell scripts and raw-check.py for Naga validation. Outputs are under review3/rawfix/validation.

TypeScript and git diff --check passed. Type-aware oxlint and oxfmt were clean on all six touched files. The package-wide lint reported one warning in resolutionCtx.ts, and the package-wide formatting check flagged generated dist plus resolutionCtx.ts and resolve.test.ts during concurrent work.
