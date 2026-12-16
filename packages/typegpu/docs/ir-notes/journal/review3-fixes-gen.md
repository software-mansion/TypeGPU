# Review 3 fixes (generation side): #1, #2, #5, #8, perf, #4 design

Numbers refer to `review3/REVIEW3.md`. Probe copy of my sources: `review3/r3gen` (same layout as `latest`, run with `bash both <probe> r3gen`). My scratch (profiles, perf harness output): `<scratch>`.

Most of this landed in the orchestrator's commit `431d4a772` while I was still working. Lint/format follow-ups, `probe.ts` and the docs are uncommitted.

## #1 and #2, one mechanism: cached items carry what they reached and what nested resolves need

Root cause #1: a hit claimed only `instance.result.value`. A cold traversal claims every item reached on the way (all `_getOrInstantiate` calls add to `ctx.claimed`), so a hit claimed less than a miss.
Root cause #2: `claim.named` was per resolution, not per cached item. A reuse of the item whose comptime ran the nested resolve didn't bring the requirement back. Also, `ClaimedNames.lookup` only queued fresh reservations, so a name reserved earlier (prepass, failed outer) never reached the current claim.

Fix:
- `CachedResolve` (`core/resolve/namespace.ts`) gets `deps`: the cached items its generation reached directly (hits and misses). `_getOrInstantiate` pushes every instance into the current item's `#deps` (lazily allocated) and into `ctx.claimed`.
- `ctx.claimed` is now `ClaimedDecls` (`resolutionCtx.ts`): a flat array of reached instances, expanded through `deps` into a set of decls only when `has` is called, i.e. only during a nested flattening. Expansion is incremental (a pointer into the array plus a visited set), so the cost is proportional to what the outer resolution reached, at most once per resolution. The default path pays two array pushes per item.
- `Claim.named: GlobalDecl[]` becomes `Claim.addRoot(decl)` (`wgsir/target.ts`). `generate` implements it as `ctx.report(explicitRootProbe, decl)`, i.e. in the frame of whatever item is being generated when the nested flattening commits. The requirement is then a replayable effect of that item, and it travels through cached callers like any probe. `claim.named` is gone from `moduleOf`'s extra roots, `explicitRootProbe` covers it.
- `ClaimedNames.lookup` queues a claimed decl even if it already has a reserved name (`!this.#pending.has(key)`), so commit reports it to the current claim again. `reserved` (named) and `names` (emitted) stay separate, so failed outer generation or flattening leaves a reservation, never a fake emission.

Rejected:
- Claims as a probe payload (eager): every instance would carry its whole transitive closure, O(n·depth) memory and replay work on every hit. The deps graph costs one pointer per edge and nothing on hits unless someone asks.
- Walking the IR from claimed nodes on demand: misses items that cached generation reached but folded away (`h().length`). On the cold path they are claimed, so a nested resolve would emit `h` (and its bindings) under the IR walk but not cold. That breaks "hit behaves like miss" and can collide bindings again.
- A separate probe for nested-resolve roots: `explicitRootProbe` already means "part of the module even if unreferenced". The existing test 'emits what a nested resolve refers to...' keeps its order (module roots, then explicit roots).

Tests (`tests/resolve.test.ts`, 'nested resolves reusing cached code'):
- #1: prepass-cached caller with a layout (plain, deeper cache, raw wrapper), with automatic uniforms, and in a render pipeline fragment.
- #2: folded structured and raw helper; a name reserved by another caller's prepass; retry after a failed generation (NaN root) and after a failed flattening. For the flattening case, `d.buffer(6)` is cached by a prepass with f16, so only the flattener rejects it.

Variants checked with the review's probes (`claims`, `folded`, `minimal`, Naga):
- `cache`, `cacheX`, `deepcache`, `renderCache`, `rawPre`, `rawPreLower`, `retry`, `foldEscape`, `foldOuterThrow` and `foldPrepass` now validate. `retry`, `foldEscape` and `foldOuterThrow` are invalid on main.
- `folded`: `pre`, `preOther`, `preRaw`, `preRawRandom`, `indirectPre`, `retry`, `retry2`, `retry3`, `throwflat`, `preTarget` and `preDouble` all validate. On main, `retry2` and `retry3` are invalid.
- Still invalid: `firstpreRawRandom`. It flattens the prepass module into a fresh `createFlattenState`, while the raw snippet text was named (`h_0`) in the shared random namespace. Opaque raw text can't be renamed for another namespace. Not one of #2's probes, and the in-namespace result validates.
- Remaining `claims` failures are `late`, `renderLate` and `three*`, all #4 (also invalid on main).

## #5 Recursion guard vs. completed or different specializations

Root cause: the guard in `resolve()` ran before the cache lookup, keyed by the base function only.

Fix: the guard moved into `_getOrInstantiate`, after the lookup (a cached specialization is never recursion). `#activeFunctionResolves` maps a function to the item layers of its generations in progress. On a miss, the function is recursive only if, for some active generation, every slot that generation has read so far has the same value now. The values are read with a non-recording `peekSlot(slot, depth)` on the item stack, so the check never adds slot dependencies. The lookup and check run before the item's own error-wrapping `try`: the item never started generating, so the trace stays as before (the shell-less recursion snapshot showed the item twice otherwise).

Conservative by design: a specialization that differs only in a slot the active one hasn't read yet is still reported as recursion (test 'detects recursion through a specialization that only differs in a slot read later'). Unbounded chains of distinct slot values (`fn.with(depth, depth.$ + 1)` without a base case) now recurse in generation until the stack overflows, instead of hitting the guard. They're a program error either way.

Tests: `tgslFn.test.ts`, both root orders. `special.seq`, `special.seqReverse` (main throws), `slotcases.atrue1`/`atrue3`/`afalse3` now resolve and validate. `special.real` still throws.

## #8 Retained roots

Root cause: a long-lived function's cache array strongly held instances whose probes hold the log generator (→ root) and binding uses (→ buffers). With numeric arguments, the global serializers (`serializeU32`...) are specialized per data buffer through `dataBufferSlot`. Their instances, and the slot's own, sat in the shared cache, so roots leaked on main too.

Fix:
- `NamespaceInternal.loggingResolves: WeakMap<LogGenerator, WeakMap<item, CachedResolve[]>>`. An instance whose probes have log uses is stored in its generator's partition. The context looks up the shared array and its own generator's partition (fetched once in the constructor), so `#logsTheSameWay` is gone. The generator is held only by `logGenerators` (keyed by root) and by its own log-use payloads, so the partition dies with the root.
- `LogGeneratorImpl` binds `dataBufferRef` into the slot instead of the buffer: a stable per-generator resolvable that reports `{ generator }` (no id, ignored by `resourcesFor`) and resolves to the buffer. The slot's and serializers' specializations then land in the generator's partition.

Rejected: a weak map keyed by root around the whole cache (every non-logging item would be split per root); clearing on `root.destroy()` (roots can be dropped without destroy).

Test: `garbageCollection.test.ts`, 'collects roots whose pipelines logged %s...', string-only and with a number (`it.for`, since `it.each` doesn't pass the fixture context). The string case failed before the fix with all 10 refs alive.
Probes: `disposed`, `leaks` (numeric) and `leaks2` retain 0 roots and 0 data buffers in every mode. Main retains 100 in `leaks.transient`.

## Perf: re-resolving a tiny pipeline in a shared namespace

Harness: `review3/shperf.ts` and `shrun.sh`, 20k warmup and 7×20k timed in-process under vitest. Medians: main 1.15–1.24 µs, latest 2.99–3.17 µs, mine 3.04–3.15 µs. The fixes don't change this path.
CPU profile of mine (`prof/*.cpuprofile`, `children.cjs`):
- `generate` is 52% of the run. About 40% of a resolve (22% of the run) is `createCatchallGroup`: `bindGroupLayout` constructor 12.4% (a laid-out buffer item and `defineProperty` per entry), autoname 3.9% (only because the test plugin transforms `src`), `TgpuBindGroupImpl` 1.7%.
- Stubbing the layout construction in a scratch copy brought it to 1.94–2.03 µs, so ≈1.1 µs is the catch-all.
- Probe replay (`#reportAll`) 3.6%, context construction 2.5%, flatten 1.4%, claim bookkeeping (`#reached`) 0.4%.

Main is faster here because it never replayed binding uses for cached items (round-one #1), so it builds no catch-all and returns a wrong `catchall`. Not waste on our side.
Removed: `ProbeFrame.report` allocated an empty array and ran `reduceRight` per payload. It now uses a loop only when transforms exist. No measurable change on this path (noise ±0.1 µs).
Not done (not my files, or changes identity semantics): make `TgpuBindGroupLayoutImpl` create its laid-out items lazily, or memoize the catch-all layout per (namespace, binding list).

Standard bench (`node bench/perf.mjs`, Node medians, three processes each):
- before (`perf-r3-before-1`): particles 0.1658 ms, procedural 6.950 ms
- after (`perf-r3-after-1`): particles 0.1639 ms, procedural 6.569 ms
- after (`perf-r3-after-2`): see the final report

The tree includes the other engineers' concurrent edits in both runs. Allocation per resolve is too noisy at 50 samples to compare: main's own runs span 1.08–1.35 MB.

## #4 Sequential and nested-first resolves in one namespace (design only, not landed)

Why not landed: committing assignments needs to know which `@group`/`@binding` attributes a flattening *printed*. Committing everything a module assigned would record a nested resolve's numbering for declarations it only claimed. In 'leaves what the outer resolve has reached to the outer resolve, with its bind groups', the nested module numbers A at 0 and prints nothing. The outer would then put B at 1 and change that snapshot. Printed attributes are known only to the flattener (`flattenWgsl.ts`, `typegpu-gl` flattener), which another engineer owns. Parsing `@group(n)` back out of `FlattenResult.declarations` would work, but it's text-level coupling in resolution. Rejected.

Design:
- Flattener: `FlattenResult.printedAttributes?: Map<GroupAttributeNode | BindingAttributeNode, number>`, filled by `attributes()` when it prints a node from `module.bindings`. Only for successful flattenings, empty when nothing is printed, so no cost unless there are bindings. Or a `FlattenState` hook called on commit.
- Namespace state (`NamespaceInternal.committedBindings`, created on first commit): `groups: Map<GroupAttributeNode, number>` (a layout's shared group node, or the catch-all node), `takenGroups: Set<number>`, `catchallGroup?: number`, `catchallBindings: Map<BindingAttributeNode, number>`, `takenCatchallBindings: Set<number>`. `resolve()` commits the printed attributes after a successful flatten. `resolveToIR` never commits, which keeps 'numbers bind groups per resolution when functions are reused' unchanged.
- Numbering in `generate`, only when the state exists. Fresh namespaces (every pipeline creates one, `tgpu.resolve` without `names` too) and the first resolve in a shared one keep the current code path byte for byte.
  - A layout with a committed group keeps it.
  - An explicit `$idx(k)` conflicts if `k` is committed to another layout or to the catch-all: throw, like the existing two-explicit-layouts error.
  - Automatic indices come from `naturalsExcept(explicit ∪ takenGroups)`.
  - The catch-all reuses `catchallGroup` if committed, otherwise takes the first free index as today.
  - Fixed bindings with a committed binding keep it, new ones take free indices around `takenCatchallBindings`.
  - The catch-all layout keeps positions: entries `0..max` with `null` holes for indices this module doesn't use (`TgpuBindGroupLayoutImpl` numbers entries by position, so holes must be explicit). The bind group skips them.
  - `usedBindGroupLayouts` may become sparse, as it already is with a lone `$idx(2)`.
- Nested-first (`claims.late`, `renderLate`, `three*`): the nested flattening commits A→0 before the outer's `generate` numbers anything, so the outer gives B the next free group. No extra mechanism.
- Semantics decision: a user-passed namespace means "these outputs are joined into one shader". That's already true for names. Users who resolve unrelated shaders through one namespace would see shifted indices. Pipelines are unaffected (fresh namespace per pipeline resolve).
- Cost: one optional field check per `generate`, one map write per printed attribute per resolve.

## Hurdles

- `vitest -t` with `it.each` plus fixtures: the extended `it.each` callback gets no context, so `it.for` it is.
- vitest in the probe dirs swallows `console.log`, so the perf harness appends to a file (`SHOUT`).
- `bash both <probe> 'latest r3gen'` reruns `latest` too. Harmless, since its sources are the archived snapshot, but I ran only `r3gen` afterwards.
- The orchestrator committed the tree mid-task (`431d4a772`), so `git diff` stopped showing my earlier hunks.
