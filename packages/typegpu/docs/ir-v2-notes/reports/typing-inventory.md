# What typing by node buys

**Move the type decisions to IR. Budget zero guaranteed speed or size savings from representation alone.** The strongest reason is one authoritative type per GPU expression. The easiest measurable win is skipping conversions that do nothing. That works with schemas today.

String generator at 7036dcd124b99f4d2654701313fdce67ab9c783d on ir-typing-inventory. Read-only v1 at 23b82733361daa20e0e1bdfa5839adda90ec19c4. All experiments live here. No product edits or commits.

- [INVENTORY.md](INVENTORY.md) lists file, operation, inclusive ranges on both trees, counts, mapped bytes, and dependencies for 311 rows across 79 paths. It includes all 178 std signature properties in each checkout.
- [CPU.md](CPU.md) gives self and inclusive shares with five-run ranges by group and observed function, including callbacks and surrounding mixed functions.
- [TIMES.tsv](TIMES.tsv) gives estimated self and inclusive µs per resolve for observed frames. I summed V8 sample timeDeltas per leaf and per distinct frame on the stack, clamped negative deltas to zero, then divided by calls in that run. It includes scheduling noise. For example, getBestConversion was about 360 / 834 µs on procedural and 12 / 30 µs on particles. Use the sample shares for comparisons.
- [BUNDLES.md](BUNDLES.md) gives per-file esbuild attribution, data-only and all-exports controls, and paired esbuild/Rolldown deletion measurements by function and group.
- [variant.mjs](variant.mjs) contains the experimental substitutions. [cpuab.json](cpuab.json), [variants.json](variants.json) and [normsizes.json](normsizes.json) contain the measurements. The original profiles, WGSL, source maps and harnesses are in this folder.

## How much can move

| Selected code, excluding blanks and comments | String lines | v1 lines | String resolve, esbuild minified B |
|---|---:|---:|---:|
| Y, direct questions on trusted types | 1,341 | 1,487 | 15,705 |
| A, possible with expression facts or a boundary adapter | 1,502 | 1,640 | 23,710 |
| N, keep host or public-schema behavior | 1,530 | 1,645 | 19,176 |
| P, annotations, raw headers, validation and printing | 255 | 258 | 4,163 |
| Total surveyed | 4,628 | 5,030 | 62,754 |

The useful range is **1,341–2,843 lines** on the string generator and **1,487–3,127** on v1. The upper end counts whole mixed regions that need a new interface. Only part of each moves. The directly portable work includes 578 lines of std signature properties alone. Counting helpers and related checks, std contributes 865 candidate lines, conversion 350, wgslGenerator 578, other tgsl 335, data 343, resolutionCtx 126 and core 246 on the string generator. No claim that these lines disappear. For example, ranking and tie-breaking remain necessary. v1 adds conversion cache machinery even though its results are nodes.

The **15.7–39.4 kB** mapped to Y through Y+A measures the footprint touched by a rewrite in the larger esbuild bundle. The much smaller, separately tested stubs below isolate the actual conversion/signature machinery. Some mapped bytes serve public callers too. Mixed regions include error paths, result construction and control flow. They cannot all be recovered.

I read the resolver, schema and function paths and used the TypeScript AST to pair every std signature by module and owner. I selected disjoint source regions in sites.txt and counted physical lines, including function headers, braces and inline TS syntax. Blank lines and lines beginning with a comment marker are excluded. This is a scope estimate, not executable statement coverage. The table covers runtime decisions and adjacent boundaries. It excludes TS-only declarations, simple pass-through resource fields, most CPU math, host buffer IO, simulation and GPU installation. For example, shaderGenerator is an interface, makeDereferenceable routes execution modes, jsPolyfills maps JS functions, stringifySnippet handles diagnostics, extractArgs tokenizes, and the std environment, extensions, range and comptime helpers do not themselves choose schema overloads. Their consumers are counted. The printer column separates a cost the IR migration would already incur.

## Time at stake

Node 26.15.0, production unminified esbuild ESM, fresh strict resolves. Five fresh processes. Each warms all four bundles, then rotates their order over six rounds in one process. Per process, procedural warms 100 and measures 180, particles 1,000 and 5,400, Life 1,000 and 5,100, matrix 1,000 and 6,600. The copied procedural driver fixes depth 7, branching 2 and seed 117440512. Life uses tiledCompute and bitpackedCompute. Matrix uses computeSharedMemory and computeSimple. I imported those real shader definitions directly, without running their browser loops or installing pipelines.

| Workload | Functions / WGSL B | Run median wall ms, min–max | Narrow self %, median [range] | Wide self %, median [range] | Wide inclusive % |
|---|---:|---:|---:|---:|---:|
| Procedural | 255 / 118928 | 13.394–22.391 | 13.23 [12.64–13.47] | 16.52 [15.81–16.65] | 27.05 |
| Particles | 13 / 4061 | 0.333–0.534 | 14.19 [13.60–14.55] | 17.39 [16.77–17.49] | 26.42 |
| Game of Life | 12 / 4739 | 0.312–0.475 | 13.88 [12.97–14.88] | 18.29 [16.96–19.06] | 27.20 |
| Matrix multiplication | 4 / 3044 | 0.149–0.204 | 11.31 [10.41–11.90] | 14.62 [13.78–15.26] | 29.64 |

node --cpu-prof --cpu-prof-interval=200. Counted V8 hit samples under measure → resolveShader, 5,083–12,701 per workload per run. A leaf pays self. A stack pays each inclusive group at most once, even through recursion. Position is the source-mapped function entry. Samples in startup, warmup, timers outside resolve and detached GC/program frames are excluded. Percentages describe sampled resolving stacks. They are not percentages of end-to-end wall time. JIT inlining can move charges. Standalone frames with zero samples are below resolution or unexercised. Large methods such as _expressionImpl and resolve are listed in full in CPU.md and excluded from savings estimates. No inference that all their time is typing.

- Narrow includes rank search, caching and unification, std signatures and helpers, guards, literal/concretization helpers, getDataType, operatorToType and isHandleData. Guards include shared JS checks. Restricting them to type checks and decoration tests gives 4.91–5.86% self across workload medians. Even these have public callers.
- Wide adds conversion application and whole access, shellless and for-of helper modules. Their inclusive children include real JS work, nested resolution and code emission. Dispatch through dualImpl and callableSchema is reported separately. It costs 2.47–4.34% self and includes folding. Do not add its inclusive share.
- The whole conversion file costs 5.27–8.14% self. getBestConversion alone is 1.79–2.63% self. getAutoConversionRank and getImplicitConversionRank each cost at most 0.08% median self. Pair caching already works. The per-call candidate Set, action arrays, maps and cache probes matter more than the rank branches.
- Guard simplification alone has a roughly 5–6% sampled budget before replacement work. Halving that cost implies about 2.5–3% less sampled CPU. **Plan for 0–3% from representation alone**, with regressions possible. The 11–14% narrow and 15–18% wide shares are work exposed to changes, not forecasts.

### Controlled partial rewrite

I built four versions of each shader from dist using in-memory substitutions. Node reads the existing ~wgsir property for binary shape checks, unification composite tests, infix eligibility and swizzle basis. It still returns schemas. Fast uses schema identity to bypass common-type search for identical undecorated inputs with no restriction or one matching target, and returns the original snippet on an exact target. Both combines them. These are sensitivity tests on these workloads. They do not implement a general IR generator. In particular reading a node in accessProp can trigger a lazy schema getter early, and returning an existing snippet can affect diagnostic source tracking.

Forty paired rounds per workload in one process, rotating order and reversing every four rounds. Batches of 4 procedural, 120 particles, 120 Life and 170 matrix, with four batches of warmup per variant. Cells are median percentage less main-thread CPU per resolve [quartiles] from process.threadCpuUsage. Positive is faster. Allocation is V8 cumulative bytes, including measurement overhead. Every variant matched baseline WGSL exactly before and after each batch, with length checked on every call.

| Workload | Node | Fast | Both | Fast allocation reduction |
|---|---:|---:|---:|---:|
| Procedural | 1.2 [−8.3, 11.3] | 7.9 [−2.9, 17.0] | 5.4 [−6.0, 14.9] | 7.6% |
| Particles | 0.8 [−4.9, 5.1] | 1.3 [−6.0, 9.9] | −0.6 [−4.0, 6.0] | 4.9% |
| Life | 1.7 [−5.5, 5.8] | 3.5 [−3.5, 7.3] | 2.6 [−1.2, 10.1] | 9.4% |
| Matrix | 4.4 [−2.4, 9.3] | 8.8 [2.0, 14.2] | 9.3 [3.7, 16.9] | 9.1% |

Node-only paired wall medians were 0.5%, 0.8%, 0.0%, 3.8% faster in table order. Its allocation increased 0.2–0.8%. Its CPU quartiles all cross zero. The independent 16-round wall pilot in ab.json also had wide spreads. Fast reduced allocation consistently and had a larger effect on the tree and matrix shaders. Do not attribute that to numeric tags or add it to the v1 baseline, which already has identity and list caching.

## Size at stake

Built TypeGPU and tinyest with the workspace toolchain. Used the copied lit-surface, data and all-exports entries, production browser ESM, TypeGPU plugins, tree shaking, default Brotli quality 11. Controls imported successfully. Both bundlers emitted identical lit-surface WGSL. The v1 link entry is unavailable on this branch.

| Entry or marginal deletion | esbuild 0.25.12 min / br B | Rolldown 1.0.0-beta.45 min / br B |
|---|---:|---:|
| Resolve, unmodified | 309208 / 74087 | 178526 / 44018 |
| Data only, unmodified | 61195 / 15879 | 58839 / 14838 |
| All exports, unmodified | 341329 / 80623 | 336859 / 77546 |
| Delete ranking and unification | 2626 / 717 | 2437 / 659 |
| Delete whole conversion module bodies | 4365 / 1165 | 4144 / 1207 |
| Zero std signature properties | 4831 / 917 | 2623 / 762 |
| Delete selected shared guards | 892 / 171 | 821 / 162 |
| Delete shape and literal helpers | 563 / 288 | 556 / 256 |
| Joint core, ranking plus signatures plus shape | 7907 / 1792 | 5626 / 1524 |
| Joint broad, core plus remaining conversion, guards and access | 16618 / 3898 | 14167 / 3578 |
| Separate resolveData printer deletion | 2243 / 554 | 2359 / 553 |

The joint measurements bracket **5.6–16.6 kB minified, 1.5–3.9 kB Brotli** of replaceable machinery under these deletion definitions. They use deliberately broken bundles to measure marginal reachability. Substituting throw 0 in a body can remove all its private callees. Brotli can grow on a small deletion. Rows overlap. For instance stubbing getBestConversion leaves findBestType reachable from unifyStrict in esbuild. The same stub drops 2,355 B in Rolldown. BUNDLES.md lists the exact separate stubs. The source-map attribution build was byte-identical to the ordinary esbuild bundle.

The working Node experiment **grew** both bundles by 37 minified B and by 102 / 3 Brotli B respectively. Fast added 182 / 181 minified B and changed Brotli by +125 / −15 B. Both added 219 / 218 minified B and +60 / +30 Brotli B. Budget roughly **zero net savings** until a full port is bundled. As a sensitivity estimate, making the joint core 25% smaller would save only 1.4–2.0 kB minified or about 380–450 B compressed before adapters. A roughly 100 B compressed regression is already within the observed partial rewrite. This is a scenario, not a measured full-port delta.

**Can leave generation** — schema-string tests, repeated undecorating, scalar schema preference tables, swizzle lookup by spelling, most shader-only pointer factories, tag reconstruction, repeated typeNodeOf calls and the parallel schema field on ordinary expressions. Old type spelling can leave resolveData but a printer and validation replace it. Count that separately.

**Still shipped** — constructors, brands, vertex formats, CPU implementations, public reflection, IO layouts and JS equality. Even the data-only esbuild entry retains 4,280 B of conversion, 4,389 B of operators, 1,047 B of dualImpl and 1,554 B of wgslTypes. Callable schemas and infix methods keep GPU paths reachable. Some public APIs do tree-shake out, including schemasEqual in the data-only entry and texture signatures in this resolve entry. A second node library alongside all the schema paths can grow both bundles. Replace the internal implementation in place, keep adapters at calls, and measure a separate std data-table refactor independently.

## Boundary for v2

Ordinary GPU expressions are typed nodes. Literals carry a JS number or boolean directly, including the abstract kind. Keep exact values and abstract/concrete transitions until materialization. Unknown, omitted and void are distinct. A known JS undefined can represent an omitted argument. A side-effecting void call must survive. Do not treat every array as a tuple node or every number as a type. In particular tryConvertSnippet currently uses Array.isArray to distinguish a target from a candidate list. Use separate single-target and multi-target paths.

| What stays boxed or attached at the JS boundary | What crosses into GPU typing |
|---|---|
| Captured JS objects, namespaces, strings, unknown values, arrays, typed arrays, class instances, vector/matrix instances and actual JS struct values | Keep JS identity, property lookup and methods while foldable. Materialize constants recursively when a target is known. A mixed array literal can retain pending element expressions until its copy/reference decision. Never infer IR from a JS array's shape. |
| Functions, generic/shellless functions with metadata and defaults, bound methods, infix receivers, math dispatch, schema constructors, dual implementations, comptime callbacks and hooks | Call JS during the same walk. Lower the signature once, convert operands on nodes, fold actual values if permitted. Keep missing-CPU fallback, cast hooks, zero/default constructors, f16 rounding and errors. A function reference in emitted code is its declaration. |
| Slots, lazies, providers, accessors, resources, bind-group and root objects, .$ proxies, raw externals, d.ref handles, range/unroll objects | Evaluate under the proper context, preserving probes and slot keys. Return declarations, typed calls, raw expressions or literal nodes. A JS ref captured from outside is still illegal. A matrix .columns view or bound infix method can be transient pending access, never a shader type. |
| Public schemas used as JS values, including std.typeOf, public equality, std.bitcast schema arguments, names, original IO records, packed formats, layout/size metadata and log codecs | Read type node once. Keep holder attributes on member, parameter or result. Retain the source schema on the declaration, binding, signature or constructor that supplied it when it can be observed. Use canonical scalar/vector/matrix schemas for known builtins. For inferred composites materialize a public schema lazily per producer and preserve its identity for repeated observations. |
| AutoStruct, AutoVertexFn/AutoFragmentFn IO and EntryInputRouter | Maintain a mutable field builder and used-parameter routing until the body completes. Write the finished type onto the declaration then. Preserve the JS layout for render-pipeline handoff. Never force completeStruct for a speculative type check. |
| Loose unstruct, disarray, vertex attribute descriptors, packed schema factories, host layout and d.u16 | Normalize to shader struct/array/scalar/vector once. Keep loose provenance where reflection, length rules or layout depend on it. v1 shared/vertexFormat handles raw layout attributes too. d.u16 stays index-buffer-only. Reject it and containing schemas in shader type positions. |
| Schema naming and frozen-schema bookkeeping | Weakly cache one stable struct node per schema, with a fallback for sealed objects. Read current hints before naming a fresh output, including nested and memoized schema dependencies. Keep committed linker names fixed. |

**Expression facts are separate from JS boxes.** Carry origin, read/write access, implicit alias intent, side effects and source provenance where decisions need them. Derive them from declarations, access chains and calls when unambiguous. A transient flag on a binding or explicit alias operation suffices for implicit dereference. The WGSL pointer tuple cannot encode it. A single-component swizzle inherits addressability, a multi-component value does not. A dynamic index can make a constant access runtime. Struct reconstruction must reject duplicate evaluation of side-effecting sources. Avoid a global reverse map from type node to schema. Several schemas collapse to one node. Preserve exceptional provenance through the producer or access path, including exact array schemas, loose values and implicit pointers observed by std.typeOf.

## Identity compatibility

The script probes.mjs ran against this checkout's built code. The following distinctions are observable.

1. Two separate structs with the same fields compare structurally equal and nominally different. They require separate declarations. Conversion chooses a fieldwise cast. A structural cache would conflate them. Accessor matching deliberately uses structural comparison and accepts any matching array length for a runtime-sized expectation.
2. Two array schemas with equal length and the same struct element compare nominally equal but have distinct, deeply equal tuple objects. Tuple identity would duplicate shellless variants and break shell reuse. Conversely std.typeOf can be compared with the caller's exact JS object. Interning array types must preserve the producer's public identity. Current auto-rank even returns none for different-sized arrays with different element kinds because their tags match. This probe demonstrates a permissive shortcut, not a guarantee of valid shader code. Tightening compatibility is a separate behavior change.
3. Two locations on f32 have the same type node, but public schema comparison distinguishes them. Attribute order is ignored and parameters matter. snip already strips top-level decoration. Keep member/IO attributes, builtin routing, interpolation and nested equality at their original boundaries. Loose and strict schemas with the same WGSL type can differ in JS brand, layout, indexing and reflection.
4. Resolving a struct before and after a rename in fresh strict resolves prints the new name. The scaffold's cached node kept its old hint. Reading a frozen fresh struct's node threw TypeError. v1 refreshes hints per generation, tracks schema reads and keeps a WeakMap fallback. Its refresh updates the hint, not an arbitrarily mutated property list. A hint is never an identity key.
5. Equal WGSL pointer tuples can have different implicit flags. Nominal equality distinguishes these. Only the implicit source auto-dereferenced to the struct in the probe. Preserve address space, access and the original lvalue as well as that flag. Conversion rank also special-cases pointers to untyped buffers by byte capacity. Buffer size zero is runtime-sized. Never replace all of this with one equality predicate.
6. Keep ordered target preference, e.g. u32/i32 indexing versus i32/u32 switches. Scalars are numeric keys, so a plain WeakMap port of the pair cache throws. Prefer scalar tables plus weak object caches and structural comparison of non-nominal tuples. Struct identity and external spelling remain separate. Intrinsic result structs allow member access but cannot be emitted as ordinary struct declarations.

## Hurdles and limits

The offline install missed a locked tarball. Frozen installation and the package builds then succeeded. I tried a third docs example, Disco. Its fragment entry lacks .with, and the example binds accessors through a root pipeline. I dropped that driver and measured the two independent docs examples above. Multiple standalone ESM bundles issue duplicate-version warnings. They have the same version, stay separate and never exchange objects. The first esbuild stub pass missed files intercepted by the plugin. The corrected pass runs first on the same files for control and deletion. This moves the unmodified esbuild control to 309157 / 74132 B. Rolldown's control is unchanged. Use normsizes.json, not the exploratory sizes.json or finalsizes.json. Source maps from plugin-handled dist files needed a second mapping through tsc. Samples use those mapped entry points. Shared-machine wall time and JIT variance prevented a confident small speed claim.

All four baseline shaders passed Naga validation. All five profiles matched each workload's WGSL hash. Both working bundle variants and the combined version matched the baseline shader in both bundlers and all four unminified workloads. Identity probes passed. Two targeted Vitest runs passed 92 and 134 tests respectively, 226 in 10 files covering nominal and structural equality, refs, typeOf, conversion, shellless, accessors, getBestConversion and WGSIR. The first test filter included an unmatched shellless path, corrected in the second run. Those suites tested the checkout, not the experimental substitutions. No full suite, GPU device or pipeline creation, Bun timings, v1 builds, target comparisons or full node implementation. v1 was read only.

## Where the plan needs qualification

The v1 result still carries schemas, and some perform useful public work. Dropping every bit of provenance would break reflection. A node's type alone cannot decide implicit aliasing, side effects, late entry IO or host layout. Rebuilding every schema on demand from a node loses information and recreates allocation. Do not make a new host layout engine just to rewrite bufferView. The old and new result types can even disagree in v1, as in fixed arrayLength where codegen emits abstractInt but dualImpl concretizes the snippet. Decide the observed type and insert a real conversion at the consuming expression. Keep one source of truth for GPU typing and preserve JS semantics at the edges.

## Reproduction

Set P and R to the respective absolute packages/typegpu directories and T to this folder. Export them. Run from the string repo root with the locked dependencies installed. The original scripts are copied in bench/. The following derived scripts use only that checkout for execution.

```sh
timeout 300 pnpm run --filter tinyest --filter typegpu build
timeout 180 pnpm exec tsc -p packages/typegpu/tsconfig.build.json --declaration false --outDir "$T/mapped" --sourceMap --inlineSources
timeout 90 node "$T/prep.mjs" "$PWD" --label run
timeout 780 bash "$T/profile.sh"
timeout 500 node "$T/normsizes.mjs" "$PWD" --label run
timeout 90 node "$T/byline.mjs" "$PWD" --label run
timeout 90 node "$T/variants.mjs" "$PWD" --label run
timeout 30 node "$T/index.mjs"
(cd "$T" && timeout 240 node cpuab.mjs && timeout 60 node profiles.mjs && timeout 60 node elapsed.mjs && timeout 60 python3 elapsed.py && timeout 90 python3 analyze.py && timeout 30 python3 stats.py && timeout 30 node probes.mjs)
```
