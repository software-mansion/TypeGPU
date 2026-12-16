# Flattening WGSIR from scratch

**Ship an iterative dependency-first linker and a small printer per language.** Use [direct](prototypes/direct.mjs) as the sketch. Sort independent named roots, discover from the final IR, reserve external names, then assign strict global names in postorder. Allocate parameters and locals per function, avoiding only directly referenced globals plus fixed names. Keep the public declaration array, concatenate within declarations, and join once. Drop legacy operand deferral. No permanent graph or cross-namespace text cache.

On the 255-function fixture, **direct** took **1.00 ms on Node and 1.17 ms on Bun**, against 1.02 and 1.12 for production. The spreads overlap. It allocated about 29% more on Node (3,179 vs 2,463 KiB), completed 10,000 calls where production overflowed at 4,000, and reduced the root-swap diff from 1,936 lines to zero. A global renamed to a common local hint changed four locals instead of 1,020 with a blanket ban. Per-hint counters took 1.02 ms on Node for 5,000 identical local hints in **stack**, versus 777 ms restarting at one.

**Remaining limitation.** Contiguous strict suffixes cannot guarantee edit-stable identities. Moving one shared helper earlier renamed 40 globals in **direct**. [Hashing duplicate hints](prototypes/hybrid.mjs) reduced that to zero, but changed the edited function's own name on all 36 edits inside colliding functions, including local-only changes. Keep strict names for readability and compatibility. Use the existing namespace to preserve names of unchanged objects across append-only resolves.

## Implementation contract

1. **Inputs and order.** Finish all patches and transforms first. Collect enables and directives separately in source order. Copy the ordered roots. Within runs of ordinary named roots stable-sort structs, then values, then functions by raw hint in UTF-16 code unit order (missing hint as empty string, original position breaks ties). Keep raw snippets, unnamed declarations and order-sensitive roots as barriers. Append references in template holes in source order as additional seeds. Keep original root indices for exports. The test only sorts ordinary named roots. Sorting by hint makes root swaps cheap but a root hint edit can move a whole subtree.
2. **Walk.** Push seeds in reverse. On entry skip previously emitted or finished declarations, reject a gray node with the active path, mark gray, push an exit marker, scan direct dependencies and reverse just the new stack slice. Mark black and append on exit. Follow attributes, parameter types, return type, body statements, explicit type uses, initializers, array counts, `useKind` and raw holes in source order. Visit callee before arguments and operands left to right. A reference ends at a declaration. Never revisit a local initializer at a use, blindly chase expression type metadata, emit an intrinsic's inner struct, or follow a raw declaration's own name hole as an edge. Handle raw WGSL before linking to other languages. No graph recursion or inferred generator evaluation order. Cost is linear in visited syntax occurrences and edges, plus root sorting and name probes. Pending siblings may occupy O(edges). The prototypes still recurse into expressions and blocks. If those can also be adversarial, give the inner visitor and printer explicit frames or an enforced nesting limit.
3. **Fixed names.** Before claiming generated names, reserve external type, callee and value identifiers, target ABI names, and literal identifiers in raw parts and templates, including raw locals visible around holes. Prefer parser metadata or a lexer spanning parts, skipping comments, with conservative reservation of uncertain tokens. An opaque string cannot establish real dependency edges. Require structured references or parse it for declaration-before-use targets. Validate duplicate definitions separately. The prototype scans ASCII tokens in the fixture template and sees `externalValueKind` on the walk. It is not a general WGSL lexer.
4. **Strict globals.** Use a common portable sanitizer and the union of the targets' reserved words, builtins, enumerants and prefix restrictions. Avoid `gl_` and double underscores, including at a suffix boundary. Use the same fallback for unnamed hints. For a sanitized base `b` start with `i = next.get(b) ?? 0`. Try `b` at zero, then `b_1`, `b_2`, etc. Check **every** candidate against reserved, committed and staged names, including explicitly hinted `b_1`. Claim it and save `i + 1`. This gives the smallest available suffix while names only accumulate. Give nameless declarations a separate emitted marker or the current empty-string sentinel. Never deduplicate by hint or hash. Retain the opt-in random policy separately. Today's “random” is a serial, so use a namespace global serial with collision checks and a function-private fallback serial for locals. The tested shared serial shows why the streams should be separate.
5. **Locals.** Reserve each function's direct global references, including signature and body type names, plus fixed names and any generated backend helpers in scope. Allocate parameters then statement declarations in lexical order with a new node→name map, used set and next map. Never release a name until function exit. Sibling blocks can get `i` and `i_1`. This needs no lexical undo log. The tested version rescans one function for direct references. Retaining edges temporarily during discovery could remove this scan, at a memory cost. Treat opaque code conservatively. Preserve original member identity and maintain a per-struct member mapping for illegal target spellings.
6. **Namespace.** Persist weak node→spelling bindings, taken globals, fixed identifiers, per-base counters and a separate emitted set per target/output stream. A prior name alone must never suppress first emission to another target. Skip the dependency closure only for already emitted nodes in that stream. Require immutable finalized nodes for reuse. Stage new names, fixed reservations, counters and emission marks in a per-call overlay. Commit only after printing succeeds. Reject new fixed identifiers conflicting with prior generated globals, or require a fresh namespace. Return only newly printed declarations and the current template. Coordinate directives once per assembled stream. Incremental output is history-dependent. The timed sketches use one stream and mutate state eagerly, so rollback and multi-stream bookkeeping are production requirements outside these measurements.
7. **Targets.** Share a short-lived `{ordered, names, fixed}` plan, a dependency visitor and naming utility. Precompute or replay the same local assignment order for common bindings. Let targets own type, expression, declaration and statement syntax, ABI wrappers, raw lowering, resource layouts and helper insertion. Reserve helper identifiers in advance or use a disjoint prefix. GLSL can emit helpers before their users without prototypes. For stage splits use per-stage reachability and emission marks. JS and Wasm can consume discovery alone and assign slots or indices, retaining public names where required. The current JS source backend does use identifiers. A common order and names are attainable on common IR. The emitted bytes differ by language and lowering.
8. **Text.** Switch on kind, use cached two-space indentation, expression strings and `+=` for each declaration, then `declarations.map(d => d.code).join('\n\n')`. Add enables and the current template separately. Keep formatting policy in printers. Preserve semantic parentheses, handle literal spellings once, and accept a one-time snapshot update for incidental whitespace, suffixes and order. Separate linking order from expression evaluation. No IR flags to recover the old eager/deferred accident.

## Results

Apple M5 Pro, Node 26.15.0, Bun 1.3.13, esbuild 0.25.12, Naga 30.0.1. [Fixture](prototypes/fixture.mjs) uses copied numeric tags and real tuple slots, 255 functions in three binary trees with shared leaf calls, diamonds and nested calls, 2 nested structs, 2 buffer bindings, 12 constants, 2,805 parameter/local bindings, repeated hints, math, branches, swizzles and a raw template defining one external. 271 declarations and 4,882 lines. Tests flatten prebuilt IR without parsing, resolution or device calls.

Times are **median ms per flatten [p25–p75]**. [Harness](bench.mjs) uses two fresh processes per engine, 44 warmup flattens per variant per process and 32 measured batches of five per process. Each shuffled round is followed by its reverse. GC counts. Read characters every 113 positions and consume lengths. Cache rows are warm on identical immutable nodes in fresh namespaces. Other rows link from scratch. Small deltas are inconclusive under load. The two process medians for direct were 0.95 and 1.04 ms on Node, 1.28 and 1.12 ms on Bun. Pooled relative MADs were 8.6% and 9.9%.

Alloc is estimated **KiB allocated per flatten on Node**, median of 18 separate batches of 32 using V8 `total_allocated_bytes` differences plus the buffer variant's explicit backing store. This includes allocator slack and runtime activity. Fine differences are noisy, especially for tiny outputs. Bun lacks the equivalent counter here. No retained-heap proxy. Min/Br is ES2022 tree-shaken minified JS and Brotli-11 bytes, excluding the common token import, generator and tests. **actual** is the full bundled source including token tables. Compare subset costs to **legacy**, never subtract them from the full bundle. WGSL is ASCII bytes. Deep means both engines completed 10,000 calls.

| Strategy | Node | Bun | Alloc | Min/Br | WGSL | Deep |
|---|---:|---:|---:|---:|---:|:---:|
| [actual](prototypes/actual.mjs) | 1.02 [0.96–1.17] | 1.12 [0.95–1.23] | 2463 | 18739/6008 | 125810 | no |
| [legacy](prototypes/legacy.mjs) | 1.06 [0.94–1.18] | 1.11 [1.02–1.27] | 3314 | 2865/1319 | 125810 | no |
| [demand](prototypes/demand.mjs) | 0.81 [0.74–0.95] | 1.00 [0.91–1.11] | 2952 | 2584/1210 | 126830 | no |
| [recursive](prototypes/recursive.mjs) | 0.84 [0.80–0.98] | 1.10 [0.97–1.31] | 3092 | 3544/1474 | 126830 | no |
| [stack](prototypes/stack.mjs) | 0.85 [0.79–0.94] | 1.09 [0.95–1.27] | 3021 | 3760/1573 | 126830 | yes |
| [breadth](prototypes/breadth.mjs) | 0.83 [0.76–0.92] | 1.06 [0.93–1.19] | 3054 | 3512/1465 | 126830 | yes |
| [roots](prototypes/roots.mjs) | 0.86 [0.78–0.97] | 1.04 [0.89–1.24] | 3039 | 3735/1555 | 126830 | yes |
| [group](prototypes/group.mjs) | 0.84 [0.79–0.99] | 1.04 [0.95–1.18] | 3068 | 3825/1606 | 126830 | yes |
| [sortedRoots](prototypes/sortedRoots.mjs) | 0.90 [0.81–1.03] | 1.08 [0.94–1.19] | 3086 | 3883/1642 | 126830 | yes |
| [direct](prototypes/direct.mjs) | 1.00 [0.93–1.13] | 1.17 [1.08–1.32] | 3179 | 4011/1680 | 126830 | yes |
| [seeds](prototypes/seeds.mjs) | 0.99 [0.93–1.11] | 1.18 [1.05–1.35] | 3127 | 4020/1683 | 126830 | yes |
| [depth](prototypes/depth.mjs) | 1.04 [0.96–1.20] | 1.16 [1.07–1.32] | 3122 | 4027/1689 | 126830 | yes |
| [levels](prototypes/levels.mjs) | 1.54 [1.46–1.68] | 1.74 [1.61–1.92] | 3460 | 4482/1865 | 126865 | yes |
| [finger](prototypes/finger.mjs) | 1.40 [1.29–1.55] | 1.63 [1.48–1.92] | 3354 | 4223/1758 | 136167 | yes |
| [hybrid](prototypes/hybrid.mjs) | 1.11 [1.02–1.22] | 1.36 [1.24–1.56] | 3286 | 4450/1849 | 132968 | yes |
| [ranked](prototypes/ranked.mjs) | 1.15 [1.07–1.28] | 1.32 [1.17–1.56] | 3373 | 4513/1880 | 126865 | yes |
| [retry](prototypes/retry.mjs) | 1.04 [0.96–1.15] | 1.18 [1.06–1.33] | 3077 | 3734/1567 | 126830 | yes |
| [scopes](prototypes/scopes.mjs) | 0.94 [0.84–1.09] | 1.22 [1.08–1.37] | 3627 | 3895/1640 | 125810 | yes |
| [unique](prototypes/unique.mjs) | 1.06 [0.98–1.17] | 1.16 [1.05–1.37] | 3007 | 3748/1571 | 145422 | yes |
| [qualified](prototypes/qualified.mjs) | 1.17 [1.07–1.28] | 1.27 [1.14–1.45] | 3452 | 3766/1586 | 193246 | yes |
| [random](prototypes/random.mjs) | 0.93 [0.86–1.09] | 1.06 [0.95–1.28] | 2919 | 3749/1572 | 139596 | yes |
| [late](prototypes/late.mjs) | 0.84 [0.78–0.97] | 1.05 [0.96–1.19] | 3062 | 3675/1559 | 126830 | yes |
| [concat](prototypes/concat.mjs) | 0.88 [0.82–1.00] | 1.02 [0.90–1.23] | 2938 | 3786/1586 | 126830 | yes |
| [chunks](prototypes/chunks.mjs) | 0.93 [0.84–1.06] | 1.08 [0.99–1.22] | 3275 | 3784/1590 | 126830 | yes |
| [docs](prototypes/docs.mjs) | 0.87 [0.81–1.06] | 1.13 [0.99–1.22] | 3253 | 3925/1630 | 126830 | yes |
| [buffer](prototypes/buffer.mjs) | 1.13 [1.06–1.24] | 1.49 [1.40–1.63] | 3258 | 3985/1692 | 126830 | yes |
| [cache](prototypes/cache.mjs) | 0.31 [0.30–0.34] | 0.18 [0.16–0.22] | 586 | 3831/1605 | 126830 | yes |
| [guard](prototypes/guard.mjs) | 0.40 [0.38–0.44] | 0.71 [0.66–0.75] | 644 | 4011/1706 | 126830 | yes |

### Stability

Each cell gives **extra inserted + deleted lines / renamed surviving bindings**, globals and locals combined. [Checker](check.mjs) computes exact line LCS including blanks, subtracting one insertion for an early call to existing helper 246, one insertion for an early `result` in root 0, four changed lines for renaming function 30 from `project` to a fresh hint (two original lines and their replacements), and zero for swapping the first two roots. A changed spelling counts once per binding, including the requested rename. New locals are excluded. Compare independently rebuilt fixtures by stable generator position. Moves are the minimum number of whole declarations to relocate by identity (call/local/hint/swap). Fwd counts direct forward global references in the base IR, excluding the external prelude. Each edit starts fresh. A reordered declaration can cost many lines, and repeated identical lines can hide moves.

| Strategy | Call | Local | Hint | Swap | Moves | Fwd |
|---|---:|---:|---:|---:|---:|---:|
| [actual](prototypes/actual.mjs) | 694/53 | 26/4 | 148/38 | 1936/98 | 4/0/0/78 | 0 |
| [legacy](prototypes/legacy.mjs) | 694/53 | 26/4 | 148/38 | 1936/98 | 4/0/0/78 | 0 |
| [demand](prototypes/demand.mjs) | 692/53 | 26/4 | 148/38 | 1920/97 | 4/0/0/79 | 0 |
| [recursive](prototypes/recursive.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [stack](prototypes/stack.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [breadth](prototypes/breadth.mjs) | 582/87 | 26/4 | 292/74 | 1496/63 | 3/0/0/69 | 296 |
| [roots](prototypes/roots.mjs) | 704/53 | 26/4 | 148/38 | 1952/97 | 4/0/0/81 | 289 |
| [group](prototypes/group.mjs) | 684/52 | 26/4 | 136/35 | 1904/97 | 4/0/0/77 | 0 |
| [sortedRoots](prototypes/sortedRoots.mjs) | 194/40 | 26/4 | 64/17 | 0/0 | 1/0/0/0 | 0 |
| [direct](prototypes/direct.mjs) | 194/40 | 26/4 | 64/17 | 0/0 | 1/0/0/0 | 0 |
| [seeds](prototypes/seeds.mjs) | 176/4 | 26/4 | 136/11 | 1466/63 | 1/0/7/36 | 0 |
| [depth](prototypes/depth.mjs) | 544/21 | 26/4 | 82/14 | 1264/95 | 3/0/1/37 | 0 |
| [levels](prototypes/levels.mjs) | 0/0 | 26/4 | 106/19 | 0/0 | 0/0/1/0 | 0 |
| [finger](prototypes/finger.mjs) | 76/1 | 28/5 | 4/2 | 1236/0 | 4/0/0/79 | 0 |
| [hybrid](prototypes/hybrid.mjs) | 38/0 | 26/4 | 0/1 | 0/0 | 1/0/0/0 | 0 |
| [ranked](prototypes/ranked.mjs) | 38/0 | 26/4 | 390/83 | 0/0 | 1/0/0/0 | 0 |
| [retry](prototypes/retry.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [scopes](prototypes/scopes.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [unique](prototypes/unique.mjs) | 1344/1202 | 3328/512 | 136/35 | 2074/2017 | 4/0/0/79 | 0 |
| [qualified](prototypes/qualified.mjs) | 1720/462 | 26/4 | 1084/385 | 4790/937 | 4/0/0/79 | 0 |
| [random](prototypes/random.mjs) | 1656/703 | 3076/641 | 0/1 | 2118/1166 | 4/0/0/79 | 0 |
| [late](prototypes/late.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [concat](prototypes/concat.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [chunks](prototypes/chunks.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [docs](prototypes/docs.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [buffer](prototypes/buffer.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [cache](prototypes/cache.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |
| [guard](prototypes/guard.mjs) | 688/52 | 26/4 | 136/35 | 1918/97 | 4/0/0/79 | 0 |

**Guard against a lucky edit.** [36 further sites](extra.mjs) all have a colliding hint. Columns 2–4 give median/max other globals renamed. Last three count how often the edited function itself changed name out of 36. A fingerprint of local body content changes when that body changes. A callee hint is also part of a caller's shallow fingerprint. Equal bodies, hash collisions, or crossing the unique/duplicate threshold still need tie handling.

| Strategy | Call | Local | Hint | Self call | Self local | Self hint |
|---|---:|---:|---:|---:|---:|---:|
| actual | 0/47 | 0/0 | 39/83 | 0 | 0 | 36 |
| stack | 0/41 | 0/0 | 37.5/82 | 6 | 0 | 36 |
| sortedRoots | 0/45 | 0/0 | 44/82 | 10 | 0 | 36 |
| direct | 0/45 | 0/0 | 44/82 | 10 | 0 | 36 |
| levels | 3/18 | 2.5/14 | 16.5/38 | 27 | 26 | 36 |
| ranked | 25/77 | 19/73 | 47.5/82 | 35 | 36 | 36 |
| hybrid | 0/0 | 0/0 | 1/1 | 36 | 36 | 36 |
| finger | 0/0 | 0/0 | 1/1 | 36 | 36 | 36 |
| scopes | 0/41 | 0/0 | 37.5/82 | 6 | 0 | 36 |

[One further rename](shadow.mjs) to the common local hint `result` changed 357 locals in 119 functions with the production walk and 1,020 in all 255 with a module-wide local ban, even with hashed globals. **direct** changed four in the one caller that needed the symbol. Naga accepted both WGSL and GLSL for this case. This is the reason to pay for direct-reference filtering.

### Stress and reuse

2,000 same-hint module constants, 5,000 same-hint locals in one scope, or a chain of 10,000 functions. [Stress](stress.mjs) alternates order, four warm rounds then seven measured, one flatten per round for slow retries and chains, four otherwise. The legacy sketch uses a Set for local probes. Production uses a visible-name array, so its pathological retry cost may be worse. The full source was tested on chains, not the expensive same-hint stress. Extra direct runs use [20 batches after ten warmups](stress-direct.mjs).

| Workload | Variant | Node ms | Bun ms |
|---|---|---:|---:|
| globals | stack | 0.55 [0.51–0.58] | 0.51 [0.43–0.54] |
| globals | sortedRoots | 0.52 [0.50–0.62] | 0.54 [0.49–0.56] |
| globals | hybrid | 0.85 [0.80–0.90] | 0.85 [0.84–0.88] |
| globals | legacy | 95.18 [93.92–96.13] | 85.09 [83.99–90.77] |
| globals | retry | 101.86 [101.41–102.36] | 86.08 [84.94–87.30] |
| globals | direct | 0.74 [0.72–0.88] | 0.61 [0.58–0.93] |
| locals | stack | 1.02 [0.95–1.13] | 1.07 [0.98–1.34] |
| locals | sortedRoots | 0.95 [0.89–0.98] | 1.18 [0.98–1.48] |
| locals | hybrid | 0.99 [0.92–1.07] | 1.25 [1.20–1.52] |
| locals | legacy | 677.82 [675.05–685.11] | 761.10 [742.77–808.96] |
| locals | retry | 777.40 [771.79–795.83] | 738.28 [729.63–758.61] |
| locals | direct | 1.40 [1.32–1.49] | 1.12 [0.99–1.20] |
| chain | stack | 6.71 [6.64–7.99] | 5.83 [5.66–6.21] |
| chain | sortedRoots | 6.09 [5.68–7.07] | 4.54 [4.33–5.79] |
| chain | hybrid | 7.58 [6.78–9.21] | 6.64 [5.86–7.04] |
| chain | direct | 9.48 [8.74–17.69] | 9.57 [9.04–9.84] |

- [Paired WGSL + GLSL 450](pair.mjs) used a shared plan and [separate GLSL printer](prototypes/glsl.mjs). Both outputs agreed on declaration order and all 2,805 parameter/local names, with an equivalent external prelude in GLSL. Sharing the direct plan took 1.83 [1.78–1.87] vs 1.96 [1.90–2.05] ms on Node, 1.50 [1.45–1.55] vs 1.61 [1.57–1.65] on Bun. One process per engine, 32 alternating batches of five after 20 warm batches. This tests the common subset, without measuring a full GLSL backend.
- Reprinting an already linked stack plan cost 0.70/0.93 ms (Node/Bun). Re-resolving all three emitted roots without a template took about 0.8/1.8 µs. Adding one fresh wrapper around an emitted root took 3.4/4.2 µs. These tiny times are directional. The namespace already skips both printing and traversal of prior helpers.
- [Cold nodes](extra.mjs) cost 1.28/0.96 ms for stack, 1.32/1.02 for identity caching and 1.60/1.12 with the stamp guard. Separate fresh graphs were built outside the timer, 20 batches of six after 12 warm batches. Compare only within this experiment. A smaller 15-function fixture, 100 flattens per batch, took 57/50 µs for direct, 48/45 for stack, 48/39 for production.

## Strategy sketches and decisions

All variants below inherit **stack** except where specified. The [template](template.mjs) is specialized by [generate.mjs](generate.mjs) before measurement.

- **actual** runs an [esbuild copy](copy/actual.ts) of the real WGSL flattener. `name → recursively print → append`. A global or wrapped global reference may wait until after an eager operand, callee or local. This behavior explains snapshot order, including cases where the IR has lost the original generator's sequencing.
- **legacy** models the same deferral on the fixture subset, visible scopes and retry-from-zero naming. It reproduced the production bytes on the base and all four edits. It adds cycle and late-conflict checks. The production walk silently emitted both definitions of `userBias` in the late-collision probe.
- **demand** uses plain recursive first-reach naming, left-to-right operands, per-function counters and postorder output. Small and quick, but still nests printer calls and needs the active caller names.
- **recursive** separates a recursive edge walk from naming and printing. Node overflowed at 4,000. Bun passed 4,000 and failed at 10,000. The full flattener and both recursive printers failed at 4,000 on both engines.
- **stack** replaces declaration recursion with `enter → children → exit` on an array. No material speed penalty relative to recursive discovery. It preserves caller adjacency and dependency order but changing root order changes numbering.
- **breadth** uses a FIFO of unseen declarations, seeding all roots first. It puts high-level code near the top. Forward edges violate the declaration array contract and require another scheduling step or prototypes for GLSL.
- **roots** emits all roots then uses a LIFO preorder per root for remaining nodes. Same forward-reference issue. Both preorder variants suppress revisits but miss cycles without a separate check.
- **group** stable-sorts postorder into structs, values and functions. Valid for this fixture only. An array count can depend on a constant, so a blanket bucket sort can violate dependencies. Grouping would need priority among ready nodes.
- **sortedRoots** sorts only the seeds before stack DFS. Cheap stability improvement for distinct root hints. Identical hints retain input order. It does not solve duplicate-helper renumbering.
- **direct** adds a set of names actually referenced in each function to sortedRoots. It preserves readable locals across unrelated global edits. This is the recommended tradeoff.
- **seeds** collects with BFS, sorts all seeds by kind and hint, then DFSes from each. More visits and encounter-order ties. A root swap still moved 36 declarations.
- **depth** computes `1 + max(dependency depth)` after postorder and sorts by depth, kind and hint. Topological, but it spreads callers from helpers and retains unstable equal keys.
- **levels** adds a body fingerprint as the final depth tie-breaker. Excellent on the one call insertion, expensive and unstable on changes inside duplicate groups.
- **finger** appends a 32-bit shallow FNV-style content fingerprint in base 36 to every hint. References contribute kind and hint. A counter resolves collisions. It keeps unrelated identifiers steadier but renames edited functions and leaves physical moves.
- **hybrid** sorts roots and fingerprints only duplicate sanitized hints. Strongest measured isolation for duplicate-heavy edits. Longer names, hashing cost, unstable own spelling, and a second occurrence renaming the first make this a poor fit for the existing strict contract. Stable source IDs would be preferable if generation ever supplies them. The current nodes have no such ID.
- **ranked** sorts each duplicate group by fingerprint before assigning ordinary suffixes. A rank change shifts a range of neighbors, including after a local edit. Reject.
- **retry** searches from 1 on each collision. It produces the same text as counters on this monotone scope and becomes quadratic.
- **scopes** records and restores used names and old counters on block exit. Siblings can reuse short names, saving 1,020 output bytes here. Extra bookkeeping and loop/continuing scope rules outweigh that saving.
- **unique** spends global suffixes on all locals. Adding one local changed 512 existing identifiers. **qualified** instead prefixes each local with its function name. It grew text by 52% and propagates global renames.
- **random** gives all globals and conflicting locals a shared serial suffix. This models the current strategy's serial idea in a separated walk. One inserted local shifted 641 bindings.
- **late** reserves explicit externals only during printing. It diagnosed a collision too late to fix it. Reserve first while discovering. The current raw literal text needs additional handling.
- **concat** concatenates declaration strings into the module. **chunks** pushes indentation, lines and newlines then joins each body. Both remain close to the ordinary one-join design.
- **docs** builds a nested line tree and indents in a second renderer. There is no line fitting requirement to justify the extra allocations.
- **buffer** sums declaration lengths, fills a fixed UTF-16 array and decodes once. It still needs per-declaration strings for the public API, and adds a full copy.
- **cache** memoizes a printed entry forever by node identity in a WeakMap. Fast on hits, demonstrably wrong after a different namespace reserves `shade`. Mutation and target differences add more invalidation cases.
- **guard** checks an exact ordered name-set stamp and each referenced spelling before reuse. Correct on the immutable single-target probe, with conservative misses. Any production key must also cover printer options, lowering, attributes, target and revisions. Skip the cache by default.

## Checks, limits and reproduction

[Checks](checks-node.json) verify unique global names, visible locals, reserved probes, declared-before-use where promised, canonicalized bodies and references, raw self holes, `useKind`, two-node cycles, repeated resolution, incremental roots, suffix collisions and stress completion. [Bun checks](checks-bun.json) agree on the four edit metrics. Naga validated 159 WGSL outputs from 27 variants (base, four edits and late-collision cases where accepted), plus the shadowing WGSL probe and four GLSL fragment outputs. The chain and large collision stresses used structural checks only. The outputs are fixture-specific, with one-argument calls, limited expressions and shallow blocks. No claim about real shader distributions, GPU execution, deep syntax trees, complete raw parsing or every transformed target. The key hurdles were raw self references, late fixed names, namespace-dependent cached text, ambiguous identical hints, state rollback on failure and allocator granularity.

Sources read were the checkout's `packages/typegpu/docs/{ir-port,ir}.md`, `src/wgsir/{index,flattenWgsl,target,flattenJs,flattenWasm}.ts`, resolution and namespace code, GLSL naming and flattening, the [author's journal](../../journal/flattener.md) and [prior study](../ir-shape/REPORT.md). The previous generic prewalk and this typed direct-edge scanner perform different work.

Run in this directory with Node 26, Bun, Naga and esbuild. The copied TypeScript and bundled production JS are included. `ESBUILD` and `NAGA` can override paths. No checkout writes. [Full per-run medians, allocation estimates and spreads](summary.json), raw samples and [validation artifacts](validated/) accompany this report.

```sh
node generate.mjs
node check.mjs && ~/.bun/bin/bun check.mjs
node extra.mjs && ~/.bun/bin/bun extra.mjs
node shadow.mjs
node pair.mjs && ~/.bun/bin/bun pair.mjs
node stress.mjs && ~/.bun/bin/bun stress.mjs
node stress-direct.mjs && ~/.bun/bin/bun stress-direct.mjs
for i in 1 2; do node bench.mjs "$i" && ~/.bun/bin/bun bench.mjs "$i"; done
node summary.mjs
node report.mjs
```
