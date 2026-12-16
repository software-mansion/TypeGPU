# WGSIR shape microbenchmarks

68 standalone variants. Each time cell gives **build / flatten** in milliseconds per module. Heap cells give **Node / Bun** retained KiB per module. Min / Br gives esbuild-minified / Brotli bytes of the builder and WGSL-like flattener. Lower is better. Click a design for its source.

## Workload and confidence

- Source baseline 7036dcd12, macOS 27.3 (26C5047e), Darwin 27.3.0 arm64, Apple M5 Pro, 15 logical CPUs, 48 GiB. Node v26.15.0, V8 14.6.202.34-node.58, Bun 1.3.13, esbuild 0.25.12.
- One root, 200 functions in a balanced call tree with shared edges, 8,399 statements counting nested bodies but excluding for headers, 17,599 non-reference expression nodes, 4,000 parameter/local bindings, one struct, a const and a private global. Includes vector math, swizzles, construction, six builtins, if/else, loops, writes and repeat hints. The generator already knows result types. No parsing, resolution, device calls or shader validation.
- Both runtimes passed [equivalence checks](check.mjs) on every variant. They compare normalized output including use sites, declaration order, scope collisions, reserved tokens and repeat emission. This is a fixture-specific check. The single parameter, direct assignment targets, fixed fields, acyclic inputs and postfix operand order simplify these prototypes.
- [Interleaved timing](interleave.mjs) uses two processes per engine, each with 25 warmups and 51 timed builds followed immediately by flattening per variant, shuffled each round. Tables pool the 102 samples and report medians. Output is joined and consumed. GC during timing counts. Names change byte count. Shared JIT and GC state changes absolute times versus isolated workers.
- Relative MAD (median absolute deviation / median), in order of baseline build, baseline flatten, typical build and typical flatten across variants was node 8.7% / 14.7% / 8.2% / 13.3%, bun 7.7% / 10.8% / 8.9% / 10.0%. Treat small gaps and one-engine wins as inconclusive. The two Node processes differed materially under load.
- [Retained memory](heap.mjs) uses two live warm modules, then eight more, full GC twice before both heapUsed readings, delta / 8. Node uses --expose-gc. Bun uses Bun.gc(true) with a delay and JSC freshness check because immediate heapUsed readings were stale. + marks extra Node ArrayBuffer KiB. Bun reports zero arrayBuffers here, so compare arena heap with caution. No transient build or emitted strings are retained. Even identical layouts varied by about 10 KiB on Node and 50 KiB on Bun.
- [Code size](sizes.mjs) uses ESM, ES2022, tree shaking and Brotli quality 11. Excludes harness, shared reserved set, fixture and optional type-query reader. Counts complete token tables where used. No property mangling. Actual incremental TypeGPU bundle cost depends on shared code.

## 1. Node encoding

| Encoding | Node ms | Bun ms | Heap KiB N/B | Min / Br B |
|---|---:|---:|---:|---:|
| [Numeric tuples](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 |
| [String tuples](prototypes/string-tuples.mjs) | 0.81 / 3.50 | 0.19 / 1.81 | 2773 / 1997 | 2543 / 965 |
| [Numeric objects](prototypes/objects.mjs) | 0.68 / 3.53 | 0.19 / 1.85 | 2146 / 1862 | 2809 / 1077 |
| [String objects](prototypes/string-objects.mjs) | 0.68 / 3.51 | 0.21 / 1.86 | 2148 / 1872 | 2943 / 1115 |
| [Fixed four-field objects](prototypes/uniform.mjs) | 0.67 / 3.18 | 0.20 / 1.75 | 2308 / 2100 | 2773 / 974 |
| [Per-kind classes + switch](prototypes/classes.mjs) | 0.96 / 3.27 | 0.21 / 1.79 | 2147 / 1861 | 3687 / 1203 |
| [Virtual flatten(ctx)](prototypes/virtual.mjs) | 0.98 / 3.71 | 0.21 / 2.32 | 2147 / 1869 | 4183 / 1276 |
| [Closure + visitor](prototypes/closures.mjs) | 1.95 / 4.14 | 4.65 / 2.40 | 4669 / 3771 | 3375 / 1175 |
| [SoA, u16 tags + JS columns](prototypes/soa.mjs) | 1.41 / 3.98 | 0.43 / 1.87 | 1697+64 / 1688 | 2672 / 1065 |
| [SoA, u16 + four i32 columns](prototypes/typed.mjs) | 1.49 / 3.77 | 0.46 / 2.00 | 1038+576 / 1302 | 3022 / 1154 |
| [Typed postfix expressions](prototypes/postfix.mjs) | 1.66 / 4.00 | 0.46 / 1.84 | 3231 / 2657 | 2615 / 1122 |
| [Intern literals](prototypes/intern-literals.mjs) | 0.93 / 3.22 | 0.24 / 1.79 | 2675 / 1918 | 2491 / 970 |
| [Intern pure subset](prototypes/intern-pure.mjs) | 3.10 / 3.22 | 1.24 / 1.82 | 2615 / 1883 | 2704 / 1030 |

Numeric objects cut retained heap by 23% on Node and 9% on Bun for 144 extra compressed bytes. Numeric tuples save only 32 bytes over string tuples here. This workload does not establish a general numeric dispatch speedup.

The arena stores nonnumeric payloads in a JS pool. Adding its backing stores matters. Postfix streams only expressions and keeps statement boundaries, so it still pays for ranges and lists. Hash-consing literals, members and binary expressions saved little. Never intern declarations by shape.

## 2. References

| Reference representation | Node ms | Bun ms | Heap KiB N/B | Min / Br B |
|---|---:|---:|---:|---:|
| [Direct declaration](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 |
| [Fresh [ref,decl]](prototypes/wrapped.mjs) | 0.99 / 3.53 | 0.28 / 1.88 | 4172 / 3044 | 2445 / 948 |
| [Fresh [ref,t,decl]](prototypes/typed-ref.mjs) | 1.06 / 3.77 | 0.29 / 1.90 | 4350 / 3087 | 2450 / 951 |
| [Shared [ref,decl]](prototypes/cached-ref.mjs) | 1.08 / 3.56 | 0.37 / 1.93 | 3005 / 2235 | 2488 / 964 |
| [Symbol {decl}](prototypes/lean-symbols.mjs) | 0.87 / 3.30 | 0.20 / 1.87 | 2905 / 2163 | 2535 / 969 |
| [Symbol + reverse map](prototypes/symbols.mjs) | 1.01 / 3.39 | 0.28 / 1.86 | 3129 / 3193 | 2687 / 1005 |
| [Index → decl](prototypes/lean-ids.mjs) | 0.90 / 3.35 | 0.22 / 1.81 | 2812 / 2072 | 2583 / 996 |
| [Index + reverse map](prototypes/ids.mjs) | 1.02 / 3.55 | 0.31 / 1.80 | 3033 / 3103 | 2716 / 1027 |
| [IDs + indexed names](prototypes/id-names.mjs) | 1.02 / 3.41 | 0.29 / 1.91 | 3040 / 3102 | 2788 / 1051 |
| [IDs for globals only](prototypes/global-ids.mjs) | 0.83 / 3.30 | 0.20 / 1.80 | 2782 / 2056 | 2616 / 1010 |
| [Function slots](prototypes/local-slots.mjs) | 0.90 / 3.54 | 0.21 / 1.84 | 2858 / 2101 | 2650 / 1034 |
| [Qualified strings + scopes](prototypes/scope-keys.mjs) | 1.39 / 3.80 | 0.54 / 2.01 | 3288 / 4304 | 2950 / 1120 |

Fresh wrappers allocate per use and increase Node heap by about half. Lean IDs are competitive but require a module context. A separate symbol only pays off when declarations must be replaceable without rewriting uses. The qualified-key version uses function scope plus unique strings to preserve shadowed references.

## 3. Type placement

| Expression types | Node ms | Bun ms | Heap KiB N/B | Min / Br B | Query N/B µs |
|---|---:|---:|---:|---:|---:|
| [Slot 1 always](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 | 70 / 55 |
| [Type last](prototypes/type-tail.mjs) | 0.82 / 3.25 | 0.19 / 1.80 | 2774 / 2038 | 2409 / 942 | 77 / 70 |
| [Derive literals and calls](prototypes/partial.mjs) | 0.80 / 3.23 | 0.19 / 1.75 | 2759 / 2031 | 2405 / 928 | 71 / 78 |
| [Also derive members](prototypes/ops-only.mjs) | 0.80 / 3.22 | 0.19 / 1.85 | 2739 / 1991 | 2403 / 934 | 74 / 78 |
| [Keep builtin + ctor](prototypes/builtin-only.mjs) | 0.79 / 3.27 | 0.18 / 1.76 | 2672 / 1991 | 2401 / 935 | 103 / 96 |
| [Derive except ctor](prototypes/infer.mjs) | 0.77 / 3.59 | 0.19 / 1.84 | 2644 / 1928 | 2399 / 933 | 122 / 112 |
| [Infer + fresh WeakMap](prototypes/memo-infer.mjs) | 0.76 / 3.29 | 0.18 / 1.73 | 2644 / 1928 | 2399 / 933 | 787 / 545 |
| [WeakMap side table](prototypes/weak.mjs) | 1.45 / 3.29 | 0.69 / 1.76 | 3155 / 2952 | 2567 / 971 | 200 / 114 |
| [Map side table](prototypes/map.mjs) | 1.28 / 3.21 | 0.51 / 1.77 | 3537 / 6024 | 2563 / 966 | 206 / 111 |
| [Erased, no reader](prototypes/no-type.mjs) | 0.76 / 3.44 | 0.20 / 1.81 | 2644 / 1928 | 2399 / 933 | — |

Query time is a separate median over 101 interleaved sweeps after 40 warmups, reading each non-reference expression once from a prebuilt list. [All readers](queries.mjs) returned identical types. The tiny inference rules only handle this fixture. Constructors always retain the target, and declarations retain declared types. Memoization starts cold each sweep.

Omitting all derivable slots saved about 5% of Node heap. [The size model](estimate.mjs) groups 149 callable names from the repo's builtin list, excluding the buffer type. A result-only helper for validated arguments measured 2,267 / 808 bytes with 83 first-argument defaults or 3,588 / 1,157 with explicit cases. That estimates **0.8–1.2 KiB Brotli** before overload validation, abstract materialization and diagnostics. Names alone cost 673 compressed bytes and can be shared. The size model assumes valid operands and omits conformance checks.

## 4. Module shape

| Discovery and ordering | Node ms | Bun ms | Heap KiB N/B | Min / Br B |
|---|---:|---:|---:|---:|
| [Roots + emit on demand](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 |
| [Generator postorder](prototypes/ordered.mjs) | 0.81 / 3.26 | 0.19 / 1.79 | 2783 / 2039 | 2408 / 941 |
| [Filter list via edges](prototypes/ordered-pruned.mjs) | 0.98 / 3.41 | 0.64 / 1.77 | 2818 / 2040 | 2683 / 1054 |
| [Edge arrays + topo DFS](prototypes/graph.mjs) | 1.03 / 3.71 | 0.58 / 1.76 | 2816 / 2045 | 2644 / 1039 |
| [Edge Sets + topo DFS](prototypes/edge-sets.mjs) | 0.99 / 3.40 | 0.64 / 1.76 | 2822 / 2144 | 2648 / 1038 |
| [Edge arrays + stack](prototypes/iterative-topo.mjs) | 0.99 / 3.44 | 0.60 / 1.88 | 2813 / 2044 | 2725 / 1092 |
| [Generic IR postorder](prototypes/prewalk.mjs) | 0.84 / 7.98 | 0.19 / 2.84 | 2774 / 1994 | 2541 / 996 |
| [List prelabels + lazy DFS](prototypes/predeclare.mjs) | 0.83 / 3.46 | 0.20 / 1.77 | 2775 / 1996 | 2500 / 974 |
| [Reversed list back to front](prototypes/reverse-list.mjs) | 0.81 / 3.27 | 0.19 / 1.75 | 2776 / 1996 | 2437 / 960 |
| [List + deferred output Map](prototypes/deferred.mjs) | 0.83 / 3.22 | 0.19 / 1.79 | 2776 / 1996 | 2461 / 956 |

The workload is already created in dependency order and all declarations are reachable, ideal conditions for a list. A [separate probe](probes.mjs) showed it emitted an unused declaration. Recursive emission and the generic prewalk threw RangeError on a 4,000-function chain in Node. Bun completed that chain. Iterative topological order pruned unused code and passed on both. The graph versions record edges at construction, so transforms would have to refresh them.

## 5. Dispatch and text

| Dispatch and output | Node ms | Bun ms | Heap KiB N/B | Min / Br B |
|---|---:|---:|---:|---:|
| [Switch + recursive concat](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 |
| [Token push + join](prototypes/join.mjs) | 0.82 / 4.20 | 0.19 / 1.70 | 2775 / 2009 | 2852 / 1025 |
| [Writer.write + concat](prototypes/writer.mjs) | 0.81 / 3.65 | 0.19 / 2.14 | 2781 / 2038 | 2930 / 1055 |
| [Append string per decl](prototypes/stream.mjs) | 0.82 / 2.94 | 0.19 / 1.86 | 2773 / 2038 | 2631 / 1018 |
| [Coalesce 256-char chunks](prototypes/chunks.mjs) | 0.81 / 3.74 | 0.19 / 2.15 | 2773 / 2038 | 2723 / 1047 |
| [Push statements, concat exprs](prototypes/join-statements.mjs) | 0.81 / 3.87 | 0.19 / 1.91 | 2776 / 2038 | 2715 / 1012 |
| [Indexed function table](prototypes/table.mjs) | 0.82 / 3.55 | 0.19 / 1.85 | 2771 / 2038 | 2219 / 912 |
| [Numeric visitor object](prototypes/visitor.mjs) | 0.82 / 3.61 | 0.19 / 1.89 | 2774 / 2038 | 2383 / 924 |
| [If chain](prototypes/if-else.mjs) | 0.80 / 3.50 | 0.19 / 1.76 | 2773 / 2038 | 2417 / 930 |
| [Map of handlers](prototypes/map-dispatch.mjs) | 0.84 / 4.06 | 0.19 / 1.96 | 2774 / 2038 | 2318 / 930 |
| [Manual argument loop](prototypes/manual-args.mjs) | 0.79 / 3.13 | 0.19 / 1.62 | 2774 / 2038 | 2451 / 951 |

Keep the switch and concatenation with one final declaration join. The indexed table saves 21 compressed bytes here. An explicit argument loop merits profiling on real shaders. Token arrays and writer objects lack a consistent advantage.

## 6. Name allocation

| Unique identifiers | Node ms | Bun ms | Heap KiB N/B | Min / Br B | WGSL B |
|---|---:|---:|---:|---:|---:|
| [Hint + Set + counters](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 | 374502 |
| [Hint + one Map](prototypes/single-map.mjs) | 0.84 / 3.29 | 0.19 / 1.81 | 2774 / 2038 | 2421 / 929 | 374502 |
| [Null-prototype tables](prototypes/dict.mjs) | 0.82 / 3.40 | 0.18 / 2.18 | 2773 / 2038 | 2419 / 933 | 374502 |
| [Retry suffixes from 1](prototypes/retry.mjs) | 0.81 / 50.72 | 0.19 / 40.61 | 2774 / 2030 | 2388 / 925 | 374502 |
| [v + decimal](prototypes/counter.mjs) | 0.81 / 2.88 | 0.18 / 1.54 | 2774 / 2038 | 2272 / 854 | 305675 |
| [v + base 36](prototypes/base36.mjs) | 0.81 / 2.81 | 0.19 / 1.53 | 2781 / 2038 | 2287 / 863 | 280288 |
| [Hint + global index](prototypes/plain-index.mjs) | 0.80 / 3.38 | 0.19 / 1.77 | 2773 / 2038 | 2385 / 922 | 400494 |
| [Function-specific prefix](prototypes/function-prefix.mjs) | 0.81 / 3.67 | 0.19 / 1.94 | 2773 / 2038 | 2534 / 1015 | 406515 |
| [g_/l_ + local Set](prototypes/function-scoped.mjs) | 0.81 / 3.60 | 0.19 / 1.81 | 2773 / 2038 | 2537 / 1010 | 348208 |
| [Copy visible Sets per block](prototypes/block-scoped.mjs) | 0.81 / 4.16 | 0.19 / 2.15 | 2773 / 2038 | 2585 / 1015 | 345008 |
| [Prelabel globals, per-fn locals](prototypes/global-first.mjs) | 0.82 / 3.61 | 0.20 / 1.99 | 2773 / 2039 | 2620 / 1037 | 310089 |

Use a module-wide Map from declaration to name, a used-name Set and a next-suffix counter per sanitized hint. Check every candidate, including generated suffixes, against both used and reserved names. A global discovered after a local can safely take a suffix. Restarting at 1 on every collision is quadratic.

The test supplies [nameUtils.ts tokens](tokens.mjs) and fixed external names up front. Production must collect external names before naming, either during generation or by walking the IR. That scan is outside the timings. For readable local reuse, prelabel globals or split global/local prefixes and restore lexical state after recursive emission. For compact output use v + base 36 and skip reserved candidates. Flattening took 50.72 ms on Node and 40.61 ms on Bun with suffix retries from 1. With compact names the fixture shrank from 374,502 to 280,288 bytes.

## Additional checks for D5 and D6

| Token and mutability checks | Node ms | Bun ms | Heap KiB N/B | Min / Br B |
|---|---:|---:|---:|---:|
| [Strings + mutable flag](prototypes/base.mjs) | 0.82 / 3.31 | 0.19 / 1.74 | 2771 / 2043 | 2409 / 933 |
| [Numeric operators](prototypes/numeric-ops.mjs) | 0.90 / 3.26 | 0.19 / 1.84 | 2775 / 2038 | 2552 / 1019 |
| [Numeric operators + builtins](prototypes/numeric-all.mjs) | 0.92 / 3.20 | 0.19 / 1.78 | 2781 / 2038 | 4614 / 1676 |
| [Written decl Set](prototypes/mark-set.mjs) | 0.85 / 3.48 | 0.22 / 1.79 | 2763 / 2080 | 2445 / 940 |
| [Written decl WeakSet](prototypes/mark-weak.mjs) | 0.94 / 3.27 | 0.22 / 1.83 | 2777 / 2048 | 2449 / 944 |
| [Retag local on write](prototypes/mark-kind.mjs) | 0.83 / 3.29 | 0.19 / 1.84 | 2744 / 2031 | 2431 / 930 |
| [Rescan per function](prototypes/mark-pass.mjs) | 0.83 / 3.80 | 0.19 / 1.88 | 2741 / 2034 | 2584 / 994 |

Numeric opcodes include string-to-code lookup and reverse spelling tables. An upstream generator that emits codes directly could avoid the forward lookup. The flag is initialized at construction. Retagging saves about 30 KiB on Node but changes the discriminant of a shared declaration.

## Reproduce

Run from this directory. The prototypes use only JavaScript. Size measurement uses the existing local esbuild binary, overridable with ESBUILD. The prototypes here are generated from [generate.mjs](generate.mjs). No package install is required on this machine.

```sh
node bench.mjs --full
# Short isolated checks with fresh processes per variant
node bench.mjs base objects typed
~/.bun/bin/bun bench.mjs base objects typed
```

[Full medians and MADs](summary.json) and raw *-mixed.json, *-repeat.json, *-queries.json and *-heap.json accompany this report. Quick runs have different JIT and GC conditions. Re-running the full suite refreshes the tables. The commentary describes the recorded run.

## Recommendation

D1. Keep numeric tuples and type slot 1 for consistency and small bundles. Dropping derivable types saved only 5% of Node heap. Numeric objects are the credible alternative if retained heap dominates. They used 23% less on Node and 9% less on Bun for 144 extra Brotli bytes.

D2. Keep declaration identity in memory. Fresh wrappers added 51% to Node heap. Give third-party backends typed accessors and a walker. Assign IDs at serialization boundaries so JSON preserves sharing.

D3. Keep roots and demand-driven discovery. Use one name registry with per-hint suffix counters. Reserve fixed external names first, detect cycles and use an explicit stack for deep graphs. Recursive emission overflowed on Node at 4,000 functions.

D4. Keep structured statements. Lower control flow inside backends that need it. This benchmark did not compare CFG or SSA.

D5. Keep WGSL spellings for operators and builtins. The numeric tables added 743 Brotli bytes without a consistent speedup.

D6. Keep a builder-private written flag, then publish readonly nodes. Mark the owning local on partial writes and handle pointer escapes conservatively. Avoid a second scan or string patching.
