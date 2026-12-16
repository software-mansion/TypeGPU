# Review 4 raw WGSL fixes

I started from cee5228f3 in the shared checkout. The orchestrator's 51283e5fc includes these edits. I did not commit or push. No existing snapshots changed. File references are relative to packages/typegpu. Logs, the isolated review harness, generated WGSL and Naga diagnostics are under SCRATCH/raw4. The red runs are headers-red.log, directives-red.log, bind-red.log, explicit-red.log and type2-red.log.

## #1 — literals and snippets in headers

The old comparison treated every non-type external as a declaration with a name hint. src/core/function/rawFnParts.ts:93 and :147 now expand only inline raw expressions and statements, skip trivia with rawTokens, use the context's existing spelling for literals, and normalize type references through typeParts on both sides. Text alternates with actual struct nodes, so comparison by part preserves identity even through a nested snippet or a whole external array. A scalar external cannot stand for a struct with a matching hint. The emitted header uses the shell parts. The former second walk to find nested structs and the map of character offsets are gone.

Tests in tests/rawFn.test.ts:470, :486 and :511 cover counts in both positions, the mismatch diagnostic, nested snippet text, comments crossing a hole and real type identity. Minimal 1 and 1b passed. All twelve types4 count and type cases emitted exactly main's code and Naga accepted them. This includes numbers, slots, lazy values, snippets and two depths of nesting.

## #11 and #12 — directives

The old loop treated every non-comma token up to a semicolon as an extension. src/wgsir/flattenWgsl.ts:1529 now checks the entire token pattern and validates identifiers before changing the enabled set or moving text. Enable and requires accept comma lists including the WGSL trailing comma. Diagnostic accepts a severity, a rule with an optional namespace, and an optional trailing comma. Invalid prefixes stay in place. The non-WGSL guard is unchanged.

The old template path used the same insertion as an ordinary declaration. src/wgsir/flattenWgsl.ts:44, :67 and :1575 now track the template entry and remove only that entry after building code. This keeps the original ordering and separator rules, including directives from actual declarations, without touching resolutionCtx.ts.

Tests in tests/declare.test.ts:276 and :289 cover a template alone, mixed declarations and ten malformed prefixes with a dependency. Minimal 11 preserves both assignments exactly. Minimal 12 returns an empty declaration list. Eight text4 probes match main exactly. The ninth, valid2, correctly hoists the enable ahead of H and lists only H. Naga accepted all four WGSL text4 cases. All six lang4 non-WGSL templates match main byte for byte.

## #6, #7 and #8 — one body token stream

The old binder restarted lexical state on every text fragment. Automatic header aliases took a separate route through blanket external replacement, which rewrote fields and locals before the binder could see them. The type-position heuristic also mistook the template head itself for a struct.

I chose one scan of the marked body since it also removes the old per-snippet recursion and uses the same inline expansion as #1. src/wgsir/rawTokens.ts:6 consumes each opaque node marker as one token. src/core/function/rawFnParts.ts:212 binds constructors and type positions with the context of the whole body. Inline snippet text sees the caller's comments and punctuation. References to declarations stay opaque and shared snippets are never mutated. The guard at :231 skips members and template heads followed by '<'. The constructor check for parameter shadowing stays in place. src/core/function/fnCore.ts:173 and src/core/resolve/externals.ts:98, :166 keep dependency discovery in source order while leaving automatic struct aliases as text for the binder. Explicit externals and namespace references still substitute directly.

Tests in tests/rawFn.test.ts:651 and :662 cover comment and constructor boundaries, :671 and :689 cover argument/return aliases, fields and explicit namespaces, :695 covers array and ptr. Minimal 6, 6b, 7, 7compact, 7b and 8 all passed Naga. All 17 types4 programs passed, including a standalone constructor-name snippet, comments with literal and declaration holes, random names and clashes. In bind4, 53 of 54 emitted programs passed. The three paramExt cases reject array<x,2> versus array<Pair,2> at resolution, as on main. In missing4, 20 of 21 passed, including every array and pointer head and the shared A/B/A case. The two Naga failures, bind4/dangling and missing4/compx, call a shadowing local as a constructor. Both are byte-identical to main and fail on main too. I left those invalid raw programs alone because general validation of lexical scopes is outside the binder's job.

The extra spell run validated all 39 emitted shaders including lowering and rejected all eight parameter or conflicting-name cases. The scan run rejected three conflicting signatures. Naga accepted 155 of the 167 emitted strings. The twelve remaining strings were three unsupported compound-statement attributes, four unfinished comments and five non-WGSL text controls. See recheck.log, text4.latest and full/latest under SCRATCH/raw4. The review bulk validator also tries to parse minimal 11 as WGSL. Its expected output is arbitrary text. I separately checked all nine requested WGSL outputs in requested/minimal4 and all four in requested/text4 with Naga.

## Verification and size

The first sandboxed suite could not launch headless Chromium for GL. The full rerun with Chromium access passed all 360 files, 4,851 tests passed and 2 skipped (full-final.log). The focused run passed 88/88. TypeScript, type-aware oxlint over src, oxfmt over src and tests, circular dependencies and git diff --check all passed.

The stock bench/bundle-size.mjs run is bench/results/bundle-raw4-combined.json. SCRATCH/raw4-bench.py compares the same built dist in two scratch directories with only the five production files varied. Both variants keep the lowering engineer's module.fixedNames change. It uses the stock resolve entry and bundling, import and compression checks. Each of three runs agreed, and the after sizes match the stock harness exactly. No parser imports were added to the default path.

| Bundler | Minified before | Minified after | Brotli before | Brotli after | Brotli delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| esbuild | 329768 | 329973 | 82618 | 82717 | +99 |
| Rolldown | 199424 | 199596 | 51940 | 52114 | +174 |
