# Bundle size journal

Tools (in my scratchpad, MS=<scratch>):
- `node $MS/tools/an.mjs <repo> <out.json> [--build] [--only a,b]`: same three bench entries plus `allNoCpu` (everything but `unstable_compileToJs/Wasm`), `d.f32`, `d.unstruct`, `d.ptrFn`, `tgpu.fn`, `tgpu.init`; esbuild + Rolldown, min and brotli, esbuild per-module bytes.
- `node $MS/tools/rdmods.mjs <repo> <name> <src> <out.json>`: Rolldown per-module bytes (each region minified on its own, so it over-counts constants that the real bundle inlines).
- `node $MS/tools/diff.mjs a.json b.json <scenario>`: per-module diff.
- `$MS/base`: worktree at the merge-base a2754f0c8. `$MS/shadow`: worktree that `tools/sync.sh` fills with the current sources, used to build a "before" next to the shared checkout (other people's edits land while measuring, so before/after are built from the same snapshot). Both worktrees were removed at the end (`git worktree add --detach <dir> <rev>` + `pnpm install --frozen-lockfile` + `pnpm --filter tinyest build` to recreate); result JSONs are `$MS/*.json`, merge-base tree-shake results `$MS/ts-base-namespace.json`.

## ir-diet-0 (bench harness, current tree at c46b9c5db + WIP)

| Entry | Bundler | main min | main br | ir-diet-0 min | ir-diet-0 br |
|---|---|---:|---:|---:|---:|
| Resolve | esbuild | 310,025 | 74,523 | 320,447 | 79,432 |
| Resolve | Rolldown | 177,279 | 43,621 | 190,169 | 48,873 |
| Data struct | esbuild | 60,932 | 15,722 | 65,963 | 17,220 |
| Data struct | Rolldown | 58,347 | 14,659 | 63,500 | 16,150 |
| All exports | esbuild | 342,541 | 80,963 | 427,374 | 110,531 |
| All exports | Rolldown | 337,975 | 77,928 | 420,995 | 105,606 |

`all` includes the new `unstable_compileToJs`/`unstable_compileToWasm` exports (WGSL parser, JS and WASM targets). Without them (`allNoCpu`): esbuild 351,751 / 85,871, Rolldown 346,880 / 82,784, vs merge-base 338,755 / 79,827 and 334,276 / 76,959.

## Attribution (merge-base vs ir-diet-0, per module, min bytes)

Data struct / d.f32 (esbuild; Rolldown is the same story):
- `wgsir/flattenWgsl.js` +2,967 (Rolldown +3,475): only `stringifyType` -> `typeName`/`describeExpr`/`literal`, imported for error messages by `data/ref.ts`, `std/boolean.ts`, `std/bufferView.ts`, `tgsl/generationHelpers.ts`. main went through `ctx.resolve(schema).value` for those.
- `tgsl/stringifySnippet.js` +896 (Rolldown +1,065): `describeNode`, for snippets that hold IR. main printed `String(snippet.value)`.
- `data/wgsirNode.js` +284..818, `wgsir/index.js` +169 (`nodeOf`, `isType`, `isValueDecl`), `tgsl/irBuilders.js` +340: the IR itself, inherent (the codegen side of dual functions builds IR instead of template strings).
- `data/snippet.js` +166 (`rsnip`, `ResolvedSnippetImpl`), `data/matrix.js` +390, `data/ptr.js` +109, `numeric/conversion` ~+100 each: node fields and IR builders.
- `core/resolve/stitch.js` -257: gone.

tgpu.fn (Rolldown 48.5 -> 57.8 kB): flattenWgsl +3,475 (stringifyType again), `rawFnParts` +1,895 (raw WGSL functions with IR nodes in the text), `nameUtils` +1,711 (`bannedTokens`, the whole reserved word list: `fnCore.ts` checks entry argument names with `bannedTokens.has`, main asked `ctx.isIdentifierBanned`), stringifySnippet +1,065.

Resolve (esbuild, +13,658): `flattenWgsl` +15,179, `rawFnParts` +1,779, `wgsirNode` +882, `moduleRoots` +649, `wgsir/index` +441, `guardedComputeMain` +415, `irBuilders` +340, `irImplementation` +225; against `resolveData` -2,268, `consoleLog/serializers` -1,959, `wgslGenerator` -1,657, `resolutionCtx` -1,530, `std/numeric` -989, `std/packing` -416, `stitch` -257.

Suspects checked:
- `export * as wgsir` namespace: only `internal.ts` re-exports it; nothing in `src` imports `typegpu/~internal` or `internal.ts`. Every internal site imports `wgsir/index.ts` directly (`import * as wgsir`), and esbuild did inline the kinds (checked the unminified bundle: `[358, byteSize]`, `case 768:`).
- WGSL parser, JS/WASM targets, compileToJs/Wasm/compileCpu: not in the resolve, data, fn or init bundles. They are in `all` because they're exported from the main entry.

## Changes

### 1. Error-message spelling and reserved words go through the resolution context
`ResolutionCtx.describe(node)` and `ResolutionCtx.isIdentifierBanned(id)` (types.ts, resolutionCtx.ts). `stringifySnippet` asks `getResolutionCtx()?.describe(...)` for IR snippets; `data/ref.ts`, `std/boolean.ts`, `std/bufferView.ts`, `tgsl/generationHelpers.ts` call `ctx.describe(typeNodeOf(...))`; `fnCore.ts` calls `ctx.isIdentifierBanned`. Same pattern main used (`ctx.resolve(schema).value`, `ctx.isIdentifierBanned`).

| Entry | before es | after es | before rd | after rd |
|---|---|---|---|---|
| resolve | 321,075 / 79,556 | 321,151 / 79,722 | 190,807 / 49,136 | 190,867 / 49,126 |
| data | 66,277 / 17,315 | 62,362 / 16,229 | 63,808 / 16,262 | 59,868 / 15,174 |
| allNoCpu | 352,470 / 86,236 | 352,554 / 86,259 | 347,615 / 83,144 | 347,703 / 83,105 |
| d.f32 | 56,392 / 14,545 | 52,473 / 13,507 | 25,597 / 7,707 | 21,671 / 6,632 |
| tgpu.fn | 317,635 / 78,691 | 317,711 / 78,721 | 58,145 / 16,582 | 55,923 / 15,713 |

Tests: 4715 passed.

### 2. Table-driven type and attribute spelling in the flattener
`flattenWgsl.ts`: `scalarNames` / `textureNames` tables instead of two parallel switches (`scalarName` deleted, it was `typeName(type, undefined)` with extra steps), `attributeNames` + one generic `@name(args)` path instead of a case per attribute kind. -44 lines. Committed by the orchestrator in 2441a0ee9.

| Entry | before es | after es | before rd | after rd |
|---|---|---|---|---|
| resolve | 321,450 / 79,804 | 320,834 / 79,789 | 191,160 / 49,238 | 190,546 / 49,210 |
| allNoCpu | 352,853 / 86,230 | 352,237 / 86,305 | 347,996 / 83,134 | 347,386 / 83,178 |
| tgpu.init | 318,012 / 78,835 | 317,396 / 78,741 | 282,980 / 70,176 | 282,370 / 70,157 |

-616 B min everywhere the flattener is, brotli within noise (-94..+75). Switch cases that differ by one string compress to almost nothing, so this is a readability change that happens to save minified bytes, not brotli. Tests: 4721 passed.

### 3. `looseMemberSchema` without the vector schemas
`looseMemberSchema` moved from `data/vertexFormatData.ts` to `shared/vertexFormat.ts`, and maps a vertex attribute to a stand-in carrying `vertexFormatNode(format)`, a type node read off the format's name ('uint*' -> u32, 'sint*' -> i32, else f32; the count from `x<n>`, 4 for 'unorm10-10-10-2'). `tests/internal/vertexFormatNode.test.ts` checks it against `formatToWGSLType` for all 41 formats. `unstruct.ts`, `disarray.ts`, `attributes.ts` import it from the new place.

Why the old one was expensive: `vertexFormatData.ts` has module-level side effects (`defineLazyWgsirNode(TgpuVertexFormatDataImpl.prototype, ...)`, `new Set(Object.keys(formatToWGSLType))`), so importing anything from it keeps `formatToWGSLType`, which references every vector schema with their codegen.

| Entry | before es | after es | before rd | after rd |
|---|---|---|---|---|
| d.unstruct | 55,135 / 14,184 | 53,763 / 13,876 | 30,890 / 8,422 | 3,741 / 1,394 |
| resolve | 321,201 / 79,815 | 321,372 / 79,896 | 190,903 / 49,288 | 191,077 / 49,366 |
| data | 62,362 / 16,229 | 62,362 / 16,229 | 59,868 / 15,174 | 59,868 / 15,174 |

Resolve pays +171 B min / +78 B brotli for `vertexFormatNode` (`formatToWGSLType` is still there for vertex inputs and compiled IO). Tests: 4731 passed. `test:circular-deps` fails on `typegpu-gl/src/glsl/storageTextures.ts -> flattener.ts -> builtins.ts` (new GL file, not mine).

### 4. Raw function headers spell types through the context
`core/function/rawFnParts.ts`: `describeMarked`, `typeParts` and `checkAndReturnType` take the `ctx` and spell types with `ctx.describe(type)` (private `compactType`), instead of importing `stringifyType`. `fnCore.ts` passes `ctx` (it's in `resolve(ctx)` already). Without this, every bundle with `fnCore` (`tgpu.fn`, `computeFn`, `vertexFn`, `fragmentFn`, ...) carried the flattener's type printer.

| Entry | before es | after es | before rd | after rd |
|---|---|---|---|---|
| tgpu.fn | 317,932 / 78,884 | 317,942 / 79,039 | 55,890 / 15,797 | 53,094 / 15,004 |
| resolve | 321,372 / 79,896 | 321,382 / 79,912 | 191,077 / 49,366 | 191,087 / 49,363 |
| allNoCpu | 352,750 / 86,450 | 352,760 / 86,409 | 347,889 / 83,326 | 347,899 / 83,312 |

(esbuild's `tgpu.fn` keeps the whole library either way, `tgpu` is a namespace object it can't shake.) Tests: 4731 passed.

## Brotli attribution of the resolve bundle (Rolldown, merge-base vs after change 2)
Marginal cost = brotli(minified bundle) - brotli(minified bundle without that module's code), `tools/brcost.mjs`. Modules under ~100 B are noise (+-150 B from context alone).
- `wgsir/flattenWgsl` +4,341 (14,737 min). By function (`tools/brfn.mjs`, overlapping): statements 534, `typeName` 435, `nameOf` 420, `expr` 382, naming (`#uniqueName`, `#isTaken`, `#openLocal`, `#closeLocals`, `#nameGlobal`, suffix runs) ~730, `literal` 201, `attributes` 199, `#switch` 186, `#fn` 165, `#chain`+`chainedOperand` (stack safety) ~300. What exists only to reproduce the old text and name order: `fitsBare`/`needsParens`/`binaryLevels` (the `bare` flags) ~350, `isDeferred` and the deferred orderings in binary/index/assign/let/switch ~250, `compactSignature`, block comments, the trailing `return;` drop ~60, commit/rollback 170: about 800 B brotli together.
- `core/function/rawFnParts` +632, `tgsl/stringifySnippet` (`describeNode`) +329, `data/wgsirNode` +312, `core/resolve/moduleRoots` +228, `core/function/irImplementation` +190, `tgsl/consoleLog/serializers` +280 (-1,991 min: IR-building code is shorter than the WGSL it replaced but compresses worse), `data/texture` +179.
- Gone or smaller: `core/resolve/resolveData` -490, `resolutionCtx` -286, `tgsl/wgslGenerator` -253 (-1,871 min).
The generator is the same size as before (43.3 kB unminified on both sides, `tools/fnsizes.mjs` per method): formatting was a small part of it, the bulk is the tinyest interpreter, type checks and error messages, which the IR doesn't change.

## Rejected
- Shorter internal error messages in the flattener ("Not a statement: ...", "Internal error, ... referenced before its declaration", the frexp/f16 messages): ~600 B min / ~300 B brotli. Readability of failures is worth more.
- `describeNode` printing through the flattener (one expression printer instead of two): ~1 kB min / ~330 B brotli in resolve bundles, but the flattener's `expr` names and emits declarations as it goes, so it would need a stateless mode threaded through the hot path.
- Shared literal nodes in the matrix helpers (`lit(0)` once): ~100 B min, nothing in brotli.
- Moving `unstable_compileToJs`/`unstable_compileToWasm` off the main entry: the whole `all` regression (+74.6 kB min / +24.8 kB brotli esbuild), but it changes the public API. Recommendation below.
- Nodes computed by a resolve-only `typeNodeOf` (WeakMap cache) instead of `'~wgsir'` getters installed by every schema module: est. -1.1 kB min / -0.45 kB brotli for data bundles, back to merge-base for `d.ptr*`/`d.atomic`/`d.unstruct`. It contradicts `docs/ir.md` ("Schemas expose their node under '~wgsir'") and collides with the in-flight struct node refresh in `wgsirNode.ts`, so it's a recommendation, not a change.

## Concurrent regressions seen while measuring
- `looseMemberSchema` (review fix in `data/vertexFormatData.ts`, imported by `unstruct.ts`, `disarray.ts`, `attributes.ts`): `formatToWGSLType` references every vector schema, so `d.unstruct` alone went from 3,135 to 30,890 B (Rolldown, 8.4 kB brotli). Fixed by change 3.
- `defineLazyWgsirNode` with per-resolution generations (review fix, 0205605df): `data/wgsirNode.js` in data bundles went from 818 to 1,132 B (esbuild), `d.ptrFn` from 1,291 to 1,593 B (Rolldown). Rolldown folds `currentGeneration` to 0 when `startGeneration` isn't bundled, esbuild doesn't.

## Final (ir-diet-final, bench harness, b195bbdfc + change 4 uncommitted + others' WIP)

| Entry | Bundler | main | merge-base | ir-diet-0 | ir-diet-final | final vs main |
|---|---|---:|---:|---:|---:|---:|
| Resolve | esbuild | 310,025 / 74,523 | 306,789 / 73,427 | 320,447 / 79,432 | 321,382 / 79,912 | +11,357 / +5,389 |
| Resolve | Rolldown | 177,279 / 43,621 | 176,794 / 43,476 | 190,169 / 48,873 | 191,087 / 49,363 | +13,808 / +5,742 |
| Data struct | esbuild | 60,932 / 15,722 | 60,042 / 15,484 | 65,963 / 17,220 | 62,362 / 16,229 | +1,430 / +507 |
| Data struct | Rolldown | 58,347 / 14,659 | 57,714 / 14,476 | 63,500 / 16,150 | 59,868 / 15,174 | +1,521 / +515 |
| All exports | esbuild | 342,541 / 80,963 | 338,755 / 79,746 | 427,374 / 110,531 | 428,383 / 111,000 | +85,842 / +30,037 |
| All exports | Rolldown | 337,975 / 77,928 | 334,276 / 76,959 | 420,995 / 105,606 | 422,014 / 106,034 | +84,039 / +28,106 |
| All but compileTo* | esbuild | | 338,755 / 79,827 | 351,751 / 85,871 | 352,760 / 86,409 | +14,005 / +6,582 vs merge-base |
| All but compileTo* | Rolldown | | 334,276 / 76,959 | 346,880 / 82,784 | 347,899 / 83,312 | +13,623 / +6,353 vs merge-base |

Resolve went up between ir-diet-0 and final although my changes took 359-370 B off it: the commits in between (review fixes, perf work, flattener robustness) added ~1.3 kB (Rolldown).

Tree-shake report (tsdown, namespace imports, vs merge-base): 336 bigger, 2 smaller, 22 unchanged, median +4.2% (was +13.6%). tgpu.init 273,584 -> 288,211 (+5.3%, was +3.8% at the release check: concurrent growth), tgpu.resolve +8.3%, tgpu.fn 49,379 -> 54,006 (+9.4%, was +17.9%), d.f32 21,400 -> 22,483 (+5.1%, was +21.5%), d.unstruct 1,827 -> 3,741 (+104.8%, was +71.6%, peaked at 30,890 with the concurrent `looseMemberSchema`), d.struct +4.7%, d.ptr* / d.atomic ~+63% (976 -> 1,593: the lazy node getter, half of it the per-resolution struct refresh). Full table: `$MS/ts-compare-final.md`.

Checks: `pnpm vitest run --project='!browser'` 4731 passed; tsc clean; entry `.d.ts` (index, data, std, common) identical to the merge-base; `test:circular-deps` fails only on the GL cycle above.
