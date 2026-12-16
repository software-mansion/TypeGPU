# Lean generation journal

Worktree `<repo>`, branch `ir-lean-generation`, starting
commit 2441a0ee9. Scripts: `<scratch>/prof`
(copies of the previous engineer's `build.mjs`/`run.mjs`/`ab.mjs`, plus `snap.sh <name>` = rsync the
worktree's typegpu + tinyest `src` into `exp/<name>` and build both workloads, `count.mjs` = instrumented
snippet/instantiation counts, `alloc.mjs` = sampling allocation profile incl. collected objects).
tinyest is bundled from `src` (not `dist`). Machine shared, load average 6-9 throughout.

Pre-existing at the start commit (not mine): `tests/internal/flattenWgsl.test.ts` has a stray `});` at line
1670, so tsc reports 2 errors there and vitest fails to load that one file. oxfmt flags
`resolutionCtx.ts`, `wgslGenerator.ts`, `flattenWgsl.ts` already at HEAD (line 545 of resolutionCtx etc.).
"Green" below means: everything else passes.

## 0. Baseline profile (start commit, Procedural, Node)

Run: 8.95 ms median, generation 8.09 ms, flattening 1.00 ms, 25.3 MB/resolve.
CPU (400 resolves, 100 µs sampling): GC 14.8% self. Inclusive: generate 75%, `_binaryOrAssignmentExpression`
25%, dualImpl `$gpuCallable` 14%, `resolveSnippet` 11.7%, `exprOf` 11%, `accessProp` 8.4%, flattener 8.3%,
the workload's own comptime code (creates 255 fresh `tgpu.fn`s per resolve: `createGenericFn`,
`normalizeExternalsV2`, `setName`, `getFunctionMetadata`, `stripSourceMap`) ~7-8%.

Allocation (sampling, collected objects included, `--no-turbo-inlining` for exact sites):
conversions ~4 MB (findBestType 1.26, convertToCommonType 1.10, uniqueUndecorated 0.89, tryConvertSnippet
0.45, unify 0.33), Maps 1.96 MB (1.31 from `_getOrInstantiate`, 0.36 from block scopes), Sets 0.73 MB,
snippets ~1.7 MB (ResolvedSnippetImpl 0.86, snip 0.64, withDataType 0.23), dualImpl 1.06 MB + std signatures
0.84 MB, stripSourceMap 0.63 MB, `_expressionImpl` 1.19 MB (closures/arrays in calls), flattener ~1.5 MB.

Counts per resolve (instrumented): **29,983 snippets**: rsnip 12,041, snip 10,619, withDataType 5,583
(5,016 of them in `tryConvertSnippet` when the type already matches, i.e. pure copies), withSideEffects
1,457. Sites: `resolveSnippet` re-wrap 3,727, `coerceToSnippet` 2,872, dualImpl results 1,844,
`numericLiteral` 1,552, literal snippets 2,285, `accessProp` 1,292, swizzle `$resolve` 1,292.

`_getOrInstantiate` calls per resolve: 2,370, of which **~2,100 are per-use values that can never hit the
cache**: Swizzle 1,292, value proxies (`layout.$.x`) 450, vector instances ~300 (65 hits), RefOperator 64.
Each allocated a ProbeFrame (2 Maps), a slot map, a used-slots Set, an instances array, a record, and an
entry in `memoizedResolves`.

Procedural note: every resolve calls comptime functions that create brand-new `tgpu.fn`s with a fresh
inline AST literal and metadata object (that's how the plugin emits it), so per-metadata caching of
stripped ASTs / normalized externals cannot help this workload at all (only Particles-like static code).

## 1. Transient values skip memoization (KEPT, 47d29617f)

`$transient` symbol on Swizzle, value proxies, VecBase, MatBase, RefOperator, ArrayExpression;
`resolve()` calls `$resolve` directly for them (same ResolutionError trace wrapping). Same sha.

| | start | transient |
| --- | ---: | ---: |
| Procedural Node (6 rounds) | 8.867 | 8.318 (-6.2%), min -5.7% |
| Procedural Bun | 9.258 | 8.837 (-4.5%), min -3.4% |
| Procedural alloc | 25.23 MB | 23.70 MB (-6.1%) |
| Particles Node | 0.227 | 0.211 (-6.8%) |
| Particles Bun | 0.208 | 0.201 (-3.4%) |
| Particles alloc | 0.87 MB | 0.83 MB |

The first A/B of this (6 rounds, run while I was profiling in parallel) had bimodal 8/13 ms processes;
lesson: nothing else of mine runs during an A/B. Batch 1 below is the clean one.

## 2. Identity conversions (KEPT, 592ce153d)

`tryConvertSnippet` returned `withDataType(target, snippet)` (a copy) when the type already matched: 5,016
copies per resolve. `convertToCommonType` and `unify` ran the full search (target list, unique list, an
action object per operand, result object, copies) for operands that all share one type. Now: return the
input when the types are identical and undecorated and the only target (if any) is that type. The
previous engineer's `tcs-same` (only the first part) measured no gain on its own; together with the other
two it's -1.35 MB. On the source-node concern: the returned snippet keeps its own (first-wins) source
node, which is what an unconverted use shows anyway; no test changed.

## 3. exprOf without re-wrapping (KEPT, 2f2a6838d)

`exprOf` = `resolveSnippet(s).value`, and `resolveSnippet` wraps what `resolve()` returns in another
snippet: ~3,900 throwaway snippets. Now `isResolved(s) ? s.value : ctx.resolve(s.value, s.dataType).value`.

## 4. Conversion cache (KEPT, 61f3de63e)

`getBestConversion` for 1-2 types with no or one target is cached in nested WeakMaps (shared read-only
result, `null` = no conversion). Ranks were already cached per pair, this removes the candidate lists,
actions and result objects per call.

### Batch 1: interleaved, 8 rounds Procedural / 6 rounds Particles, fresh processes, load ~6

| bundle | Proc Node | Proc Bun | Proc alloc | Proc gen (Node) | Part Node | Part Bun | Part alloc |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| start | 8.617 | 9.023 | 25.38 MB | 7.875 | 0.208 | 0.207 | 0.89 MB |
| 1 transient | 8.049 (-6.6%) | 8.578 (-4.9%) | 23.56 | 7.415 | 0.206 (-1.2%) | 0.201 (-2.9%) | 0.83 |
| 2 identity conv | 8.052 (-6.6%) | 8.330 (-7.7%) | 22.16 | 7.339 | 0.204 (-2.2%) | 0.201 (-2.9%) | 0.79 |
| 3 exprOf | 7.805 (-9.4%) | 8.220 (-8.9%) | 21.89 | 7.107 | 0.200 (-4.3%) | 0.192 (-7.5%) | 0.82 |
| 4 conv cache | 7.783 (-9.7%) | 8.088 (-10.4%) | 20.84 | 7.125 | 0.197 (-5.8%) | 0.195 (-6.0%) | 0.82 |

Mins agree with medians within ~1%. Step 2 alone is time-neutral on Node (allocation only), step 3 is
the clearest single time win after step 1.

## 5. Call dispatch without per-call lists/closures (KEPT, e6a1a14ce)

dualImpl/callableSchema: four `.map`/`.every`/`.some` passes per call replaced by loops (helpers
`argDataTypes`, `comptimeValues`, `anySideEffects` exported from dualImpl.ts and reused by
callableSchema); callableSchema copied every result via `noSideEffects` even when the flag was already
false; `supportedLogOps().includes(callee)` built a 6-element array per call (0.22 MB/resolve) - now
`isSupportedLogOp` compares against the current `console` methods (still looked up per call, they can be
replaced); `makeBinarySignature` allocated a `fail` closure per operator, now a module function.
Alloc 20.84 -> 20.21 MB.

## 6. Pre-sized arrays (KEPT, cc8574480)

Surprise from step 5: replacing `.map` by `[]` + `push` *increased* some sites' allocation
(`argDataTypes` 0.63 MB). V8 gives an empty array's first push a 17-slot backing store
(`new_capacity = old + old/2 + 16`), while `.map`/literals allocate the exact length. These lists hold
1-4 elements. `new Array(n)` + index writes for the argument/type/value lists in dualImpl,
callableSchema, `convertToCommonType` (the previous engineer's loops had the same issue) and
`exprsOf` (counts first). Alloc 20.21 -> 18.76 MB. Lesson for the from-scratch design: small lists
on hot paths should be literals or pre-sized.

## 7. Vector instance resolve (KEPT, 04dda5c4b)

After step 6 the CPU profile showed `VecBase[$resolve]` at 3.1% self (5.9% incl.): `this.every()` twice
and `this.map()` on the vector itself. Vector components are prototype getters over holes
(`super(2)` + `e0`/`e1` fields), and `map` creates its result through Array species, i.e. another
`Vec2` instance. Components are now read once into a plain array. Also `Array.from({length})` ->
`new Array(n)` in the vector constructor's CPU path (used ~300x per resolve by comptime vector math).
Local run: 7.72 -> 7.31 ms, 18.76 -> 18.26 MB.

### Batch 2: interleaved, 8 rounds Procedural, fresh processes

| bundle | Proc Node | Proc Bun | Proc alloc | gen Node | gen Bun |
| --- | ---: | ---: | ---: | ---: | ---: |
| start | 8.665 | 9.406 | 25.30 MB | 7.852 | 8.602 |
| 4 conv cache | -10.9% | -14.0% | 20.87 | | |
| 5 dispatch | -12.4% | -25.0% | 20.45 | | |
| 6 presize | -11.9% | -22.2% | 18.70 | | |
| 7 vecres | 7.291 (-15.9%, min -12.5%) | 6.064 (-35.5%) | 18.34 | 6.727 | 5.527 |

Particles at step 7: Node 0.191 (-10.6%), Bun 0.144 (-30.9%), alloc 0.96 -> 0.73 MB.
Bun gains far more from steps 5 and 7 than Node: JSC's `.map`/`.every` with closures and Array-subclass
species construction are much slower than V8's.

## 8. One `.$` proxy per resource (KEPT, b6608abcf)

`layout.$.x` / `buffer.$` went through `makeDereferenceable`, which built a new Proxy (and target)
on every access, and that proxy then went through `_getOrInstantiate` as a fresh item (451 per
resolve). Now a WeakMap per `makeDereferenceable` call returns the same proxy per resource, and the
proxy target is `$transient` (it resolves to the resource, which is memoized on its own).
Alloc 18.3 -> 17.0 MB.

## 9. `$name` probe on value proxies (KEPT, 69879eca4)

`accessProp`'s `isNamable` check reads `$name` on the proxy, which fell through to the generic
property-access path and built a whole access snippet just to answer "no". The `get` trap now
returns `undefined` for `$name` right away. Local: 6.65 ms, gen 5.85 ms.

## 10. Conversions to fixed target lists cached (KEPT, 845a64f5c)

Counting uncached `computeBestConversion` calls after step 9: 956/resolve from index access
(`[u32, i32]` literal per access), 301 from std signatures that restrict to module-level lists
(`anyFloat` etc., 9 types), 28 three-type unifies, 64 cache misses. The cache now keys a list of
targets by identity and index access uses a module-level list. Interleaved 6 rounds vs step 9:
Bun -3.4% (min -3.0%), Node noise (min -3.1%), alloc 17.05 -> 16.44 MB. Same output hash.

## Final interleaved A/B (8 rounds, fresh processes, each bundle alternating; load avg ~6)

Median of per-process medians, ms per resolve (Δ vs start). All bundles produce the same output hash
(Procedural a513eacfbfc5, Particles e734bc9db010), main included.

| bundle | Proc Node | Proc Bun | Proc alloc | Part Node | Part Bun | Part alloc |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| start 2441a0ee9 | 8.764 | 9.579 | 25.22 MB | 0.237 | 0.205 | 0.87 MB |
| 1 transient 47d29617f | -1.2% | -5.2% | 23.63 | -3.8% | -1.9% | 0.83 |
| 2 identity conv 592ce153d | -0.5% | -5.7% | 22.09 | -9.1% | -3.9% | 0.81 |
| 3 exprOf 2f2a6838d | -2.5% | -7.7% | 21.96 | -9.1% | -6.6% | 0.82 |
| 4 conv cache 61f3de63e | -5.9% | -9.4% | 20.86 | -5.7% | -5.6% | 0.78 |
| 5 dispatch e6a1a14ce | -2.2% | -22.2% | 20.41 | -7.4% | -14.1% | 0.77 |
| 6 presize cc8574480 | -4.6% | -19.9% | 18.80 | -10.3% | -13.4% | 0.72 |
| 7 vecres 04dda5c4b | -17.0% | -29.7% | 18.33 | -12.9% | -33.3% | 0.68 |
| 8 deref b6608abcf | -23.8% | -34.5% | 17.12 | -19.4% | -35.8% | 0.69 |
| 9 noname 69879eca4 | -23.5% | -35.9% | 16.95 | -21.1% | -38.9% | 0.63 |
| 10 idxconv 845a64f5c | **6.410 (-26.9%)** | **5.891 (-38.5%)** | **16.50 (-34.6%)** | **0.180 (-24.1%)** | **0.121 (-40.9%)** | 0.66 (-24%) |
| main 26b847dc5 | 10.881 (+24.2%) | 20.090 (+110%, bimodal; min 15.05) | 28.29 | 0.320 (+35%) | 0.335 (+63%) | 1.00 |

Mins tell the same story (final: Node -24.7%, Bun -38.1% Procedural; -23.4% / -40.8% Particles).
Node medians of steps 1-6 sit in the noise of a few 10-15 ms outlier processes; the mins of batch 1/2
are the better per-step guide. Final vs main: Procedural Node -41%, Bun -71%; Particles -44% / -64%.

Generation alone (phase-split bundles, 6 rounds): Node gen 7.883 -> 5.615 ms (-28.8%), flatten
0.934 -> 0.788; Bun gen 9.038 -> 4.885 ms (-46.0%), flatten 0.792 -> 0.538. Flattening code is untouched;
its drop is less GC pressure.

## Allocation attribution after (Procedural, sampled, self, per resolve: 15.32 MB vs 23.89 at start)

`_expressionImpl` 1.18, `_statement` 0.90, Map 0.80 (was 1.96), std impl 0.64 (was 1.10), `strip` 0.63,
`_block` 0.50, flattener `expr` 0.49, `resolve` 0.49, `getFunctionMetadata` 0.37, Set 0.33 (was 0.74).
Gone from the top: `convertToCommonType` 1.65, `findBestType` 1.26, `_getOrInstantiate` 0.77,
`applyActionToSnippet` 0.67, `unify` 0.56, proxy `get` 0.57.
All snippet constructors together (snip, rsnip, numericLiteralToSnippet, coerceToSnippet, the share of
tryConvertSnippet/getSnippetById that is wrappers): ~0.85 MB, ~5.5%.

## Where the remaining time goes (Node CPU profile, 100 µs sampling, Procedural, inclusive)

generate 75.5%, flatten 11.9%, GC 10.0% (was 14.8%). Inside generation: std call implementations 10.4%,
`accessProp` 6.4%, `getSnippetById` 5.1% (block-scope Map walk), `convertToCommonType` 4.1%,
`getFunctionMetadata` + `normalizeExternalsV2` + `strip` ~9% (per-fn AST normalization; the workload
makes 255 fresh `tgpu.fn`s per resolve, so this is per-function setup, not per-node), `createGenericFn`
3.0%, snippet construction (snip + rsnip + ResolvedSnippetImpl) ~4%. Self time is flat: no function
above 5% except GC.

## Tried and not kept

- `[]` + `push` for per-call lists: raised allocation (17-slot first backing store); replaced by
  pre-sizing (step 6).
- Per-metadata AST caching: can't help Procedural (fresh AST literals and metadata per function).
- Typing the value-proxy target as `TransientResolvable`: its handler is shared with textures and
  `makeDereferenceable`; kept the flag on the literals only.
- "Bare IR nodes instead of snippet wrappers": not started (orchestrator request). Ceiling from the
  profiles above: ~5.5% allocation and ~4% CPU for the wrapper objects themselves, plus a share of the
  10% GC. The conversion layer around them (`convertToCommonType`/`tryConvertSnippet`, ~6% CPU) would
  have to be redesigned with it to get more than that.
