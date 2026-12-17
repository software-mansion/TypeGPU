# Typing on IR nodes instead of schemas

Question: how much of the type and schema juggling in generation can move off schemas onto IR type nodes, and what that does to speed and code size.

Branch `ir-v2-typing` (from `ir-v2` at `7036dcd12`), head `1f79ccb01`. A second branch, `ir-v2-typing-e2e` (from `ir-linker`, worktree `S/typing/e2e`), holds the end-to-end slice. Head `b24432482`. Scripts and raw results are in `S/typing/bench/` and `S/typing/v1bench/`.

## Short answer

- **All the type rules can run on nodes.** Categories, equality, conversion ranks, best common type, unification, operator and std signatures, swizzles, member, index and column access, constructor argument types, size and alignment. One module, `src/wgsir/typing.ts`, about 720 lines of code, no schema imports. On every input I tried it gives the same results as the schema rules. The exceptions are one class of cases where the schema rules are wrong (below).
- **Speed: node rules run 3.0 to 4.7 times faster than the schema rules** on the real call mix. Typing calls are 10% to 24% of resolve time (median of runs about 15%). So typing by node should take about 7% to 17% off a resolve, typically 10%. In the v1 generator, switching only the conversion ranks to nodes gave byte-identical WGSL and resolves 2% to 22% faster by median, but the fastest runs didn't move. That slice is too small to measure on a shared machine. See the numbers.
- **Size: no saving from the rules themselves.** The schema code that leaves the resolve path is about 405 lines, 5.2 kB minified. The node code that replaces it is 5.8 to 7.1 kB minified (2.1 to 2.5 kB brotli). In the v1 slice the bundles grew by 0.43 to 0.63 kB brotli, or 0.18 to 0.34 kB without the integer id table. The schema guards and layout tables can't leave, because CPU-side code and the public API use them. A saving would have to come from the generator itself becoming simpler, not from the type rules.
- **Recommended identity design: structural equality with an identity fast path, shared (canonical) nodes for vectors and matrices, nominal structs, and no caches.** Interning, integer ids, string keys and per-pair caches all cost more than they save. Today's design (schemas plus a per-pair WeakMap cache) is the slowest except for string keys.

## What I built

`packages/typegpu/src/wgsir/typing.ts`, over type nodes only:

- Categories: `isNumericScalar`, `isScalar`, `isAbstractScalar`, `isFloatScalar`, `isIntegerScalar`, `isVector`, `isMatrix`, `isStruct`, `isArray`, `isPtr`, `isAtomic`, `isBuffer`, `scalarOf`, `componentCount`, `matrixColumns`, `matrixRows`, `isNaturallyEphemeral`. Numeric scalars are a range check (`abstractInt..f16` are contiguous).
- Canonical nodes: `vecOf(count, scalar)` and `matOf(columns, rows, scalar)` return one shared node per type.
- Equality: `typesEqual`. Identity first, structs by identity (nominal), external names by identifier, the rest structurally.
- Conversion: `conversion(src, dest, allowImplicit, srcImplicitPtr)` returns one packed integer, `rank * 8 + action`, so ranking allocates nothing. Same ranks as `conversion.ts`. `conversionUncached` is the same rules without the table. `typeId` gives small integer ids to the 50 scalar, vector and matrix types, and `conversion` looks those up in a 20 kB `Int32Array` built on first use.
- `bestConversion`, `findBest`, `unify`, `unifyStrict`, `concretize`. Implicit pointers are passed as a bit mask, see "Where a node lacks information".
- Signatures: `addSignature` (`+`, `-`), `mulSignature`, `divSignature` (`/`, `%`), `negSignature`, `bitShiftSignature`, `shiftAmountType`, `operatorResultType`, `comparisonOperandsValid`, `unaryIdentitySignature`, `variadicUnifySignature`, `unifyRestrictedSignature`, `floatReductionSignature` (`length`, `distance`), `dotSignature`, `mixSignature`, candidate sets `anyFloat`, `anyFloatVec`, `anyConcreteInteger`.
- Constructors: `constructorArgTypes` (same as the schemas' `argTypes`), `constructorArityValid` (WGSL overload arity, which the schema code only checks on the CPU path).
- Access: `isValidSwizzle`, `swizzleType`, `vectorElementType`, `matrixColumnType`, `structOf` (sees through intrinsic types), `memberType`, `derefType`, `indexType`, `arrayLengthType`, `pointerTo`.
- Layout: `alignOf`, `sizeOf` per the WGSL spec, including `@align` and `@size` on struct members. They came cheap, about 1.3 kB minified.

Two rules go beyond the schema rules, because the schema rules only got them right by accident (see "Findings about the old code"):

- `array<S, N>` converts to `array<T, N>` with the rank of `S` to `T`. That's WGSL's own ConversionRank.
- A pointer to a `d.buffer` accepts a pointer to any memory in the same address space that is large enough. That's what buffer views need.

The only change outside `wgsir/` is exporting four signature functions from `src/std/operators.ts` (`binaryArithmeticSignature`, `binaryMulSignature`, `binaryDivSignature`, `bitShiftSignature`) so the tests can compare against them. They're named exports of an internal module, and `std/index.ts` re-exports by name, so the public API doesn't change.

## Checks

| Check | Result |
|---|---|
| `tests/wgsirTyping.test.ts`, 13 tests | pass |
| Full unit suite on `ir-v2-typing` (`--project='!browser'`, examples excluded) | 4,211 passed, 2 skipped |
| `tsc --noEmit -p packages/typegpu` | clean |
| `pnpm run test:style` | clean |
| Full unit suite on `ir-v2-typing-e2e` (v1 with node conversion ranks) | 4,896 passed, 2 skipped. Without the compatibility rule: 7 failures, analysed below |
| Real call mix replayed against both rule sets, results compared per call | 0 mismatches in procedural and the 3 docs workloads, 5 in particles (explained below) |
| v1 end-to-end WGSL | same SHA-256 for both workloads, base and node typing |
| v1 three-way timing (base, with table, no table), 5 interleaved rounds | medians −1.5% to −9.6%, minimums unchanged within 4% |

What the equivalence tests cover. The universe is 7 scalars (abstract ones included), 15 vectors, 3 matrices, 6 arrays (two separate `arrayOf(f32, 4)` schemas among them), 3 structs (two structurally equal, one with `@align` and `@size`), 2 atomics, 9 pointers (buffer pointers among them) and 2 implicit pointers. That's 47 entries.

- Categories and `concretize` against the schema guards, for all entries.
- Equality against `schemasEqualNominally`, all 45×45 pairs. No disagreements.
- Single conversion (action and target), all pairs.
- Best common type, `unify` and `unifyStrict` for every pair and triple of numeric types and implicit pointers, under 6 candidate sets: none, anyFloat, anyConcreteInteger, `[u32, i32]`, `[f32, i32, u32]`, `[u32, f32]`. About 35,000 combinations. The test asserts more than 30,000.
- The conversion table against the uncached rules, all pairs, both modes.
- `add`, `mul`, `div` and bit shift signatures over all 25×25 numeric pairs, comparing argument types, return type and whether they throw.
- `unifyRestrictedSignature(anyFloat)` and `(anyConcreteInteger)` with one and two arguments.
- Swizzles of length 1 to 4 for all 15 vectors, through the real `Swizzle` class. Vector index, matrix columns, struct members (decorated ones included), array element, array length.
- `sizeOf` and `alignOf` against the schema `sizeOf` and `alignmentOf` for 31 storable types, nested structs with attributes among them.

Disagreements, all listed in `S/typing/disagreements.json`. There are 119, and they're all one class: **the schema rules compare arrays, pointers and atomics by their type tag only.** So `array<f32, 4>` converts to `array<u32, 8>` at rank 0, `ptr<function, f32>` to `ptr<storage, vec3f>` at rank 0, `atomic<u32>` to `atomic<i32>` at rank 0. Breakdown: pointer to pointer 62, array to array 28, implicit pointer to pointer 15, array to pointer (via `ref`) 4, atomic to atomic 2, common type of mixed implicit pointers 8. None of them is a bug in the node module. Two of them stopped being disagreements once I added the buffer view rule.

What I did not check: textures and samplers as conversion inputs (none of the typing calls in the workloads involve them), `std` signatures that are bespoke per function (`frexp`, `modf`, `ldexp`, `select`, texture functions, atomics, subgroup functions; I wrote node versions only for the families the workloads use), f16 and non-square matrices (no schemas exist for them, so there's nothing to compare against). I didn't validate any WGSL with Naga except the pointer case below, since node typing produced byte-identical WGSL wherever it ran.

## Speed

### Method

1. **Recording.** An esbuild plugin (`S/typing/bench/inject.mjs`) rewrites TypeGPU sources at bundle time. It wraps the typing functions (`getBestConversion`, `unifyStrict`, `concretize`, swizzle `getDataType`, `accessStructProp`, `operatorToType`, 19 schema guards, `undecorate`, `isUnstruct`, `isDisarray`, `isLooseDecorated`). It also routes every `dualImpl` signature call, every callable schema `argTypes` call and the `target === dataType` fast path in `tryConvertSnippet` through a recorder. Only calls at depth 0 are recorded, so a call made from inside another typing call is replayed once, as part of its parent. Nothing on the branch is changed for this.
2. **Workloads.** The two v1 benchmarks, built from source: particles (13 functions, 4,061 WGSL bytes) and procedural (255 functions, 118,928 bytes). Also three docs examples, whose shader modules I wrapped in typed shells so they resolve without a device: `rendering/pom` plus `os-awards/common/pbr` (12 functions), `cubemap-reflection/helpers` (5), `threejs/test-reused-functions` (7). The docs example tests themselves don't run on this base. They fail with a Vite "Denied ID ... index.html?raw" error, with the stock config too.
3. **Replay.** Each recorded call becomes two closures: the original schema function with the recorded schemas, and the node function with `nodeOf` of those schemas (converted before timing, as a v2 generator would carry nodes already). Wrappers are removed before timing. Both sides run in one process, interleaved, alternating order, 15 repetitions of N passes (N = 400, or 20 for procedural), after 3 warm-up rounds. An empty-closure loop of the same length measures the loop overhead, which is subtracted. Real resolves are timed in the same loop for context. Three separate processes. Every call's result is compared between the two sides during setup.
4. Calls with no node counterpart (`undecorate`, `isDecorated`, `isLooseDecorated`, `isUnstruct`, `isDisarray`) are replayed as an identity closure on the node side. With nodes, decorated and loose schemas share their inner type's node, so these calls disappear. Calls on values that aren't types (UnknownData, plain JS values) are replayed with a null node.

### Results

Microseconds of typing work per resolve (median of 15 samples, loop overhead subtracted), three processes:

| Workload | Calls | Resolve (µs) | Schema rules | Node rules | Schema / node | Typing share of resolve | Saving (% of resolve) |
|---|---:|---:|---:|---:|---:|---:|---:|
| particles | 2,904 | 400 to 482 | 62.4 to 70.0 | 20.7 to 22.3 | 2.99 to 3.14 | 15% to 16% | 10% |
| procedural | 89,590 | 12,965 to 15,636 | 1,986 to 2,149 | 563 to 621 | 3.46 to 3.53 | 13% to 15% | 10% to 11% |
| docs: pom + pbr | 1,685 | 141 to 477 | 33.9 to 67.7 | 9.8 to 19.6 | 3.33 to 3.46 | 14% to 24% | 10% to 17% |
| docs: cubemap | 521 | 50 to 80 | 8.2 to 11.6 | 1.8 to 2.6 | 4.46 to 4.67 | 14% to 16% | 11% to 13% |
| docs: reused functions | 227 | 37 to 72 | 4.3 to 7.3 | 1.2 to 1.8 | 3.31 to 4.06 | 10% to 12% | 7% to 9% |

Ranges are across the three processes. Within a process, sample spread (min to max of 15) was usually within ±10% of the median, with occasional outliers from other agents' load. All of them are in `S/typing/bench/results/replay-*.json`.

Where the time goes (procedural, one process, µs per resolve):

| Calls | Count | Schema | Node |
|---|---:|---:|---:|
| std signatures (`dualImpl`) | 2,033 | 1,341 | 616 |
| `undecorate` (every `snip()` call) | 31,601 | 1,148 | 242 (loop only) |
| `getBestConversion` | 2,999 | 1,064 | 602 |
| `isVec` | 6,321 | 570 | 144 |
| `isPtr` | 9,450 | 505 | 288 |
| `isWgslData` | 2,377 | 348 | 36 |
| `isWgslArray` | 5,395 | 234 | 118 |
| `isMat` | 3,322 | 188 | 65 |
| `eq` (`target === dataType` fast path) | 6,427 | 78 | 121 |

The one place nodes lose is the fast path `target === dataType`: a function call to `typesEqual` costs more than an inline `===`. Inline the identity check at the call site and call `typesEqual` only when it fails.

Caveat: the replay runs each kind of call in a tight loop, so branch prediction and caches are kinder than inside a real resolve. The share of resolve time may be off in either direction. That's why I also ran the v1 slice below.

### Correctness of the replay

0 mismatches on procedural and the docs workloads. Particles had 5, all on the `target === dataType` fast path: the target is a decorated IO schema (`d.location(n, d.vec2f)` and the like) and the value is the plain vector. The schemas are different objects, so the old fast path misses and the full conversion runs. Node equality sees one type. This is the intended difference.

The first replay found a bug in my module: scalar casts (`u32(x)`, `i32(x)`, `f32(x)`) keep their argument type in the schema rules, and I had them convert to the target. 1,037 mismatches on procedural, fixed, and covered by a test now.

## Type identity: six designs

Measured on the recorded `getBestConversion` and `eq` calls (81 + 264 per particles resolve, 2,999 + 6,427 per procedural resolve). Each design runs the same best-conversion loop with its own equality and rank function. Interleaved, 11 repetitions, 3 processes. Source: `S/typing/bench/designs.mjs`.

| Design | Particles (µs) | Procedural (µs) | Fresh composite node (ns) | Retained bytes per distinct type | Code (min / brotli, esbuild) | What breaks |
|---|---:|---:|---:|---:|---:|---|
| Structural equality, uncached rules | 6.5 to 7.0 | 210 to 240 | 15 to 18 (nothing to do) | 0 beyond the node (80) | 3,100 / 1,132 | Nothing. Deep types cost a recursive compare, but WGSL types are shallow and acyclic |
| Interning (hash-consing), `===` | 6.7 to 7.2 | 209 to 270 | 97 to 171 | 621 | 3,486 / 1,276 | Every node must be created through the interner: schemas' lazy getters, the parser, every pass. One forgotten site gives silent false negatives. Needs WeakMap levels to avoid leaking user structs |
| Small integer ids + table | 7.7 to 7.9 | 222 to 264 | same as structural | 20 kB once | 3,921 / 1,425 | Covers only the 50 scalar, vector and matrix types. Everything else falls back to the rules. Not faster than the rules it caches |
| String keys | 21 to 27 | 690 to 815 | 770 to 1,000 | 61 | 3,422 / 1,277 | Structs need serial numbers. Building keys is slow. Strings in a WeakMap side table |
| Schema + node side table (schemas stay the handle) | 7.7 to 10.3 | 265 to 319 | n/a | 0 | 3,960 / 1,456 | Rules on nodes still need a schema back for every result: a reverse table from canonical nodes to schemas, and new schemas for arrays and pointers. Keeps schemas in generation, which defeats the purpose |
| Schemas + per-pair cache (today) | 13 to 16 | 835 to 1,163 | n/a | WeakMap entries per pair | 22,981 / 7,114 standalone | Tag-only comparison of arrays, pointers and atomics. Allocates a rank object per new pair |

Ranges are across the three processes (medians of 11). Fresh composite node: the cost of making the identity handle for a newly built `array<vec3f, N>`. Memory: retained heap per distinct type for 10,000 array types, measured with `--expose-gc`.

Recommendation:

- **Structural equality with an identity fast path.** Interning and integer ids are within noise of it on time, and both cost memory and an invariant every node producer has to keep.
- **Shared nodes for vectors and matrices**, from one table (`vecOf`, `matOf`). Schemas should take their nodes from that table too. Today `d.vec3f`'s node and a vector type the generator computes (a swizzle result) are equal but not identical, so the fast path misses. The test "swizzles, member, index and column access" shows it.
- **Structs nominal**, by node identity. Each struct schema caches one node, so that already holds.
- **No conversion cache.** The v1 report's rule "make conversion a lookup keyed by the combination of types" was right for schemas, whose rules allocate. On nodes the rules for scalars are a few integer compares, and the table lookup costs as much as computing the answer.

Traps:

- A struct node computed before the struct is named keeps a stale name hint (already in `ir.md`). Unrelated to typing, but it means struct identity has to come from the node, never from the name.
- Two `arrayOf(f32, 4)` schemas are the same type. Any code that dedupes by node identity (declarations, flattening) must not dedupe arrays, or must do it structurally.
- `typesEqual` treats `[vec3Kind]` (abstract vector, no element) as equal to any other elementless vector of the same size. See the next section.

## Size

All sizes are from esbuild and rolldown, minified, brotli at quality 11. Bundled from source, with each variant as its own entry (`S/typing/bench/size/`).

| Entry | esbuild min | esbuild brotli | rolldown min | rolldown brotli |
|---|---:|---:|---:|---:|
| node: whole typing module | 9,919 | 3,379 | 9,778 | 3,256 |
| node: like-for-like replacement of the removable schema code | 7,098 | 2,545 | 6,960 | 2,433 |
| node: conversion and unify only | 4,962 | 1,814 | 4,836 | 1,703 |
| node: conversion with the int table | 3,921 | 1,425 | 3,859 | 1,369 |
| node: conversion without the int table | 3,100 | 1,132 | 3,043 | 1,082 |
| schema: like-for-like removable code, standalone | 77,390 | 18,270 | 39,596 | 10,262 |
| schema: `data/index` (all schemas) | 79,043 | 20,350 | 77,653 | 19,568 |
| schema: `data/index` + the `conversion.ts` typing exports | 79,255 | 20,381 | 77,865 | 19,648 |
| schema: `data/index` + the node module | 89,057 | 23,296 | 87,542 | 22,418 |
| resolve a lit surface | 309,360 | 74,141 | 178,656 | 43,964 |
| resolve a lit surface + the node module | 319,491 | 77,112 | 188,703 | 46,816 |

The standalone schema entry is huge because `conversion.ts` pulls in snippets, the logger, `schemaCallWrapper` and through them most of the data module. Every callable schema already imports `conversion.ts`, so `data/index` plus the schema typing exports adds only 212 bytes. That's why standalone sizes say nothing here. The useful number is what leaves.

The buffer view rule calls `sizeOf`, which pulls the layout functions into conversion: about 1.3 kB minified. Keep that rule where buffer views are handled if size matters.

### What leaves the resolve path, and what can't

Measured per declaration with the TypeScript AST, minified alone (`S/typing/bench/size/inventory.mjs`):

| Schema-side code | Lines | Min bytes | Fate |
|---|---:|---:|---|
| Conversion ranks, caches, `findBestType`, `getBestConversion`, `unify`, `unifyStrict` (`conversion.ts`) | 222 | 2,900 | leaves |
| Swizzle result table and `getDataType` (`swizzle.ts`) | 43 | 374 | leaves |
| Matrix column table (`accessIndex.ts`) | 5 | 52 | leaves |
| Infix kinds list (`accessProp.ts`) | 17 | 136 | leaves |
| Binary operator and bit shift signatures (`operators.ts`) | 60 | 1,166 | leaves |
| Shared std signatures and candidate sets (`numeric.ts`) | 31 | 392 | leaves |
| `concretize`, `operatorToType` | 27 | 167 | leaves |
| **Total that leaves** | **405** | **5,187** | |
| Schema guards `isVec*`, `isMat*`, `isInteger*`, `isAbstract*`, `isVoid`, `isBool`, `isNumericSchema`, `isHalfPrecisionSchema`, `isNaturallyEphemeral` | 97 | 1,418 | leave typing, but stay: public API (`isPtr`, `isWgslArray` and others are exported from `typegpu/data`) and CPU code |
| Size and alignment tables | 121 | 1,403 | stay: CPU buffer IO, loose types and vertex formats need them |
| Applying conversions to snippets (`applyActionToSnippet`, `convertToCommonType`, `tryConvertSnippet`, `convertStructValues`) | 145 | 2,639 | rewritten, not removed |
| Per-function signature bodies in `std/*` (`length`, `distance`, `ldexp`, `frexp`, `mix`, ...) | | | rewritten, about the same size |

So 5.2 kB minified leaves and 5.8 to 7.1 kB comes in. The like-for-like node replacement is bigger than what it replaces, mostly because it covers more (f16 and non-square matrices, WGSL-correct array and pointer rules, implicit pointer masks).

What has to stay on schemas, because only JavaScript objects can do it:

- **Constructing values**: `d.vec3f(1, 2, 3)` on the CPU, matrix helpers (`identity`, `translation`), `VecImpl`. Comptime evaluation runs these.
- **Defaults and zero values**, `schemaCallWrapper`, `d.ref`.
- **`$name`** and the naming of structs (`setName`, `getName`). The node only gets a hint.
- **Attributes that aren't part of a type**: `d.align`, `d.size`, `d.location`, `d.builtin`, `d.interpolate`, `d.invariant`. Nodes carry them only on struct members.
- **Loose types**: `unstruct`, `disarray`, vertex formats. Their nodes are a struct, an array or a vector, but their byte layout is packed, so `sizeOf` of the node is wrong for them. CPU IO must keep using the schemas.
- **Comptime values**: vector instances find their schema through `WORKAROUND_getSchema`, then the node. Fine, but the schema stays the entry point.
- **Types still being built**: `AutoStruct` has no node until its members are known. The v1 slice gives such schemas an opaque `[externalNameKind, '<n>']` node so they only convert to themselves.
- **Generator-only pseudo-types**: `UnknownData`, `EntryInputRouter`, `InfixDispatch`, `MatrixColumnsAccess`. These are values, not types.

## End-to-end: the v1 generator with node conversion ranks

Worktree `S/typing/e2e`, branch `ir-v2-typing-e2e`, from `ir-linker` at `23b827333`. The baseline is a detached worktree at the same commit, `S/typing/e2e-base`.

Change: in `src/tgsl/conversion.ts`, everything that ranks conversions (`getAutoConversionRank`, `getImplicitConversionRank`, the two rank caches, `findBestType`) now runs on nodes through `typing.findBest`. It then maps the winning candidate back to its schema. v1's whole-conversion cache and the `unify` and `unifyStrict` wrappers stay. Binary operators and the numeric std functions call `unify`, so they get node ranking. I did not rewrite `makeBinarySignature` or the std signature bodies (they're thin around `unify`), and snippets still carry schemas.

### The 7 tests that failed, and the compatibility rule

With the WGSL-correct rules, 7 of 4,898 tests failed. Each one is a place where the v1 generator depends on the tag-only comparison:

1. `arrayLength` (and through it `for ... of` over pointers, buffer views, IR purity: 5 tests). Its signature receives the dereferenced array type and builds `ptrFn(array)`, which is in the function address space. Then it converts the real `ptr<storage, array<f32>, read>` to it. Only the tag compare lets that through. The emitted code is right, the types in between are not.
2. `tgslFn.test.ts` "resolves a function with a pointer parameter". It passes `&someVec`, a `ptr<function, vec3f>`, to a parameter typed `ptr<storage, vec3f, read_write>`, and the snapshot locks in that WGSL. Naga rejects an address space mismatch like that ("Argument 0 value doesn't match the type", checked with a minimal module in `S/typing/ptrspace.wgsl`). **This is a real bug the old rules hide.**
3. `ref.test.ts`: a different error message for the same mistake. The conversion fails before the check that used to report it.
4. `comptime.test.ts`: `[[1, 2], [offset, d.u32(4)]]` passed to a comptime function. The inner arrays concretize to `array<i32, 2>` and `array<u32, 2>`, which have no common type in WGSL. It works today only because the value never reaches WGSL.

To measure speed and size like for like, the e2e copy of `typing.ts` keeps the tag-only rule for arrays, pointers, atomics and textures, with a comment. The `ir-v2-typing` branch has the correct rules. With the compatibility rule: 4,896 passed, 2 skipped.

### Results

Harness: the v1 `bench/perf.mjs` and `bundle-size.mjs`, copied to `S/typing/v1bench/` and run against the two worktrees, base and node typing alternating, three times each. Each run is 3 processes per runtime and workload. Numbers are the median of the 9 per-process medians, with the range of those medians.

| Workload | Runtime | Base (ms) | Node ranks (ms) | Change |
|---|---|---:|---:|---:|
| particles | Node | 0.214 (0.182 to 0.315) | 0.183 (0.172 to 0.285) | −14% |
| particles | Bun | 0.185 (0.134 to 0.256) | 0.166 (0.131 to 0.204) | −10% |
| procedural | Node | 9.22 (7.88 to 12.10) | 7.17 (6.80 to 11.41) | −22% |
| procedural | Bun | 6.94 (6.04 to 8.75) | 6.70 (5.75 to 8.95) | −3.5% |

WGSL is byte-identical: same SHA-256 for both workloads in every run. Allocation per resolve on Node shows no clear change: particles 746 to 1,048 kB before and 746 to 781 kB after, procedural 16.5 to 17.0 MB in both. The time ranges overlap a lot, because the machine was shared with other agents. All four medians move the same way, but read −22% on procedural Node as noise-inflated. The replay says the whole typing share is about 15%, and this slice covers only part of it.

Bundle size (bytes, deterministic):

| Entry | Bundler | Base min / brotli | Node ranks min / brotli | Change, brotli |
|---|---|---:|---:|---:|
| resolve | esbuild | 329,174 / 82,469 | 330,215 / 83,034 | +565 |
| resolve | rolldown | 198,059 / 51,845 | 199,129 / 52,278 | +433 |
| data | esbuild | 63,782 / 16,642 | 64,835 / 17,276 | +634 |
| data | rolldown | 61,804 / 15,745 | 62,866 / 16,303 | +558 |
| all | esbuild | 370,023 / 92,145 | 371,064 / 92,631 | +486 |

`data` grows too, because callable schemas import `conversion.ts` (the v1 report warned about this). A variant without the integer id table (commit `b24432482`) is measured below.

**Without the integer id table** (`b24432482`, `conversion` calls the rules directly):

| Entry | Bundler | Base min / brotli | No table min / brotli | Change, brotli |
|---|---|---:|---:|---:|
| resolve | esbuild | 329,174 / 82,469 | 329,364 / 82,713 | +244 |
| resolve | rolldown | 198,059 / 51,845 | 198,279 / 52,021 | +176 |
| data | esbuild | 63,782 / 16,642 | 63,992 / 16,982 | +340 |
| data | rolldown | 61,804 / 15,745 | 62,019 / 16,029 | +284 |
| all | esbuild | 370,023 / 92,145 | 370,213 / 92,371 | +226 |

Dropping the table halves the size cost. Two alternating pairs through the v1 harness came out noisy and contradicted each other (particles Node +49% with a range of 0.17 to 0.33 ms, procedural Bun −15%), so I ran one more check. All three variants (base, ranks with table, ranks without) were bundled from the same entry with esbuild and run in turn, 5 rounds × 2 workloads, one Node process each, median of 15 timed batches per process (`S/typing/bench/ab-run.mjs`, log in `bench/results/ab3.log`):

| Workload | Base ms (min) | With table ms (min) | No table ms (min) |
|---|---:|---:|---:|
| particles | 0.204 (0.184) | 0.200 (0.186), −2.0% | 0.193 (0.188), −5.2% |
| procedural | 7.79 (6.83) | 7.67 (7.08), −1.5% | 7.04 (7.01), −9.6% |

The medians favour the node ranks, and the no-table variant is not slower than the table one. The minimums are the same within 4%, though. My reading: the v1 slice (ranking only, with v1's whole-conversion cache in front of it) saves a few percent at most, and the noise here can't resolve it. The table buys nothing measurable, so leave it out. The 10% estimate from the replay assumes all typing moves to nodes, not just ranking.

## Where a node lacks information the generator needs

1. **Implicit pointers.** `INTERNAL_createPtr(..., implicit)` marks pointers that read as their pointee (`const x = someRef`). The node has no such flag, by design, since it's not part of the WGSL type. Conversion needs it (deref at rank 0 only for implicit pointers), and so do `dualImpl` and `callableSchema`, which deref implicit pointers before signatures run. *Smallest change: none to type nodes.* Carry it on the expression: a bit on the binding the identifier refers to, or wrap reads in an explicit deref node at generation time. `typing.ts` takes it as a separate argument (`srcImplicitPtr`, `implicitPtrMask`). Don't add a 5th element to pointer nodes: equality and flatteners would all have to ignore it.
2. **Abstract vectors.** `AbstractTypeNode` allows `[vec3Kind]` with no element, which can't tell AbstractInt vectors from AbstractFloat ones. WGSL has both, with different conversions. *Smallest change:* allow abstract scalars as the element, `[vec3Kind, abstractInt]`, and drop the elementless form. `typeId` already leaves room for them (it skips them today).
3. **Shared vector and matrix nodes.** Each vector and matrix schema makes its own node array. The generator computes vector types (swizzles, matrix columns, constructor results) and gets structurally equal but different nodes. *Smallest change:* one table of canonical vector and matrix nodes, used by both the schemas and the generator (`vecOf`/`matOf` in `typing.ts` today, could move to `index.ts`).
4. **Unknown type.** The generator needs a "type not known yet" marker (`UnknownData`) wherever it carries a type. *Smallest change:* a bare generation-only node, e.g. `unknownType = 264`, which flatteners must never see.
5. **Types under construction.** `AutoStruct` has no node until generation ends. The v1 slice uses an opaque external name per schema. *Smallest change:* allow a struct node whose member list is completed later (mutable only during generation), or keep the opaque handle.
6. **Loose layout.** Nodes of `unstruct` and `disarray` are plain structs and arrays, so `sizeOf`/`alignOf` on the node gives the WGSL layout, not the packed one. Typing is fine with that. Anything that computes CPU offsets from nodes is not. *Smallest change:* none for typing. Keep CPU layout on schemas.

## Findings about the old code

- **Arrays, pointers, atomics and textures convert into each other by type tag** (`trueSrc.type === trueDst.type` in `getAutoConversionRank`). 111 conversion and 8 common-type disagreements come from this. It lets invalid WGSL through: an address space mismatch on a pointer argument, which a snapshot test locks in and Naga rejects. Three generator sites depend on it: `arrayLength`'s signature, the pointer-parameter test, nested comptime arrays.
- **`mat × vec` doesn't check dimensions.** `makeBinarySignature` with `matVecProduct` returns the vector type for `mat3x3f * vec2f` without complaint. The node version matches it on purpose, since it was a parity exercise. It should check `matrixColumns === componentCount` (mat × vec) and `matrixRows === componentCount` (vec × mat).
- **Decorated IO schemas miss the conversion fast path.** `tryConvertSnippet`'s `target === dataType` fails for `d.location(0, d.vec2f)` against `d.vec2f`, and the full search runs (5 calls per particles resolve).
- **`undecorate` runs on every `snip()`**: 31,601 calls per procedural resolve. In the replay it's the second-largest item on the schema side after signatures (the per-op times overlap, so they don't add up to a share). With nodes it disappears.
- **Vectors never convert implicitly.** `getImplicitConversionRank` only handles scalars, so `vec3i` to `vec3f` has no implicit path, while `i32` to `f32` does. The node rules reproduce this. It's probably intended, but it's inconsistent.

## Hurdles

- **`'use gpu'` needs the plugin.** The benchmarks have to be bundled with unplugin-typegpu, and resolved against sources rather than `dist`. esbuild's `alias` can't map `typegpu` to a file, because `typegpu/package.json` is imported too. A small resolve plugin fixed it.
- **Recording without touching the branch.** Function declarations are mutable bindings in ES modules, so appending `name = wrap(name)` to a module also catches calls from inside the module and from importers. Undoing it before timing needed per-module unwrappers. Arrow-function constants (the `dualImpl` options) needed text substitution instead.
- **Docs example tests don't run on this base.** Vite's "Denied ID .../index.html?raw" error, also with the stock config. I gave up on them after two attempts and wrapped shader modules from three examples instead. My extra Vitest config and setup files outside the package didn't resolve either (`/@fs/private/tmp/...`), and that cost time.
- **The real-mix replay found a bug the exhaustive tests missed** (scalar casts keep their argument). The exhaustive tests compared only the functions I knew to compare. Recording real calls covers what's actually used.
- **The heredoc ate a template literal** (`` `docs:${k}` ``) in a generated script, which collapsed three workloads into one. That cost one run.
- **Noise.** Other agents ran benchmarks at the same time. Within-process spread was mostly ±10%, but process medians varied up to 2× for the small docs workloads (pom: 141 to 477 µs per resolve). I report ratios measured in the same process, which held steady (3.0 to 4.7 times).
- **The int id table was my first idea and it didn't pay.** The v1 lesson "make conversion a lookup" made me build it first. Measured, it's no faster than computing the rules, and it's 0.8 kB of code and 20 kB of memory.

## Where the brief or the plan was wrong

- **"Make conversion a lookup keyed by the combination of types"** (v1 report, carried into the plan). On schemas, yes: the rules allocate a rank object per call and walk WeakMaps. On nodes the lookup is pointless. Integer-id tables and pair caches are no faster than the plain rules, and they cost code and memory. The plan should say: rank on nodes, without caches.
- **The brief's framing of identity** ("`nodeOf(d.vec3f)` is one shared node, ... `d.arrayOf(d.f32, 4)` made twice gives two nodes"). The hard part isn't arrays: structural comparison handles them at no measurable cost. The hard part is that the generator makes vector types the schemas don't share. A canonical vector/matrix table fixes that. Hash-consing isn't needed.
- **Expecting code-size savings from moving typing to nodes.** There are none from the rules alone. The schema guards and tables stay for CPU paths and the public API, and the node rules are about the size of what they replace. Bundle savings have to come from simplifying the generator around the rules, which the v1 report also said. Plan step 9 ("bundle size measured at every checkpoint") will show typing-by-node as a small cost, +0.2 to +0.6 kB brotli. That's expected, not a regression to chase.
- **Parity as the goal.** The schema rules are wrong for arrays, pointers and atomics, and the v1 generator depends on that in three places. A v2 typing pass should use WGSL's rules and fix those sites (`arrayLength`'s signature, pointer parameters), not reproduce the tag comparison.

## Files

- `packages/typegpu/src/wgsir/typing.ts`: the module.
- `packages/typegpu/tests/wgsirTyping.test.ts`: equivalence and rule tests.
- `S/typing/disagreements.json`: all 119 disagreements with inputs and both results.
- `S/typing/bench/`: `inject.mjs` (recording rewrites), `trace-setup.mjs`, `build.mjs`, `replay.mjs`, `designs.mjs`, `ab-run.mjs` (three-way v1 timing), `docs.mjs`, `size/` (bundle sizes and declaration inventory), `results/` (raw JSON).
- `S/typing/v1bench/results/`: v1 perf and bundle JSON for base, node ranks and the no-table variant.
