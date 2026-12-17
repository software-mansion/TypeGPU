# Resource generation on the IR

Branch `ir-v2-gen-resources` at `5cb50d5fe110c8ca2247ea7ca671b474d1df8f82`. Local commits only. The comparison and checks below use the merged dependency branches as of this head.

## Implementation

- Fixed buffers, sampled and storage views, layout entries, external textures, samplers and immediates produce typed global declarations. They report uses in the active frame. Fixed declarations keep an unnumbered binding attribute. Each layout shares a group attribute. A layout entry's intrinsic binding index stays with the layout.
- Constants and private/workgroup variables use typed initializers from `constructKnown`. Zero and false survive. Slots and lazies use the context's memo and probes. A nested lazy now keeps its own bindings even when a slot or another lazy returns it. Tests cover stage replay, immediate conflicts, falsy values, irrelevant slots and reuse across two fresh contexts.
- Accessors return typed nodes or boxes for known vector/matrix values. Plain JS and comptime callbacks can return more callbacks or resource proxies. Typed calls go through the existing function or shell-less path. Mutable access checks the origin. `matchesAccessor` handles separate compatible struct factories and runtime-sized arrays without changing general WGSL struct identity.
- `structNamesOf` reads the schema effects, visits shared schema subtrees once, and snapshots changed hints in `Module.structNames`. A later request cannot change a previous module. Frozen schemas have a weak identity cache. Raw templates retain free token information so a nested type spelled directly in a template can keep its name. Local names and explicit declarations remain reserved.
- Loose vertex attributes expose the node of their format. The tests cover all 41 formats. Bind group layout expansion, slot getters, `makeResolvable` and memo replay already had usable paths in the contract or resolution package.

## For resolution

`src/tgsl/gen/moduleResources.ts` exports `moduleResources(effects: ProbeSets, root: ExperimentalTgpuRoot | undefined)`. Call it once after generation. Put `bindings` on the module and return `usedBindGroupLayouts`, `catchall` and `usedImmediate` as host metadata. The function consumes layout and binding uses in encounter order, with duplicate pins rejected. Resolution's `numberModule` owns the standalone allocation algorithm now. It reserves pins, assigns the catch-all first, then assigns other layouts. `moduleBindings(table)` projects either a standalone or linker table onto the shared group and per-resource binding attributes. `moduleImmediate(effects)` enforces a single immediate for the standalone module. The linker handles this per output.

Keep the `withShaderStage` transform on the receiving frame. An unscoped fixed use must pick up the receiving stage on replay. Keep the one-line bound-lazy check inside `unwrap` and the struct and template name projections in `generate`. The current resolution branch has merged much of this work.

## Counts and verification

All test invocations used timeout and excluded browser projects. Logs and JSON are in this report directory. The working tree was clean after commits.

- TypeScript, `pnpm exec tsc --noEmit -p packages/typegpu`, went from 501 errors to 40 overall. The section 5 source paths went from 53 to zero. The six other errors in the 59 estimate came from the two custom resource tests, three each. Those tests also have zero errors now. See `before-types` and `types28`.
- The 14 named test files went from 3 green and 11 red (295 passed, 163 failed, 5 expected failures, one file unable to load) to 5 green and 9 red (426 passed of 474). All 48 failures are old-output assertions, 47 inline snapshots and one literal WGSL equality. No unported throws remain in these files. See `before`, `port11.json` and `cap10`.
- The focused suite passed 70/70 in seven files, including 19 resource tests, two accessor type tests, functions, raw, linker and the two custom resource tests. See `reg10`. The checklist filter ran 18 tests across six files, 16 passed. The nested struct snapshot has two more blank lines. The filter also picked up a V23 linker snapshot outside the checklist. Both V24 and nested-first numbering pass. The three dollar-sign aliases and both shadowing cases pass. See `rows3.json`.
- The four generated-declaration regressions, duplicate pin rejection and loose vertex attribute regression now use ordinary passing tests. Constant indexing assertions inspect returned nodes and their origins. The two custom resource tests use a real uniform declaration and check that resolution only happens once.
- `git diff --stat c7238c12d` on section 5 source paths plus the new moduleResources file gives 14 files, +339 and −597. I count about 340 deleted lines related to types or schemas, including all 286 deleted lines of the schema-to-WGSL resolver and 54 other deleted lines explicitly mentioning schema, type, WGSL, array metadata or a type conversion helper. This is a line-count estimate, not a byte saving. See `resources.diff`.
- Strict ESM bundling of the package and internal entry points passed. The bundle-size script passed with esbuild and Rolldown. The final script ran three repetitions with identical sizes. Minified bytes / Brotli bytes are 325146 / 86512 for esbuild resolve, 56412 / 15290 for data, 361374 / 96095 for all. Rolldown gives 197867 / 55309, 54129 / 14366, 356339 / 92298 respectively. These include the other agents' work. See `bench1`, `bench-final`, `bench-merged` and the bench script's results directory. No timing claims.
- Type-aware oxlint passed on 34 targeted files with no warnings. Formatting and diff whitespace checks passed. See `lint-final`. I did not run the whole monorepo, browser tests, GL targets or physical GPU tests.

## Corpus and Naga

I copied only the selected files from corpus-3/base, captured with SHADER_CORPUS_CONTINUE and the corpus config, and ran the supplied compare and validate scripts. `compare10`, `candidate10` and `naga10.json` are the final results. Previous captures 1–9 track integration and the Naga fixes. There were 221 baseline entries and 220 candidate entries (171 distinct, 130 resolves, 48 pipelines, 11 outputs, 31 records). The one missing entry is the formerly accepted duplicate explicit group index. It must throw now.

The comparator reports 130 equivalent, 39 different, 18 annotation changes, 2 unreachable in old, 1 missing, 22 equivalent WGSL records and 4 different record sets. Record comparisons group multiple records. Naga reports 29 newly valid and zero new rejections. Standalone validation flags one unsupported subgroup extension, 17 partial snippets/records and five invalid examples already rejected on the baseline. The latter include intentionally malformed raw shader fixtures and the shared-schema stress case. These counts do not imply that every entry is a complete valid shader.

- The 18 annotation changes elide explicit types fully determined by typed initializers.
- The 39 differences comprise 26 immediate reads and one texture load emitted as phony assignments, two explicit vec4f copies in accessors, three unsuffixed array indices, three inferred directives (two f16 and one subgroups), three constant tests and the extra discard terminator removed. The constant tests combine elided annotations with index spelling or the test helper now retaining actual returns when inspecting expressions. The immediate reads used to be invalid standalone value statements.
- The two unreachable declarations removed are a storage layout entry used only for a folded length check and a struct used only for a folded type check. The select dependency order test now passes independently of redundant type annotations.
- In declarationNames, one record differs by a redundant constant type. Three records retain the same names and dependency IDs but move from request 2 to request 1 after rollback. Two of those also change parentheses. The shader outputs and rollback assertions pass. The request numbering difference is for the resolution owner to review.
- A separate comparison of `makeResolvable` and `makeDereferenceable` yielded two equivalent shaders, neither rejected. See `compare100` and `naga100.json`. All 15 bufferBindings entries were clean. Only those clean files needed snapshot changes. I updated bufferBindings and makeDereferenceable separately, file before -u, with status checks. Both reruns passed.

## Changes outside my files

- `core/resolve/bindingUse.ts` carries a reference to the fixed binding attribute. `resolutionCtx.ts` connects the module assembly, stage transform and nested bound lazy. The resolution owner replaced the early root discovery and allocation plumbing. A transient memo API mismatch after a merge was corrected in d73e94d2a.
- `wgsir/index.ts`, `wgsir/flatten/shared.ts`, `docs/ir.md` and `data/wgsirNode.ts` support module-specific struct hints and stable frozen schema identity (0e99b9833). `wgsir/typing.ts` adds the accessor compatibility rule (aa099a729). No new effect kinds were needed.
- `core/vertexLayout/vertexLayout.ts` attaches the non-enumerable shader node at attribute creation. `tgsl/gen/raw.ts` preserves free tokens of templates and excludes locals. `tgsl/gen/functions.ts` observes the existing Copy box before unwrapping a returned uniform element. `tgsl/gen/statements.ts` keeps a runtime-indexed constant aggregate immutable without taking its address.
- `tests/resolve.test.ts` enables the fixed loose attribute case. The makeResolvable and makeDereferenceable tests were missing from the named list but account for the remaining six errors. New focused tests live in `tests/gen/resources.test.ts` and `tests/gen/accessorTypes.test.ts`. I resolved merge conflicts in the shared context, matrix/vector implementations, calls, shell-less arguments and statements, retaining the owners' code and compatible integration fixes.

## Blocked by another package

The generator paths are all available. The comparison still classifies changes from the printer, function and statement packages as different, including inferred annotations, directives, constant indices and phony assignments. The linker record request changes are in resolution. The 40 TypeScript errors are in tests for generation helpers, the old generator, shell-less functions, expressions, switch, side effects and swizzles. No source errors remain at this head.

## Left undone

I left output expectations unchanged in the nine files without a clean file-level comparison. Failures by file are accessor 21, bindGroupLayout 1, constant 6, declarationNames 1, immediates 4, lazy 2, slot 3, struct 7 and variable 3. Variable includes a literal equality that still expects an explicit type on an initialized global. The other failures are inline WGSL or diagnostic snapshots. The file-level snapshot rule prevents accepting those changes here. The full comparison therefore remains open. The raw name fix preserves a directly spelled nested type when its requested spelling is available. It cannot disambiguate two imported nested types with the same spelling. Explicit externals are the reliable option in that case.

## Hurdles

The local pnpm store initially had to be selected explicitly for an offline install. Bun needed its local install script for the benchmark. Before the expression and statement gates, focused tests and function shells were necessary. Early captures could generate only 90, then 108, 121 and 138 entries. The first nested-name test looked like a formatting change until Naga found a dangling New reference. The raw tokenizer was reserving the very name the template used. Later, an origin change caused a runtime index to emit an illegal address-of on a constant. Capture 7 caught it. The final comparison verifies both fixes. The extra tests found a separate problem with nested bound lazies losing a zero override.

## Where the contract, decisions or work package was wrong

The schema probe alone cannot refresh a nested name. A cached parent can be the only schema read, and a frozen schema cannot acquire the normal cached property. Assembly needs both DAG traversal and a module-local hint map. Structural equality at the accessor boundary is also distinct from WGSL struct identity. Treating every struct as nominal there rejects compatible factory-created schemas. Finally, the test file gate combines harmless printer differences and actual semantic changes. A single inferred enable blocks unrelated diagnostic snapshots in the same file. Keeping Naga and the detailed comparison separate was useful for finding real regressions.
