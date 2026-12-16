# What a namespace costs internally (branch `typegpu-ir-scaffold` @ 23df8e109)

Scope: internals only. Consumers and prior art are covered elsewhere. Paths are relative to `packages/typegpu/src/` unless they start with `packages/` or `tests/` (= `packages/typegpu/tests/`). "main" means `origin/main` for code reading and the merge-base `a2754f0c8` for probes I ran. Claims I inferred rather than read or ran are marked *(inferred)*.

Evidence produced for this report (all in this folder):
- `probes/branch-probe.test.ts` → `probe-branch.json`, GLSL probe → `probe-branch-gl.json`. Run as a temporary test inside the repo, then deleted. `git status --short` was clean at the end.
- `probes/main-probe.test.ts` + `probes/main-vitest.config.mts` → `probe-main.json`. main's `src` exported with `git archive a2754f0c8` to a scratch directory and run with the branch's vitest and plugin. Nothing in any checkout was touched.
- `perf-branch.json`: timing of re-resolves. `probes/regions.mjs`: minified sizes of code regions.

---

## 1. State inventory

### 1a. Reachable from a `Namespace` on the branch

`Namespace[$internal]` is created in `core/resolve/namespace.ts:68-81`.

| State | Written by | Read by | Lifetime / strength | Concern |
|---|---|---|---|---|
| `strategy` (`namespace.ts:35`) | ctor | **nobody**. `FlattenState.strategy` is the copy that gets read (`wgsir/flattenWgsl.ts:802`) | namespace | (a). Dead field |
| `memoizedResolves: WeakMap<item, CachedResolve[]>` (`namespace.ts:39-44`) | `#store` (`resolutionCtx.ts:997-1015`, called from 1236) | `#findCached` (`resolutionCtx.ts:1152-1153`) | weak on item. Each entry strongly holds the IR, `probes` (layouts, binding configs with their resources, immediates, log generators) and `deps` (other entries) | (c) caching IR. Also (d): it *is* the effect log, see §2 M2 |
| `loggingResolves: WeakMap<LogGenerator, WeakMap<item, CachedResolve[]>>` (`namespace.ts:45-50`) | `#store` when the probes contain a `logUseProbe` payload (`resolutionCtx.ts:1004-1008`) | `#findCached` (`resolutionCtx.ts:1154`) | weak on generator, then on item, so it dies with the root (R3 #8) | (c), partitioned by an input that isn't a slot (log generator) |
| `memoizedLazy` (`namespace.ts:52-57`) | `#store` from `_getOrCompute` (`resolutionCtx.ts:1126-1131`) | `resolutionCtx.ts:1097` | weak on lazy | (c) caching of JS values, plus effect replay (`#reuse`, 1101) |
| `loggingLazy` (`namespace.ts:58-62`) | `#store` | `resolutionCtx.ts:1098` | weak | (c), partition. Only populated when a nested resolve inside the lazy named a decl that logs (`docs/ir-port.md`, journal `cache-keys.md` §2) |
| `logGenerators: WeakMap<root, LogGenerator>` (`namespace.ts:36-37`) | ctor of `ResolutionCtxImpl` (`resolutionCtx.ts:522-528`) | same | weak on root | (d) **log ID allocation**: IDs stay unique, and the data buffer is shared, across every resolve of the namespace for one root (`tgsl/consoleLog/logGenerator.ts:70-76`) |
| `shelllessRepo: ShelllessRepository` (`namespace.ts:33`, `tgsl/shellless.ts:13-15`) | `get` creates `ShelllessImpl`s (`shellless.ts:93-108`) | generator `tgsl/wgslGenerator.ts:492`, `resolutionCtx.ts:1197` | `WeakMap<fn, ShelllessImpl[]>` (weak since R2 #13) | (d) **identity**: a stable `ShelllessImpl` object per (fn, arg types), which then serves as the `memoizedResolves` key. Without it every resolve would get a new key and a new node |
| `flattenState: FlattenState` (`wgsir/target.ts:31-63`, created at `:78-80`) | see 1b | see 1b | namespace | (a) + (b) |

### 1b. `FlattenState` fields

| Field | Written by | Read by | Lifetime | Concern |
|---|---|---|---|---|
| `strategy` | `createFlattenState` | `#uniqueName` (`flattenWgsl.ts:802`) | namespace | (a) |
| `takenGlobalNames: Set<string>` | `#nameGlobal` (`flattenWgsl.ts:853-858`), `reserveFixedNames` (`:665-679`), GL `flattener.ts:230-234`. Deleted again by `rollback` (`flattenWgsl.ts:694-699`, GL `:214-218`) | `#isTaken` (`flattenWgsl.ts:705-710`), suffix search (`:815-827`), GL `:257` | **strong, grows for the namespace's whole life**, never released after a success | (a) |
| `names: WeakMap<decl, string>` | `commit` only (`flattenWgsl.ts:681-686`, GL `:221-224`) | `nameOf` (`flattenWgsl.ts:868`), GL `:370`, `reserveFixedNames` (`:669`), lowering `aliasName` (`wgsir/parseWgsl.ts:99,104`) | weak on node | **(b) "emitted"**, and the name it was emitted under (a). Not keyed by language, see V8 |
| `reserved?: WeakMap<key, string>` | `ClaimedNames.commit` (`target.ts:109-114`) | `ClaimedNames.lookup` (`target.ts:97`), `reserveFixedNames` (`flattenWgsl.ts:671`) | weak | (a) "named but not yet emitted", only for nested resolves |
| `claims: Claim[]` | `generate` push/splice (`resolutionCtx.ts:1470-1475, 1489`) | `ClaimedNames.lookup` (`target.ts:98`), flattener ctor (`flattenWgsl.ts:651`, GL `:197`) | stack of resolves of this namespace that are still generating | (b) for nested resolves: "an enclosing resolve will emit this" |
| `enabled?: Set<string>` | `commit` (`flattenWgsl.ts:688-690`) | `flattenModule` enable filter (`:54-58`), directive dedup (`:1569`), `aliasName` (`parseWgsl.ts:106`) | namespace | (b) for `enable` directives, only under lowering |
| `lowered?: WeakMap<Module, {fixedNames, optionCount}>` | `lower` (`parseWgsl.ts:397-401`) | `flattenModule` (`flattenWgsl.ts:54`) | weak on module | (d): tells caller-supplied enables (always printed) apart from parsed ones (printed once per namespace) |
| `aliasName?`, `claimSource?` (hooks) | installed once per state by `createNamespaceCopies` (`parseWgsl.ts:87-103`) | `nameOf` (`flattenWgsl.ts:874`), `reserveFixedNames` (`:670`), `ClaimedNames.lookup` (`target.ts:94`), `parseWgsl.ts:369` | namespace | (a)+(b) across the **raw and lowered** forms of one declaration |
| *(outside the object)* `namespaces: WeakMap<FlattenState, Copies>` (`parseWgsl.ts:84`) | `lower` (`:346-381`) | `lower` (`:113`), hooks above | weak on state | (c) caching lowered copies + (b). Module-level state keyed by the namespace |

### 1c. Global (module-level) state that behaves like part of the namespace

| State | Where | Why it exists | Concern |
|---|---|---|---|
| `layoutGroups: WeakMap<layout, [groupKind,-1]>`, `catchallGroup` | `resolutionCtx.ts:113,119` | Cached declarations are shared by several modules, so `@group` nodes are placeholders mapped per module (`Module.bindings`) | (d) per-module numbering of shared IR |
| Schema node cache (`$cachedNode` / `cachedNodesOfSealed`), `currentGeneration`, `readFrame`/`readFrameId` | `data/wgsirNode.ts:52-137` | Struct nodes are cached **globally** (not per namespace). Name hints are refreshed once per resolve (`startGeneration`, `resolutionCtx.ts:511`). Schema reads are probes so that cache hits refresh them too | (c) global + hint refresh |
| `provideCtx` stack, `readNodesInto(outer)` save/restore | `resolutionCtx.ts:1265, 1477, 1490` | Resolves nest (also with a fresh namespace) | (d) nesting |
| Conversion cache | `tgsl/conversion.ts` (journal `lean-generation.md:77`) | Speed. Pure | (c), not namespace-related |

### 1d. main for comparison (`origin/main:…/namespace.ts`, `…/resolutionCtx.ts`)

| main state | Concern | What the branch turned it into |
|---|---|---|
| `takenGlobalIdentifiers: Set<string>`, written **during generation** by `makeUniqueIdentifier`/`reserveIdentifier` (main `resolutionCtx.ts:524-569`) | (a) | `FlattenState.takenGlobalNames`, written during flattening |
| `memoizedResolves: WeakMap<item, {slotToValueMap, result, probes}[]>`, where `result.value` is the **identifier string** | (b)+(c) as **one** mechanism. Generating an item emitted its declaration (`addDeclaration`, main `:860-862`) into that resolve's output, so "cached in the namespace" meant "emitted by some earlier resolve" (or by a resolve that failed) | Split into an IR cache (`memoizedResolves`, c) and an emitted set (`FlattenState.names`, b). The split is what lets `resolveToIR` prepasses, nested resolves and failed flattenings leave "cached but never emitted" items, which is the source of R1 #1, R2 #6-8, R3 #1-2, R4 #3-4 |
| `memoizedLazy` (results only, **no probes**) | (c) | plus probes and deps (R4 #4) |
| `shelllessRepo` (strong `Map`, leaked: R2 #13) | (d) identity | `WeakMap` |
| `strategy` | (a), read by `makeUniqueIdentifier` (main `:537`) | duplicated, the `NamespaceInternal` copy is now dead |
| Log generator: **one per resolution context** (main `:486`) | – | one per (namespace, root), because cached logging code calls that generator's buffers |
| Bind groups: per-ctx placeholder strings `#BIND_GROUP_LAYOUT_n#` substituted in the final text (main `:1308-1365`), `fixedBindings` per ctx | – | `[groupKind,-1]` nodes, `Module.bindings`, `layoutUseProbe`/`bindingUseProbe` replayed on hits |
| Recursion check: `#startedFunctionResolves` WeakSet plus `!memoizedResolves.has(item)` (main `:441-447, 1148-1160`) | – | per-specialization guard with `peekSlot` |

main has 3 namespace fields that matter. The branch has 7, plus 9 `FlattenState` fields, a module-level `Copies` map and 2 global binding placeholders.

---

## 2. Mechanisms that exist because state is shared across resolves, or because resolves nest

LOC counts include comments and come from the ranges given. *Driven by* names the review findings (R = round, # = finding) that forced the mechanism or its current shape.

| # | Mechanism | Where | ~LOC | Driven by |
|---|---|---|---:|---|
| M1 | **Claims**: `Claim`, `ClaimedNames` (named vs emitted, staged until commit), `FlattenState.claims`/`reserved`, `ClaimedDecls` (lazy expansion of reached entries through `deps`), `CachedResolve.deps`, `#deps`/`#reached`, `addRoot` (replays the supplying entry's probes into the current frame), claim push/pop in `generate`, flattener hooks (WGSL + GL) | `wgsir/target.ts:49-115`; `resolutionCtx.ts:410-447, 476-477, 503-508, 1017-1021, 1054-1066, 1470-1475, 1489`; `namespace.ts:20-24`; `flattenWgsl.ts:651-658, 880-882`; `packages/typegpu-gl/src/glsl/flattener.ts:197-199, 375-377` | ~150 | R2 #1 (nested resolve emitted with its own bind groups), R3 #1 (cached wrapper left deps unclaimed → `deps`), R3 #2 (folded helper named by a nested resolve vanished on replay → `addRoot` as a probe, re-report of reserved names), R4 #3 (claimed helper replayed without its resources → `ClaimedDecls.get` + `#reuse`), GL journal `claims-lowering-gl.md` |
| M2 | **Effect recording and replay**: `ProbeFrame` per cached item (`#collect`), `#reportAll` on hit, `#reuse` for lazies, `#store`. Probes: `layoutUseProbe`, `bindingUseProbe`, `immediateUseProbe` (at-most-one check moved into `report`), `explicitRootProbe`, `schemaReadProbe`, `logUseProbe` | `core/resolve/probe.ts` (60, main 37); `resolutionCtx.ts:873-899, 1023-1052, 1090-1138`; `core/resolve/bindingUse.ts:20-30`; `core/resolve/moduleRoots.ts:6-12, 34-77`; `data/wgsirNode.ts:36-62`; `logGenerator.ts:39, 62, 115, 184-201` | ~200 | R1 #1 (layout registration skipped on hit), R2 #6 (schema read), R2 #7 (immediate), R2 #8 (log metadata), R1 #3 (folded `tgpu.declare` → explicit roots), R4 #4 (lazies replay nothing). main already replayed `bindingUseProbe` only |
| M3 | **Log partitions**: `loggingResolves`/`loggingLazy`, generator per (namespace, root), `dataBufferRef` that reports a log use so the serializers are partitioned too, double lookup in `#findCached` | `namespace.ts:36-37, 45-62`; `resolutionCtx.ts:520-529, 1004-1008, 1096-1098, 1152-1154`; `logGenerator.ts:70-76, 106-118` | ~55 | R2 #8, R3 #8 (retained disposed roots), R4 #10 (partition lost under nesting → re-read the map on every store), journal `cache-keys.md` §2 (lazy partition) |
| M4 | **Slots as cache inputs**: `targetLanguageSlot` bound at the bottom of the stack for non-WGSL targets, `varyingLocationsSlot` with `areEqual` by `JSON.stringify` | `core/slot/internalSlots.ts:5-12`; `resolutionCtx.ts:515-519, 488-490, 925-927`; `std/environment.ts:56-61` | ~20 | R4 #2 (prepass in GLSL changes WGSL), journal `cache-keys.md` §1 (varyings) |
| M5 | **Recursion guard per specialization**: `#activeFunctionResolves`, `ActiveResolve`, `peekSlot`, `#assertNotRecursive`, guard placed after the cache lookup | `resolutionCtx.ts:263-278, 456-461, 468-475, 1068-1088, 1150-1158, 1174-1178, 1210-1213` | ~65 (main ~13) | R2 #14 (a cached specialization masked recursion, also on main), R3 #5 (acyclic call to a completed specialization rejected). Known false positive: a specialization differing only in a slot read later (pinned, `tests/tgslFn.test.ts:1075`) |
| M6 | **Naming overlay, commit/rollback**: per-flatten `#names`, `#takenNames` undo log, `commit`/`rollback`, try/catch in `flattenModule`. GL copy | `flattenWgsl.ts:33-51, 594-603, 680-699`; GL `flattener.ts:166-173, 210-235` | ~60 | R1 #10 (failed flatten corrupted the namespace, also on main), report "Mistakes to avoid" |
| M7 | **`Module.bindings` and placeholder group/binding nodes**: one `[groupKind,-1]` per layout (global), `catchallGroup`, a fresh `[bindingKind,-1]` per fixed binding, numbering at the end of `generate` from the root probe frame | `resolutionCtx.ts:106-119, 841-863, 1493-1562`; `wgsir/index.ts` (`Module.bindings`); flattener `attributes()` | ~110 (main had ~60 of string-placeholder code) | R1 #1 (shared node patched at the end of a resolve gave duplicate coordinates), R2 #15 (duplicate explicit `$idx`). The open problem (sequential numbering) is not addressed |
| M8 | **Lowering × namespace**: `Copies` keyed by `FlattenState`, `aliasName`, `claimSource`, `fixedNames` + `reserveFixedNames` ("Raw WGSL identifier … already taken in this namespace"), `lowered.optionCount` and `state.enabled` for enables | `parseWgsl.ts:74-103, 346-401`; `flattenWgsl.ts:52-58, 646, 664-679, 868-882, 1567-1571`; `target.ts:40-50` | ~130 | R2 #9 (reused lowered decl lost binding keys), R3 #9 (cached lowering lost or repeated enables), R3 #10 (raw ↔ lowered under random naming), R4 #9, R5 #10, R5 #11 |
| M9 | **Struct name-hint refresh**: generation counter, per-frame read reporting, `schemaReadProbe` replay at the end of `generate`, sealed-schema map | `data/wgsirNode.ts:8-137`; `resolutionCtx.ts:511, 1483-1487` | ~75 of 130 | R1 #6 (cached struct node froze its first name, frozen schemas threw), R2 #6 (a cache hit after a prepass skipped the refresh) |
| M10 | **Nesting plumbing independent of the namespace**: `readNodesInto(outer)` save/restore, the `provideCtx` stack, `startGeneration` bumped by inner resolves | `resolutionCtx.ts:1477, 1490`; `wgsirNode.ts:57-76` | ~15 | needed by any nested resolve, including one with a fresh namespace *(inferred from code)* |
| M11 | **Per-ctx validation cache + flattener re-check**: `assertRepresentable` runs only on a miss (`#representableSchemas`), so the flattener checks `d.buffer` sizes without `f16` again | `resolutionCtx.ts:478-482, 1184`; `flattenWgsl.ts:237-240` | ~10 | R1 #7, and `docs/ir-port.md` "Schema validation …" |
| M12 | **Shell-less repository identity** (weak) | `tgsl/shellless.ts:13-15` | ~3 | R2 #13 (leak on both branches) |
| M13 | **`declarations` = only what this resolve emitted** | `flattenWgsl.ts:60-68`; doc `resolutionCtx.ts:1430-1435` | – | main semantics kept, pinned `tests/resolve.test.ts:1595` |
| M14 | **Fresh namespace per pipeline / simulate** (the opposite choice, made internally) | `core/pipeline/computePipeline.ts:580`, `renderPipeline.ts:987`, `core/simulate/tgpuSimulate.ts:48`, `core/resolve/tgpuResolve.ts:246, 287` | ~6 | keeps pipelines out of every mechanism above except their own nested resolves |

Mechanisms not on the brief's list: M3's `dataBufferRef` trick, M8's enable bookkeeping (`state.enabled`, `lowered.optionCount`) and `fixedNames` conflict error, M9's global generation counter, M10, M11, M12, M13, M14, the dead `NamespaceInternal.strategy`, and the module-level `Copies` map keyed by `FlattenState`.

Size by concern (LOC, rough): naming/emission sharing (M1, M6, M8, M13) ≈ 340. Cache correctness (M2-M5, M9, M11, M12) ≈ 410. Per-module numbering (M7) ≈ 110, of which about 50 replaced equivalent main code. **Roughly 800 lines in total, about 650 net of what main had** *(estimate from the ranges above)*.

---

## 3. Which mechanisms survive under each hypothetical

Fact the analysis rests on: **cached IR contains no names and no namespace data.** Here is what a cached `CachedResolve.result` depends on, one input at a time:

| Input | In cached IR? | Keyed today? | Notes |
|---|---|---|---|
| Name hints | yes, from `getName` at generation time | no | Namespace-independent. A rename after caching keeps the old hint (V5). `withRenamed` (`resolutionCtx.ts:929-942`) lets a provider's name become the inner item's hint for every later reuse *(inferred, main same)*. Harmless because hints are only suggestions |
| `strategy` (`random`/`strict`) | no | – | flattener only |
| Shell-less repository | no, but the `ShelllessImpl` **is the cache key** | identity | the repo must live in the same scope as the cache, otherwise the same callee is generated twice and emitted twice (`fn_1`) *(inferred)* |
| Log generator | **yes**: the buffers (`dataBuffer`, `indexBuffer` resources) and the log IDs are baked into the IR | partition (M3) | a generator per root would suffice if the cache were global |
| Target language | yes, when code reads it | slot (M4) | – |
| Varying locations, shader stage | yes | slots | – |
| `enableExtensions` | **yes, via `std.extensionEnabled`** (`std/extensions.ts:19`) | **no: a cache-key hole**, see V27 | `docs/ir-port.md` says "No open cells". This is one. On the branch it shows up through a `resolveToIR` prepass. main has the same hole, which shows only if a failed resolve warmed the cache *(inferred)* |
| `root` | only through the log generator | – | the catch-all bind group is built after generation |
| `opts.generator` (test-only) | yes | no (documented) | a global cache would have to bypass caching when it's set |
| Bind group numbers | no (`-1` placeholders) | – | M7 |
| Struct name hints | the struct node itself is already global | refresh (M9) | – |

| Mechanism | (i) IR cached globally, not per namespace | (ii) no nested resolve shares the outer naming state | (iii) resolve always returns a complete module, a separate explicit object emits incrementally |
|---|---|---|---|
| M1 claims, deps, named vs emitted | **needed** if (ii) doesn't hold. Claims are about naming, not caching. `deps` would point across namespaces, which works since entries are name-free | **deletable**, all of it: `Claim`, `ClaimedNames`, `ClaimedDecls`, `deps`, `#reached`, `addRoot`, `reserved`, GL hooks, `claimSource` | deletable for `tgpu.resolve`. Only the incremental object would need it, and only if it allows nested use |
| M2 effect replay | **still needed.** A cache hit has to tell this resolve which layouts, catch-all bindings, immediate, log IDs and explicit roots the reused subtree uses, and which schemas to re-read. The IR alone doesn't say which layout a `[groupKind,-1]` node belongs to, nor list folded `tgpu.declare`s. Alternative: derive layouts, bindings, immediates and logs by walking the module with node → resource side tables, and store explicit roots as an operand of the `fn` node. That replaces replay with a walk the flattener already does *(design inference)*. main also needed replay (it replayed only binding uses, wrongly) | still needed (cache across sequential resolves). Lazy frames, lazy `deps` and `loggingLazy` become deletable: lazy effects come from nested claims (R4 #4, `cache-keys.md` §2) *(inferred: a lazy may still report a schema read)* | still needed if IR is reused across calls. Without any cross-call cache, replay is not needed at all |
| M3 log partitions | needed, simpler: one generator per root globally, so `logGenerators` per namespace goes. The partition per generator stays | `loggingLazy` deletable. `loggingResolves` stays | log IDs could be per module (main's behaviour) if every resolve returned a complete module. Then cached logging IR can't embed IDs, or must be keyed by generator as today |
| M4 language/varying slots | needed (they're cache inputs whatever the cache's scope). Add `enableExtensions` | needed | needed when IR is cached |
| M5 recursion per specialization | needed. The "a cached specialization is never recursion" rule holds whatever the cache's scope | needed | needed |
| M6 naming overlay, rollback | needed while naming state is shared | needed while naming state is shared | **deletable for `tgpu.resolve`** (a failed flatten of a fresh state is simply dropped). Moves into the incremental object |
| M7 `Module.bindings` placeholders | **needed** (more so: IR shared by unrelated modules) | needed | needed if IR is cached. The open sequential-numbering problem becomes a defined duty of the incremental object (design in journal `review3-fixes-gen.md` §4) |
| M8 lowering × namespace | the `Copies` cache could become global for structural copies, but `aliasName` and `fixedNames` reservations are naming, so they stay with the naming state | `claimSource` deletable | **deletable** for `tgpu.resolve` (`aliasName`, `enabled`, `lowered.optionCount`, the namespace part of `fixedNames`). An incremental object bound to one target never mixes raw and lowered forms of a declaration |
| M9 struct hint refresh | needed (the node cache is already global) | needed | needed |
| M10 nesting plumbing | needed | **still needed** (nested resolves with a fresh namespace) | needed |
| M11 validation re-check | needed | needed | needed if IR is cached |
| M12 shell-less identity | must move to the global scope with the cache | needed | needed if IR is cached |
| M13 "only newly emitted" `declarations` | n/a | n/a | deletable: `declarations` = the whole module |
| `NamespaceInternal.strategy` | delete in any case (dead) | | |

Short answers to the questions in the brief:
- *Does caching IR across resolves still need effect replay?* **Yes**, unless effects are derived from the IR (side tables plus a walk) or stored in it. That's a design change, not a consequence of the cache's scope. main needed replay too.
- *Does anything in a cached IR node depend on the namespace?* **No** for name hints, strategy and target language (keyed). **Identity only** for the shell-less repo. **Yes** for the log generator, which is per (namespace, root) today. With a global cache it would be per root. Separately, `extensionEnabled` makes cached IR depend on an unkeyed resolve option.

---

## 4. Catalogue of behaviour variants

Columns: **Branch** = what the branch does today, **main** = from the reviews, or from my probe (`P`) where marked, **Pin** = test that pins the branch behaviour, **Verdict** = intended (I), incidental (Inc) or broken (B). The verdict is my judgement.

| # | Scenario | Branch | main | Pin | Verdict |
|---|---|---|---|---|---|
| V1 | Same item resolved twice | 2nd output `''` | same | `tests/namespace.test.ts:52` (template), `pipeline-resolution` "same pipeline again" | I |
| V2 | Overlapping items | shared deps not re-emitted. `declarations` lists only new ones | same | `namespace.test.ts:81`, `resolve.test.ts:1595` | I |
| V3 | Distinct items with the same hint | `Boid_1`, `createBoid_1` | same | `namespace.test.ts:120` | I |
| V4 | Same item, other slot value (`.with` / `config`) | new specialization `h_1`. An equal value via `config` gives `''` | same (P) | not directly (slot tests) | I |
| V5 | Fn renamed between resolves | callers keep the old emitted name (`before()`). A fresh namespace uses the new one | same (P) | – | Inc (consistent) |
| V6 | Struct renamed between resolves | the namespace keeps `Old`, another namespace gets `New`. The shared global node's hint is mutated, so IR handed out earlier changes | same output (P). main had no IR | `tests/resolveToIR.test.ts:62`. Documented in `docs/ir.md` | I (documented) |
| V7 | WGSL, then lowered WGSL, same namespace | declarations shared, 2nd `''` (P) | no lowering | `tests/wgslFunctions.test.ts:44, 74, 214, 253` | I |
| V8 | **WGSL, then GLSL, same namespace** | GLSL output omits `h`/`c` emitted as WGSL: `uint g(){ return h()+1u; }` (P, `probe-branch-gl.json`) | "fails to produce a self-contained second shader" (R4 #2 note) | none | **B** (emitted set not keyed by language) |
| V9 | Prepass in one language, then resolve in another | regenerates (language is a slot) | n/a (no prepass) | `packages/typegpu-gl/tests/glslGenerator.test.ts:~67` | I (R4 #2) |
| V10 | Naming strategy | fixed per namespace. Random stays unique across resolves (`item_0`, `item_1`) | same (P) | `tests/rawFn.test.ts:614` | I. Strategy can't change within a namespace |
| V11 | Nested resolve (comptime), shared ns, item already reached by outer | inner returns a reference only, outer emits. **The inner flattening names first**, so the names differ from main (`flag`/`flag_1` swapped) | outer had emitted during generation. Different names | `resolve.test.ts:443` | I (new semantics) |
| V12 | Nested, shared, item not reached yet by outer | inner emits it, outer doesn't | same | `resolve.test.ts:487` | I? (order-dependent) |
| V13 | Nested, shared, bind groups of claimed decls | nested `''`, outer numbers `B@0, A@1` | same outcome | `resolve.test.ts:511, 553, 641, 666`. GL `flattener.test.ts:374, 398` | I |
| V14 | Nested names a helper whose call the outer folds away | outer emits it anyway (explicit root) | emitted during generation | `resolve.test.ts:597` | I |
| V15 | Nested resolve over **cached** (prepass) items | claims travel through `deps`. Resources replayed | n/a | `resolve.test.ts:763` (×3), `804, 836, 871, 905, 982` (×4) | I (R3 #1-2, R4 #3) |
| V16 | Nested resolve inside a **lazy**, later reuse of the lazy | lazy replays the claim | lazy cached without effects | `resolve.test.ts:1046` (×2), `1113` | I (R4 #4) |
| V17 | Nested, shared, outer never flattens (`resolveToIR`) | name stays reserved. A later resolve emits under it (`const c…;c`) (P) | n/a | `resolve.test.ts:905` (related) | Inc |
| V18 | Lazy returns a nested `tgpu.resolve` text as an expression, item not reached yet | declarations end up **inside the expression** (`return (const c…h() + 1u)`) (P) | presumably same *(not run)* | – | B/Inc (nothing rejects it) |
| V19 | Nested resolve with a **fresh** namespace | fully independent. Joined output would duplicate | same (P) | `resolve.test.ts:413` | I |
| V20 | Nested-first / late nested with a new resource (`claims.late`) | binding collision | same | excluded (R3 #4, R4 note) | **B** (open) |
| V21 | Failed generation, then retry | complete output (P) | **`top_1` with `ok`/`c` missing** (P) | `resolve.test.ts:937` ("generation"), `982` ("layout after a failed generation") | I (fixed on branch) |
| V22 | Failed flattening, then retry | names rolled back | broken (R1 #10, also main) | `namespace.test.ts:170`, GL `flattener.test.ts:451`, `wgslFunctions.test.ts:268`, `resolve.test.ts:937` ("flattening") | I |
| V23 | Sequential: `[readA]` then `[readB → readA]` | A replayed, so `a@0, b@1`, consistent (P) | **`b@0`, collides with `a@0`**, 1 layout (P) | `resolve.test.ts:1613, 1648` (prepass variants) | I on branch |
| V24 | Sequential: `[readA]` then entry using `B` first, then `readA` | **`b@0` collides with the earlier `a@0`**. Layouts `[B, A]` claim A at 1 but it was printed at 0 (P) | collides, layouts `[B]` (P) | none (open problem) | **B** (open, both) |
| V25 | Re-resolve an already emitted pipeline | code `''`, catch-all and layouts rebuilt (≈3 µs) | catch-all `undefined` (wrong). 1.2 µs | `consoleLog.test.ts:329` (logs) | I |
| V26 | `enableExtensions: ['f16']` on two sequential resolves | each output starts with `enable f16;`. The joined text has a directive after declarations (invalid) (P) | same (P) | – | Inc/B |
| V27 | **`std.extensionEnabled` with different extensions, shared ns** | prepass with f16, then a plain resolve emits the f16 branch `return 1f;` without `enable f16` (P). Fresh ns gives `2f` | hole present. Shows only via failure-warmed caches *(inferred)* | – | **B (new finding)** |
| V28 | Template defines `fn helper` literally, later generated `helper` | **collision**: both emit `fn helper` (P) | same (P) | – | B/Inc (template names are never reserved on the default target) |
| V29 | Same, under lowering | literal names reserved. A conflict throws "already taken in this namespace" | n/a | `wgslFunctions.test.ts:268, 282` | I |
| V30 | Raw ↔ lowered switching for one declaration | aliases keep a single emission | n/a | `wgslFunctions.test.ts:44, 74, 214, 253`, `resolve.test.ts:638-750` | I (R3 #10, R5 #10) |
| V31 | Enables in lowered fragments across resolves | parsed enables printed once per namespace, caller-supplied always | n/a | `wgslFunctions.test.ts:169, 179` | I |
| V32 | `tgpu.declare` across resolves | emitted once, 2nd `''` (P) | same (P) | – | I |
| V33 | Two roots, one logging function, shared ns | same root: IDs reused, `''`. Other root: logging fns regenerated (`f_1`, `log1_1`, `dataBuffer_1`), non-logging code shared (P) | generator per ctx: IDs reset, cached log code and metadata disagree (R2 #8) | `consoleLog.test.ts:329, 346`, `resolve.test.ts:1086, 1113` | I |
| V34 | Long-lived ns, many short-lived roots that log | roots collectible | retained (R3 #8) | `tests/garbageCollection.test.ts:148` | I |
| V35 | Long-lived ns, many short-lived shell-less fns | collectible | leaked (R2 #13) | `garbageCollection.test.ts:130` | I |
| V36 | Immediate used by cached code, plus another immediate | conflict detected, `usedImmediate` reported | missed (R2 #7) | `tests/immediates.test.ts:26` | I |
| V37 | Two render pipelines, different varying assignments, shared ns | vertex fn regenerated (`vert_1`) | stale entry function *(inferred: main also had an unkeyed ctx field)* | `tests/pipeline-resolution.test.ts:143, 191, 239` | I |
| V38 | Recursion vs cached specialization | genuine recursion detected, cached specialization never "recursion". False positive when a slot is read later | masked (R2 #14) / rejects acyclic in one order (R3 #5) | `tests/tgslFn.test.ts:1024, 1075` | I (conservative) |
| V39 | Cached utility first used in a vertex stage, reused elsewhere | stage visibility replayed through a probe transform | same mechanism | `tests/internal/bindingUseProbe.test.ts:23, 77, 130` | I |
| V40 | `resolveToIR` twice in one namespace | same root nodes, new module object. Earlier modules' struct hints can change | n/a | `ir.sameRoots` (P) | I (documented) |
| V41 | Nested resolve with a *different* namespace while the outer is generating | the inner `startGeneration` bumps the global counter. Outer hints are refreshed again *(inferred, harmless)* | n/a | – | Inc |
| V42 | `resolveWithContext` `declarations` with a nested shared resolve | inner `declarations` empty for claimed items (P: `decls: 0`) | same | `resolve.test.ts:443` (throws if non-empty) | I |

That makes 42 variants. 11 are broken or incidental: V5, V8, V12?, V17, V18, V20, V24, V26, V27, V28, V41. Of those:
- V12 is pinned by a test.
- V20 and V24 are the known open problem (report, R3 #4).
- V8 appears as a side note in R4 #2.
- V26 shows up only as "repeated enables were normalized for validation" (R2 verification notes, R3 #4).
- V27 (`extensionEnabled`) and V28 (template names) appear nowhere in the docs, notes or reviews.

---

## 5. Cost

**Source.** About 800 LOC across the 14 mechanisms (§2), about 650 net of main. For orientation: `git diff --stat a2754f0c8` on the 10 core files involved shows +1,244/−453, but that includes the whole IR port of `resolutionCtx.ts`.

**Bundle.** I did not re-run `docs/ir-notes/bench/bundle-size.mjs`: it rebuilds `tinyest`/`typegpu` inside the target checkout (`bench/README.md`), which would write `dist/` in the repo. Numbers from journal `bundle-2.md:23-28` (esbuild resolve bundle, marginal brotli):

| Feature | min | marginal brotli |
|---|---:|---:|
| Claims, cache replay, recursion per specialization, transient items (`resolutionCtx` +1,981, `target` +490, `namespace`/`probe`/`bindingUse` +108, `wgsirNode` +398) | ~2,980 | ~1,100 |
| Flattener: claims, lowering hooks, directive hoisting | 1,898 | 693 (lowering hooks alone ≈150 brotli on the default path, `bundle-2.md:56`) |
| Per-generator log caches | 317 | ~250 |

Cross-check with `probes/regions.mjs` (each region minified on its own, private fields renamed so they parse): claims ≈1,190 B min, replay/`#store`/`#collect` ≈600, recursion guard + `peekSlot` ≈530, overlay commit/rollback ≈630, generate's numbering ≈1,010 (mostly replaces main code), wgsirNode refresh ≈990. Standalone brotli of those regions is 2.5 kB, an overestimate for small chunks. **Attributable to shared/nested semantics: about 1.8-2.0 kB brotli on the default resolve path** (1.1 + about 0.55 of the flattener's 0.69 + 0.25 log caches, excluding directive hoisting) *(estimate)*. The lowering part (M8 in `parseWgsl.ts`) sits behind the opt-in parser and costs nothing by default.

**Runtime** (my probe, `perf-branch.json`, vitest in-process, 7×20k, median): re-resolving an already emitted compute pipeline (uniform + layout) in a shared namespace takes **3.20 µs**. `resolveToIR` of the same pipeline (cache hit, no flatten) takes **2.98 µs**. A fresh namespace (full generation) takes **17.1 µs**. Flattening is about 0.2 µs of the 3.2. The rest is context construction, replay and the catch-all layout. Per journal `review3-fixes-gen.md:56-66`, about 1.1 µs of that is building the catch-all `bindGroupLayout`, which main skips (and gets wrong, V25). Replay is 3.6%, claim bookkeeping 0.4%. On cold resolves, claims cost almost nothing (`ClaimedDecls` expands lazily, only when a nested flatten asks).

**Review cost.** By my classification, of the 65 confirmed findings in rounds 1-5, 22 are shared-namespace, nesting or prepass findings: R1 #1, #6, #10; R2 #1, #6-9, #13, #14; R3 #1, #2, #4, #5, #8-10; R4 #2-4, #10; R5 #10. Round 6 had none. Each fix added to M1-M9.

---

## What any replacement must define

The questions below are answered today by accident (by code order, or by whichever fix landed last):

1. **Scope of "already emitted".** Per what: namespace, target language, or output being assembled? Today it's per namespace and language-blind (V8). Can a declaration emitted in one output be referenced from another, and if so, who guarantees the outputs are joined?
2. **Unit of joined output.** Is a shared namespace a promise that its outputs are concatenated into one shader? If yes, bind group and binding numbers (V23, V24), `enable` directives (V26) and template literal names (V28) must be namespace-wide. If no, why share names at all?
3. **Nested resolves.** What a nested resolve returns for something the outer resolve has reached (name only vs declaration), what it returns for something not yet reached (V12 is order-dependent), and who owns the bindings. Is nesting with the same naming state allowed at all, or should nesting always get an independent result plus an explicit "name of X in the outer output" query?
4. **Failure.** What a failed generation or flattening leaves behind: cache entries (kept today, which is correct for pure items), names (rolled back), reservations made by nested flattenings (kept), log IDs (consumed).
5. **Cache key.** The complete list of resolve options that generation may observe: slots, stage, language, varyings, log generator/root, **`enableExtensions`** (V27), and the generator override. A rule that anything else is unreadable during generation.
6. **What a cache hit must bring back.** The effect list (layouts, catch-all bindings and stage visibility, immediate, log IDs and metadata, explicit roots, schema reads, reached declarations). Or a decision to derive these from the IR instead of recording them.
7. **Cache scope and lifetime.** Per namespace, global or explicit object. Weak on what. Whether caches may hold roots (logging) and resources (probes keep `FixedBindingConfig.resource` alive).
8. **Identity of a declaration across resolves.** When a renamed function or struct is the same declaration (V5, V6), whether IR handed out earlier may change (V6, V40), and the identity of shell-less specializations.
9. **Name stability.** Whether a name, once given, is fixed for the namespace's life, including under raw ↔ lowered switches (V30) and literal names in templates (V28, V29).
10. **What `declarations`, `usedBindGroupLayouts`, `catchall`, `logResources` and `usedImmediate` describe** when the code is partial: the emitted text, or the whole program the text belongs to (V25)?
11. **Recursion vs specializations.** Whether a specialization that differs only in a slot read later is recursion (V38's pinned false positive).

## What could be deleted

**(i) IR cached globally instead of per namespace.**
- `memoizedResolves`/`memoizedLazy`/`loggingResolves`/`loggingLazy` and `shelllessRepo` move out of `NamespaceInternal` into one global (or explicit) cache. `logGenerators` per namespace goes: one generator per root.
- `NamespaceInternal.strategy` (already dead).
- Nothing else. Replay (M2), the slot keys (M4, plus the missing `enableExtensions`), placeholders (M7), hint refresh (M9) and the recursion rule (M5) all stay. Claims (M1) and the overlay (M6) stay as long as naming is shared and nested.
- A global cache must bypass `opts.generator`. It makes V8-style cross-language reuse of IR safe (the language is a key) but does nothing for the language-blind emitted set.

**(ii) No nested resolve sharing the outer naming state.**
- All of M1: `Claim`, `ClaimedNames`, `FlattenState.claims`/`reserved`, `ClaimedDecls`, `CachedResolve.deps`, `#deps`/`#reached`, `addRoot` (and `explicitRootProbe` as its carrier), GL claim hooks, lowering `claimSource`. About 150 LOC and roughly 0.5-0.7 kB brotli *(estimate)*.
- Lazy effect frames and `loggingLazy` (*inferred*: their only producer is nested claims).
- The "names then emitted" split collapses: `names` means emitted again.
- Kept: M10 (nesting with a fresh namespace still exists), M2 for items, M6.

**(iii) Resolve always returns a complete module, plus a separate explicit object for incremental emission.**
- For `tgpu.resolve` and pipelines: the shared `FlattenState` (`takenGlobalNames`, `names`, `enabled`, `lowered`, hooks), the commit/rollback overlay (M6: a fresh state is simply dropped on failure), the lowering-namespace machinery (M8: `aliasName`, `claimSource`, namespace `fixedNames` reservations, `lowered.optionCount`), the "only newly emitted" `declarations` (M13), the catch-all-on-empty-output question (V25), and every V-row about joining outputs (V8, V23, V24, V26, V28) for the default path.
- Moved, not deleted: naming state, overlay, emitted set and the committed bind group/binding/enable bookkeeping go into the incremental object. It binds one target and its semantics get written down (journal `review3-fixes-gen.md` §4 already drafts the binding part).
- Combined with (ii): the incremental object never needs claims. Combined with (i): IR reuse across complete modules keeps M2/M4/M7/M9/M12, so the cost of "complete module every time" is one flatten per resolve (≈0.2 µs on the small pipeline above, proportional to output size on large ones).
