# Resolution and the incremental linker

`ir-v2-gen-resolution`, head `175216f1b3eeed8f9ed6de0b5aea8dcbd5254f0f`. Merged ir-v2 through 6c4c795bc, including the flattener fixes, parser, gen-raw, gen-fn, resources, std-rest and review B. Also merged gen-stmt through 591554741's second parent. The last two ir-v2 merges ran with rerere disabled and I checked the owned paths. The final merge added only a report. No pushes.

## What landed

- 5fd059e76 was the first gate. Standalone resolve, roots and pipelines run generateModule and flatten with fresh state. unstable_target replaces the old class hooks. Simulation and the test helpers use nodes. Render pipeline descriptors read the inferred entry-point IO after generation. The descriptor and shader use the same locations. Entry points are exposed in stage order.
- 38846ffff and f407f7fa4 moved the linker to one weak generation memo and one FlattenState per linker. Requests have their own execution stacks and effect frames. Nested requests finish before the outer layer starts numbering. Only the winning specialization replays effects. A throwing target leaves names, binding numbers, records and root uncommitted. A memo entry can survive failure because it has no assigned name or binding.
- Removed linkCapture.ts, token substitution and withRenamed. The linker projects the closure of the flattener's declarations and reads layouts, immediates, log uses and catch-all bindings from it. Reachability uses forEachChild, including explicit roots requested during generation. The public linker test files are unchanged.
- Kept names='random'. A collision-checked global naming strategy in flattening preserves callers and stable names on reuse with no naming side effects during generation. Bound functions use getName(providing) as a module-local hint.

## The five memo regressions

All five fixed. The focused run in head-regressions.log passed 12/12, including both assignment orders, both recursion orders and the compact header free and taken cases. The formerly failing cases now run normally. The raw port owns the compact-header cases.

1. Varying assignments key vertex specializations by location values. Equal assignments reuse a record. The no-override value is an empty object.
2. A rootless helper and a logging pipeline specialize on different generators. A hit replays the log use. The regression checks metadata and the writer declaration instead of a placeholder comment.
3. Compact raw headers and constructors see the same struct node, including when a name is taken. No sentinel names reach validation.
4. A cached specialization cannot hide recursion. Confirmed after merging that #memoized still compares active item layers by slots read so far, even after an unrelated cache hit or miss. It allows calls to different specializations. The gen-fn guard lost to rerere was redundant. All five gen/functions recursion tests passed separately (fn-guard.log), as did the four tgslFn specialization cases with gen-stmt folding. A public readSlot still throws for an unbound undefined default. Internal cache probes can peek without recording reads. Generation binds a null logger when no root is available.
5. The live linker no longer keeps the shell-less function alive. Memo and item keys are weak. The GC suite passed 6/6.

## Review B

All five unchanged review-b.link tests pass. Seven additional gen/linker tests cover rollback after printing, identity, per-template settings, f16 reachability, conflicting diagnostics, custom preambles and stage order.

| Finding | Result |
| --- | --- |
| 1 | Fixed. Log generators are weakly keyed per root. The root is committed only on success. A different root can log after failure. |
| 2 | Fixed. Directives follow records and template descriptions. Conflicting diagnostics in separate outputs work. A conflicting combination throws. Auto f16 stays with its users. |
| 3 | Fixed. Canonical directive keys deduplicate the header, preserving leading comments. |
| 4 | Fixed. Private-use characters in raw WGSL are ordinary user text. |
| 7 | Fixed. A template declaring a host reservation gets an explicit reserved-name error. |

Pass the original description.roots array to output for a template. A copy retains the dependency records but loses that template's settings. This distinction is necessary because two templates can have identical records and opposing diagnostics. linker.header catalogues all distinct directives and can include opposing settings. Use output(description.roots).code for one module.

## For the flattener

- The corrected discovery deps, use edges, stale-parent check and diagnostic conflict detection on ir-v2 were necessary. Ordinary transactions also persisted module directives. 4fa829abb lets the linker commit names without module directives. Standalone commits keep the existing default.
- b1689ac55 gives raw directives and leading comments an owner. Otherwise the linker cannot tell which dependencies or template need them. 3cbcc07bb adds the random strategy.
- d09a0f398 retains the full discovery graph, marks inferred struct edges and lets requested roots claim names first. A public record omits the redundant inferred type of a call if a direct dependency already declares that dependency. 967f43f97 visits shared dependencies before stage-specific inputs so projecting the second pipeline alone agrees with standalone order.
- The direct declaration graph and the printed references answer different questions. Neither reparsing generated strings nor ignoring inferred dependencies was sufficient.

## Counts and checks

- The work package lists 44 initial type errors. In before-tsc I count 39 on the literal owned paths and another four in the removed generator-options and indentation tests, 501 overall. Final owned count zero. Both tsc commands ran with timeout 600 and --noEmit. The testing utility passes. TypeGPU has 28 remaining errors, 25 in internal/generationHelpers.test.ts, one in switch.test.ts and two in tgsl/shellless.test.ts. All are outside these paths. See head-tsc and head-utility.
- Vitest node projects with --project='!browser', 3 workers and timeout 300. Assigned 15 files went from 2 passing (96/365 tests, before.json) to 13 passing (347/373, head.log). Including targetOptions, gen/linker, review-b.link, pipeline-resolution and internal/bindingUseProbe, 17/20 files and 369/397 tests pass (post3.json). No NotPortedError. link.review passes 17/17. Focused runs used timeout 240 and 120. An earlier loaded run timed out on the 5,000-local case. Repeats passed.
- oxlint --type-aware --max-warnings=0 on the 19 changed active owned files and new tests passed. git diff --check against ir-v2 passed. wgsl-equiv/checks.ts passed 66 checks. The checker now treats an unnamed directive-only record as an empty body and still compares its edges.
- git diff --stat c7238c12d on the section 6 owned paths gives 19 files, +865/-1379, including merged work. 45 removed lines match schema, dataType, WgslType, resolveType, isData, BaseData, typeOf or snippet case-insensitively. This is a rough count including tests, imports and typeof. The main deleted schema work read vertex/fragment result types and converted snippet results. Most deletions were capture and replay mechanics.
- No repository-wide suite, browser runs, GPU execution or GLSL corpus. The package checks exercise mocks, WGSL and a custom target.

## Corpus

The standard capture command (wgsl-equiv/corpus.config.mts, CONTINUE=1, --update=none, timeout 900), compare.ts --stack-size=6144 and validate.ts (timeout 600) used the assigned 15 files and their unmodified corpus-3/base subset. See head.compare, head.naga and head.log. Both sides have 723 entries, comprising 341 module outputs and 382 records.

- Modules have 254 equivalent, 72 different and 15 annotation results. Of these, 32 newly pass Naga. Zero new module rejections. Validation of the full candidate including individual fragments reports 213 partial, 2 unsupported and 12 invalid. Many isolated records need dependencies to validate.
- Records have 323 equivalent individual records and nine differing groups covering the rest. No record parse error. Examples include concrete annotations omitted, inferred constant forms, local/global name priority, omitted workgroup dimensions and one changed first allocation. In the idempotence example z + readA() assigns z to group 0 and x to 1 in source order. The old implementation first assigned x. Existing committed numbers stay pinned. This is visible to hosts that assumed a fresh order.
- pipeline-resolution was also captured separately (extra.compare). 28 old, 32 new, five equivalent modules, 18 equivalent records, one workgroup-size spelling change, four kind shifts and four added entries. The fixed varying mismatch creates distinct vertex specializations.
- Updated 16 snapshots in computePipeline, pipelineInit and minification, one explicit file before -u and a status check each time. The stock comparison flagged differences. I reviewed those 75 shaders and separately compared normalized copies (check.py, reviewed.log), 75/75 equivalent with no new Naga rejection on originals. The copies normalize default workgroup dimensions, 0/1 array subscript suffixes and two unused, pure constant initializers. For old invalid bare value statements only, they model the new WGSL phony assignment. Neither corpus nor the checked-in comparator has those normalizations. No blanket update.

## Size and strict ESM

`node "$D/measure.cjs"` bundles link.ts and its imports from the selected trio only, with all other imports external, esbuild minified ESM, Node brotliCompressSync. It reads the baseline using git show and counts newline characters in the sources.

| Source | Lines | Minified bytes | Brotli bytes |
| --- | ---: | ---: | ---: |
| f68ea99c7 link + linkCapture + bindingTable | 711 + 733 + 192 = 1,636 | 16,957 | 5,918 |
| Head link + bindingTable | 765 + 225 = 990 | 11,132 | 4,067 |
| Saved | 646 | 5,825 | 1,851 |

This measures the specified files. Shared generation and flattening machinery is external to this measurement. The standard `timeout 420 node "$S/generator/bench/bundle-size.mjs" "$PWD" --label resolution-head` built and loaded strict ESM. Three repetitions gave identical sizes. The additional probe.mjs builds a linker entry alongside the same resolve entry. See headbench and headprobe.log.

| Consumer | esbuild minified / Brotli | rolldown minified / Brotli |
| --- | ---: | ---: |
| resolve | 325857 / 86805 | 198579 / 55563 |
| linker | 335226 / 89620 | 205025 / 57546 |

The resolve esbuild metafile has zero link.js and 915 bytes of bindingTable.js shared helpers. The linker entry has 8045 bytes of link.js and 2229 of bindingTable.js. Rolldown contains the incremental numbering and linker error strings only for the linker. The esbuild probe's text search on byte arrays is unreliable so I used its metafile. The duplicate-version warning comes from loading both builds in one process. Both printed a shader. Earlier gate and resolution-final builds also loaded. These numbers do not estimate the cost of shared IR changes relative to the old generator.

## Changes outside my files

- wgsir/flatten/{state,shared}.ts, wgsir/index.ts, docs/ir.md and docs/ir-generation.md for the contracts above. Added state tests in internal/wgsirFlattenState.test.ts.
- core/resolve/{externals,rawSource}.ts and tgsl/gen/raw.ts carry directive associations and comments. core/function/tgpuFn.ts supplies the bound-call name hint. tgsl/gen/moduleResources.ts calls the standalone numbering path to keep linker-only code out of resolve.
- core/vertexLayout/connectAttributesToShader.ts reads generated location maps. data/autoStruct.ts lost the unused completeStruct stub.
- Replaced tests/deprecatedGeneratorOptions.test.ts with targetOptions.test.ts. Deleted tests/internal/indentController.test.ts because indentation now belongs to the WGSL printer. Added tests/gen/linker.test.ts. Enabled fixed garbageCollection, pipeline-resolution, tgsl/consoleLog and tgslFn regressions. The three snapshot files above were in the assigned suite.
- The branch also includes peer merges. In particular the latest gen-stmt code in tgsl/forOfUtils.ts and tgsl/gen/statements.ts comes from that branch.

## Blocked by another package

No remaining NotPortedError in the assigned suite. TypeGPU-wide tsc still needs the old snippet inspection tests in internal/generationHelpers, switch and tgsl/shellless ported by their owners. Remaining corpus work crosses declaration emission, statement folding and annotation comparison. Existing raw and function ports unblocked the linker. Resources supplied numbering and std-rest supplied per-root logging.

## Left undone

- The unchanged link.test.ts passes 25/36. Eight snapshots differ. Three exact checks still fail at 477, 509 and 531. One expects a template joined with a single newline to equal standalone output, whose printer inserts an additional separator. Two require an explicit u32 annotation on a concrete 2u. I kept the original assertions and added no formatting exceptions.
- renderPipeline.test.ts passes 67/82. The 15 mismatches include entry-struct differences, a changed missing-property diagnostic, annotations, newly enabled primitive_index and shell-less vertex input order. Inferred input order follows destructuring. The descriptor uses the generated locations and matching buffer order, which can differ from the old host descriptor. This merits review by callers who inspect indices. The extra pipeline-resolution.test.ts has two snapshot mismatches, four passes.
- The unnormalized corpus is not clean. I left these snapshots alone. Neither a green link suite nor full shader equivalence is claimed. No changes were made to the review tests.

## Hurdles

The offline dependency install lacked Bun. A frozen online install and the unplugin-typegpu dependency build unblocked tests. Nested describe can complete a specialization already being generated. Replaying a losing frame leaked effects, and probing a cache miss initially made unrelated inputs part of the key. Generating before opening a naming layer avoids stale transactions when an inner request commits. Testing GC under parallel builds was noisy. The stock record checker originally tried to parse an empty directive-only body as a declaration. It now compares the empty body and its edges. The branch picked up production changes via other agents' merges before this final report.

## Where the contract, the decisions or the work package was wrong

The memo decision held up. The missing distinction was the lifetime of a name versus a module directive. Shared names should commit once, whereas directives belong to each projected output. A single global header cannot describe two valid templates with contradictory severities. The IR also needed a way to distinguish inferred type edges from declarations actually named in a public record. Finally, unchanged exact text assertions conflict with permission to omit concrete annotations and change spacing. The remaining red checks need an explicit migration decision or a general printer change. I did not bypass them.
