# Raw WGSL on the string generator

Branch `ir-v2-raw`, head `69cf4f4c26bb3b6ef476fe7eee2a74ca876d9993`. Base `5e8bcafb6a89067080a59ce24d4581aafb4269a5`. Local commits only. Paths below are relative to `packages/typegpu` unless they name a log.

## What shipped

- `src/wgsir/tokenize.ts` exports `tokenize(source, onUnclosedComment?)`, a generator of `{ kind, text, start, end }`. Kinds are ident, number and punctuation. Offsets are half-open UTF-16 indices. Gaps preserve trivia, including nested block and WGSL line comments. It recognizes decimal and hex literals, maximal operators, Unicode XID names and the TypeGPU dollar extension. A parser should reject dollar names and split template closers in context.
- `src/core/resolve/rawSource.ts` exports `rawSource(code, externals, shell?, language?, inline?)`. One lexical pass per source, with buffered tokens. The signature reader consumes the prefix and parameter and return tokens. The body walk tracks scopes, records module declarations, and splits text at external uses. Forward declarations can cancel a reference before lookup. Header snippets can contribute syntax. Inline snippet free tokens have positions relative to a part. The adapter carries those positions across memoized substitutions, so a second caller can bind its own automatic aliases. No matching on generated names, no magic characters and no parser import.
- `src/core/resolve/externals.ts` resolves those references in source order. The same path serves raw functions, entries, snippets, declares and templates. The string context moves complete WGSL directive prefixes ahead of dependencies and keeps template text out of the declaration list. The optional minifier uses the shared lexer on the final assembled module.
- `tests/rawDifferential.mjs` builds both versions. The test-only legacy switch loads a git archive of the base TypeGPU source in a temporary directory. No extra worktree or production flag. It needs that git object, tar, the workspace install and Naga. The duplicate-version warning is expected from importing both bundles. No TypeGPU objects cross versions.

## Baseline and behavior changes

The ten characterization tests passed before any production change, commit `201092e98` and `characterization.log`. Main collected colon matches across the entire function, then matched a narrowly spaced arrow. It merged those maps with explicit externals and replaced contiguous property chains before extracting a signature. The first uncommented parenthesis started it. The first live brace started the body. Attributes, prefix and whitespace disappeared from the rebuilt signature. The shell supplied missing types. The old entry check searched the substituted string. Declarations joined with two newlines and a template followed directly. Raw directives stayed wherever they were written.

The new path retains the signature formatting, shell checks, strict errors for conflicting aliases and dotted external keys, naming at the first resolved path, and the field suffix after the first resolvable value. Existing shader snapshots passed without updates. Internal tests of deleted regexes now exercise tokens and raw parts. I repaired a malformed internal whitespace fixture with a misplaced opening parenthesis and changed the internal spaced-chain expectation. No snapshot update mode was used.

| Change | Example and reason |
| --- | --- |
| Bind free identifiers only | With N=3, `/* N */ a. N + N` becomes `/* N */ a. N + 3`. Comments and members never consume dependencies. `ns . inner.N` can resolve across trivia. The namespace prefix, including internal trivia, is consumed. |
| Respect scopes and declaration order | With x=7, `{let x=x;_=x;} _=x;` becomes `{let x=7;_=x;} _=7;`. A parameter x, struct field x or loop variable x keeps its spelling. Module names shadow throughout the fragment. Local names are reserved while resolving dependencies. A template declaring item makes a fresh generated item become item_1. |
| Use signature positions | `(p,b:f32)` no longer assigns f32 to the first struct. `()->T{`, `(p:/* , */T)`, `array<T,2>` and `ptr<function,T>` bind the corresponding struct by shell position. A conflicting use of T for two schemas throws. Builtin generic heads stay literal. |
| Keep snippet scope | A nested `T(2)` uses its caller's header alias, even with random names or shared snippets. A body-only explicit T never rebinds another snippet. A snippet bringing its own `alias T=vec2f;` keeps that T. A declaration D contributes no parameter in `(D)`. |
| Track entry uses on tokens | `{ // idx` with a newline and closing brace no longer requests the builtin idx. A constant referenced via V and named idx stays the constant. This deliberately changes the valid but silently captured case B in review six. Free names in nested snippets still count. |
| Move only complete leading directives | `enable f16; fn f(){_=V;}` can now precede the constant introduced by V. This also covers requires, diagnostic, leading comments, mixed declares and function prefixes. A line boundary protects a template from a trailing dependency comment. Repeated enables are preserved. Malformed `enable = V;` stays in place. |
| Keep distinct operators in minification | `a - /* gap */ -1` becomes `a- -1`. Main produced a decrement token, rejected by Naga. |

## Differential results

Run from the root with `timeout 300 node packages/typegpu/tests/rawDifferential.mjs 12000 117819934`. See `differential-final.log`. This is a deliberately adversarial distribution. Its percentages say nothing about the frequency of these issues in user programs.

Each production builds expected text independently, including the body, declaration names and whitespace. The driver validates every emitted module on both sides with Naga 30.0.1 in batches of 256. It also checks the exact old text for differences accepted by both compilers. An unexpected valid difference, regression in a control, new exception, unexpected text or new rejection fails the run.

| Classification | Cases | Breakdown |
| --- | ---: | --- |
| Same bytes | 1,782 | Controls with typed and abbreviated signatures, nested property paths, attributes and snippet parameters |
| Old scanner threw | 2,459 | Compact return 665, partial signature 585, compound type 583, mixed comments and scopes 626 |
| Old WGSL invalid | 5,987 | Local 622, loop 613, parameter 583, template 562, member 590, namespace 578, reserved name 592, directives 617, nested constructor 602, minified minus 628 |
| Intended differences, both valid | 1,772 | Comment text 622, parameter named like a struct 584, local named like a struct 566. The old versions rewrote both the binding and its uses. |
| New bugs or unclassified | 0 | All 12,000 new modules matched expected bytes and validated. Naga saw 21,541 modules total. |

## Bundle cost in bytes

The copied v1 bench harness in this folder runs just the default lit-surface resolve entry. The base has no linker export. It builds tinyest and TypeGPU, bundles production browser ESM with the matching plugins, imports both outputs and compares WGSL. Default Node Brotli quality 11. Node 26.15.0, esbuild 0.25.12, Rolldown 1.0.0-beta.45. Three repeats per measurement, zero byte spread. No timing claims. See `results/bundle-before.json`, `results/bundle-final.json` and `token-size-final.log`. The latter builds the lexer alone as an ESM entry, with no plugin.

| Entry | Minified before | Minified after | Change | Brotli before | Brotli after | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Resolve, esbuild | 309208 | 313669 | +4461 | 74062 | 75920 | +1858 |
| Resolve, Rolldown | 178526 | 182744 | +4218 | 44018 | 45546 | +1528 |
| Tokenizer, esbuild | — | 716 | — | — | 428 | — |
| Tokenizer, Rolldown | — | 716 | — | — | 423 | — |

## Checks and hurdles

- `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'` passed 4,378 tests in 284 files, two skipped. See `checked-unit.log`. Intermediate full runs passed 4,360, 4,369 and 4,374 as coverage grew. Focused runs covered the original 10 cases, lexer, raw function and resolve suites, minification, scopes and inline snippets. The first integration run had six expected changed characterizations and nine tests importing deleted helpers. Migrating those tests and their TypeScript imports fixed the failures.
- `timeout 180 pnpm exec tsc --noEmit -p packages/typegpu`, `timeout 450 pnpm run test:style`, `timeout 240 pnpm run test:circular-deps` and `git diff --check 5e8bcafb6` passed. See `tsc-5.log` (empty), `checked-style.log` and `circular-final.log`. Earlier lint caught a nested pure helper, an unnecessary undefined and a test joining a union of strings and objects. All fixed.
- Earlier smoke runs of the generator used 240 and 320 cases. The intermediate 12,000-case runs also passed. I tightened the oracle after the first run, added new productions and switched from swapping individual scanner files to the full baseline archive. The table counts only the last run.
- A built-package stress case with 70,000 substitutions matched the expected 350,021 characters and passed Naga. See `stress.mjs` and `stress-final.log`. I also checked Naga's bulk rejection format on one valid and one invalid module, and confirmed its support for the requires feature in the corpus.
- The offline store lacked a Bun types tarball. Frozen installation worked. My first edit to the copied harness left an incomplete all-exports entry. Removing that unrelated entry fixed it. The main implementation hurdle was preserving lexical scope across a memoized snippet without scanning the resulting string again. Positions must account for both previous replacements and the enclosing text.
- No browser project, individual docs examples, GPU execution, parser round trips, performance timings, merged linker or IR build. Naga checks syntax and validation. The explicit output oracle covers binding choices in the generated cases, not general semantic equivalence.

## Where the brief or plan was wrong

The problems extend beyond the three scanners. Entry pruning could silently capture a generated constant. The post-generation minifier had a separate nested comment implementation and could create a new operator. Both now share the lexer. A strictly streaming immediate replacement is also insufficient for forward module declarations and signature aliases. This pass buffers tokens and postpones external lookup. The minifier necessarily sees a separate assembled output when enabled.

This is lexical handling, not a grammar validator. It assumes syntactically meaningful fragments. Delimiters split across snippet boundaries, cyclic inline header snippets and arbitrary getter-produced parameter lists are outside the tested contract. A fragment cannot retroactively rename a global emitted by a previous resolve. The namespace and the existing template resource-root discovery via Object.values are unchanged. The latter can read top-level getters independently of token binding. GLSL tags preserve the directive boundary, without promising a GLSL parser.

## IR handoff

Use `rawSource` directly. Its header contains identifier strings and token parts for attributes and types. Its body alternates text and references. Each reference has an external map, path components, original text, component end offsets and optional visible local names. The first resolvable component wins. Emit a node for that value plus the remaining literal suffix. Carry dependencies even for discarded signature prefixes or zero-width declarations. Compare types structurally by schema identity and keep literal counts. Emit rawSelf for the function name. Inline snippets need their own explicit scope, the recorded free positions and the caller's automatic aliases at insertion. Never substitute by inspecting a generated name hint.

Reserve declared names across all fragments before allocating generated names. Place directive prefixes ahead of declarations, keeping the template out of the declaration list. Preserve the language tag through lowering. The string context adds `addRawDeclaration` and an assembly prefix in `resolutionCtx.ts`. Reconcile these points with the linker branch when merging. The linker will need to own ordering across resolves. The tokenizer needs no IR import.
