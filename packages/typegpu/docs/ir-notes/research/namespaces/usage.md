# How namespaces are used today, and what each use is for

Scope: `tgpu['~unstable'].namespace()` (`packages/typegpu/src/core/resolve/namespace.ts`, exported from `src/tgpuUnstable.ts:6`, type at `src/indexNamedExports.ts:177`) passed as `names:` to `tgpu.resolve` / `tgpu.resolveWithContext`, plus the internal `namespace()` calls. "main" means `origin/main` at `b07adc507`. "Branch" means `typegpu-ir-scaffold` at `23df8e109`. When a file is the same on both, I cite the branch's line numbers.

Legend: **[verified]** means I ran it (scripts in this folder, results below). **[read]** means I established it by reading the code. **[inferred]** is my own reasoning and was not run.

---

## 1. History and stated motivation

| Change | What it said it was for |
|---|---|
| #1690 (issue) "Resolution namespaces" | "`tgpu.resolve` assumes that the output shader code it produces is the one passed to the WebGPU API directly, and thus does not help when multiple `tgpu.resolve` calls need to be stringed together (in case there is a higher-level process that handles shader generation, like Three.js's TSL)". The proposal had three parts: (a) a second resolve leaves out what the first emitted ("No code is generated, as Boid is already defined in the namespace"), (b) names don't clash across calls, (c) **`ns.on('name', e => nameMap.set(e.target, e.name))` to learn the identifier given to each resource**. |
| `446026bd8` #1692 `feat: tgpu.namespace` | Implemented all three. `NamespaceInternal` = `nameRegistry` + `memoizedResolves` + `memoizedDerived` + `listeners.name`, with default `'random'`. Pipelines create `namespace({ names: root.nameRegistrySetting })`. PR body empty; the issue above is the spec. |
| `c849bbc6b` #1718 Shell-less functions (#1658) | Put `ShelllessRepository` on the namespace. PR body empty. Reason **[read]**: the repo hands out one `ShelllessImpl` object per (fn, arg types), and `memoizedResolves` is keyed by object identity. A per-resolution repo would make a new object for each resolve, so a later resolve in a shared namespace would emit `foo` again as `foo_1`. Pinned by `tests/tgsl/shellless.test.ts:331`. |
| `45d283242` #1969 (#1968) | The namespace default changed from `'random'` to `'strict'`. |
| `588b090c4` #2000 | Local names are made unique against global names and vice versa. `'strict'` became the default in pipelines (`unstable_names` on `tgpu.init`, `core/root/init.ts:714,778`). No body. |
| `eba23e314` #2213 (Mar 2026) "simplified variable name resolution" | `@typegpu/three` stopped using `ns.on('name')` to learn bridge-variable names. It switched to resolving the template `$var$ = …;` in the same namespace (diff: `typegpu-node.ts` `-this.namespace.on('name', …)`). |
| `929af8c50` #2363 Naming cleanup | "Removed unused `namespace.on` functionality (previously used by `@typegpu/three`)". **This removed the only public way to learn an identifier.** |
| `6f9bdade6` #2730 | `resolveWithContext` returns `declarations: {name, code}[]`. With a shared namespace it lists only newly emitted ones (`main:tests/resolve.test.ts:900`). |
| `b77398ab7` #2815 "Allow TgpuFnNode to transitively nest" | Three went from a `'___ID___ fnName'` template plus string splitting of `codeGeneratedThusFar` to `resolveWithContext` + `existingDeclarations` + a second `template: 'impl'` resolve, which returns only the identifier. |
| `efe89a0ef` #3151, `289adbccf` #3240 | Reserved words and template enumerants are kept out of `takenGlobalIdentifiers` (perf: "each namespace copied ~500 reserved WGSL words"). Hygiene only, no new uses. |
| `7e1f7d631` #3310 | Binding uses became probes, replayed on memo hits, so cached code still reports its bindings per stage. |
| `2052407c0` #3532 (main, 2026-12-14) | Exposed `ResolutionCtx.namespace`, so that `GlslGenerator` can **throw when a second GL stage is resolved in a namespace that already emitted one**: "The second stage would otherwise reuse everything memoized by the first and emit an incomplete shader". |
| `4447a8c5e` #3517 (main, after the branch's merge base) | Removed `tgpu.simulate`. The branch still has it. |

---

## 2. Consumers, step by step

### 2.1 `@typegpu/three`: the only real external consumer
`packages/typegpu-three/src/typegpu-node.ts` is identical on main and the branch (`git diff origin/main -- packages/typegpu-three` is empty).

**State.** `builderDataMap: WeakMap<NodeBuilder, BuilderData>` (:87). Each builder has a map from stage to `GenerateStageData` and a separate one to `AnalyzeStageData`. Each holds a fresh `tgpu['~unstable'].namespace()` (:35), so there is **one namespace per (NodeBuilder, shader stage, phase)**. `GenerateStageData.existingDeclarations` (:47) accumulates every `ResolvedDeclaration` emitted so far in that stage.

**What Three's NodeBuilder requires, and the namespace behaviour each step uses:**

1. **Three emits code piecewise.** Each `TgpuFnNode` contributes a `TSL.code(...)` chunk (`priorCode`, :272) into one stage shader that Three assembles. Chunks from different nodes end up in **one WGSL/GLSL module**, so a struct or helper reached by two `toTSL` functions must be declared once, and names must not clash. Relies on **cross-resolve dedup** (memo hit → nothing emitted) and **cross-resolve unique naming** (`takenGlobalIdentifiers` / `FlattenState.takenGlobalNames`).
2. **Three needs a `NodeFunction` to get the node's return type** (`getNodeType` → `#getNodeFunction(builder).type`, :206) and **the call expression** (`functionId()` from `generate`, :354). That needs the function's own declaration text and its final identifier:
   - `tgpu.resolveWithContext([impl], { names })` (:230) returns `code` (every newly emitted declaration) and `declarations`.
   - **Identity workaround #1:** `tgpu.resolve({ names, template: 'impl', externals: { impl } })` (:237). The function was just memoized, so this returns only its identifier. Relies on **"a memo hit resolves to the bare name"**. Pinned by `tests/internal/autoname.test.ts:285` (same trick: "Generating just the name"). Verified on both trees (probe A: `id(fnA) = "fnA"`). On a fresh namespace the same call returns all the declarations followed by the name (probe A), so the trick only works *after* emission.
   - **Identity workaround #2:** `existingDeclarations.find(d => d.name === functionId)` (:254). A function first reached *transitively* (inside another `toTSL` fn) and later passed to `toTSL` directly makes `resolveWithContext` return `code: ''` and `declarations: []` (probe A: `r2.code = ""`). Its text has to be recovered from what earlier resolves reported. Relies on **`declarations` listing only newly emitted items**, pinned by `tests/resolve.test.ts:1595` (main :900). The declaration text is then parsed back by `builder.parser.parseFunction` (:266) just to recover a return type that TypeGPU already knew.
3. **TSL values used inside a TypeGPU function** (`fromTSL(...).$`, :493). During generation the getter pushes the accessor into `ctx.dependencies` (:517) and returns either a `rawCodeSnippet` of the built TSL expression or a private **bridge variable** (`tgpu.privateVar`, :374). In `generate()`, for each bridge dependency Three emits flow code `bridge = <tsl expr>;` before the call. **Identity workaround #3:** the variable's identifier is learned by resolving `template: '$var$ = …;'` in the stage namespace (:342). Probe B: `"bridge = 1.0;"` after emission. If the var had not been emitted yet it would produce `"var<private> bridge_1: f32;bridge_1 = 1.0;"` inside function flow code, which is invalid. Three avoids that only because `#getNodeFunction` always runs first (:321).
4. **Nesting.** A `fromTSL` node can itself be a `toTSL` node (#2815). Building the inner node happens *inside* the outer resolve (the `.$` getter calls `node.build(builder)`, :441), so `tgpu.resolveWithContext` is re-entered **on the same namespace while the outer resolve is in progress**. Pinned (no-throw and visit counts only, no output snapshot) by `typegpu-three/tests/typegpu-node.test.ts:80,112`. Main and the branch behave the same [verified, `probe-nested.mjs`]: the nested resolve returns only what the outer one hasn't reached yet. If the outer reached helper `h` first, the inner chunk is `fn inner(){ h()… }` without `h`, and `h` appears later in the outer chunk. That's fine for WGSL. **[inferred]** For the WebGL path it is an ordering hazard, because GLSL needs a declaration before use and the inner chunk is built into Three's code before the outer one. **[inferred]** If the inner node wraps a function the outer already reached directly, the nested resolve returns `declarations: []`. The outer's declarations aren't in `existingDeclarations` yet, so :258 would throw "function declaration wasn't found".
5. **Analyze pass** (`analyze`, :311 → `#analyzeFunction`, :280). Three's analyze traversal must reach every TSL node the TypeGPU function touches, so that Three can set `needsInterpolation` on varyings and count usages. Three runs the function's codegen in a **separate "analyze" namespace** only to fire the `.$` getters, and discards the output. The separate namespace keeps the generate namespace from being pre-populated (otherwise generation would be a memo hit and the getters would never run). Memoization there serves as a "visit each function once per builder and stage" guard.

**What this costs: a verified dependency leak.** Memoization is conflated with dependency collection. When `toTSL(B)` and `toTSL(C)` both call a helper that reads `fromTSL(x)`, C's node records **0 dependencies** (B's records 1). The helper is a memo hit when C is generated, so its getters don't run (`three-probe.txt`: `depsB=1 depsC=0`). C relies on B's flow code having assigned the bridge variable earlier in the same stage function. **[inferred]** If C's call runs on a path where B's doesn't (or runs before it), it reads a stale or zero bridge variable.

**Underlying needs (independent of the mechanism):**
- N1 *Emit a TypeGPU function into a host-owned shader in pieces*, with each module-scope declaration emitted exactly once across pieces (dedup).
- N2 *No identifier clashes across pieces* (naming).
- N3 *Learn the final identifier of a function or variable* (identity). Today served by workarounds #1 and #3. The original API for this (`ns.on('name')`) was removed in #2363.
- N4 *Get the declaration and signature of a specific function*, even when it was emitted earlier as someone else's dependency (identity plus lookup). Served by workaround #2 plus re-parsing.
- N5 *Know which host values (TSL nodes) a function transitively reads*, per caller (dependency introspection). Served badly by side effects of codegen, broken by memoization.
- N6 *Run the function's comptime effects once to analyze it, without producing output* (analysis pass). Served by a throwaway namespace.
- N7 *Resolve re-entrantly* (a host node built during a resolve triggers another resolve into the same output).

### 2.2 Pipelines (`renderPipeline.ts`, `computePipeline.ts`)
- Main `renderPipeline.ts:981-984` / `computePipeline.ts:581-584`; branch `renderPipeline.ts:987-990` / `computePipeline.ts:580-583`: **a fresh `namespace({ names: root.nameRegistrySetting })` per `resolveAndCreateShaderModule`**. Nothing is shared between pipelines or between calls.
- **Vertex and fragment are not resolved separately.** They are one `ctx.resolve` of the pipeline core (`renderPipeline.ts:845-897`, inside `withVaryingLocations` and `withSlots`) and one WGSL module used by both stages (`module` is used for `vertex` and `fragment`, :1037/:1049). Struct-name consistency between the stages comes from being **one resolution**, not from the namespace. The namespace here only carries (a) the root's naming strategy (`nameRegistrySetting` = `tgpu.init({ unstable_names })`, default `'strict'`) and (b) per-resolution memo storage.
- The comment at `renderPipeline.ts:1024` (main :1017) is about the case where the pipeline is resolved through `tgpu.resolve([pipeline], { names: ns })` with a user namespace. The core's `$resolve` can then be a memo hit, which leaves `#latestAutoFragmentOut` unset, hence the fallback to the shell's `returnType`. That is a **side effect stored on the object during resolution**, and memoization skips it.
- Need: *naming strategy per root* (naming). No dedup or identity need across resolves.

### 2.3 `tgpu.simulate` (branch only, removed on main by #3517)
`core/simulate/tgpuSimulate.ts:43-49`: `getResolutionCtx() ?? new ResolutionCtxImpl({ minify: false, namespace: namespace() })` with the comment "Not relevant". The namespace is required only because the context constructor demands one. Same in `tests/internal/generationHelpers.test.ts:22`. **No need.**

### 2.4 `@typegpu/gl`
- **Main:** `tgpuRootWebGL.ts:524-530` resolves the same fake pipeline **twice, each time with a fresh default namespace**, with `GlslGenerator('vertex' | 'fragment', crossShaderStageState)`. Cross-stage consistency comes from **`CrossShaderStageState.globalIdentifierMap: Map<resource, string>`** (`glslGenerator.ts:384-405`). It is filled when uniforms and textures declare themselves (`tgpuRootWebGL.ts:313-316`, `webglTexture.ts:149`), its names are reserved in the second stage (`glslGenerator.ts:650-656`), and the root reads it to bind uniforms by name (`tgpuRootWebGL.ts:182-205`). This is **a hand-built identity map (N3), built outside the namespace precisely because a shared namespace would dedup across stages**. #3532 made sharing a namespace between two GL stages throw (`glslGenerator.ts:407-410, 625-641`). Pinned by `main:typegpu-gl/tests/declarations.test.ts:335-393`. Neutral `glOptions()` resolves can still share one (`declarations.test.ts:308`, which Three's WebGL path uses).
- **Branch:** `resolveGlsl` flattens both stages from one IR module in one pass (`glOptions.ts:24-27`, `glsl/stages.ts:107-135`), so no namespace is needed. The deprecated `dualGlOptions()` shim (`glOptions.ts:58-63`) flattens per stage. The flattener honours names from earlier flattenings in the same namespace (`glsl/flattener.ts:369-372`). Namespace tests live in `typegpu-gl/tests/flattener.test.ts:347-451`.
- Underlying need: *two outputs (stages) from one program that agree on shared names, each self-contained* (naming, **anti**-dedup). This is the opposite of what a shared namespace does.

### 2.5 Docs example: `rendering/disco/index.ts:102-110`
A DEV-only "Test Resolution" button resolves 6 pipelines into **one namespace** and calls `createShaderModule` on each result. **[verified]** The pinned snapshot `apps/typegpu-docs/tests/individual-example-tests/disco.test.ts:24-290` shows modules 3–7 containing only `struct mainFragmentN_Input` + `@fragment fn mainFragmentN`, without `mainVertex`, `resolutionUniform`, `aspectCorrected`, `palette` and the rest. **Those modules are invalid on their own.** Probe D reproduces it (`p2` = fragment only; `p1` again = `""`). Every other "Test Resolution" button (mnist, probability, uniformity, game-of-life) uses a default namespace per pipeline. Introduced by `634967dbc` #1928 ("Added missing test resolution button"). This looks like a misuse **[inferred]**. Probably it was meant to save time or to mirror an old API. The need behind the button is just "compile every variant". **The snapshot pins a broken result.**

### 2.6 Packages with no namespace use
`packages/typegpu-react` and `packages/unplugin-typegpu`: no use (grep hits are TS `namespace` declarations and `ImportNamespaceSpecifier`).

### 2.7 Docs and agent skill
- `apps/typegpu-docs/src/content/docs/apis/utils.mdx:253-272` (main :280): "creates a scope that can be reused across resolutions … Objects already emitted in the namespace are not declared a second time, and later name collisions receive a suffix. This is useful when producing ordered WGSL chunks that will be combined…". There's a caution that results aren't self-contained.
- `apis/resolve.mdx:235`: "For advanced cases that generate several related modules, an experimental shared namespace can preserve naming and declaration state between resolve calls."
- The typegpu-three docs page (`ecosystem/typegpu-three/index.mdx`) never mentions namespaces. The mechanism is internal to the integration.
- `packages/typegpu/skills/typegpu/references/advanced.md:107`, `pipelines.md:429`: same description.

### 2.8 Console logs
- **Main:** one `LogGeneratorImpl` per *resolution* (`resolutionCtx.ts:486`, `opts.root ? new LogGeneratorImpl(root) : …`), not per namespace.
- **Branch:** one per (namespace, root) (`resolutionCtx.ts:525-526`, `NamespaceInternal.logGenerators`). Cached logging code is partitioned per generator (`loggingResolves` / `loggingLazy`) so that cached code reports its log IDs again (`tests/tgsl/consoleLog.test.ts:329,346`, `garbageCollection.test.ts:148`).
- **No consumer combines `console.log` with a shared namespace.** Pipelines use fresh namespaces. Three has no root, so it gets the null generator. This machinery exists only to keep the cache correct.

---

## 3. Observable behaviours: relied on vs. incidental

### Relied on by some consumer
| # | Behaviour | Who | Pinned by |
|---|---|---|---|
| R1 | An item already emitted in the namespace is not emitted again (direct and transitive) | Three (N1) | `tests/namespace.test.ts:52,81` |
| R2 | Unique global names across resolves (`Boid`, `Boid_1`) | Three (N2) | `namespace.test.ts:120`; probe A `helper_1` |
| R3 | Resolving an emitted item again yields only its identifier (`template: 'impl'` / `'$var$'`) | Three (N3) | `internal/autoname.test.ts:285`; main `resolve.test.ts:425` (comptime variant) |
| R4 | `resolveWithContext().declarations` lists only declarations newly emitted by this call | Three (N4) | `resolve.test.ts:1595` (main :900); GL `flattener.test.ts` / main `declarations.test.ts:308` |
| R5 | Re-entrant resolve on the same namespace while an outer resolve runs: no throw, nested returns what the outer hasn't reached | Three (N7) | `typegpu-three/tests/typegpu-node.test.ts:80,112` (no output snapshot); `resolve.test.ts:443-640` (branch, with snapshots) |
| R6 | Shell-less specializations are stable objects per namespace, so a later resolve reuses them | anyone sharing a namespace with shell-less fns (Three's `toTSL(() => …)` callbacks are shell-less) | `tgsl/shellless.test.ts:331` |
| R7 | The namespace carries a naming strategy (`'strict'`/`'random'`) | pipelines (`root.nameRegistrySetting`) | `namespace.test.ts` (strict); probe G (random) |
| R8 | Separate namespaces are fully independent (analyze vs generate; GL stage per namespace) | Three analyze (N6), GL main | GL main `declarations.test.ts:382` ("can be retried with a namespace of its own") |
| R9 | Memo is keyed by (item, slot values), so `fn.with(slot, v)` from a *new* `.with()` object resolves to the earlier specialization's name | no consumer depends on it explicitly. Three passes the same object | probe F (`fn_1`); not pinned for shared namespaces |

### Behaviours nobody in the repo depends on (or only tests and the port's own fixes do)
| Behaviour | Status | Pinned? |
|---|---|---|
| Nested `tgpu.resolve` inside `tgpu.comptime`/`lazy` to learn a name (as opposed to Three's re-entrant build) | Only the test itself (`resolve.test.ts:443` / main :425, "getGeneratedName"). Branch changed the output names (report "Behaviour that changed") | yes, by tests only |
| Mixing `'random'`/`'strict'` in one namespace | Impossible: strategy is fixed at creation (`namespace.ts:89-92`). Passing a `Namespace` as `names` overrides any per-call choice | no |
| Mixing targets/lowering in one namespace | GL main forbids stages sharing one (#3532). Branch "opt-in WGSL lowering" tests mix lowered/raw (`wgslFunctions.test.ts:17-377`). Three uses one target per builder | branch tests only |
| Mixing options (minify, extensions) across resolves of one namespace | probe H: a function cached by a minified resolve is simply omitted from a later non-minified one (both trees). `namespace.test.ts:170` (branch) covers `enableExtensions` after a failure | partly, branch only |
| Reusing a namespace across pipelines | only disco (broken output, see 2.5). Branch `pipeline-resolution.test.ts:143-239` pins varying-location keying | disco snapshot + branch tests |
| Reusing a namespace across roots | nobody. Branch `garbageCollection.test.ts:148` (5 roots, one namespace) | branch only |
| Bind group / binding numbers in sequential resolves of one namespace | **Collide**: probe C gives `@group(0) @binding(0)` for both `a` and `b` on both trees. Main's second result also misses `layoutA` in `usedBindGroupLayouts`; the branch reports `[layoutB, layoutA]`, which disagrees with the code already emitted. Listed in `ir-report` "Open problems", "On main too: Yes". Three never declares TypeGPU bindings (TSL owns resources). Branch tests cover `resolveToIR`+`resolve` only (`resolve.test.ts:1613,1648`) | not for the colliding case |
| A failed resolve rolls back names and emissions | Main: **no**. Probe E: after a failure, the retry omits `struct Boid` (memoized during the failed attempt, its declaration lost) and names the fn `fn_2`. Branch: yes (`namespace.test.ts:170`, GL `flattener.test.ts:451`). Three's test `typegpu-node.test.ts:112` catches an inner failure, so **Three can hit this on main [inferred]** | branch only |
| `console.log` in cached code (per-root log generators) | nobody (2.8) | branch tests only |
| GC: namespace outliving functions and roots | nobody. Branch `garbageCollection.test.ts:130,148`; `ShelllessRepository.cache` became a `WeakMap` on the branch (`tgsl/shellless.ts:15`, a `Map` on main) | branch only |
| Resolving an already emitted pipeline again in a shared namespace | nobody except disco and `consoleLog.test.ts:329`; slower on the branch (ir-report open problems) | branch test |

---

## 4. Main vs. branch differences a consumer can see
1. Nested resolve naming: the nested resolve now names things before the outer one (`flag` / `flag_1` swapped, `resolve.test.ts:443-483`; ir-report "Behaviour that changed"). Three's chunks could get different identifiers **[inferred]**. My emulation gave identical output on both trees (`probe-nested.mjs`).
2. Failed resolutions no longer leak names or lose declarations (probe E; `namespace.test.ts:170`).
3. `usedBindGroupLayouts` of a later resolve includes layouts reached through cached code (probe C), but the numbering still collides with earlier output (ir-report open problem).
4. Log generators moved from per-resolution to per-(namespace, root) (2.8).
5. GL: two stages come from one IR pass (`resolveGlsl`), so the "stage per namespace" guard and `CrossShaderStageState.globalIdentifierMap` are gone. `dualGlOptions` is a deprecated shim.
6. Unused declarations are not emitted (ir-report), so a `resolveWithContext` in a shared namespace can emit fewer declarations than on main. This interacts with R4 **[inferred]**.
7. `tgpu.simulate` exists on the branch only (removed on main).
8. Internally, the branch keeps `FlattenState.names: WeakMap<decl, string>` per namespace (`wgsir/target.ts:39`). That is a decl → identifier map, which is what N3 needs. It isn't exposed.

The Three package is byte-identical on both. Its tests pass on the branch: I ran 10 files with 198 tests (namespace, shellless, autoname, resolve, garbageCollection, pipeline-resolution, typegpu-three, GL flattener, disco); all passed.

---

## 5. Summary table

| Need | Who has it | Namespace behaviour relied on | Pinned by test? |
|---|---|---|---|
| Emit pieces of one shader across resolves, each declaration once (dedup) | Three (N1) | R1 memo hit → no output | yes (`namespace.test.ts:52,81`) |
| No identifier clashes across pieces (naming) | Three (N2) | R2 shared taken-names set | yes (`namespace.test.ts:120`) |
| Learn a function's/variable's final identifier (identity) | Three (N3), GL main (uniform/texture names, via its own `globalIdentifierMap`) | R3 "resolve again → bare name" (Three); GL uses a side map *instead of* a namespace | yes, indirectly (`autoname.test.ts:285`); GL map not namespace-based |
| Get the declaration and signature of a specific function emitted earlier (identity and lookup) | Three (N4) | R4 per-call `declarations` + caller-side accumulation + re-parse | yes (`resolve.test.ts:1595`) |
| Know which host values a function reads, per caller (dependencies) | Three (N5) | codegen side effects; **broken by R1** | no (leak verified, `three-probe.txt`) |
| Analyze a function once without output | Three (N6) | R8 independent throwaway namespace + memo as visited-set | partly (`typegpu-node.test.ts:80` analyze counts) |
| Re-entrant resolve into the same output (nested `toTSL`) | Three (N7) | R5 | yes, weakly (`typegpu-node.test.ts:80,112`) |
| Stable shell-less specializations across resolves | Three (shell-less callbacks), any sharer | R6 repo on namespace | yes (`shellless.test.ts:331`) |
| Naming strategy per root | pipelines | R7 strategy on namespace | yes (strict default everywhere) |
| Two self-contained stages agreeing on names | GL (main: two resolves + side map; branch: one pass) | **anti**-R1: must *not* share | yes (main `declarations.test.ts:335-393`) |
| Compile every pipeline variant (test button) | disco example | shares one by mistake → incomplete modules | yes, the snapshot pins the broken output |
| A context to run CPU simulation | `tgpu.simulate` (branch) | none (throwaway) | no |

## 6. Needs that namespaces serve badly today
1. **Identity (N3/N4).** No API answers "what is the identifier of X". You have to resolve X again and rely on a memo hit (and if X wasn't emitted, you get declarations spliced into your expression). For a function's text, you collect `declarations` yourself and search by name. `ns.on('name')` did this and was removed (#2363). The branch already keeps a decl → name map internally.
2. **Dependency introspection (N5).** Dedup and "what does this function read" share one memo, so a second caller of a cached helper silently loses the helper's host dependencies (verified for Three).
3. **Self-contained multi-output (GL stages, disco, pipelines).** A namespace can only ever dedup. Two outputs that must *share names but each contain everything* need a different tool. Main GL built `CrossShaderStageState` beside the namespace and had to forbid the namespace. Disco's misuse ships invalid modules under a snapshot.
4. **Effects of the module, not of the declaration.** Bind group and binding numbers, enables and log IDs belong to a module. Sequential resolves in one namespace collide on `@group/@binding` (main and branch), and every such effect needs replay machinery (probes, per-root log partitions).
5. **Ordering for chunks.** Nested and sequential chunks can reference declarations emitted in a later chunk. That's fine for WGSL. For GLSL (Three's WebGL path) it is an inferred hazard, since nothing tells the host what each chunk depends on.
6. **Failure atomicity.** On main a failed resolve poisons the namespace (lost declarations, leaked names). Only the branch rolls back.
7. **Options as part of the key.** Minify, extensions and target are not part of the namespace's identity. A later call with other options silently reuses or omits earlier output (probe H).
8. **Analysis without output (N6).** It's done by spending a whole throwaway namespace on a resolve whose output is discarded.

## Artifacts in this folder
- `probes.mjs` (scenarios A–H), `probes-main.txt`, `probes-branch.txt`
- `probe-nested.mjs` (Three nesting emulation)
- `three-probe.txt` (Three dependency leak; the temporary test file was deleted)
- `load.mjs` (jiti loader), `main-tree/` (`git archive` of main's `typegpu/src` + `tinyest/src`)
- `ir-report.txt` (text dump of `packages/typegpu/docs/ir-report.html`)
