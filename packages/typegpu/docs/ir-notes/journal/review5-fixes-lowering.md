# Round five WGSL lowering

Paths are relative to packages/typegpu. Logs, harnesses and emitted WGSL are under SCRATCH/review5-lowering. Only the two parser files and tests/wgslFunctions.test.ts changed in this task. No snapshots changed.

## 10. A parent claimed imported roots

The parent entered copies before the child. Parser.module prepends imported roots for a fragment without a function, so the first alias for x pointed to the parent. Its raw identity had never emitted. src/wgsir/parseWgsl.ts:70–74,269–274,361–365 keeps the parser's imported declarations on the fragment and skips them during alias registration. This leaves their original owner in charge of prior emissions and reservations. The parent's complete roots still determine emission.

tests/wgslFunctions.test.ts:107–115 checks both target orders. The raw-first variant failed in red.log. Both lowerers passed the review matrix, including import-only wrappers, an additional constant, a function depending on the wrapper, reverse fragment order and same-target controls. Additional probes include multi-level imports, multiple constants, prepasses and repeated resolutions in strict and random namespaces.

## 11. Standalone lowering renamed a declaration without its reference

Without a state or template there was no fixed name, and a sibling function still had an external value spelled x. The fix links the use to the actual declaration. src/wgsir/parseWgsl.ts:123–156,316–325 indexes literal globals of anonymous roots, including cached scopes. src/wgsir/parse/parser.ts:160–168 consults this scope after parameters, locals and the current fragment. Generated name hints do not enter the index. The existing fixed names for templates and namespaces still work. In standalone output the declaration and return can now both use x_0.

tests/wgslFunctions.test.ts:117–127 failed with both root orders in red.log. It checks matching names under random flattening and runs the function through compileJs. Additional probes cover shadowing, generated name collisions, typed aliases, structs and forward calls.

## 12. Sibling constants inferred void

An unresolved x used to become a void external, so the printer failed on y's type. src/wgsir/parse/parser.ts:183–239 separates indexing from resolving. Each fragment has its own parser and source positions. The module lookup resolves the target entry lazily, so y's initializer is x itself and its type is u32. src/wgsir/parseWgsl.ts:131–157,169–199,259–274 delays import and hole resolution until the index exists. An early attempt visited imports while building the index. An imported declaration that referred back to its parent still failed, recorded in red-import.log. The same issue could affect a function hole.

tests/wgslFunctions.test.ts:129–149 checks declaration identity and the printed type in either order, an imported declaration referencing its parent, and a genuine void call. Both root orders failed initially in red.log. No flattener error handling changed. Additional probes include chained and interleaved declarations, override, private var, expression and explicit-type controls, and reuse after lowering or a prepass.

## Verification

- green.log passed 286 tests in four files after the concurrent raw function changes. full3.log passed all 360 files with 4,885 passed and 2 skipped. The first sandboxed run could not launch Chromium and saw two other files mid-edit. The first elevated run hit a documentation example timeout. The same elevated root command then passed with no test or timeout overrides.
- summary.log and circular.log record successful tsc runs for typegpu and typegpu-gl, test:circular-deps, type-aware oxlint, oxfmt and git diff --check on all touched files.
- probes.sh runs the archived Vitest harness against a fresh source copy, then Naga and structural checks. probe-final.log shows 52/52 lowmini shaders valid and exactly one x declaration each. Only the 14 previously broken cases changed. siblings passed all 416 extra combinations. extra passed all 360 round-four cases. lower4 passed 34/36 as supplied. The two unchanged collide controls concatenate independent strict namespaces that both define x. All four individual shaders validate. Round three repeat 52/52, fragments 88/88, variants 26/26 and minimal 9, 10, 12 passed. Unrelated minimal 4 retains its binding collision and 7b still rejects two structs named Pair. Against round four, lowerWgslboth and eight random fragment outputs differ only in generated suffix assignment with the concurrent template root ordering change.
- regressions.sh ran fuzz.cjs 15000 145871, report.mjs and bundle.cjs. fuzz.log has 15,000 valid parse, print, reparse and Naga cases with zero failures. corpus.log has repeated lowering for 266/266 documentation functions and 96/96 modules. Fixture counts match the earlier corpus at 224/284 functions, 189/228 modules, 10/10 declarations, 39/39 text templates and 26/39 complete WGSL templates. Both bundle examples executed. bundle.log lists zero parser files in default resolve and five in the opt-in build.
