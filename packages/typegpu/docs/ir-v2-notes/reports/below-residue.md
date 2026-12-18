> Copied from the task's scratch folder. Links to logs, bundles and scripts point at files that stayed there.

# What survives tree shaking

The six changes save **17,566 minified bytes and 4,100 Brotli bytes** in the typical app. Resolve saves 3,646 and 999. The app ends 8,494 minified bytes below main. Its remaining gap is 6,284 Brotli bytes. Resolve is 27,140 minified bytes below main and 1,929 Brotli bytes above. The [token count](density.txt) falls from 125,817 to 117,487. Main has 110,200.

## Steps

Rolldown production sizes are in bytes. Source removed is deletions less insertions. Negative means a net addition. Labels correspond to `residue-<label>` in the benchmark results.

| Commit | Label and change | App min | App Brotli | Resolve min | Resolve Brotli | Net lines removed |
|---|---|---:|---:|---:|---:|---:|
| 70edd1efe | main reference | 277201 | 66688 | 176221 | 43333 | |
| fe2c9d06f | base | 286273 | 77072 | 152727 | 46261 | |
| 497ebddf3 | offsets, direct layout reads | 281360 | 75697 | 152727 | 46261 | −3 |
| d5c0b517f | logs, packed word cursor | 278478 | 74950 | 152727 | 46261 | 78 |
| 415b7c6ca | guard, declaration-only callback | 275591 | 74216 | 153180 | 46237 | −15 |
| 4d0bab6ca | vertex, component encodings and pure schema factory | 273711 | 73984 | 153180 | 46237 | 86 |
| 394e6b965 | final, development source excerpts | 269602 | 73078 | 149081 | 45262 | −19 |
| b70daf3e2 | immediate, isolate class initialization | 268707 | 72972 | 149081 | 45262 | −6 |

The net reduction is 121 lines. The data-only bundle stays at 23891 / 6859. All exports move from 354253 / 94491 to 347445 / 92988. The esbuild app moves from 321407 / 88697 to 317298 / 87721. The diagnostic step alone adds 159 / 102 in esbuild. It does not get the same benefit as Rolldown.

## What changed

1. **Pipeline layouts.** Indirect dispatch with no explicit start only needs offset zero and the longest contiguous prefix. The uniform alignment check now reads cached member offsets directly. Recursion goes through a local function name so the existing development guard can remove it. The public layout selector remains available on demand.
2. **GPU log decoding.** Read packed log words with a single cursor. A float view shares the input buffer and respects its byte offset. Signed values use integer coercion. Half vectors consume two lanes per word. Matrix decoding skips the padding of each three-lane column. The constructors retain their original validation. The app drops the general bitcast and unpack wrappers.
3. **Guarded compute.** The raw guard resolves its callback as an external declaration. It needs no callable CPU wrapper, signature dispatch or public binding methods. The ordinary function and the internal callback share shell validation, generic unwrapping and declaration resolution. Comparing tags suffices for the fixed three-u32-to-void signature. Existing shelled functions are reused. Bound generics keep their providers and names. The resolve entry still uses the public wrapper and grows by 453 minified bytes at this step.
4. **Vertex formats.** Marked a factory as side-effect-free so the bundler can drop 41 unused schema constructions. The annotation survives compilation. The compiled writer uses the actual primitive of a vector or matrix. Each vertex component family now specifies one DataView method, width and optional normalization scale. Packed BGRA and 10-bit formats retain dedicated code.
5. **Source excerpts.** Diagnostic call sites use a small formatting module. Full JS reconstruction stays in development and in the explicit `typegpu/~internal` exports. Production retains identifiers, simple numeric text and fixed property keys. Other source fragments use an ellipsis. All nine call-site files change only their imports.
6. **Immediate variables.** The pipeline imports pass state and snapshot helpers. Their module also initializes a class used solely by the immediate variable factory. Its static block writes to its own prototype. Grouping class creation and those writes in a pure initializer lets the bundler remove both. The public factory keeps the same class and validation. Almost all diff lines are indentation.

## Development mode

Only source reconstruction for errors moved behind a development check. All checks still run at their old sites. Their exception classes, throw points and surrounding explanations remain. This covers invalid assignments, unsupported statements and operators, type and conversion errors, computed properties, function arguments, returns, references, control flow and comptime or unroll misuse. Existing development-only warnings keep their full text. No invalid program is forwarded to the GPU by this change.

The [76 additional production failures](new-assertions.md) are all `toThrowErrorMatchingInlineSnapshot` assertions. Each location identifies the test and assertion. They caught changed exception text. None compare emitted shader code. The seeded capture and the ordinary development suite independently exercise generation. The [test-name list](new-failures.txt) is also available as plain text.

Uniform alignment was already gated by `DEV` and logger settings. Its production behavior is unchanged. The local recursive binding removes unreachable implementation code.

## Bundle accounting

I started from the production bundles at `fe2c9d06f`. I generated hidden Rolldown maps with the benchmark entry points, defines, plugins and aliases. The mapped app matched the benchmark byte for byte. The resolve byte count and Brotli size matched the separate benchmark. Each mapped span extends to the next mapping. Delimiters can land on the adjacent module. The spans partition the whole bundle.

I recompressed each bundle without each group of spans. The last two columns give the raw Brotli differences. I scaled those differences to the actual compressed total for attribution. Shared compression makes these estimates. Only a rebuild measures the saving from a change. The usage column describes the enabled paths in the app, including the shader walk. It excludes incidental module initialization. Groups mix shared helpers with feature-specific code.

* [All modules with incoming references](modules.md) covers 192 app and 115 resolve entries, including the transformed inputs and runtime.
* [App declarations](app-functions.md) and [resolve declarations](resolve-functions.md) cover minified spans of at least 300 bytes, including nested functions, classes and top-level tables. Nested sizes overlap. A retained class keeps its methods. The sample references come from binding identifiers in the unminified bundle.
* [The supplied plain-bundle scan](plain-functions.md) includes declarations that later disappear. The module-level fallback identifies the importing module where there is no direct use.
* [App groups](app-groups.txt) and [resolve groups](resolve-groups.txt) give exact membership. [Map reader](modules.cjs), [inventory](inventory.cjs) and [attribution](features.cjs) reproduce the tables from the saved maps.

The final build has [185 app and 114 resolve modules](end/modules.md). Here are the final [app declarations](end/app-functions.md), [resolve declarations](end/resolve-functions.md) and [plain app scan](end/plain-functions.md). See the [app](end/app-groups.txt) and [resolve](end/resolve-groups.txt) group definitions for the final build. Across the app groups marked **no**, the initial attribution was 38,957 minified and 10,784 Brotli bytes. The final total for those groups is 28,687 minified and 7,827 Brotli bytes. Removing a 142-byte source formatter changed compression matches elsewhere and increased the compressed size by 39 bytes. I kept that negative contribution visible.

### Typical app

| Feature | Used by this app | Base min | Final min | Base Brotli | Final Brotli | Base raw | Final raw |
|---|---|---:|---:|---:|---:|---:|---:|
| Entry and runtime | yes | 5435 | 5312 | 1498 | 1534 | 1421 | 1447 |
| Console and log reflection | no | 9164 | 6473 | 2804 | 2185 | 2660 | 2061 |
| JS source in diagnostics | no | 3679 | 142 | 867 | -41 | 823 | -39 |
| Schema navigation proxies | no | 3220 | 0 | 936 | 0 | 888 | 0 |
| JS loops and templates | no | 2223 | 2221 | 734 | 614 | 696 | 580 |
| Raw source, externals and tokenizer | partly | 8025 | 8030 | 3032 | 3158 | 2877 | 2978 |
| Names and reserved words | yes | 5271 | 5271 | 1718 | 1775 | 1629 | 1675 |
| WGSL printing and discovery | partly | 13914 | 13912 | 4616 | 4692 | 4380 | 4426 |
| Typing and conversion | partly | 16465 | 16352 | 5076 | 5107 | 4815 | 4817 |
| IR and traversal | partly | 3238 | 3235 | 1004 | 998 | 953 | 941 |
| Automatic IO | no | 2960 | 2947 | 767 | 719 | 727 | 679 |
| Stage shells and IO | partly | 6168 | 6166 | 1842 | 1879 | 1748 | 1772 |
| Binding, effects and context | partly | 12710 | 12709 | 3732 | 3736 | 3540 | 3524 |
| Shader walk and lowering | partly | 51427 | 49718 | 15040 | 14614 | 14269 | 13785 |
| Math and standard library | partly | 9523 | 9444 | 2943 | 2856 | 2792 | 2694 |
| Matrices | no | 5563 | 5562 | 1102 | 1038 | 1045 | 979 |
| Half precision arithmetic | no | 711 | 709 | 213 | 320 | 202 | 302 |
| Buffer codecs and patches | partly | 21778 | 20629 | 4557 | 4513 | 4324 | 4257 |
| Layouts and vertex formats | partly | 6111 | 5356 | 1477 | 1370 | 1401 | 1292 |
| Data schemas and vectors | partly | 20689 | 19533 | 4381 | 4036 | 4156 | 3808 |
| Texture uploads, clears and mipmaps | no | 6027 | 6027 | 1998 | 1911 | 1896 | 1802 |
| Textures and samplers | partly | 12831 | 12835 | 2840 | 2764 | 2694 | 2607 |
| Queries, timing and immediates | no | 5410 | 4606 | 1363 | 1081 | 1293 | 1020 |
| Buffers and bind groups | partly | 12336 | 12336 | 2798 | 2797 | 2654 | 2638 |
| Root, pipelines and passes | partly | 34050 | 32400 | 7956 | 7548 | 7548 | 7120 |
| Errors, logging and shared utilities | partly | 7345 | 6782 | 1778 | 1768 | 1687 | 1668 |
| **Total** | | **286273** | **268707** | **77072** | **72972** | **73118** | **68833** |

### Resolve

| Feature | Base min | Final min | Base Brotli | Final Brotli | Base raw | Final raw |
|---|---:|---:|---:|---:|---:|---:|
| Entry and runtime | 2891 | 2781 | 854 | 816 | 843 | 790 |
| Console and log reflection | 130 | 130 | 136 | 138 | 134 | 133 |
| JS source in diagnostics | 3679 | 142 | 1008 | 138 | 995 | 134 |
| JS loops and templates | 2220 | 2220 | 776 | 729 | 766 | 706 |
| Raw source, externals and tokenizer | 12647 | 12652 | 4601 | 4658 | 4542 | 4508 |
| Names and reserved words | 5271 | 5271 | 1802 | 1742 | 1779 | 1686 |
| WGSL printing and discovery | 13877 | 13877 | 4580 | 4695 | 4521 | 4545 |
| Typing and conversion | 16248 | 16243 | 4928 | 4959 | 4865 | 4800 |
| IR and traversal | 3171 | 3171 | 1072 | 995 | 1058 | 963 |
| Binding, effects and context | 12572 | 12572 | 3757 | 3814 | 3709 | 3691 |
| Shader walk and lowering | 50315 | 50333 | 14428 | 14604 | 14242 | 14136 |
| Math and standard library | 9353 | 9337 | 2806 | 2823 | 2770 | 2732 |
| Matrices | 315 | 315 | 203 | 129 | 200 | 125 |
| Half precision arithmetic | 632 | 632 | 406 | 302 | 401 | 292 |
| Layouts and vertex formats | 563 | 563 | 272 | 201 | 269 | 195 |
| Data schemas and vectors | 12911 | 12911 | 2733 | 2730 | 2697 | 2642 |
| Textures and samplers | 264 | 264 | 140 | 79 | 139 | 77 |
| Buffers and bind groups | 186 | 186 | 125 | 147 | 123 | 142 |
| Root, pipelines and passes | 397 | 397 | 203 | 125 | 200 | 121 |
| Errors, logging and shared utilities | 5085 | 5084 | 1431 | 1438 | 1413 | 1392 |
| **Total** | **152727** | **149081** | **46261** | **45262** | **45666** | **43810** |

### What keeps these features alive

* The three stage factories all use `entryShell`. It supplies `rawEntry` to the function core. String bodies and tagged templates take that path. The guarded compute method actually builds a raw compute body. Removing that method alone leaves the stage factories. Moving the guard to typed IR alone would leave them too. `rawEntry` calls `rawFragment` and `resolveRaw`. The app already drops `rawFunction` and the normal signature reader. The statement walker still checks `RawDeclaration`. JS and raw functions share external merging.
* Resolve imports `tgpu.fn`, which accepts WGSL and reaches `rawFunction`, `rawSource`, argument extraction and header checks. Its `tgpu.resolve` also accepts templates through `rawTemplate`. The common tokenizer has independent users in raw-name discovery, WGSL expression printing and minification. A separate raw factory would need an API decision. A registration attached only to raw snippet imports would miss existing string calls.
* The root provides a log generator. Pipeline draw state drains its buffers. The call walker recognizes console methods without a TypeGPU logging import. The old CPU deserializer alone kept `std/bitcast` (1888 B) and `std/packing` (257 B) in the app. The log generator still needs `publicSchema` for reflection. Half conversion is also used in numeric schemas, typed argument conversion and buffer IO.
* The walker dispatches switch statements and template expressions directly. Log arguments flatten template parts. Iteration hooks let `tgpu.unroll` and the unroll implementation disappear already. Common for-of lowering survives. Slot lookup and effects are part of the resolution context. Schema constructors and standard library helpers also use comptime internally.
* Neither entry pulls in the linker, parser, JS or GLSL backends or the full validator. Shared traversal from `wgsir/meta` remains. Flattening needs node children and dependency discovery.
* `createBuiltins` shares matrix, vector, texture and atomic names. The reserved tokens and the predeclared names have different shadowing rules. Tree shaking removes most standard library exports. Their surviving names cannot supply the complete name registry. Attribute spelling for printing, schema detection and IO handling also serves different representations.
* The four large classes are 3930 B for `ResolutionCtxImpl`, 3841 for `Generator`, 1415 for `AutoStruct` and 1441 for `LogGeneratorImpl` after minification. Module generation creates the context and its walker. Render pipeline resolution constructs automatic IO when given bare functions. Root construction and console handling retain the log class. Those choices happen at runtime, with no unique import to register them.

## What I tried that did not pay

I substituted small changes while loading dist into the same Rolldown configuration. A stub measures a ceiling and can break the app. These measurements overlap. The control for each experiment is recorded in [the baseline probes](cuts.log), [after offsets](extras.log), [after log decoding](next.log) [after guarded callbacks](vertex.log) or [after source gating](further.log).

* Annotating `stringifyNode` as pure saved zero. The surviving `initNode` descriptions at this revision feed error text. Redirecting only that export left the recursive printer reachable through object properties and saved 424 Brotli B.
* Changing the indirect offset alone added 22 minified B and saved 44 Brotli B. The recursive uniform checker still kept the selector. Making recursion local alone saved 1671 / 498 B. Combining the two while still selecting members through the proxy saved 2135 / 596 B. Reading the offsets directly removed the second root.
* Moving `Generator.ordered` out saved 37 / 100 B in one build. The callers would import the generator again or need another module. It also removes a method from the exported internal class. A straight extraction of `inMemberOrder` failed to parse because it uses private capture state.
* Reusing the ordinary array buffer reader for log leaves looked like 3328 / 869 B. It lost boolean support, zero fill and float validation. GPU logs have their own layout. The committed cursor retains those details.
* Removing all ordinary packed vertex codecs in the fallback reader and writer saved 4711 / 558 B. They are required in environments that disable eval. The compiled table stub saved 1365 / 326 B. The shipped component table keeps the writer output identical.
* A purity annotation on the vertex class itself saved zero. A factory with a declaration annotation saved 749 / 61 B after the callback change. Reworking the writer tables alone saved 1097 / 89 B. The final change also inlines the two special handlers.

* A direct purity comment on the immediate variable class expression saved zero. The pure initializer around the private prototype setup saved 895 / 106 B.

## For the maintainer to decide

The numbers are minified / Brotli bytes saved by removing or stubbing each path in isolation. They are upper bounds for opt-in APIs. I kept all of these capabilities.

| Probe | Saved B | User-visible tradeoff |
|---|---:|---|
| Disable GPU console generation and draining, original baseline | 10012 / 2877 | Shader console calls would require a separate logging-enabled root or explicit registration. The committed log change already captures part of this saving. |
| Disconnect raw stage implementations, original baseline | 6176 / 2185 | Stage shells would need separate WGSL entry points. Guarded compute would also need a typed implementation. Existing string and template calls have no distinct import. |
| Remove guarded compute from the root, after offsets | 6007 / 1485 | Users would have to import the helper separately. Stage WGSL support remains. The committed wrapper change captures some of this saving. |
| Remove upload, clear and mipmap helpers, after offsets | 4727 / 1473 | Users of these texture methods would need explicit helpers. They share the texture class with sampling. |
| Empty reserved, template and builtin sets, after offsets | 4132 / 1402 | Collisions could change identifier binding or make otherwise valid WGSL fail. Keep the lists. |
| Omit JS Math lowering, after log decoding | 1976 / 633 | Shader authors would need explicit std functions. Captured Math methods do not import those functions. |
| Omit switch lowering, original baseline | 1913 / 618 | Valid JS switches would stop compiling. The syntax has no separate import. |
| Stub public schema reflection, after offsets | 1278 / 365 | Logging would lose the mapping from IR types to host schemas. An IR-only log protocol would have to replace it. |
| Stub half conversion, after offsets | 596 / 309 | CPU half values and constant folding could disagree with the GPU. |
| Suppress the overflow warning, after offsets | 853 / 307 | Production callers would lose a live pipeline warning. |
| Stub the template value class, after offsets | 218 / 119 | Interpolated log values would lose their parts. This excludes the expression walker. |
| Remove explicit query creation, after the diagnostic change | 1964 / 365 | The root would lose query construction. Timed pipelines also call it. |
| Remove query creation and timing helpers together, same control | 3707 / 782 | Timestamp writes, performance callbacks and query reads would need separate APIs. |
| Stub automatic stage wrappers, same control | 1295 / 311 | Bare render functions would need explicit stage shells. The pipeline still references AutoStruct directly. |
| Stub immediate variables and their pass helpers, same control | 1942 / 291 | Draw and dispatch overrides would need a separate path. The smaller class-only change keeps this working. |

## Checks

I ran both size scripts, the seeded shader capture, both non-browser Vitest modes and all three pnpm checks on each change. The logs below include command status. Production exits nonzero because it runs the development assertions with development behavior disabled.

| Step | Files in capture | Changed files | Development passed | Production passed | Production failed | New failures vs base | Types, style, cycles |
|---|---:|---:|---:|---:|---:|---:|---|
| [offsets](check-offsets.log) | 283 | 0 | 5406 | 5163 | 244 | 0 | pass |
| [logs](check-logs.log) | 283 | 0 | 5406 | 5163 | 244 | 0 | pass |
| [guard](check-guard.log) | 283 | 0 | 5406 | 5163 | 244 | 0 | pass |
| [vertex](check-vertex.log) | 283 | 0 | 5406 | 5163 | 244 | 0 | pass |
| [final](check-final.log) | 283 | 0 | 5406 | 5087 | 320 | 76 | pass |
| [immediate](check-immediate.log) | 283 | 0 | 5406 | 5087 | 320 | 76 | pass |

* The recursive diffs against the supplied capture are empty. Each development run has one expected failure, two skipped tests and one todo. The suites include the linker, parser, GLSL, JS and validator tests. The production GLSL failure added here is an error snapshot for duplicate keys.
* I matched failing test names and files to the supplied baseline of 129 plus 115. No baseline failures disappeared. [Comparison](compare.log) and [the new assertions](new-assertions.md) record the exact differences. The [full vertex rerun](vertex-full.dev) supplies that row's development result.
* [Log decoding](diffdecode.log) matched the original in 13,000 cases, including nonzero byte offsets, truncated buffers, nested aggregates, padding, half lanes and non-finite exceptions. [Writer source](checkwriters.log) matched on 122 full and partial bodies across 41 vertex formats and 20 scalar, vector and matrix cases.
* The final mapped app matches the measurement byte for byte. The two resolvers in the bundle-size harness generated matching WGSL. The [size log](immediate.app) and [other entries](immediate.bundle) record the final build. No tests were edited.

### Resolve time

I built the two workloads with `buildwl.mjs --build` and ran `inter3.mjs residue-immediate-perf final residue-immediate` in Node. The [12-round interleaved run](inter3-immediate.log) shows no median slowdown. The harness loads both library builds in one process, which printed the duplicate version warning. Paired changes are medians of the round-by-round differences. Both ranges cross zero, so I would not infer a speedup.

| Workload | Reference median ms | Head median ms | Paired median | Paired p10 to p90 | Reference / head allocation MB |
|---|---:|---:|---:|---:|---:|
| Particles | 0.186 | 0.184 | −0.7% | −2.5% to +4.0% | 0.54 / 0.52 |
| Procedural | 6.446 | 6.133 | −4.0% | −15.8% to +4.5% | 15.81 / 15.39 |

## Hurdles and corrections to the brief

* The plain bundle is useful for finding callers. It overstates the production cost of named exports such as packing functions. The cited class sizes also differ substantially from the minified spans. I used the supplied sizes for discovery and source maps for accounting.
* The app has no user-written WGSL. Its root still exposes a method with a real internal WGSL body. The built-in logging syntax, switches, templates and JS Math also have no unique import that could install them lazily.
* `DEV` alone at the imported source-printer selection left mutually recursive functions in the production bundle. The first attempt grew the app by 101 minified and 102 Brotli bytes. Putting the production define first in the local guard lets Rolldown drop the dependency before cross-module inlining. The maintained `DEV` condition still decides whether to show full text in other environments. See [guard probes](direct.mjs).
* The first vertex development run hit the probability example's five-second timeout. It passed [alone](vertex-rerun.dev) and [in a full rerun](vertex-full.dev). The seeded capture passed too. I kept all tests unchanged.
* The frozen install needed registry access. No dependency or lockfile changes were included. The benchmark scripts rebuild dist, so I ran them sequentially outside test runs.

<details>
<summary>All 76 changed production error snapshots</summary>

| Test | Source location | Assertion |
|---|---|---|
| GlslGenerator - entry point generation with JS functions rejects duplicate keys in entry point return | packages/typegpu-gl/tests/glslGenerator.test.ts:1363 | `toThrowErrorMatchingInlineSnapshot` |
| array throws when invalid number of arguments during code generation | packages/typegpu/tests/array.test.ts:167 | `toThrowErrorMatchingInlineSnapshot` |
| d.ref fails when assigning to a dereferenced d.ref created from a non-ref value | packages/typegpu/tests/ref.test.ts:433 | `toThrowErrorMatchingInlineSnapshot` |
| d.ref fails when creating a ref with a reference, and assigning it to a variable | packages/typegpu/tests/ref.test.ts:66 | `toThrowErrorMatchingInlineSnapshot` |
| d.ref fails when returning a ref | packages/typegpu/tests/ref.test.ts:253 | `toThrowErrorMatchingInlineSnapshot` |
| d.ref fails when trying to initialize a `let` declaration | packages/typegpu/tests/ref.test.ts:48 | `toThrowErrorMatchingInlineSnapshot` |
| bit shift >>> and >>>= throws when lhs is i32 | packages/typegpu/tests/std/numeric/bitShift.test.ts:275 | `toThrowErrorMatchingInlineSnapshot` |
| bit shift >>> and >>>= throws when lhs is i32 vector | packages/typegpu/tests/std/numeric/bitShift.test.ts:312 | `toThrowErrorMatchingInlineSnapshot` |
| bit shift throws when lhs is not an integer | packages/typegpu/tests/std/numeric/bitShift.test.ts:46 | `toThrowErrorMatchingInlineSnapshot` |
| bit shift throws when lhs is not an integer vector | packages/typegpu/tests/std/numeric/bitShift.test.ts:63 | `toThrowErrorMatchingInlineSnapshot` |
| bit shift throws when using vectors of different arity | packages/typegpu/tests/std/numeric/bitShift.test.ts:80 | `toThrowErrorMatchingInlineSnapshot` |
| passed into comptime functions throws when an unrolled runtime-known iterable is passed in | packages/typegpu/tests/std/range.test.ts:233 | `toThrowErrorMatchingInlineSnapshot` |
| struct throws when invalid number of arguments during code generation | packages/typegpu/tests/struct.test.ts:397 | `toThrowErrorMatchingInlineSnapshot` |
| switch statement in 'use gpu' functions comptime pruning disallows fallthrough in the remaining case | packages/typegpu/tests/switch.test.ts:1070 | `toThrowErrorMatchingInlineSnapshot` |
| switch statement in 'use gpu' functions comptime pruning disallows fallthrough in the remaining case that was already a fallthrough | packages/typegpu/tests/switch.test.ts:1098 | `toThrowErrorMatchingInlineSnapshot` |
| switch statement in 'use gpu' functions disallows conditional breaks | packages/typegpu/tests/switch.test.ts:630 | `toThrowErrorMatchingInlineSnapshot` |
| switch statement in 'use gpu' functions disallows non-int test types | packages/typegpu/tests/switch.test.ts:699 | `toThrowErrorMatchingInlineSnapshot` |
| switch statement in 'use gpu' functions disallows non-int tests | packages/typegpu/tests/switch.test.ts:719 | `toThrowErrorMatchingInlineSnapshot` |
| switch statement in 'use gpu' functions disallows non-trivial fallthrough | packages/typegpu/tests/switch.test.ts:599 | `toThrowErrorMatchingInlineSnapshot` |
| Swizzle assignment GPU disallows assignment to immutable vectors constant | packages/typegpu/tests/swizzleAssignment.test.ts:204 | `toThrowErrorMatchingInlineSnapshot` |
| Swizzle assignment GPU disallows assignment to immutable vectors constant (update) | packages/typegpu/tests/swizzleAssignment.test.ts:218 | `toThrowErrorMatchingInlineSnapshot` |
| Swizzle assignment GPU disallows assignment to immutable vectors runtime | packages/typegpu/tests/swizzleAssignment.test.ts:323 | `toThrowErrorMatchingInlineSnapshot` |
| function argument origin tracking should fail on assigning an argument reference to a variable | packages/typegpu/tests/tgsl/argumentOrigin.test.ts:159 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on a chained assignment | packages/typegpu/tests/tgsl/assignment.test.ts:83 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on a chained compound assignment | packages/typegpu/tests/tgsl/assignment.test.ts:99 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on an assignment used as a call argument | packages/typegpu/tests/tgsl/assignment.test.ts:134 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on an assignment used as a condition | packages/typegpu/tests/tgsl/assignment.test.ts:151 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on an assignment used as a return value | packages/typegpu/tests/tgsl/assignment.test.ts:168 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on an assignment used as an operand | packages/typegpu/tests/tgsl/assignment.test.ts:114 | `toThrowErrorMatchingInlineSnapshot` |
| throws a readable error on an assignment used in a for loop update | packages/typegpu/tests/tgsl/assignment.test.ts:182 | `toThrowErrorMatchingInlineSnapshot` |
| binaryLogicalOps operator && runtime operands does not implicitly convert numbers to booleans | packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts:330 | `toThrowErrorMatchingInlineSnapshot` |
| binaryLogicalOps operator \|\| runtime operands does not implicitly convert numbers to booleans | packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts:397 | `toThrowErrorMatchingInlineSnapshot` |
| binaryLogicalOps relational comptime throws when both operands are not numeric | packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts:93 | `toThrowErrorMatchingInlineSnapshot` |
| comptime throws when an array expression contains runtime-known elements | packages/typegpu/tests/tgsl/comptime.test.ts:152 | `toThrowErrorMatchingInlineSnapshot` |
| comptime throws when called with runtime-known values | packages/typegpu/tests/tgsl/comptime.test.ts:247 | `toThrowErrorMatchingInlineSnapshot` |
| comptime throws when infix operators on runtime-known values are passed in | packages/typegpu/tests/tgsl/comptime.test.ts:229 | `toThrowErrorMatchingInlineSnapshot` |
| comptime throws when runtime-known matrix columns are passed in | packages/typegpu/tests/tgsl/comptime.test.ts:195 | `toThrowErrorMatchingInlineSnapshot` |
| convertToCommonType returns undefined for incompatible types | packages/typegpu/tests/tgsl/conversion.test.ts:78 | `toThrowErrorMatchingInlineSnapshot` |
| convertToCommonType returns undefined if any type is UnknownData | packages/typegpu/tests/tgsl/conversion.test.ts:93 | `toThrowErrorMatchingInlineSnapshot` |
| expression statements forbids array expression statements | packages/typegpu/tests/tgsl/expressionStatements.test.ts:99 | `toThrowErrorMatchingInlineSnapshot` |
| expression statements forbids binary expression statements | packages/typegpu/tests/tgsl/expressionStatements.test.ts:142 | `toThrowErrorMatchingInlineSnapshot` |
| expression statements forbids logical expression statements | packages/typegpu/tests/tgsl/expressionStatements.test.ts:85 | `toThrowErrorMatchingInlineSnapshot` |
| expression statements forbids null literal statements | packages/typegpu/tests/tgsl/expressionStatements.test.ts:128 | `toThrowErrorMatchingInlineSnapshot` |
| expression statements forbids object expression statements | packages/typegpu/tests/tgsl/expressionStatements.test.ts:114 | `toThrowErrorMatchingInlineSnapshot` |
| expression statements forbids unary expression statements | packages/typegpu/tests/tgsl/expressionStatements.test.ts:70 | `toThrowErrorMatchingInlineSnapshot` |
| handle aliases disallows textures in ternary | packages/typegpu/tests/tgsl/handleAliases.test.ts:214 | `toThrowErrorMatchingInlineSnapshot` |
| handle aliases rejects a handle stored with let | packages/typegpu/tests/tgsl/handleAliases.test.ts:161 | `toThrowErrorMatchingInlineSnapshot` |
| let declarations rejects let assigning the result of a void function | packages/typegpu/tests/tgsl/letDeclaration.test.ts:22 | `toThrowErrorMatchingInlineSnapshot` |
| let declarations throws when initializing with a string | packages/typegpu/tests/tgsl/letDeclaration.test.ts:70 | `toThrowErrorMatchingInlineSnapshot` |
| let declarations throws when initializing with null without a schema hint | packages/typegpu/tests/tgsl/letDeclaration.test.ts:85 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws an error when a side-effectful call would have been omitted from the parameter list | packages/typegpu/tests/tgsl/shellless.test.ts:1202 | `toThrowErrorMatchingInlineSnapshot` |
| ternary operator should throw when running the ternary in JS would cause aliasing, but a copy in WGSL | packages/typegpu/tests/tgsl/ternaryOperator.test.ts:354 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference does not suggest wrapping a string with a schema | packages/typegpu/tests/tgsl/typeInference.test.ts:356 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference does not suggest wrapping null with a schema | packages/typegpu/tests/tgsl/typeInference.test.ts:328 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference rejects assigning the result of a void function | packages/typegpu/tests/tgsl/typeInference.test.ts:371 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference throws when if condition is not boolean | packages/typegpu/tests/tgsl/typeInference.test.ts:279 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference throws when no info about what to coerce to | packages/typegpu/tests/tgsl/typeInference.test.ts:261 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference throws when returning a value from void function | packages/typegpu/tests/tgsl/typeInference.test.ts:199 | `toThrowErrorMatchingInlineSnapshot` |
| wgsl generator type inference throws when while condition is not boolean | packages/typegpu/tests/tgsl/typeInference.test.ts:297 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator computed object properties rejects duplicate keys | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2710 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator computed object properties rejects runtime-known key | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2729 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a descriptive error when accessing an external array with a runtime known index | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:1518 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a descriptive error when calling a function with too many arguments | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:1533 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a descriptive error when calling an unnamed function without the use gpu directive | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:1611 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a descriptive error when creating a non-uniform array | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:1547 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a descriptive error when declaring a variable without initializer | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:1581 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a readable error on update as expression | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2235 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a readable error when assigning a reference | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2147 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws a readable error when assigning an argument reference | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2129 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws an error with inner datatype when assigning an explicit pointer type | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2197 | `toThrowErrorMatchingInlineSnapshot` |
| WgslGenerator throws an error with inner datatype when assigning an implicit pointer type | packages/typegpu/tests/tgsl/wgslGenerator.test.ts:2171 | `toThrowErrorMatchingInlineSnapshot` |
| tgsl fn when using plugin throws a readable error when assigning to a value defined outside of scope | packages/typegpu/tests/tgslFn.test.ts:1220 | `toThrowErrorMatchingInlineSnapshot` |
| tgsl fn when using plugin throws a readable error when updating a value defined outside of scope | packages/typegpu/tests/tgslFn.test.ts:1236 | `toThrowErrorMatchingInlineSnapshot` |
| tgpu.unroll throws when a later element is constructed in place | packages/typegpu/tests/unroll.test.ts:424 | `toThrowErrorMatchingInlineSnapshot` |
| tgpu.unroll throws when iterable elements are ephemeral but not naturally emphemeral | packages/typegpu/tests/unroll.test.ts:182 | `toThrowErrorMatchingInlineSnapshot` |
| index access throws a readable error when an invalid access is performed | packages/typegpu/tests/vector.test.ts:1260 | `toThrowErrorMatchingInlineSnapshot` |

</details>
