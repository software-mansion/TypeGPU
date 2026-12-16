# Cache keys: varying locations and lazies × log generators

## 1. Varying locations

Root cause: `withVaryingLocations` set a plain field on the context (`_varyingLocations`), which vertex/fragment functions read in `[$resolve]` (`tgpuVertexFn.ts:188`, `tgpuFragmentFn.ts:218`). It wasn't part of any key, so a second render pipeline in the same namespace reused the first one's entry function with the first one's `@location`s.
The assignment only differs between pipelines when a fragment input has a custom location (`matchUpVaryingLocations` walks vertex outputs first, then fragment inputs), e.g. `a: d.location(1, d.vec4f)` puts `b` at 0, a plain fragment puts `a` at 0 and `b` at 1.

Fix: `varyingLocationsSlot` (`core/slot/internalSlots.ts`), its `areEqual` compares by `JSON.stringify` because every pipeline makes a fresh object. `withVaryingLocations` = `withSlots([[varyingLocationsSlot, locations]], cb)`, the getter reads `_itemStateStack.readSlot(varyingLocationsSlot)` (marks every item layer above as using it). Same assignment → hit (the third test), other assignment → miss and a new `vert_1`.

Tests (`tests/pipeline-resolution.test.ts`, 'varying locations in a shared namespace'): custom location first, custom location second (both failed before the fix with the stale vertex function omitted from the output and the fragment input at the other locations), same assignment reuses the vertex function, same pipeline again emits ''.

## 2. Lazies and log generators

First attempt at a repro (nested rootless `tgpu.resolve` in the lazy): the nested context has the null generator, so it misses the outer's logging partition for `h`, generates its own placeholder `h` and claims nothing. No leak.
Second: the nested resolve has the first root (via a pipeline of that root), the outer fn calls `h()` first, so the outer resolution with root A claims `h` and the nested resolve names it (`addRoot`), the lazy entry gets `h`'s log use (generator A, id 1) and `h` as a dep. A resolution with root B then hits the lazy entry and replays A's log use: B's `logResources.logIdToMeta` had `[2, 1]` (1 = A's `h`). The other root logs once beforehand so the ids don't collide (with collision the test passed before the fix).
Fix: `#store(key, instance, shared, partitions)` used by both items and lazies; `NamespaceInternal.loggingLazy` (lazies and items can't share the maps: a lazy is also an item key, `isLazy(item)` in `_getOrInstantiate`, with a ResolvedSnippet result). Lookup checks `memoizedLazy` then `loggingLazy.get(generator)`.
Test: `tests/resolve.test.ts` 'computes a lazy again for another root when its nested resolve named a helper that logs' → `[2]` now.

Seen while probing, not in scope: a nested resolution's own output text (when it emits a logging decl itself, i.e. no claim) carries log ids of its generator that the outer resolution's `logResources` never lists. Happens uncached too.

## Verification

- `pnpm vitest run --project='!browser'`: 360 files, 4,855 passed, 2 skipped (4 new tests).
- tsc clean, oxlint 0/0, oxfmt clean, circular deps clean.
- No existing test line changed (the only `-` line in tests is the `typegpu` import of resolve.test.ts, now with `type TgpuRoot`).

## Size

`bundle-cachekeys.json` vs `bundle-ir-diet-2.json` (cee5228f3, so it includes 51283e5fc and 5590740b8): esbuild resolve 82,392 → 82,727 brotli (+335), rolldown all 85,781 → 85,967 (+186).
Closest baseline without my change is `bundle-raw4-combined.json` (066456642 + the review-4 diff that became those commits): esbuild resolve +88 B minified, +10 B brotli; rolldown all −178 brotli (other trims landed in between, so not my change). My change alone: the slot + `areEqual` + `loggingLazy` + `#store` (which replaces the inline store in `_getOrInstantiate`).

`ir-report.html` shows as modified in the tree; not mine.
