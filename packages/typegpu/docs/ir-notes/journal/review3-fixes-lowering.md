# Round three WGSL lowering

Work in typegpu-ir-scaffold, paths relative to packages/typegpu. Logs are in SCRATCH/review3-lowering. Ten new Vitest cases failed on unmodified sources in red.log. Three additional failures are in red-conflict.log and red-extra.log. Extending the raw-first test to include a diagnostic also failed in red-mixed.log. No snapshots were changed.

## 9. Enables in cached fragments

An emitted fragment skipped the parse that collected its enables. Enable-only fragments had no root and bypassed the cache. src/wgsir/parseWgsl.ts:67,102,180,229,286 now caches the fragment even without a declaration, replays its enables, and checks committed extensions before treating a raw fragment as emitted. The probe for explicit declarations already makes the fragment a module root even for cached functions.

src/wgsir/target.ts:43–48 and src/wgsir/parseWgsl.ts:322 keep the number of caller options separately in weak metadata for the lowered module. src/wgsir/flattenWgsl.ts:52,679,1541 filters only the parsed suffix and commits the enables collected by the WGSL flattener after success. This shares the raw directive hoister's set with lowering. A fresh flatten still sees every extension on the module. A prepass and a failed flatten cannot consume them. Tests in tests/wgslFunctions.test.ts:107–142 cover pure and mixed directives, both targets, distinct sources enabling f16, a prepass and standalone flattening. The conflict test at 178 also retries an enable after failure.

## 10. Names that raw text refers to

Aliasing declarations suppressed duplicate definitions but left opaque references spelling x after a rename. src/wgsir/parseWgsl.ts:64,205–214,322 records the parser's own string-keyed declarations in anonymous fragments. Generated dependencies and synthetic resolve templates keep the normal naming strategy. A namespace may switch to raw text later, so waiting until the switch would be too late. Rewriting arbitrary raw templates would require interpreting their language.

src/wgsir/flattenWgsl.ts:36,641–669,865–873 reserves literal names before allocating generated names, including during claims. A real clash with an existing identifier fails with the conflicting name and releases the names taken by the unsuccessful flatten. Recording all aliases on commit also covers fragments whose first root is an unnamed diagnostic. Tests in tests/wgslFunctions.test.ts:144–200 cover nested switches both ways, sequential reuse, a generated name collision, rollback and a raw-first mixed fragment.

## 12. Snippet parameter keys

src/wgsir/parse/parser.ts:265,290 accepts a single identifier or value declaration, recursively unwrapping snippets with the same lexer and requiring end of input at each level. The existing nested expression parser then looks up the same string or exact declaration identity in the function scope. Tests at tests/wgslFunctions.test.ts:210 cover identifier, value and nested snippets. JS and Wasm both return the argument 7 even when the external constant is 2.

## Dependency check

Two runs on the shared checkout found an existing cycle introduced by the argument helper import in createCallableSchema.ts. The path was createCallableSchema → dualImpl → generationHelpers → numeric → createCallableSchema. To satisfy the required circular dependency check I moved the three helpers unchanged from src/core/function/dualImpl.ts into src/core/function/callArguments.ts:1 and redirected the two imports in createCallableSchema.ts:13 and dualImpl.ts:9. The new file needs to be included by the orchestrator. No default-path import of the parser.

## Validation

- Focused Vitest passed 289 in five files (focus4.log). The first root run hit Chromium sandbox failures and two concurrent tests. The first elevated run timed out on a documentation example. The exact same root command outside the sandbox then passed all 360 files, 4,825 tests passed and 2 skipped (full3.log). No timeout or snapshot changes.
- Both package tsc commands and test:circular-deps passed. All eight touched files passed oxfmt. Full-package oxfmt also scanned generated dist output and concurrent changes. See summary.log for the separate statuses.
- The final full-source lint ran with no errors and warnings only in the concurrent resolution and logging files. Type-aware lint on all eight touched files including tests gave zero warnings and zero errors. See oxlint-end.log, oxlint-touched.log, oxfmt-end.log and oxfmt-touched.log.
- The review's repeat, fragments, variants and minimal probes ran with the archived Vitest setup and the current sources copied to scratch. probe.sh invokes the original both harness. validate.py changes only the suite list, keeping the same Naga bulk validation. All 52 repeat shaders, all 88 fragments, and all 26 variants were emitted and validated. In repeat, cstandalone, paired-structured-standalone, single-raw-again and single-structured-switch each have one enable. In fragments, single-random-10 and single-random-01 both use x. The variants key seq-random-1 keeps x, and textLower, holeLower and indirectLower return the parameter. Minimal 9, 10 and 12 all validated. Unrelated minimal 4 still failed validation, and 7b was rejected with the two-structs-named-Pair error. See probe-final.log, HEAD/*.json and full/HEAD/*/naga.txt.
- Fuzz with 15000 cases and seed 145871 passed every parse, print and Naga check. Documentation corpus repeated lowering passed 266/266 functions and 96/96 modules. Fixture counts match the previous journal, 224/284 functions, 189/228 modules, 10/10 declarations, 39/39 text templates and 26/39 complete WGSL templates. Both bundle examples executed, with zero parser files in default resolve and five in the opt-in build. See fuzz-final.log, corpus-final.log and bundle-final.log.
