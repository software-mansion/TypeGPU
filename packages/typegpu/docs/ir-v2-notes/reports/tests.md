# Regression tests before the v2 generator

Branch `ir-v2-tests` at `428f239f79069b5bfb5d862c375785dfad177559`. The starting checkout was `5e8bcafb6`. Commits `db2581260` and `428f239f7` change 17 files, all under packages/typegpu/tests. The project branch stayed local. No product files or existing snapshots changed.

## What landed

100 new cases. 48 pass on the string generator and 52 are expected failures. Vitest will fail an unexpected pass. I also extended the scaffold’s existing tag-block test with six representative checks.

[CHECKLIST.md](CHECKLIST.md) maps 87 findings and observations to source lines, test names and status. The 65 confirmed findings in rounds 1–5 split into 47 with runnable repros, 17 needing a new API and one specific to a removed flag. Round six adds four, the cache journal adds two, and the parser and CPU journals add seven and nine respectively. That gives 53 A, 33 B and 1 D across the checklist. Some A rows have further B variants. The linker tests have a separate owner.

[INVENTORY.md](INVENTORY.md) classifies the tests. [PENDING.md](PENDING.md) groups missing APIs, gives file counts and records the dropped assumptions.

| v1 class | Changed cases | Disposition |
|---|---:|---|
| A | 91 | Supported cases, including existing extension hooks and one available scaffold test |
| B | 560 | Await IR generation, target support, parser, CPU or GL |
| C | 125 | Linker, Three, Disco projections and the conditional docs sweep |
| D | 37 | Retired wrappers, printer details, invalid namespace prototype results and two deleted indentation tests |
| Total | 813 | 71 paths including helpers and snapshots |

I parsed the TypeScript test registrations and intersected their source ranges with the zero-context Git diff from 7036dcd12 to ir-linker at 23b827333. Counts expand tables, suite parameters, registration loops and CPU fixtures at the call sites. They include conditional cases. Helper-only edits add zero. A replaced test counts once on the reference side. The seven retired translateWgslTypeToGlsl checks became one public type-name case. The one wholly deleted file is counted separately in D. These are source inventory counts. I did not run the reference checkout.

Of the 91 A cases, 80 new v1 cases were ported directly. Nine existing snapshot edits were represented without editing their snapshots. Three docs examples share one discard assertion, three unstruct examples share the loose-schema whitespace check, and the two folded checks and select order have individual tests. One A case extends the existing tag test. The last A case is the failed-generation sibling variant of a mixed prepass table. I covered it with a standalone retry test. In all, 20 new cases supplement the 80 direct ports, including the sixth pass, collision checks and independent checks of behavior otherwise hidden by expected failures.

## Checks

| Check | Result |
|---|---|
| Root unit suite before | 281 files, 4,348 passed, 2 skipped, 4,350 total |
| Root unit suite after | 283 files, 4,396 passed, 52 expected failures, 2 skipped, 4,450 total |
| First 15-file port run | 361 passed, 37 failed before marking. All 37 were inspected. |
| Marked 15-file run | All cases accounted for, but Vitest still reported 11 snapshot mismatches. Replacing the added expected-failure snapshot matchers with literal comparisons cleared that summary. Rerun gave 361 passed and 37 expected failures. |
| Additional repros | First probe exposed 16 failures. One was a bad assumption about automatic binding order. Corrected the test to check distinct coordinates. Five-file rerun gave 74 passed and 31 expected failures. |
| TypeScript | The generator subclass initially had a broad string languageKey. Narrowed it to wgsl. Both subsequent package checks were clean. |
| Type-aware oxlint | Clean on 16 files, then all 17 changed files, zero warnings and errors |
| oxfmt and Git | All 17 files passed formatting and git diff --check. The only removed source line in the final diff is an import expanded with two types. |
| Inventory validation | All 65 numbered findings and four sixth-pass labels matched the review headings. All listed test locations resolve to parsed registrations. The branch diff yields 100 new cases and 52 expected failures, matching the suite delta. |

Both full runs used `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'`. Focused Vitest runs used timeout 600. Type checks used `timeout 300 pnpm exec tsc --noEmit -p packages/typegpu`. Lint and format checks were scoped to the changed files. Logs are in evidence/. Vite warned about esbuild settings and Node warned about localStorage in both runs. No browser, docs example, built-output, attestation, GPU, Naga, fresh fuzz, performance or repo-wide style runs. No snapshot update mode.

## Hurdles and corrections to the brief

* The requested Git path pattern matched only seven docs paths on this Git. Adding /** to both patterns found all 71. A frozen offline install lacked the @types/bun archive. A normal frozen install succeeded.
* The checkout already included the corpus and full IR spec merges. The generator was still the string version. The available generator subclass returns string and receives name, so the two option checks use that signature. The conversion regression uses the existing internal dualImpl hook.
* ir-linker is later than the review journals. Commit 8f8bf4fea removed claims and made nested resolves commit first. Several test names and even expected outcomes reversed. The report’s description of nested emission is stale for this ref. In particular, two public v1 snapshots in resolve.test.ts expect duplicate binding coordinates when joined. I retained them as requested, marked as failures, and added passing checks of the actual non-collision invariant in namespace.test.ts. Do not reproduce collisions to satisfy a snapshot.
* Eight v1 cases deliberately capture invalid embedding, missing helpers or declarations inside comments. They describe the abandoned namespace mechanism. The retry repros check for a usable declaration and its resources instead. Move those checks to linker requests when namespaces go away. Do the same for namespace-based logging, varying and GC cases. A missing namespace API can otherwise satisfy an it.fails case for the wrong reason.
* The cache journal says the lazy recomputes. The final v1 assertion only checks the second root’s log IDs. The GC cases drop references without explicitly destroying roots and the fallback WeakRef can mask a missing log buffer. The max test hard-codes an exact character count. Neither the shared-struct nor repeated-local stress case proves a complexity bound.
* Some failures are secondary. Several raw tests fail at the header before reaching the body assertion. Folded helpers still emit declarations today. The unstruct trigger is only a blank line. Independent passing checks now protect those semantic properties. The line-break test also puts a bare K at module scope, so it only tests text. Round six distinguishes a real change in input shadowing from equivalent directive order and deduplication.
* V2 permits one change in formatting and names. Re-evaluate the exact string comparisons with that change. For expected failures I kept the v1 WGSL strings verbatim as values and used ordinary error-message checks to avoid false snapshot failures.

## Expected failures

Each row names one registration under packages/typegpu/tests. Expanded variants are listed separately. The reasons describe this checkout, including the cases where v1 recorded undesirable behavior.

| Case | Test | Observed reason |
|---|---|---|
| `bindGroupLayout.test.ts:202` | rejects two layouts with the same explicit group index in one shader | The second layout silently overwrites the first group index. |
| `declare.test.ts:110` | keeps a declaration whose only user was folded away | The string generator keeps the folded helper as well as its declarations. |
| `declare.test.ts:194` | puts directives first, even when the function using them was folded away | The folded helper is still emitted between the directives and the caller. |
| `declare.test.ts:222` | moves comments with directives reached through a folded call | The folded helper still separates the commented directives from the caller. |
| `declare.test.ts:246` | moves only leading directives from mixed declarations | Mixed declarations stay intact after earlier globals. |
| `declare.test.ts:263` | hoists template directives before dependencies and emits each enable once | The string generator appends template directives after their dependencies. |
| `declare.test.ts:277` | excludes template directives from the list of generated declarations | Mixed dependencies stay unsplit and the template diagnostic follows a constant. |
| `declare.test.ts:310` | preserves comments when only some of the extensions were enabled before | Repeated extensions survive in both the options and the declaration. |
| `declare.test.ts:319` | puts directives first when the function using them is called after other code | A previously reached constant is emitted before the enable. |
| `declare.test.ts:361` | keeps the line break of hoisted template directives | The enable stays on the same line as the remaining template text. |
| `declare.test.ts:380` | keeps enable f16; active after a declaration ending in a line comment | The preceding line comment swallows the first line of the template. |
| `declare.test.ts:380` | keeps diagnostic(off,derivative_uniformity); active after a declaration ending in a line comment | The preceding line comment swallows the first line of the template. |
| `declare.test.ts:396` | moves a declared directive before a comment-only declaration | Directives stay in source order after standalone comments. |
| `declare.test.ts:402` | deduplicates enables from separate declarations and keeps their comments | Separate declarations emit the same enable twice. |
| `garbageCollection.test.ts:131` | collects shell-less functions resolved in a namespace that outlives them | The namespace keeps the resolved closure and its layout alive. |
| `garbageCollection.test.ts:150` | collects roots whose pipelines logged a message from a function that outlives them | The cached logging function retains the first root. |
| `garbageCollection.test.ts:150` | collects roots whose pipelines logged a message and a number from a function that outlives them | The cached logging function retains the first root. |
| `generatedDeclarations.test.ts:5` | omits storage used only by a folded runtime array length check | Checking a runtime length leaves an unused storage binding. |
| `generatedDeclarations.test.ts:15` | omits a struct used only by a folded type check | The type check leaves the constructor’s struct in the output. |
| `generatedDeclarations.test.ts:25` | declares select dependencies in WGSL argument order | Dependencies follow the source ternary, with the true branch first. |
| `generatedDeclarations.test.ts:35` | terminates discard with a single semicolon | Both the discard builtin and its enclosing statement add a semicolon. |
| `namespace.test.ts:171` | forgets the names of a resolution that failed | The failed resolve consumes both names and the retry omits A. |
| `namespace.test.ts:253` | keeps both bindings distinct when a prior resolve emitted one uniform | The later resolve starts numbering at zero again. |
| `namespace.test.ts:258` | keeps both bindings distinct when the nested resolve reaches a uniform first | The nested and outer resolves both assign group zero. |
| `namespace.test.ts:263` | restores a cached wrapper and its bindings after a failed generation | The failed resolve consumes the wrapper and its dependency. |
| `namespace.test.ts:295` | restores the uniform of a sibling named in a nested resolve after failure | The retry omits the caller and the helper needed by the nested function. |
| `namespace.test.ts:320` | restores a folded helper named by comptime after failure | A retry loses the folded helper even when the cached text still calls it. |
| `namespace.test.ts:320` | restores a folded helper named by lazy after failure | A retry loses the folded helper even when the cached text still calls it. |
| `pipeline-resolution.test.ts:144` | generates the vertex function again for another assignment (custom location first) | The vertex cache ignores the fragment's varying locations. |
| `pipeline-resolution.test.ts:191` | generates the vertex function again for another assignment (custom location second) | The vertex cache ignores the fragment's varying locations. |
| `rawFn.test.ts:615` | renames a struct spelled out in a compact header in the body too | The compact header still says Pair after the shell type is renamed. |
| `rawFn.test.ts:635` | binds constructors in shared snippets separately for each raw function | The renamed shell fails the header check before the shared snippet is bound. |
| `rawFn.test.ts:663` | sees a constructor across inline snippets and holes in comments | The compact return type fails validation before the split constructor is bound. |
| `rawFn.test.ts:673` | binds automatic argument and return aliases inside snippets and leaves fields alone | Automatic aliases are not substituted inside the nested snippet. |
| `rawFn.test.ts:698` | keeps template heads distinct from struct names | The header confuses the renamed struct with the array type constructor. |
| `rawFn.test.ts:712` | keeps parameters and local values that shadow the name of a type | The array element type in the header does not follow the renamed struct. |
| `rawFn.test.ts:726` | binds array and pointer element types without rewriting comparisons or call arguments | The compact return type fails validation before nested types are bound. |
| `rawFn.test.ts:740` | rejects a constructor call shadowed by a parameter | The generator accepts a constructor call hidden by a parameter. |
| `rawFn.test.ts:747` | distinguishes constructors from member accesses across comments and whitespace | The compact return type fails validation before member accesses are checked. |
| `rawFn.test.ts:760` | rejects different structs claiming the same spelled type name in one signature | The generator reports a parameter mismatch instead of the ambiguous struct name. |
| `rawFn.test.ts:872` | keeps shadowing locals distinct when one already has a struct name suffix | Text replacement gives both locals the same suffixed identifier. |
| `rawFn.test.ts:946` | associates annotations with their own parameter in a partial header | The header parser assigns the first parameter's type to the second parameter. |
| `resolve.test.ts:195` | should resolve vertex attributes inside loose schemas to the types of their formats | The string generator leaves a blank line after the last unstruct member. |
| `resolve.test.ts:511` | emits what the outer resolve has reached in the nested resolve, numbering bind groups per resolve | The outer resolve owns resources it reached before the nested resolve. |
| `resolve.test.ts:554` | emits what the outer resolve has reached in the nested resolve, with its own automatic bind group | The outer resolve owns resources it reached before the nested resolve. |
| `resolve.test.ts:597` | emits what a nested resolve refers to in the nested resolve, even if the outer resolve reached it | The nested resolve returns only the name of the already reached helper. |
| `resolve.test.ts:634` | reuses the logs of a pipeline that a nested resolve generated first | The outer and nested pipelines both allocate log ID 1. |
| `resolve.test.ts:662` | reuses a lazy for another root when its nested resolve emitted a helper that logs | The second root gets no log metadata for the cached helper. |
| `tgsl/consoleLog.test.ts:330` | Generates the logs of code cached by a resolution without logging again | The pipeline reuses a helper generated without logging and loses its log metadata. |
| `tgsl/rawCodeSnippet.test.ts:181` | uses the external when its generated name matches a raw entry input | The retained input shadows the external constant after substitution. |
| `tgslFn.test.ts:1025` | detects recursion in a specialization after another one was cached | The cached specialization masks recursion until the stack overflows. |
| `tgslFn.test.ts:1073` | allows a specialization to call another specialization of the same function (step first) | Starting with the caller makes the recursion guard reject a distinct specialization. |
