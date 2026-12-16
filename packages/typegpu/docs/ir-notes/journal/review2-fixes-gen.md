# Review 2 fixes (generation side): #1–#8, #13–#15

Numbers refer to `review2/REVIEW2.md`. My scratch (A/B harness, bundles): `<scratch>/ab`.

## #1 Nested resolves in a shared namespace

Root cause: nothing is named or emitted until flattening, so a nested `tgpu.resolve` (in a comptime) flattens first and emits whatever it reaches with *its* module's bind group indices, and the still-running outer resolve later finds those declarations in `state.names` and suppresses them. On main, the outer resolve had already named and emitted what it resolved, so the nested resolve emitted nothing of it.

Fix (the model, not the symptom):
- `FlattenState` (`wgsir/target.ts`) gets `claims: Claim[]` (one per resolution of the namespace that is still generating, outermost first) and `reserved?: WeakMap<decl, name>` (named but not emitted). `names` keeps meaning "emitted", so the hot path (`#names.get ?? state.names.get`) is unchanged.
- `ResolutionCtxImpl.claimed`: every `_getOrInstantiate` result (hit or miss) is added. `generate()` pushes `{ decls: ctx.claimed, named: [] }` before resolving and removes it in `finally`, i.e. before its own flattening. So during a nested flattening, `state.claims` holds exactly the enclosing resolutions.
- `WgslFlattener.nameOf`, slow path only (`state.reserved !== undefined || state.claims.length > 0`): a declaration claimed by an enclosing resolution gets a name (`#nameGlobal`, rolled back on failure like any other) and is not emitted or walked into. Commit moves those names to `state.reserved` and records the declaration in the claim's `named`. When a later flattening emits a declaration that has a reserved name, it uses it (`reserved ?? this.#nameGlobal(...)` in each case).
- `generate()` adds `claim.named` to the module's extra roots (after the explicit roots), so the outer output contains everything the nested output refers to, even if the outer module ends up not referencing it (folded call, test "emits what a nested resolve refers to...").
- Things the outer resolve hasn't reached yet are emitted by the nested resolve, as on main.

Alternatives:
- Keep "nested emits first" and fix up indices: impossible, the indices of an already returned string can't change.
- A single `named: WeakMap` + `emitted: WeakSet` split: every reference would then need two lookups (or a lookup in the set after the name), on the hottest path of the flattener. Keeping `names` = emitted and putting the rare state in a separate optional map costs nothing when nothing is nested.
- Claiming lazily (asking the outer context at nested-flatten time): the outer context would still have to record what it reached, so it's the same set.
- Struct nodes read through `typeNodeOf` (not `ctx.resolve`) aren't claimed, so a nested resolve can still emit a struct that the outer one uses. No bindings, the combined output stays valid; only its placement differs from main.

Tests (`tests/resolve.test.ts`, 'tgpu resolve - nesting'):
- Restored main's 'should allow for nested use with a shared namespace'. The comptime `getGeneratedName(FLAG)` now sees no declarations again. Names differ from main's snapshot (naming order differs): the nested resolve names FLAG first (`flag`), the local becomes `flag_1`: `const flag: bool = false;` / `const flag_1 = true;` / `let a = (flag && flag_1);` / `// flag;`. Main had `flag_1` for the constant and `flag` for the local.
- Dropped 'names nothing during generation, so a nested resolve refers to resources through `$uses`': its premise (nested name lookup can't work) is gone. It didn't nest anything.
- Kept 'declares a resource in whichever resolve...' unchanged, renamed to 'declares a resource that the outer resolve has not reached yet in the nested resolve': FLAG is used after the nested resolve, so the nested one emits it, as on main. The snapshot is unchanged.
- Replaced the two round-one tests 'numbers the (automatic) bind group(s) of a nested resolve that reuses functions of the outer one' (they asserted that the nested resolve emits, which is the behavior #1 rejects) with the reviewer's two repros (`B` then `readA`; two direct uniforms): the nested output is `''`, the outer one has `b`@0/`a`@1, and `first`@(0,0)/`second`@(0,1) respectively. Plus the fold test above.

Not done: persisting committed group/binding indices across *sequential* resolves of a namespace (also the "prior resolve, then a new resource before the cached one" case, on main too). It needs namespace-wide accounting: the flattener records printed `-1` attribute indices into the state, `generate` numbers new groups around every committed group index of the namespace (not just the module's: combined outputs are one shader), keeps the catch-all at its committed index, numbers new catch-all bindings around committed ones and fills the holes of the catch-all layout with `null` entries. Explicit indices that collide with committed ones would have to throw. That's ~60 lines plus a semantics decision ("a namespace's outputs form one shader"). Not cheap, left it.

## #6, #7, #8: cache hits skipping per-resolve effects

Rule (now in `docs/ir-port.md`, "Caching: ..."): generation of a memoized item is a pure function of its inputs plus replayable effects. Every write generation makes to the context or to global state is a probe payload (recorded with the cached item, reported again on every hit, consumed from the root frame at the end of `generate` or checked eagerly in `ctx.report`), or part of the cache key.

Enumeration (ctx fields, `startGeneration`-style globals, namespace state):

| Effect | Before | Now |
| --- | --- | --- |
| layouts used | `layoutUseProbe` | same |
| catch-all bindings | `bindingUseProbe` | same |
| `declare` roots | `explicitRootProbe` | same |
| struct name refresh (global generation counter) | first read per generation, skipped on hits (#6) | `schemaReadProbe` reported by the lazy node getter, nodes re-read at the end of `generate` |
| immediate var (`#usedImmediate`) | set by `registerImmediate` only (#7) | `immediateUseProbe`; the at-most-one check is in `ctx.report`, so it runs on replays too, still eagerly with the resolution trace |
| console.log IDs/meta/buffers (`#logGenerator`, per ctx) | lost on hits; cached code called another context's buffers (#8) | `logUseProbe`; the generator is per (namespace, root) (`NamespaceInternal.logGenerators`) or the shared `nullLogGenerator`, `logResources` is built from the root frame's uses, and a cached instance whose log uses came from another generator is a miss (`#logsTheSameWay`) |
| recursion detection (`#startedFunctionResolves`) | disarmed by any cached specialization (#14) | `#activeFunctionResolves`, functions whose resolution is in progress |
| claims (#1) | n/a | added on hit and miss |
| `#representableSchemas` | per-ctx check cache; a namespace hit of a schema skips it | unchanged: the only option-dependent part (`d.buffer` without f16) is re-checked by the flattener |
| `_varyingLocations`, `expectedType`, modes, item stack, slot bindings | scoped | unchanged |
| `setName` on unnamed externals (`getSnippetById`), `layoutGroups` WeakMap, serializer state | global, idempotent | unchanged |
| `memoizedLazy` | lazies run in normal mode, no generation effects | unchanged |
| `WgslGenerator` fields | `#ctx`, `#unrollingChain` (scoped) | unchanged |

#6 details: `data/wgsirNode.ts` can't import resolution code (bundle), so the getter reports into a structurally typed frame installed with `readNodesInto(frame)` (resolution context, on every probe frame switch, restored with the returned previous frame so `tgpuSimulate` contexts don't leave one installed). Dedup per frame through a numeric frame id stored in the node's cache entry (an object reference would retain the frame and its payloads after the resolve). Only nodes that hold a struct are reported (`holdsStruct`, decided once per node, `frame = -1` otherwise): only struct hints can change. `schemaReadProbe` is a plain object typed as `Probe<object>` (it's only a map key).
Alternatives for #6: hook `setName` to update cached nodes (misses names from `__TYPEGPU_META__` and soul labels); a getter on struct node index 1 reading the schema's name at flatten time (array accessors turn the node into dictionary elements, polymorphic ICs everywhere nodes are read); walking the cached IR on a hit (cost proportional to the cached code on every hit); refreshing every schema read in the item's generation (needs per-generation lists retained by cache entries).

#7 alternative: checking uniqueness at the end of `generate` from the root frame: loses the resolution trace in the error that `immediates.test.ts` snapshots.

#8 alternatives: replaying log uses but keeping a per-context generator (two sets of buffers and colliding IDs in one module when cached and new logs mix); not caching log-dependent items (everything calling them would have to be excluded too, transitively, which is what probes give for free).

Tests: `resolveToIR.test.ts` 'reads the names of structs used by cached code again'; `immediates.test.ts` 'registers an immediate used by cached code' (cached `read` alone reports `a`; `both` throws main's message); `tgsl/consoleLog.test.ts` 'Returns the logs of cached code' (IR prepass then resolve: IDs `[1]`, catch-all has the log buffers) and 'Generates the logs of code cached by a resolution without logging again' (rootless prepass caches the placeholder, the pipeline regenerates with logging).

## #4 Directives after their first use

Root cause: explicit roots are appended after the module's roots, so a `declare('enable f16;')` reached only through a folded helper lands at the end. Main emitted at first resolution, so this case happened to be first; main had the same latent bug when anything else was resolved before the helper.
Fix (`flattenWgsl.ts`): declarations that are directives (`directiveKind`, or raw text matching `^\s*(enable|requires|diagnostic)\b`) are inserted at the front of `declarations` (after earlier directives, in emission order), so `code` and `declarations` stay consistent. Explicit roots stay last (ordinary `declare` constants keep the round-one position, no snapshot moves).
Rejected: explicit roots first (moves existing snapshots where the declare is reached from inside a function after other declarations); hoisting only at the fold site (doesn't fix the non-folded "other code first" case).
GL (report only): `@typegpu/gl` lowers raw declarations with the parser and drops `directiveKind` (no GLSL counterpart), so it has no ordering issue.
Tests: `declare.test.ts` (folded helper with `enable f16;` + `diagnostic(...)`; a helper called after other code).

## #2 Raw entry functions losing inputs used through snippets

Root cause: `isArgUsedInBody` tested the marked text, where an external is a marker; main tested the text after externals were pasted in (a `rawCodeSnippet`'s text included).
Fix: `rawTextMatches(parts, pattern)` in `rawFnParts.ts` walks raw expression/statement parts recursively (visited set, not into declarations); `isArgUsedInBody` also checks the external nodes with it.
Test: `tgsl/rawCodeSnippet.test.ts` (compute with `local_invocation_index` through `i`; fragment with `in.uv`), same output as main.

## #3 Nested `break` snippet escaping a pruned switch

Same root cause: `rawTextMentionsBreak` only looked at direct text parts. Now `rawTextMatches(parts, /\bbreak\b/)`. Test: `switch.test.ts`.

## #5 Compact raw header binds the return type, not the body

Root cause: `addReturnTypeToExternals` only recognizes `-> Name {`, so in `()->Pair{return Pair(2.0);}` the shell's struct is put into the header (round-one fix, `jsParts`), but `Pair` in the body stays text. Under renaming the header says `Pair_1` and the body calls an undeclared (or another) `Pair`. Main rejected with a name mismatch; the branch can't, names only exist after flattening.
Fix: `checkAndReturnType` reports the structs the header spells by name (`spelled` map, name → shell struct node), and `bindSpelledNames` replaces those whole identifiers (not after `.`) in the body's text parts with the struct nodes, like the non-compact form's external does.
Rejected: widening the regex in `externals.ts` (round one rejected it for nested types, and it still can't bind `array<Pair,2>`); reproducing main's diagnostic (impossible without names).
Test: `rawFn.test.ts` (random naming: header and constructor get the same `Pair_N`; strict naming with another `Pair` emitted first: both `Pair_1`).

## #13, #14, #15

- #13: `ShelllessRepository.cache` is a `WeakMap` (nothing enumerates it). Test in `garbageCollection.test.ts`, checked that it fails with the `Map`.
- #14: `#activeFunctionResolves` (added/removed around the function's resolution) instead of "started and not memoized". Test in `tgslFn.test.ts`.
- #15: `generate` throws when two distinct used layouts have the same explicit index. Test in `bindGroupLayout.test.ts`.

## Hot path

Flatten, in-process A/B (procedural IR, before = current file with only my hunks and fields reverted, 3 runs, 60 alternating batches of 25): identical output sha, after −2.0/−2.9/−3.1% (noise, no measurable cost).
Generation (`resolveToIR` of the procedural workload, schema-read reporting vs a copy of the getter without it, 6 runs alternating import order, 120 batches of 5): +1.6, +2.4, −0.6, −1.7, −1.0, −3.4%, order effects dominate, ≲2% if anything.

## Hurdles

- The lowering engineer edited `flattenWgsl.ts` (`state.aliasName?.(decl)` in `nameOf`) and `target.ts` (`aliases`) concurrently; their two new tests failed once mid-edit and passed on re-run.
- vitest swallows `console.log` in this config; scratch tests wrote to a file instead.
- `oxfmt <file>` works here (the round-one note said otherwise). `wgslGenerator.ts` and `flattenWgsl.ts` still have unformatted lines that aren't mine.
