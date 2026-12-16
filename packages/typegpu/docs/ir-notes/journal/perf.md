# Perf journal (IR pipeline)

Checkout: typegpu-ir-scaffold @ 3fab4db6f + uncommitted work of other agents.
Machine: shared with other agents, load average 6-7 during the whole session, two iOS simulator
`pairedsyncd` processes at ~70% CPU each.

## Setup

- Vitest baseline before any change (`pnpm vitest run --project='!browser'` in packages/typegpu):
  220 files, 3525 tests, all green.
- `perf.mjs --label ir-2` (harness): Particles Node 0.246 ms, Bun 0.311 ms; Procedural Node
  14.54 ms (run medians 15.8 / 18.4 / 11.7, 43% spread), Bun 14.74 ms (run medians 14.5 / 13.7 /
  22.6, 61% spread). Alloc 1.22 MB / 26.80 MB.
- Hurdle: the harness numbers are dominated by noise. Single processes come out bimodal (~10.5 ms
  or ~17-19 ms on Node, the slow mode probably a process stuck on efficiency cores while the
  machine is loaded). A 3-process median can't tell 5% apart. So for every decision I use my own
  scripts in `75847081.../scratchpad/prof`:
  - `build.mjs` bundles both workloads straight from `packages/typegpu/src` (same esbuild +
    unplugin-typegpu + production define as the harness, but no dist rebuild), optionally with
    timers injected around `generate()` and `target.flatten()` (`PHASES=1`, done in an esbuild
    onLoad hook, no source edit). `SUFFIX=-main` builds from the `main` worktree at 26b847dc5.
  - `run.mjs` warmup/samples like the harness, prints median, alloc/resolve, phase split, sha.
  - `ab.mjs` interleaves fresh processes of several bundles (ABAB..., order flipped each round)
    and reports the median of process medians. Same sha required.
- First interleaved A/B, main vs ir-2 (5 rounds): Procedural Node 10.74 vs 10.78 ms (parity),
  Bun 15.19 vs 14.03 ms (IR -7.6%). Alloc 28.34 vs 26.60 MB. The "42% slower" of ir-1 was noise.
- Phase split ir-2 Procedural: Node generation 9.71 ms, flattening 1.26 ms; Bun 13.12 / 0.94 ms.
  Generation is ~89% of the time, everything outside generate+flatten is noise-level.

## Profile (Node, procedural, --cpu-prof, 400 resolves)

Self time: GC 12.6%, `setSourceNode` 8.6% (WeakMap has+set for every expression snippet),
`_expressionImpl` 3.9%, `_statement` 2.8%, `getBestConversion` 2.4%, flattener `expr` 2.3%,
`#isTaken` 2.2%, `getSnippetById` 2.2%, `normalizeExternalsV2` 2.0%, `_getOrInstantiate` 2.0%.
Inclusive: generate 75%, flattenWgsl 9.4% (of all samples incl. warmup/idle).

Hurdle: the A/B baseline moves under me (other agents keep landing changes), so each batch of
experiments starts from a fresh `rsync` of `src` into `exp/base` and every variant is a patch
on top of that copy. Only winners are ported to the checkout, after checking with `cmp` that the
target file hasn't changed since the copy (when it had, I applied the same hunks with Edit).

`main` has the same `setSourceNode` WeakMap and the same conversion code, so they're shared
costs, but fixing them still widens the gap to `main` (which stays where it is).

## 1. setSourceNode (KEPT)

Every `_expression` result (and every converted argument) records its tinyest node in a module
WeakMap (`has` + `set`). Alternatives, Procedural, 6 interleaved rounds:

| variant | Node med | Bun med | note |
| --- | ---: | ---: | --- |
| base (WeakMap has+set) | 11.58 | 14.45 | |
| `sn-get`: WeakMap get+set | 11.79 (+1.8%) | 14.83 (+2.6%) | no better |
| `sn-prop`: field on SnippetImpl | 9.50 (-18%) | 13.68 (-5.3%) | KEPT |
| `sn-none`: no tracking at all | 9.88 (-15%) | 13.57 (-6.1%) | upper bound, loses error context |

The field costs nothing measurable vs no tracking at all, so the WeakMap was the whole cost
(V8 WeakMap writes go through ephemeron hash tables and add GC work).
Change: `src/data/snippet.ts` (`sourceNode` field on `SnippetImpl`, initialized in the constructor
so all snippets share one shape), `src/tgsl/stringifySnippet.ts` (`setSourceNode`/`getSourceNode`
use the field). Tests: same as before (only the new untracked `irPurity` console.log test fails,
it belongs to the agent removing raw nodes).

## 2. Re-profile after (1)

Self time is flat now: GC 10.4%, `_expressionImpl` 3.7%, `_statement` 3.4%, `getBestConversion`
3.1%, `pushItem` 2.9%, flattener `expr` 2.8%, `_getOrInstantiate` 2.6%, `#isTaken` 2.4%.
Allocation profile (sampling, incl. collected objects), 26 MB/resolve:
`findBestType` 2.6 MB, `Map` 2.0 MB (1.3 MB from `_getOrInstantiate`: `ProbeFrame` maps and
`slotToValueMap`), `Set` 1.75 MB, `tryConvertSnippet` 1.3 MB, `applyActionToSnippet` 0.7,
`convertToCommonType` 0.6, `unify` 0.5 (+ Sets from `[...new Set(...)]` in all three).
Flattener: 1.65 MB in total.
Bun profile (`bun --cpu-prof` works): 25% of self time attributed to the builtin `Array.prototype.map`
(JSC inlines the callbacks into it, so it's really "code running inside .map"): `strip2` (tinyest
`stripSourceMap`) 5.4%, `findBestType` 3.5%, `getBestConversion`/`convertToCommonType` ~4%.

## 3. Batch: conversion, probes, slot maps, global names

Node, 6 rounds, base = checkout after (1):

| variant | Node med | Node min | alloc | gen | flat |
| --- | ---: | ---: | ---: | ---: | ---: |
| base | 9.04 | 8.43 | 27.09 MB | 8.12 | 1.15 |
| `conv` | 8.83 (-2.3%) | 7.99 (-5.3%) | 25.02 MB | 8.01 | 1.17 |
| `probe` (lazy ProbeFrame maps) | 8.99 (-0.6%) | 8.18 | 26.22 MB | 8.13 | 1.20 |
| `slotmap` (shared empty slot map) | 9.55 (+5.6%, noisy) | 8.77 | 26.50 MB | 8.48 | 1.31 |
| `names` (suffix runs + reorder) | 8.79 (-2.8%) | 8.69 | 26.89 MB | 8.14 | 0.94 |
| `names-order` (reorder only) | 9.19 (+1.7%) | 8.48 | 26.98 MB | 8.23 | 1.10 |

Bun, 6 rounds:

| variant | Bun med | Bun min | gen | flat |
| --- | ---: | ---: | ---: | ---: |
| base | 13.53 | 13.12 | 12.62 | 0.92 |
| `conv` | 12.27 (-9.3%) | 11.67 (-11.1%) | 11.38 | 0.92 |
| `probe` | 13.52 (0%) | 13.24 | 12.59 | 0.94 |
| `slotmap` | 13.22 (-2.3%) | 13.15 | 12.38 | 0.85 |
| `names` | 13.14 (-2.9%) | 12.81 | 12.50 | 0.72 |

- `conv` KEPT (`src/tgsl/conversion.ts`): `findBestType` keeps only the best candidate's target
  and sum instead of a `details` array per candidate, then looks the (cached) ranks up again for
  the winner to build `actions` with a plain loop (no object spread, no `.map`, no `.some`).
  `getBestConversion`/`unifyStrict` dedupe target types with a small loop (`uniqueUndecorated`)
  instead of `[...new Set(x.map(undecorate))]`. -2.1 MB/resolve, Bun -9..-11%, Node -2..-5%.
- `names` KEPT (`src/wgsir/flattenWgsl.ts`, `#uniqueName`): the flattener (like the old
  `makeUniqueIdentifier`) retried `base`, `base_1`, `base_2`, ... from 1 for every declaration, so
  the n-th function with the same hint costs n lookups (the procedural shader has ~255 functions
  over ~10 hints). It now remembers, per base, the longest run `base_1..base_k` of names known to
  be global names, which are taken for good, and starts after it. Exact same names as before
  (indices skipped because of an open local aren't counted in the run). Also checks
  `takenGlobalNames` first in `#isTaken` (the likely hit). Flattening -18% Node, -21% Bun.
- `probe` REJECTED: -0.87 MB but no measurable time on either runtime.
- `slotmap` REJECTED: -0.6 MB, no measurable time, adds a helper.
- `names-order` alone: noise.

Note: the orchestrator committed (1) and `conv` in a87f7cd95/db655d150 while I was measuring.
Hurdle: a full test run in the middle of the session showed 172 failures. It was another agent's
half-written edit (the same files passed 30 s later, 226 files / 3632 tests green), so "as green
as before" has to be checked twice before blaming a change.

## 4. Batch: flattener alternatives and tryConvertSnippet (all REJECTED)

Base = checkout after (3). 6 interleaved rounds each runtime. The flattening phase is the number
that matters here, totals are within noise.

| variant | Node med | Node flat | Bun med | Bun flat |
| --- | ---: | ---: | ---: | ---: |
| base | 9.73 | 1.089 | 12.13 | 0.800 |
| `lines-join` (`#lines` pushes to an array, `join('')`) | 9.34 | 1.101 | 11.99 | 0.806 |
| `deferred-once` (`#withArgs` computes `isDeferred` once per arg) | 9.20 | 1.008 | 11.83 | 0.752 |
| `local-weak` (`#localNames` WeakMap instead of Map) | 9.05 | 1.009 | 12.11 | 0.813 |
| `local-prop` (local name in a symbol property on the decl node) | 9.27 | 1.014 | 12.01 | 0.805 |
| `tcs-same` (`tryConvertSnippet` returns the snippet itself when the type already matches) | 9.44 | 1.017 | 12.91 | 0.984 |

- `+=` vs array join: no difference (V8/JSC ropes make `+=` cheap), keep `+=`.
- Name lookups (Map/WeakMap/property on node): no difference, keep the Map (and no IR shape
  change).
- `deferred-once` is the only one that might be real (-6..-7% of flattening = ~0.05 ms), not worth
  the extra branches.
- `tcs-same`: no gain, and it would change which source node a shared snippet keeps.

## 5. Lazy `usedSlots` (REJECTED)

`pushItem` creates a `Set` for every item, cache hits included (2.9% self on Node). Creating it on
the first slot read: alloc 24.63 -> 24.53 MB, Node 9.82 -> 9.15 (noisy), Bun 11.82 -> 11.93.
Most items do read slots, so the Set is needed anyway. Not worth the `| undefined` in `ItemLayer`.

## 6. tinyest `stripSourceMap` (KEPT, in `packages/tinyest/src/sourceMapping.ts`)

`fnCore` strips the source map out of every function body on each resolve (the map itself is
discarded). The old `strip` used `item.map(strip)` and
`Object.fromEntries(Object.entries(obj).map(...))`. On Bun that showed up as 25% of self time in
the builtin `map` (callbacks inlined into it), 5.4% from `strip` alone. Prototypes, all in a copy of
`fnCore.ts`:

| variant | Node med | Node alloc | Bun med |
| --- | ---: | ---: | ---: |
| base | 9.66 / 10.28 / 9.17 (3 sessions) | 24.69 / 24.62 / 24.83 MB | 12.30 / 11.88 / 12.71 |
| `strip-cow`: copy-on-write, returns untouched subtrees as they are | 9.31 / 10.61 | 23.90 / 23.82 MB | 9.78 (-20.5%) / 9.54 (-19.7%) |
| `strip-loop`: plain `for` loops, `push` into new arrays/objects | 10.49 / 9.52 | 25.52 MB | 9.27 (-22.0%) / 10.22 (-19.6%) |
| `strip-slice`: `slice()` / `{...obj}`, then overwrite in place | 9.70 | 24.40 MB | 10.58 (-16.8%, min -19.2%) |

Node doesn't care (±5%, noise). On Bun every loop-based version is ~20% faster on the whole
resolve, so the cost was `.map`/`fromEntries` on JSC, not the copying. Copy-on-write would save
another 0.5 MB, but hands out the plugin's own AST objects (aliasing between resolves), so I kept
`strip-slice`: same semantics as before, fewer allocations than before, simplest code.
tinyest tests: 20/20; typegpu: 226 files / 3632 tests green (tinyest is consumed from `src` in
tests).

## 7. `.map` on hot paths (Bun)

After (6) Bun still attributes 19.6% of self time to `map`. The biggest callers: `dualImpl`'s
`$gpuCallable` (every std call), `createCallableSchema`, `convertToCommonType` (most expressions).

| variant | Bun med | Bun min | Bun gen | Node med |
| --- | ---: | ---: | ---: | ---: |
| base | 9.57 / 9.72 | 9.37 / 9.61 | 8.85 / 9.03 | 10.11 |
| `maps-ctc`: loops in `convertToCommonType` | 9.13 (-4.5%) / 9.20 (-5.4%) | 8.94 / 9.08 | 8.42 / 8.47 | 9.28 (noise) |
| `maps-dual`: loops in `dualImpl` `$gpuCallable` | 9.87 (+3.2%) | 9.24 | 9.03 | - |

- `maps-ctc` KEPT (`src/tgsl/conversion.ts`, `convertToCommonType`): one loop builds `types` and
  bails out on unknown types (was `.map` + `.some`), one loop applies the actions. Bun -5%
  (median and min agree in two sessions), Node neutral.
- `maps-dual` REJECTED: noise. So `.map` itself isn't uniformly slow on JSC, the
  `convertToCommonType` one was hot enough to matter, and `fromEntries`/`entries` in (6) were the
  bigger problem. Not worth a blanket "no .map" rule.
Hurdle: the next full test run failed to load every file, `flattenWgsl.ts` was mid-edit by its
owner (`#chain` used before being declared). Green 2 minutes later: 227 files / 3651 tests.

## 8. Final numbers

Harness `perf.mjs --label ir-3` (commit c46b9c5db + work in progress) was unusable for small
deltas again: Particles Node 0.358 ms (p90 0.645, slower than ir-2's 0.246, which can't be real:
the interleaved runs below show it faster), Bun Procedural run medians 10.15 / 20.41 / 14.71.
Load average was 6-7, with other agents' node processes at 100-180% CPU.

Interleaved, fresh processes, 8 rounds, same bundling as the harness (my `build.mjs` from `src`),
main = 26b847dc5, ir-2 = bundles built at the start of the session, final = 3a7bcf200 + WIP:

| workload | runtime | main | ir-2 | final | final vs main |
| --- | --- | ---: | ---: | ---: | ---: |
| Procedural | Node | 11.90 ms (28.30 MB) | 12.27 ms (26.54 MB) | 10.10 ms (25.35 MB) | -15% |
| Procedural | Bun | 15.18 ms | 15.35 ms | 9.64 ms | -37% |
| Particles | Node | 0.281 ms (0.99 MB) | 0.253 ms (0.90 MB) | 0.218 ms (0.93 MB) | -22% |
| Particles | Bun | 0.349 ms | 0.309 ms | 0.211 ms | -39% |

"final" also contains what other agents landed in between (raw node removal etc.), the per-change
tables above are what isolates my changes.

Phase split (final, mean per resolve, 5 rounds): Procedural Node 9.10 = generation 8.09 (89%) +
flattening 1.03 (11%); Bun 9.97 = 9.04 (91%) + 0.92 (9%). Particles Node 0.222 = 0.197 (89%) +
0.024 (11%); Bun 0.265 = 0.239 (90%) + 0.025 (9%). Everything else (context setup, module roots,
result object) is below the resolution of the measurement (<1%).
Inside generation (Node profile, % of all samples, generation = 76%): binary/assignment
expressions 27% inclusive, GC 12%, `accessProp` 8.4%, conversions (`convertToCommonType` +
`tryConvertSnippet`) ~8%, `getSnippetById` 3.9%, plugin metadata (`getFunctionMetadata` +
`normalizeMetadata`) 2.7%, `stripSourceMap` 2.2%, `rsnip`+`snip` 2.8%.

## 9. Bundle size

`bundle-size.mjs --label ir-2` (ran at 0205605df, so it's the end-of-session state):
resolve entry esbuild 310,025 -> 321,093 B min (+3.6%), brotli 74,523 -> 79,921 (+7.2%);
Rolldown 177,279 -> 190,796 (+7.6%), brotli +13.0%. Data entry +2.3..2.6% min. All exports
esbuild 342,541 -> 428,119 (+25%), brotli +36.8%; Rolldown +24.8% / +35.9%. Dist 925,764 ->
1,213,691 B (+31%).
Per-file (minified esbuild metafile, main vs IR): resolve gains `flattenWgsl.js` +15.1 KB,
`rawFnParts.js` +1.8 KB, `wgsirNode.js` +1.2 KB, `stringifySnippet.js` +1.0 KB (`describeNode`),
`moduleRoots.js` +0.7 KB, `tgpuSimulate.js` +0.7 KB (newly reachable from resolve),
`wgsir/index.js` +0.4 KB, `irBuilders.js` +0.3 KB; and loses `bufferRegion.js` -2.9 KB,
`resolveData.js` -2.3 KB, `wgslGenerator.js` -2.0 KB, `serializers.js` -2.0 KB,
`resolutionCtx.js` -1.4 KB, `std/numeric.js` -1.0 KB, `stitch.js` -0.3 KB. All exports add the
new targets: WGSL parser (`parse/*`, `parseWgsl`) ~25 KB, WASM (`wasm/*`, `flattenWasm`) ~25 KB,
JS (`flattenJs`, `js/*`) ~20 KB, `compileCpu` 3 KB.
Dead code: none provable. The string-era helpers (`stitch`, indentation, `makeUniqueIdentifier`,
`getDedented`) are already gone, no class method in `resolutionCtx.ts`/`wgslGenerator.ts` is
unreferenced, and the dist files no entry reaches are type-only modules (empty JS). I own none of
the files that grew, so I deleted nothing.
