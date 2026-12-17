# Other packages and docs examples

Branch `ir-v2-gen-packages`. Head `5d14e2c737b0e02b99baea9e75d39c019051b145`. The final capture is at `2e17a77c1`. Only the shared comparison tool, core tests and TypeGPU documentation changed between that capture and the head. Nothing pushed.

All five Three files pass. All other package tests pass except one SDF test. Four docs examples compute different numbers. Those four snapshots are unchanged. The docs acceptance gate is still open.

## Blocked by another package

### std-ops changes four docs shaders

[EXAMPLES.md](EXAMPLES.md) lists all 64 files and all changed indices. These four differences are at capture index 0. Each result below is the rounded value from the operation, before any subsequent arithmetic.

| Example | Baseline operation | New operation | Old f32 | New f32 |
| --- | --- | --- | ---: | ---: |
| box-raytracing | `1f / gamma` | `1.0 / gamma`, gamma = 2.2 | 0.45454543828964233 | 0.4545454680919647 |
| jelly-switch | `0.4f + groundRoundness` | `0.4 + groundRoundness`, groundRoundness = 0.02 | 0.42000001668930054 | 0.41999998688697815 |
| jelly-slider | `1f - edgeContrib` | `1.0 - edgeContrib`, edgeContrib = 0.9 | 0.10000002384185791 | 0.10000000149011612 |
| tonemapping | `1f - startCompression` | `1.0 - startCompression`, startCompression = 0.76 | 0.24000000953674316 | 0.23999999463558197 |

The last expression comes from neutral in `packages/typegpu-color/src/tonemapping.ts`. Jelly-slider also loses the f suffix in `edgeContrib * 0.024f`. [precision.test.ts](precision.test.ts) reproduces the four cases without docs dependencies. I ran it in packages/typegpu-sdf/tests with the project Vitest transform, then moved it back here. All four fail, including after e89fd8ad8. See precision2.log. The tests identify the baseline overload by spelling. An explicit cast of an operand could also fix the meaning. Naga 30.0.1 accepts [precision.wgsl](precision.wgsl), including five inequality assertions and equality checks for similar but harmless changes.

In `packages/typegpu/src/core/function/callArguments.ts`, callTyped chooses two abstract argument types. When the named constant prevents CPU folding, the function concretizes the result type alone. The emitted infix expression still computes at abstract precision. Casting a named abstract argument when the selected target is concrete fixes a different case. This one needs the operation to select concrete arithmetic before rounding. Do not paper over this in the four examples.

### gen-expr rejects a vector copy in a conditional

`packages/typegpu-sdf/tests/shapes.test.ts` cannot capture sdgHexagon2d. All four SDF captures matched when I updated its snapshot. A later dependency merge broke one. [sdf-copy.test.ts](sdf-copy.test.ts) fails the same way, see sdf-current.log. The same-type constructor d.vec2f(p) takes the copyOf path for a mutated local. After converting the copy to a node, conditional in `packages/typegpu/src/tgsl/gen/expressions.ts` rejects the reference at the non-ephemeral check. The explicit copy was valid before. The minimal example has no SDF dependencies. Rerun the file and restore the missing capture before signing off.

## What changed

- Three still uses unstable_linker for analysis and generation per shader stage. StageCatalogue installs one TSL.code per included record and recursively includes dependencies. It installs directives when a record is actually built, never by parsing a header. Looking up the type alone adds nothing to the stage.
- Enable extensions come from directive nodes, including inferred f16, and go through Three's enableDirective. Three 0.181.2 only provides an insertion API for enable. For requires and diagnostic the adapter wraps getDirectives on that builder instance, preserves its enables, and appends the linker's canonical directives before declarations. It deduplicates per stage and rejects conflicting severities within a stage. No changes to the Three prototype or GLSL header.
- Three now detects void functions from the linked declaration. This removes the text operation that inserted an artificial return arrow for Three's parser. Non-void functions still use Three's parser. Origin tests read recordedOrigin on the active function scope through an IR test expression in both passes. Varying checks accept the emitted parentheses.
- Four regression cases in review-b.three.test.ts cover indentation, comments, implicit enable, requires, diagnostic, ignored comments, lazy inclusion, reuse, stage isolation and conflicts. The original cases were ordinary tests. No it.fails needed flipping.
- Audited the remaining packages and examples for snippet access, generator subclasses and shader assembly. No further production migration was needed. The function visualizer passes user input through the public unstable rawCodeSnippet API. Algorithm, SDF, Three and 57 docs files needed snapshot changes. Only updated reviewed files individually, file before -u, with status checks. See the updates logs. No example source edits.

## Changes outside my files

`packages/typegpu/src/core/resolve/link.ts` carries the enable extension on the existing internal Directive, exposes read-only access to the directives for one record, and tests the linked root's return type. `packages/typegpu/src/internal.ts` re-exports these two helpers. This keeps IR details and private storage out of Three and does not change public linker types. No contract file edits. Commits c9aadccbb, 5b1430d07 and 3078ef6a8.

During merges I retained owner changes in generationHelpers.test.ts, calls.ts and expressions.ts, including both sets of helper tests. One conflict lost the copied guard in data/ref.ts. I restored the gen-expr version in b94eecea3 and checked the file against the owner. No independent port of those paths.

## Counts and checks

| Non-browser suite | First local run | Final |
| --- | --- | --- |
| Three before edits, then with new tests | 2/5 files, 51/61 tests | 5/5, 63/63 |
| 17 package paths, including Three | 49/55 files, 754/770 tests | 54/55, 769/770 |
| Docs individual examples | 3/64 files, 15/76 tests | 60/64, 72/76 |
| Combined corpus run | | 114/119 files, 841/846 tests |

The first package run already included the directive and origin edits. The contract starting counts were four Three load failures, 25 failing algorithm tests, four SDF, three radiance-cascades and one React. The final package failure is SDF only. No NotPortedError. See three-before.log, packages1.log, docs1.log, packages-run.log, docs-run.log and final.log.

Used timeout 900 with pnpm exec vitest run --project='!browser' --maxWorkers=4 over every packages directory except typegpu, typegpu-gl and typegpu-testing-utility. Ran the requested timeout 1800 pnpm exec vitest run --project='!browser' apps/typegpu-docs/tests/individual-example-tests separately. Repeated both sets together using SHADER_CORPUS, SHADER_CORPUS_CONTINUE=1, timeout 1800, the supplied corpus.config.mts, four workers and --update=none. Compared the unchanged relevant subset of S/corpus-3/base in base/ against final/ with timeout 600 node --stack-size=6144 and the stock compare.ts. Used timeout 300 and validate.ts for Naga.

### Unmodified tool counts and review

The original compare.ts counts failed linker groups as groups and successful records individually. The newer checker merged from ir-v2 counts all records individually. Neither checker was edited here.

| Scope | Original checker, final-compare.log | Reviewed result |
| --- | --- | --- |
| Docs, 281 to 281 | 132 equivalent, 119 different, 11 annotation, 19 equivalent WGSL records | 277 preserve meaning, four changed |
| Packages, 465 to 490 | 101 equivalent, 27 different, 165 equivalent WGSL records, 15 identical GLSL records, 44 different record groups, two dependency groups, 26 added, one missing | 464 paired entries accounted for, 26 new Three review captures, one missing SDF |
| Combined, 746 to 771 | 233 equivalent, 146 different, 11 annotation, 184 equivalent WGSL records, 15 identical GLSL records, 44 different record groups, two dependency groups, 26 added, one missing | 741 paired entries preserve meaning in context, four changed, one missing, 26 additions |

[final-canon.json](final-canon.json) is the new checker on the same inputs. Its verdict is different. No Naga changes reported.

| Scope | New strict counts | New default counts |
| --- | --- | --- |
| Docs | 10 identical, 139 equivalent, 121 different, 11 annotation | 10 identical, 139 equivalent, 64 equivalent-canonical, 68 different |
| Packages | 132 identical, 149 equivalent, 27 different, 146 different records, 10 record dependencies, 26 added, one missing | Same as strict |

The two extra strict differences are fire-text 7 and 8, both default-case spelling. The new default accepts them. Of the 68 remaining docs differences, 64 preserve meaning in context and four change it.

### How I classified the differences

[final-apps-audit.json](final-apps-audit.json) and [final-packages-audit.json](final-packages-audit.json) list keys, original categories and changes. audit.mjs applies narrow rewrites to in-memory copies and runs the existing comparison again. For the four precision cases I replaced only the identified operations to look for residual differences, marking the cases as changed regardless of the result. The audit is specific to these files and is not a generally safe normalization algorithm.

- The docs set has 245 distinct strings, 235 pipelines, 21 resolves, six outputs and 19 records. 63 files emit captures. background-segmentation-session-switch emits none on either side. Of the original 130 flagged modules, 126 preserve meaning. Overlapping counts include 91 omitted trailing workgroup dimensions equal to one, 42 abstract indices replacing i-suffixed indices, 20 redundant annotations after other changes are accounted for, and 17 explicit f32 conversions in already concrete contexts. Also confirmed equivalent default clauses, decimal points, discard terminators, typed return literals, constant comparisons and address/dereference cancellation. The new strict checker additionally distinguishes the default clauses in fire-text 7 and 8.
- ray-marching 0 evaluates three distances ahead of constant colors, as required by decision 11. cubemap-reflection 0 folds the unrolled triangle base n - n % 3. circles, global-wind-map, lines-combinations and point-light-shadow reorder entry parameters with intact locations. perlin-noise 0 swaps the names of the helper and only compute entry. The pipeline uses a module without an explicit entry name.
- appjs-venue 2, 6, 7 swap the automatic normal and uv locations. confetti 1 swaps center and color. The render pipeline uses entryPointOf and connectAttributesToShader to supply locations by member name. log-test 7 and vaporrave 1 change the order of automatic catch-all bindings. The binding table's catchallOf associates the same resources with the numbers in Module.bindings. These are externally visible changes to standalone shader interfaces. I counted them as preserving behavior for these TypeGPU pipelines because the host and shader change together. I did not run GPU rendering.
- The 27 flagged package modules are 19 algorithm outputs with workgroup and index spelling and eight Three outputs with index spelling. [final-records.json](final-records.json) and three-audit.mjs cover 336/336 baseline Three records. Checked discarded analysis placeholders separately from emitted code, allocation numbers, index suffixes, renaming, parentheses and dependency closure. Two outer declarations no longer need a redundant direct edge to the bridge also reached through H. The GLSL remainder helper uses trunc(x/y) in place of sign(x/y) times floor(abs(x/y)), equivalent for finite quotients. No claims about exceptional floating-point inputs or GPU execution.

### Validation, types and size

- [final-naga.json](final-naga.json) has zero invalid WGSL, 132 partial and six unsupported. Docs have the same 267 accepted, eight partial disco records and six unsupported mnist-inference captures. Packages retain the same 116 partial Three fragments on matching tests. The eight extra partial records all come from new review-b cases. They are individual declarations without their enclosing headers. No paired WGSL went from accepted to rejected. GLSL was compared as linker records, not validated with Naga.
- timeout 600 pnpm exec tsc --noEmit -p on the 17 packages and docs. Two initial owned errors in Three tests reading snippet.origin, zero owned errors after. All package projects passed. Docs tsc still exits nonzero with six starlight-blog diagnostics in node_modules and one in packages/typegpu/src/std/typeOf.ts at line 60, Value possibly undefined. See check-docs.log and check-three.log.
- Type-aware oxlint passed on five source/test files. oxfmt passed on 66 files. git diff --check passed on owned paths. Strict ESM esbuild bundle of packages/typegpu-three/src/index.ts with dependencies imported successfully under Node. This is a link check, not a package size benchmark.
- git diff --stat c7238c12d over the 17 package paths and docs src/examples and tests/individual-example-tests gives 65 files, 5,234 insertions, 5,442 deletions including snapshots and the upstream review tests. The only production file in that set, typegpu-node.ts, is +54/-36. Zero schema typing rules removed. Fourteen removed lines implemented the printed void return workaround and four more called the parser with that workaround.
- I also ran a core ref.test.ts spot check after a conflict. It had 8/21 passing with 11 snapshot mismatches, a ref return rejection failure and an implicit pointer conversion failure at that revision. See ref6.log. That suite belongs to the expression owner and is outside the package counts. I did not run the whole monorepo, browser or GPU suites, or performance benchmarks.

## Hurdles

The offline pnpm store lacked packages. A frozen-lockfile install supplied them. Moving branches changed results during the port. The GL sampler and shared-helper fixes cleared the original Three failures. The SDF regression arrived after a clean comparison. Looking at the first mismatch alone hid the precision changes behind index suffixes and casts. The new checker landed after the last capture, which is why both sets of counts are here.

## Where the contract, decisions or work package was wrong

The aggregate linker header is insufficient for a host that only emits a subset of the linked records. Three can inspect a function without building it. The linker already knew the per-record directives, but Three needed access to them. Also the work package described few downstream generation changes beyond Three. That was accurate for source code, but shader acceptance requires checking host allocation as well as WGSL. A stricter spelling comparison alone cannot establish equivalence, and broadly erasing numeric suffixes would hide four regressions.

## Left undone

The four named docs snapshots still await the std-ops fix. sdgHexagon2d awaits the gen-expr fix and one recapture. The non-owned docs typecheck errors and core ref failures were left to their owners. No production workaround was added for any of these. The directive adapter depends on Three's current getDirectives insertion point. Recheck that hook on Three upgrades.
