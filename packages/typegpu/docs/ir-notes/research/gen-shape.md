# TypeGPU generation from tinyest to WGSIR

**Use one typed walk. Return the final IR tuple for ordinary expressions. Box only values that still need JS semantics.** Keep origin exceptions on bindings, ask about effects at decisions that need them, and patch the owning local on a write. Keep the existing IR contract. The [hybrid prototype](prototypes/hybrid.mjs) combines these choices with type hints and declarative builtins.

In a focused rerun, hybrid took **0.755 vs 0.834 ms on Node** and **0.637 vs 0.772 ms on Bun** per 255-function module against a snippet-style baseline. Node allocated **4,009,600 vs 5,086,335 bytes** (21% less). Its generator cost 1,754 vs 1,769 Brotli bytes. This is a choice about representation and complexity. Timing is noisy, and the 15-byte difference is negligible. These numbers measure synthetic generators only.

## Implementation recommendation

- Let `expr(ast, hint?)` return `Expr | Host`, with `Host = {js, schema?}` for slots, schemas, functions, captured objects and values whose JS identity or precision matters. Keep ordinary scalar literals as literal tuples when semantics permit. Preserve abstract types until a concrete context requires conversion. Never infer JS knowledge from WGSL constness. Use `expect(ast, t)` to check and coerce after the hint. Handle overloads bottom-up when the signature depends on operands. Fold once after conversion if the CPU implementation is eligible. Keep mode restoration and the missing-CPU fallback.
- Use `expr[1]` for ordinary type operations. Translate schemas at boundaries. Canonicalize simple types, preserve nominal struct identity, and retain an exact schema on a binding or exceptional value when it carries additional semantics. A reverse lookup cannot recover everything. In `data/ptr.ts`, implicit and explicit pointers deliberately share WGSL representation. Decorators also disappear from the type node. Do not retain TypeGPU schema graphs in modules handed to other targets.
- Keep lexical bindings and a `place(lhs)` helper that tracks root declaration, address space, access and writability through member/index/deref paths. Derive defaults from declarations. Store exceptions for argument aliases, omitted parameters, frozen values and implicit pointers on the binding or exceptional use. The same node may be used under different restrictions. Distinguish runtime indexing of frozen data from a WGSL constant, and a multi-lane swizzle read from a write to its base. Retag an eligible local on partial writes and address-taking that requires storage. Keep declarations mutable during construction, then publish readonly roots.
- Query `mayHaveEffects(expr)` at discard, reordering, duplication and short-circuit decisions **before** losing evaluation order. Stop at references, since reading a local does not replay its initializer. Combine operand effects with the operation’s own effect. Treat unknown calls and raw fragments conservatively. Cache reused expensive subtrees only if profiling warrants it. The fixture has shallow trees and few queries. Repeated recursive queries on a long chain can be quadratic.
- Give each exported std function a tree-shakeable descriptor such as `builtin("sin", floatShape, sameType, cpuSin, pure)`. Share matching, conversion, CPU folding and emission. Keep callbacks for dependent signatures, variadics, pointer builtins, textures and statements. Avoid a global registry that retains unused std exports. WGSL bodies suit actual shader helpers, ideally parsed at build time. Wrapping intrinsics in WGSL still needs host folding and effect policy.
- Use a numeric switch, lexical scope stack and one output array per block. Push directly, allowing helpers to emit temporaries in source order. Keep the tinyest site while checking, report expected/actual types and argument or field via the source map on failure. Use a generation-only origin map for diagnostics that must outlive the walk. Backends and tools continue to receive typed tuples, declaration identity and roots only.

## Main comparison

One operation generates one module. Cells show **modules/s** from reciprocal median batch time, followed by relative median absolute deviation of time. KiB is cumulative **Node allocation per module**, including transient objects. Min / Br is bundled minified / Brotli bytes. LOC counts nonblank formatted generator lines, excluding the imported parser. Each link opens the measured source.

| Variant | Node ops/s · MAD | Bun ops/s · MAD | KiB | Min / Br | LOC |
|---|---:|---:|---:|---:|---:|
| [snippets](prototypes/snippets.mjs) | 473 · 26% | 1427 · 15% | 4938 | 4150 / 1769 | 269 |
| [slim](prototypes/slim.mjs) | 469 · 30% | 1345 · 16% | 4902 | 3998 / 1720 | 260 |
| [reverse](prototypes/reverse.mjs) | 488 · 23% | 1581 · 11% | 3880 | 3958 / 1690 | 275 |
| [schema](prototypes/schema.mjs) | 389 · 27% | 1342 · 15% | 5389 | 3960 / 1666 | 280 |
| [properties](prototypes/properties.mjs) | 381 · 17% | 1101 · 10% | 4746 | 3799 / 1645 | 250 |
| [side](prototypes/side.mjs) | 286 · 20% | 685 · 10% | 6733 | 3846 / 1653 | 250 |
| [nodes](prototypes/nodes.mjs) | 548 · 23% | 1760 · 11% | 4013 | 3873 / 1634 | 272 |
| [host](prototypes/host.mjs) | 528 · 27% | 1587 · 13% | 3898 | 4095 / 1691 | 286 |
| [scalar](prototypes/scalar.mjs) | 550 · 21% | 1482 · 13% | 3847 | 4171 / 1710 | 286 |
| [closures](prototypes/closures.mjs) | 538 · 27% | 1484 · 17% | 3967 | 4025 / 1682 | 281 |
| [wgsl](prototypes/wgsl.mjs) | 542 · 22% | 1553 · 17% | 3945 | 27824 / 9566 | 289 |
| [hints](prototypes/hints.mjs) | 492 · 33% | 1651 · 15% | 3937 | 3889 / 1646 | 272 |
| [bound](prototypes/bound.mjs) | 351 · 17% | 932 · 10% | 6733 | 4383 / 1804 | 308 |
| [partial](prototypes/partial.mjs) | 336 · 16% | 937 · 12% | 6349 | 4511 / 1819 | 315 |
| [fold](prototypes/fold.mjs) | 512 · 20% | 1394 · 12% | 4054 | 4187 / 1749 | 287 |
| [effects](prototypes/effects.mjs) | 551 · 24% | 1504 · 14% | 4116 | 4039 / 1699 | 290 |
| [arrays](prototypes/arrays.mjs) | 532 · 26% | 1389 · 13% | 4217 | 3905 / 1643 | 273 |
| [builder](prototypes/builder.mjs) | 510 · 24% | 1548 · 15% | 4204 | 3944 / 1678 | 278 |
| [prescan](prototypes/prescan.mjs) | 477 · 27% | 1248 · 14% | 4469 | 4123 / 1714 | 308 |
| [demote](prototypes/demote.mjs) | 508 · 25% | 1428 · 17% | 3954 | 4086 / 1712 | 289 |
| [handlers](prototypes/handlers.mjs) | 585 · 24% | 1481 · 14% | 3881 | 3891 / 1638 | 270 |
| [visitor](prototypes/visitor.mjs) | 497 · 27% | 1545 · 15% | 3920 | 4046 / 1713 | 286 |

## Focused comparison

Same input, different process mix and load. Compare rows within this table. Control is a byte-for-byte copy of nodes imported separately.

| Variant | Node ops/s · MAD | Bun ops/s · MAD | KiB | Min / Br | LOC |
|---|---:|---:|---:|---:|---:|
| [nodes](prototypes/nodes.mjs) | 1325 · 21% | 1473 · 9% | 3939 | 3873 / 1634 | 272 |
| [control](prototypes/control.mjs) | 1338 · 17% | 1541 · 7% | 3972 | 3873 / 1634 | 272 |
| [hybrid](prototypes/hybrid.mjs) | 1324 · 20% | 1570 · 6% | 3916 | 4070 / 1754 | 279 |
| [snippets](prototypes/snippets.mjs) | 1199 · 18% | 1295 · 9% | 4967 | 4150 / 1769 | 269 |
| [slim](prototypes/slim.mjs) | 1220 · 18% | 1296 · 10% | 4940 | 3998 / 1720 | 260 |
| [hints](prototypes/hints.mjs) | 1305 · 24% | 1545 · 8% | 3921 | 3889 / 1646 | 272 |

Hybrid’s p10–p90 was 0.566–1.631 ms on Node and 0.567–0.774 ms on Bun. Snippets measured 0.670–1.819 and 0.671–0.956 ms respectively. Hybrid’s process medians were 4–11% lower on Node and 14–25% lower on Bun in the three matched runs. Identical copies differed by 1% and 5% in pooled median throughput and by up to 19% in individual process medians. Small rankings are inconclusive. The large Node change between tables also rules out comparing absolute speeds across runs.

## What varied and why

Unless specified, each alternative changes the nodes walker. Snippets and slim share one snippet implementation.

1. **nodes** — `[771, t, op, a, b]`. Typed tuples, immediate scalar folding, lazy origin/effects, generic builtin descriptors, one block array, retag on write. Smallest compressed generator here. Pure IR alone cannot express arbitrary JS captures.
2. **snippets** — `new Value(value, schema, origin, fx, known)`. Eager facts and per-builtin JS closures. Easy access to diagnostics and JS objects, at the cost of parallel type and value state. A simplified baseline, without the production resolution machinery.
3. **slim** — `std(name, values, site)`. Keeps snippets and swaps closures for descriptors. Reduces code slightly. The bulk of the allocations remain.
4. **reverse** — `schema = lookup.get(n[1])`. Straightforward for interned types. Adds lookup work and a partial inverse that needs explicit exceptions.
5. **schema** — `pending.push(n)`, then `n[1] = n[1].node`. Convenient for schema APIs. A patch list and a phase-dependent type slot complicate tools and cost memory. The final rewrite is timed.
6. **properties** — `n.origin = o`, `n.fx = fx`. Short and eager. Extra properties remain on arrays, are invisible to JSON array serialization and cannot vary by use. Slower on both engines.
7. **side** — `meta.set(n, {type, origin, fx})`. Keeps IR clean but requires a context and a record per node. High allocation and the slowest main row. This version also scopes helper closures to generation.
8. **host** — `{type, value} | Expr`. Delays all scalar materialization. A useful escape hatch for heavy folding, with extra branches in operators.
9. **scalar** — `number | Host | Expr`. Bare integer constants avoid some allocations. More tags and edge cases for minimal gain, particularly once abstract and concrete integers coexist.
10. **closures** — `dual(name, arity, signature, cpu)`. Shares the emitter, dispatches through JS closures on direct IR. Close on Node. Keep this flexibility for unusual signatures.
11. **wgsl** — `parseWgsl(source).roots`. Parses 15 concrete overload wrappers once at import, indexes signatures and instantiates their single builtin return. Warm timing excludes parsing. Bundling the actual parser costs 7,932 extra Brotli bytes versus nodes if otherwise unused. General inlining would need parameter substitution and evaluation-order handling.
12. **hints** — `convert(expr(e, t), t)`. Expected scalar types reach literals at known boundaries. Avoids rebuilding some integers. Useful for contextual objects and diagnostics even without a clear speed win.
13. **bound** — `block(lower(body))`. First resolves lexical names to untyped binding cells. Second walk types, folds and emits. Extra representation and source mapping burden. Worth considering for reusable analysis across specializations, untested here.
14. **partial** — `block(evaluate(body))`. Separate scalar evaluator rewrites tinyest before emission. Copies dynamic paths and duplicates typing logic. Even with extra foldable input it lost to immediate folding.
15. **fold** — `fold(expr(init))`. Builds typed subtrees and reduces them at statement boundaries, early enough for const selection. Adds traversal and temporaries. Cannot replace host decisions needed earlier in real shaders.
16. **effects** — `finish(block)`. Emits phony assignments then prunes pure discards. Struct order still needs an immediate check. A late pass alone loses the source order.
17. **arrays** — `out.push(...emit(s))`. Composes zero or many statements, but creates arrays for ordinary statements.
18. **builder** — `builder.emit(s)`. Centralizes insertion. A block object adds little for this workload. Use a thin helper if temporary insertion grows complex.
19. **prescan** — `scan(ast)` records written declaration sites with shadowing. Repeats scope logic and cannot predict all pointer escapes or pruned paths.
20. **demote** — `written.add(root)`, then convert unwritten vars to lets. Adds a set and recursive statement scan for a decision available at the write.
21. **handlers** — `handlers[k](e)`. Highest main Node median, no corresponding Bun win. Extra indirection and per-generation handler setup buy little.
22. **visitor** — `visitor.visit(e)` dispatches to per-kind methods. Organizes extension points, but adds routing and size without evidence of better throughput.
23. **hybrid** — `Expr | {js, schema}` plus `overrides?.get(decl)`. Hinted nodes for normal operands, a boxed captured vector and a lazy exception map for vector aliases of arguments. The alias exception is tested separately and absent on the timed path. The full production exception set remains to implement.

## Validation, limits and reproduction

- [Fixture](prototypes/fixture.mjs) uses tinyest tags and operand order, 255 functions, 318 helper calls, 2,835 emitted builtin calls over seven names, 765 mutable locals, 850 lets and 255 consts. Includes nested shadowing, partial writes, reversed struct fields, scalar/vector math, swizzles, explicit runtime i32-to-f32 materialization, if/else, for and while. Predeclared signatures and a balanced call tree simplify resolution.
- [Checks](check.mjs) compare SHA-256 of normalized IR with identity IDs for declarations and structs, and exact WGSL via a bundled copy of the checkout’s strict flattener. All 23 designs and control agreed on both engines for all three profiles. Mixed emitted 149,078 bytes, SHA-256 `70c75b6c70c1719eeff912d2479594581bc552843b84026e91f8b713e02eaebb`. Checks include use-site identity, surviving nested effects and rejection of argument writes, invalid overloads, reordered effects and escaped loop bindings. [Hashes and counts](node-checks.json) match Bun. Named array metadata is excluded from graph comparison.
- Two additional runs per engine for eight variants removed the foldable bias or added six foldable terms per function. In the latter, nodes / post-fold / AST evaluator took 2.39 / 2.91 / 3.89 ms on Node and 1.25 / 1.51 / 1.92 ms on Bun. Boxing scalar constants reduced allocation from 6,660 to 6,109 KiB there, with no speed win. [Full distributions and allocation ranges](summary.json) accompany raw run JSON.
- [Harness](run.mjs) used Apple M5 Pro, Node 26.15.0 and workspace Bun 1.4.5. Seeded shuffle every round, sequential fresh processes, alternating engine order. Main uses 3 processes per engine × 16 warmup and 33 timed batches of 4. Focus uses 3 × 24 warmup and 51 timed batches of 6. Results escape and root body length is consumed. GC counts. No flattening, fixture construction or imports in timing. Node allocation uses V8’s cumulative `total_allocated_bytes` after timing with forced GC before each of three shuffled sweeps of 12 generations per variant, median across processes and sweeps. Bun has no equivalent measurement here. [Sizes](sizes.mjs) use esbuild 0.25.12 browser ESM ES2022, Brotli 11, Prettier 3.9.5 at 100 columns. The parser and flattener are bundled scratch copies. The flattener is excluded from all sizes.
- **Hurdles.** Shared load and JIT state moved medians substantially. Heap deltas across GC cannot measure total allocations. Schema conversion is lossy, and a pure IR pass misses JS-only restrictions. The fixture uses simplified scalar promotion and JS arithmetic, fixed schemas, a captured vector field and conservative user-call effects. It omits arbitrary slots, actual pointers, resource resolution, vector CPU folding, deep trees, full diagnostics, GPU validation and transpiler cost. Equality is fixture-specific. The existing bench rebuilds the checkout, so it was left untouched. Its [recorded IR run](../../bench/results/perf-ir-2.json) measured 14.54 ms Node and 14.74 ms Bun for a different 255-function procedural **full resolve**. No end-to-end speedup can be inferred.

Run from this directory. The supplied prototypes include the parser. Set BUN to a Bun binary, ESBUILD to an esbuild binary and PRETTIER to the absolute Prettier index.mjs path.

```sh
node generate.mjs && node hybrid-gen.mjs
node check.mjs && "$BUN" check.mjs
node check.mjs --focus && "$BUN" check.mjs --focus
export BUN ESBUILD PRETTIER
sh run.sh && sh focus.sh
node sizes.mjs && node summary.mjs
```
