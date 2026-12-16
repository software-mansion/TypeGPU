# Review 4 fixes (generation side): #2, #3, #4, #5, #10

Numbers refer to `review4/REVIEW4.md`. Probe copy of the fixed sources: `review4/r4gen` (run with `bash both <probe> r4gen` from `review4`, `OUT`/`REPO` set as in the review). It needed `r4gen/node_modules/typegpu/package.json` (name + version only) for the `typegpu/package.json` import in `src/shared/symbols.ts`; `latest` resolves it some other way I didn't track down.

The orchestrator committed the source changes in `51283e5fc` while I was working; the `docs/ir-port.md` matrix is uncommitted.

## #2 Target language as a cache input

Root cause: `getTargetShaderLanguage()` read `ctx.languageKey`, which isn't part of any cache key, so a function generated for GLSL in a prepass was reused by a WGSL resolve in the same namespace (and the other way around).
Fix: `targetLanguageSlot = slot('wgsl')` (`core/slot/internalSlots.ts`). The context pushes a binding for it at the bottom of its item stack when the target isn't WGSL (constructor, `resolutionCtx.ts` ~line 511), and `getTargetShaderLanguage()` reads the slot (`std/environment.ts:61`). Reading it marks every item layer above (functions, lazies, comptime calls inside them), so it becomes part of the key like any slot. WGSL resolutions push nothing, so nothing changes for them.
Tests: `typegpu-gl/tests/glslGenerator.test.ts`, 'generates code that checks the language again...' direct / comptime / lazy, both directions.
Probes: `lang4` `glCached` and `wgslCached` now equal main. `glSecond`/`wgslSecond` now emit the other language's `choose_1` (main mixes languages in that output).

## #3 Claimed roots carry the supplier's effects

Root cause: `Claim.addRoot(h)` reported only `explicitRootProbe` into the frame of the item being generated (caller). h's own probes (layout, automatic binding, immediate, logs) were in h's cache entry, reached only as caller's sibling, so reusing caller alone lost them.
Fix: `ClaimedDecls` maps decl → the cached instance that resolved to it (`get`, `has` delegates). `ResolutionCtxImpl.addRoot(decl)` reports the root, replays the instance's probes (`#reuse`) and records it as reached (so the caller's `deps` include h, and later nested resolves see it as claimed). `generate` wires `claim.addRoot` to it.
Tests: `resolve.test.ts` 'replays the resources of a helper that a cached caller made a nested resolve refer to' (layout, buffer, immediate, layout after a failed generation).
Probes: `claimsMin` stand/failed/two for layout, buffer, immediate, pure, enable all produce h plus its resource; the console lines show `usedBindGroupLayouts` 1, `usedImmediate` true, `catchall` true as expected. `minimal4` #3 emits the uniform.

## #4 Lazy cache replays its computation's effects

Root cause: `_getOrCompute` ran the computation in the enclosing item's probe frame and cached only result + slot values, so the second user of the lazy got the raw text without the "emit h" root.
Fix: one helper `#collect(compute)` runs a computation with its own probe frame, schema-read frame and deps, reports them to the enclosing item, and returns them. Items and lazies both use it. Lazy instances are `CachedResolve<unknown>` now (probes, deps), and a hit replays them (`#reuse`: probes + each dep reached).
Tests: 'emits a helper that a cached lazy made a nested resolve refer to' (prepass, failed generation). Main also fails the failed-generation one.
Probes: `claimsMin` `*lazy`/`*lazyRetry` and `minimal4` #4 now include h.

## #5 Conversion lists changed in place

Root cause: `getCachedConversion` keyed lists of 2+ targets by array identity.
Fix (`tgsl/conversion.ts` ~line 331–377): cache entries are `[result, copy of the list | undefined]`; a list key stores a copy and is compared element by element before reuse, recomputed on mismatch. Single targets and no targets are unchanged. Cost on a hit: a 2–N element identity compare, no allocation.
Rejected: keying by members (a WeakMap level per member, slower for the long std lists); caching only frozen lists (needs every std list frozen, more bytes, files I don't own).
Test: `tests/tgsl/conversion.test.ts` 'follows a list of target types that was changed in place' (the review's repro with `dualImpl`).
Probes: `conv4` 9,660 calls identical to main and latest; the in-place edit line now gives `f32 i32 i32` like main (latest `f32 f32 i32`).

## #10 Logging partition created once

Root cause: the context snapshotted `loggingResolves.get(generator)` in the constructor; a nested context created the partition in the meantime and the outer one then replaced it with a fresh map.
Fix: no snapshot. The read path looks the partition up in the namespace on every miss of the shared cache, the write path uses the existing partition or creates it.
Test: 'reuses the logs of a pipeline that a nested resolve generated first' (ids 1, 2, then 0 bytes and id 1).
Probes: `minimal4` #10 gives 573, 269 and 0 bytes, ids [1], [2], [1]. `logs4`: innerFirst, innerOnly and nestedDouble no longer duplicate `serializeU32_1`/`logged_1`/`log3`; every reuse is 0 bytes.

## Matrix (also in docs/ir-port.md)

| Memoized | Key | Probes | Reached items | Slots/stage/language | Log generator |
| --- | --- | --- | --- | --- | --- |
| Items | item, slots | replayed | instance → deps | key | partition |
| Lazies | lazy, slots | replayed (new) | deps (new) | key | NOT partitioned |
| Comptime | not memoized | enclosing item | enclosing item | enclosing item | enclosing item |
| Shell-less repo | fn, arg types | - | - | - | - |
| Schema nodes | schema (global) | schemaReadProbe | - | - | - |
| Conversions | types, targets | - (pure) | - | - | - |
| `.$` proxies | resource | - (transient) | - | - | - |
| Log generators | namespace, root | - | - | - | key |

Open cells, not fixed:
- A lazy whose computation named a claimed declaration that logs carries that log use, and its instance is shared across log generators. Needs a nested resolve inside a lazy, logging and two roots in one namespace.
- Varying locations: `tgpuVertexFn`/`tgpuFragmentFn` read `ctx.varyingLocations` but it isn't part of their key. Checked with a scratch test: in one namespace, pipeline B (fragment takes only `b` at location 0) reuses pipeline A's vertex function with `b` at location 1; a fresh resolve gives location 0. Same code on main. Fix would be a slot (fresh location object per pipeline → a miss per pipeline for entry functions, which is correct).
- `ctx.languageKey` is still read by the null log generator for a DEV-only warning, which doesn't change cached code.
- `opts.generator` (test-only generator override) isn't part of the key.

## Perf (`node bench/perf.mjs`, Node medians of 3 processes)

- before (`perf-r4gen-before`): particles 0.254 ms, procedural 7.67 ms (runs 9.28 / 7.48 / 6.99, noisy, load avg ~6 from concurrent test runs)
- after (`perf-r4gen-after`): particles 0.267 ms, procedural 6.67 ms (6.66 / 6.66 / 6.68)
- after (`perf-r4gen-after2`): particles 0.166 ms, procedural 6.70 ms (6.72 / 6.73 / 6.65)

The before run isn't a usable baseline. After is within ~0.1 ms of the 6.4–6.6 ms quoted for this tree. Added per-miss work: one closure + tuple in `#collect`, one WeakMap lookup for the logging partition, one tuple per conversion cache miss.

## Hurdles

- Other engineers' files (`rawFn.test.ts`, `wgslFunctions.test.ts`) failed mid-edit in the first full run and passed on re-run.
- The buffer variant of the #3 test names the uniform `buffer_1` (the name `buffer` was reserved by the nested flattening), so the test matches `buffer\w*`.
