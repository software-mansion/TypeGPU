# Bundle size journal, second pass (since 4ea6b8c2b)

Tools in MY=<scratch>/tools:
- `an.mjs <repo> <out.json> --only a,b`: copy of the first pass's tool (esbuild + Rolldown, min/brotli, esbuild per-module bytes).
- `brcost.mjs <repo> resolve|data <out.json>`: marginal brotli per module of the esbuild bundle. The bundle is built with minified identifiers and syntax but not whitespace, split on esbuild's `// path` markers, and each region's whitespace is minified on its own. Cost = brotli(all) - brotli(all without the region). Noise is about ±150-250 B for modules that didn't change, so only modules with a real min delta count.
- `brdiff.mjs a b`, `diff.mjs a b <scenario>`: per-module diffs.
- `rdmods.mjs <repo> fn|f32|data <out>` (Rolldown per-module, each `//#region` minified alone), `rdregion.mjs <repo> <src> <regex>` (print one module's Rolldown output).
Worktrees at 4ea6b8c2b (`base`), main 26b847dc5 (`main`) and HEAD + my two files (`head`) were created under MY and removed at the end.

## Growth since the first diet (4ea6b8c2b -> 1a5c49429)

Data struct, esbuild: +1,381 min / +464 br (marginal brotli in parentheses)
- `tgsl/conversion.js` +594 min (+174 br): conversion cache (`getCachedConversion`, 3-level WeakMap) and `isIdentityConversion` fast path (perf commits d0dc1b47a, 1b61f4b49, 589e283e1).
- `data/wgsirNode.js` +355 (+135): schema-read replay for cached items (`holdsStruct`, `readFrame`, `readFrameId`, `schemaReadProbe`, the `frame` bookkeeping in the lazy getter), from the claims/cache-replay fix (1a5c49429).
- `core/function/callArguments.js` +331 (+67): new module (perf, be7b52b5c/7dad0aef9), partly offset by `dualImpl` -108 and `createCallableSchema` -72.
- `vectorImpl` +75, `irBuilders` +59, `symbols` +36 (`$transient`), the rest noise.

No new resolution-only module became reachable this time (unlike `stringifyType` in the first pass): `conversion.js` was already in main's data bundle (4,348 B), via `d.vec3f`/`d.f32` being dual/callable schemas (`dualImpl`/`callableSchema` -> `tryConvertSnippet`). The growth is resolution-time code added to modules that the schemas already import: the perf work landed in `conversion.ts`/`callArguments.ts`, the replay in `wgsirNode.ts`. Rolldown says the same for d.f32 (+771 conversion, +537 wgsirNode, +387 callArguments).

Resolve, esbuild: +7,987 min / +2,533 br (Rolldown +2,524 br)
| Feature | Modules | min | marginal br |
|---|---|---:|---:|
| Nested-resolve claims, cache replay, recursion per specialization, transient items | `resolutionCtx` +1,981, `target` +490, `namespace`/`probe`/`bindingUse` +108, `wgsirNode` +398 | ~2,980 | ~1,100 (783 + 186 + 135 + noise) |
| Flattener: claims, lowering hooks (fixed names, aliases, lowered enables), directive hoisting | `flattenWgsl` +1,898 | 1,898 | 693 |
| Raw token scanner | `rawTokens` +310 | 310 | 216 |
| Raw header struct binding, nested raw text search | `rawFnParts` +1,294 | 1,294 | 445 |
| Conversion cache, call dispatch | `conversion` +591, `callArguments` +331, `dualImpl` -109, `createCallableSchema` -73 | 740 | ~300 |
| Per-generator log caches | `logGenerator` +275, `jsPolyfills` +42 | 317 | ~250 |
| `$transient`, one `.$` proxy per resource | `makeDereferenceable` +85, `swizzle`/`valueProxyUtils`/`matrix`/`vectorImpl`/`types`/`symbols` ~+230 | ~315 | ~100 |
| Entry chunk (harness) | | +20 | |

tgpu.fn (Rolldown): +3,441 min / +1,142 br; `rawFnParts` +1,499, `rawTokens` +326, conversion/wgsirNode/callArguments as in data.

## Changes

### 1. Lazy node getter: one bookkeeping path (`data/wgsirNode.ts`)
The first access built the entry, reported a hinted node itself and returned; later accesses had a separate fast-path check. Now the first access stores the entry with frame -2 (no frame id) for hinted nodes and falls through to the common path, which reports it. Same reports, same order relative to the returned node, Smi field kept. Fast path does the same two comparisons as before.

### 2. One trace helper in `resolutionCtx.ts`
`traced(err, item)` replaces three copies of `err instanceof ResolutionError ? appendToTrace : new ResolutionError(err, [item])` (lazy, item, transient item).

| Entry | before (ir-final) | after (ir-diet-2) |
|---|---|---|
| resolve es | 329,369 / 82,445 | 329,222 / 82,392 |
| resolve rd | 199,028 / 51,887 | 198,881 / 51,903 |
| data es | 63,743 / 16,693 | 63,642 / 16,620 |
| data rd | 61,768 / 15,703 | 61,664 / 15,703 |
| all es | 360,752 / 89,061 | 360,605 / 89,055 |
| all rd | 355,841 / 85,855 | 355,694 / 85,781 |
| d.f32 rd | 23,534 / 7,194 | 23,430 / 7,153 |
| tgpu.fn rd | 56,535 / 16,146 | 56,431 / 16,105 |

## Rejected / not done
- Moving `holdsStruct` and frame ids out of `wgsirNode.ts` (a hook installed by resolution): ~150 B min in data bundles, but the getter is on every struct/array/ptr node read, and the fallback without the struct check reports every lazy schema per frame.
- Folding the seven `name = reserved ?? this.#nameGlobal(decl[n]); this.#names.set(decl, name)` in `flattenWgsl.nameOf` into one prologue (`declaresName`/`nameHintOf` already exist): ~250 B min, ~30 B brotli (repetition compresses), and the flattener is being edited by the reviewer's fixer.
- Moving `reserveFixedNames`, the lowered-enables filter and `aliasName` handling (lowering-only) into `parseWgsl.ts` behind hooks: ~400 B min / ~150 B brotli on the default path, but it needs the flattener's private `#takenNames` (rollback) exposed and touches two files under concurrent review.
- Sharing the rawExpr/rawStmt nested-part logic between `bindSpelledNames` and `rawTextMatches`: ~60 B min.
- `peekSlot` via `readSlot`: `readSlot` is the hot path.
- Error-string dedup: only six new messages since 4ea6b8c2b, none repeated.

## Tree-shake report (tsdown, namespace imports, `runTests.ts namespace --tsdown` in scratch worktrees)
- vs main (26b847dc5): 360 common tests, 355 bigger, 2 smaller, 3 unchanged, median +7.9%. tgpu.init 274,570 -> 296,011 (+7.8%), tgpu.resolve 174,673 -> 196,421 (+12.5%), tgpu.fn 49,931 -> 57,345 (+14.8%), d.f32 21,849 -> 24,243 (+11.0%), d.struct +7.9%, std.normalize +6.5%, d.unstruct 35,745 -> 4,017 (-88.8%), d.ptr*/d.atomic ~+99% (~935 -> ~1,865).
- vs merge-base: median +8.95% (first pass ended at +4.2%). vs the first pass's final tree: median +4.6%, mostly the conversion cache, `callArguments` and the schema-read replay, which every bundle with a dual/callable schema carries.

## Perf (perf.mjs, one run each, HEAD worktree vs this tree)
| Workload | before | after |
|---|---:|---:|
| Particles Node | 0.165 ms | 0.165 ms |
| Particles Bun | 0.122 | 0.125 |
| Procedural Node | 6.661 | 6.611 |
| Procedural Bun | 5.290 | 5.310 |
Same SHA-256 of the output (e734bc9d, a513eacf).

## Checks
`pnpm vitest run --project='!browser'`: 4,826 passed, 2 skipped. tsc clean. oxlint clean. oxfmt clean on src and tests (`--check packages/typegpu` also lists `dist/` files when a build is present, unrelated). `test:circular-deps` passes. Entry `.d.ts` (index, data, std, common) byte-identical before/after.
