# Step 4: the flattener

Branch `ir-v2-flatten`, head `fa15ea8cf`, 7 commits on top of `5e8bcafb6`. Not pushed. Worktree `<worktree>`.

## What I built

All new files. No file that existed before changed, except `docs/ir.md` (a new "Flattening" section and one corrected sentence).

| File | Lines | What it is |
|---|---:|---|
| `src/wgsir/flatten/shared.ts` | 613 | The target-independent pass: discovery, order, names, directives, the transaction. `Target`, `Printer`, `PrintContext`, `NamingRules`, `flattenWith`. |
| `src/wgsir/flatten/state.ts` | 109 | `FlattenState`: layered overlay with `begin()` / `commit()`. |
| `src/wgsir/flatten/children.ts` | 8 | `eachChild`, the one swappable child-iteration primitive (today `forEachChild` from `meta.ts`). |
| `src/wgsir/flatten/wgsl.ts` | 833 | The WGSL printer and `wgslTarget`. |
| `tests/internal/wgsir/*.ts` | 2,428 | Short builders, the every-kind module, the random generator, the 255-function module, a Naga wrapper. |
| `tests/internal/wgsirFlatten*.test.ts` | 833 | 77 tests in three files. |

### The shared pass

- **Discovery** walks each declaration with an explicit stack. The order between declarations is a second explicit stack with an exit marker. No recursion anywhere. A 10,000-function chain flattens (test). A cycle throws "X depends on itself".
- What discovery collects per declaration: global edges in first-reference order, fixed identifiers (external names and values, every identifier raw text spells), derived enables, and whether a raw declaration spells its own name.
- **Order**: dependencies first. Among runs of ordinary named roots, a stable sort by hint, as in v1's "direct" strategy. Raw declarations, `const_assert` and hintless roots are barriers and keep their place. Swapping two roots gives byte-identical output (test).
- **Global names**: everything fixed is reserved first, plus WGSL keywords, reserved words, builtins and enumerants (the sets in `nameUtils.ts`). Then one counter per sanitized hint: `foo`, `foo_1`, `foo_2`. Every candidate is checked against reserved, fixed and taken names, so an explicit hint `foo_1` can't collide.
- **Local names** are per function. They avoid fixed names and the names of globals the function references directly, nothing else. A global named `result` renames only the locals of functions that reference it (test). 5,000 locals with one hint use per-hint counters: 5k vs 20k locals scale at a ratio under 8 (test asserts linear time).
- **State**: `flattenWith` opens a layer with `state.begin()`, stages names, counters, fixed names, directives and target data there, and commits only at the end. A throw drops the layer. A linker keeps one state: a second call prints nothing it printed before, and a failed call leaves the state as it was (tests for both). Target data (`getData`/`setData`) is staged the same way.
- **Report**: every printed declaration comes back as `{ node, name, code, deps, enables }`, `deps` being the direct global dependencies the printer asked a name for.
- **Bindings**: an index written in the node wins. Otherwise `Module.bindings.get(node)`. Missing: throws "The module has no index for @group of 'v'".

### The WGSL printer

- **Parentheses** come from WGSL's grammar: each expression has a form (primary, unary, multiplicative, additive, shift, relational, `&&`, `||`, `&`, `|`, `^`), and each operator lists which forms it accepts on each side. That covers the no-mixing rules: `a & b | c` and `a && b || c` get parentheses, `a << b << c` too. 25 cases plus a Naga run.
- **Template lists**: an identifier followed by `<` can start a template list. `f(a < b, c > d)` is read as `f(a<b, c>d)`. The printer parenthesizes a non-last call argument that exposes a `<`, and the right side of `<` when it's a `>>`. Found by the random modules.
- **Literals**: `5i`, `5u`, `2.0` for an integer-valued abstract float, `1.5f`, `0.25h`, the shorter of decimal and exponent form. The smallest i32 prints as `i32(-2147483648)`, the smallest AbstractInt as `(-9223372036854775807 - 1)`. bigints are range-checked. f32 and f16 values out of range and non-finite values throw. `-(-5i)`, `-(-x)` and `x - -5i` never form `--`.
- **Intrinsic types** (`__frexp_result_f32` and so on) and abstract types are never spelled. Construction of an unspellable type uses the inferred form (`vec2(...)`). If a type must be spelled, it throws, naming the source label: "The type '__frexp_result_f32' can't be spelled out in WGSL, it can only be inferred (e.g. 'let r = frexp(x);'), in 'shade' (r in shade.ts)".
- **One spelling per node**: `vec3f`/`vec3h`/`vec3<bool>`, `mat2x3f`, `ptr<storage, T, read>`, `@workgroup_size(64)`, `case 3i, default:`, `{}` for an empty block, `(*p).a` for a member of a dereference.
- `typesEqual` (open question 6) lives in the printer. Structs and override-sized arrays compare by identity. A `let` gets a type only when its initializer's type differs.

### Target interface

```ts
interface Target { readonly languageKey: string; flatten(module: Module, state: FlattenState): FlattenResult }
interface Printer { rules: NamingRules; declaration(decl, ctx: PrintContext): string; directive(d): string }
```

A GLSL printer would bring its own `NamingRules` (reserved words, `gl_` prefix) and `Printer`, and call `flattenWith`. The shared pass never looks at WGSL syntax except through the raw-text lexer, which only finds identifiers and is the same for GLSL. Raw nodes in another language throw. I did not write a GLSL printer, so this shape is untested for GLSL.

## Open questions settled

- **Q2, negative literals**: printed as above. `i32(-2147483648)` is valid and simpler than the suggested `i32(-2147483647) - 1`: `-2147483648` is an AbstractInt that fits i32, then converts. Naga accepts it. The AbstractInt minimum needs the subtraction because `9223372036854775808` doesn't fit.
- **Q4, expression statements**: bare for void calls, user functions without `@must_use`, and the atomic read-modify-write builtins (`atomicAdd` and so on, a closed list). Everything else is `_ = e;`. Naga rejects a bare call to a `@must_use` builtin, so the list must stay closed.
- **Q9, enables**: the flattener owns derived enables. It finds `f16` (the type), `clip_distances`, `primitive_index`, `subgroup_*` builtins, `subgroup*`/`quad*` builtin calls, and `@blend_src`. They're reported per declaration and printed once per state. Producers only put enables that can't be derived (raw code) in `Module.directives`. Explicit enables print first, then derived ones, then the other directives.
- **Q11, bind group nodes**: the spec report says the generator *must* share one `@group` node per group. Not needed. The table needs an entry per distinct index-less node, sharing is allowed, and an explicit index in the node wins. The every-kind module shares one node across 19 resources; the procedural module uses one node per resource.

## Checks run

| Check | Result |
|---|---|
| `tsc --noEmit -p packages/typegpu` | 0 errors |
| `oxlint --type-aware --max-warnings=0` on `src/wgsir` and `tests/internal` | 0 warnings |
| `oxfmt --check packages/typegpu` | clean (841 files) |
| The three flattener test files | 77 passed |
| Full unit suite, `vitest run --project='!browser' --exclude individual-example-tests` | 220 files, 3,514 tests passed |
| Every-kind module, `assertValidModule` then Naga 30.0.1 | valid. It reaches every kind except `bufferKind` and `attributedStmtKind`, which Naga can't parse; those two have their own snapshots. |
| Random modules, `assertValidModule` + flatten + Naga, seeds 0–9,999 | 10,000 printed, 0 threw, 0 Naga failures, 20.77 MB of WGSL, 48 s wall with 8 Naga processes |
| Same, seeds 100,000–109,999 | 10,000 printed, 0 failures, 20.90 MB |
| In-repo random test | 50 seeds valid and deterministic, 200 seeds through Naga (skipped when `naga` isn't installed) |
| Node 26 vs Bun 1.4.5 output, seeds 0–999 + procedural module | identical SHA-256 |
| Hand-written walker vs `forEachChild` | same child sequences on 128,397 distinct nodes |
| Tree shaking: `apps/treeshake-test`, `named --tsdown` | 358 bundles, none contains a flattener string. No library file imports `wgsir/flatten`, and `package.json` exports don't reach it. |

Random modules reach 76 of the 94 kinds my count recognizes, and 30 operators. They miss most texture types, `@align`/`@size`, `use`, `@blend_src`, intrinsic types, buffers and attributed statements. The every-kind module covers those.

### How each Naga rejection was classified

Before the final runs, the random modules turned up these failures, roughly 12 in the first 2,300 modules and 2 in the next 15,000:

- **Printer bugs (1 class)**: the template-list ambiguity above (`a < b >> c`, `f(a < b, c >= d)`). Fixed in the printer, with tests.
- **Generator bugs (about 10 classes)**: wide literals inside constant subexpressions (overflow in `cross`/`dot`), pending `var` declarations taken by inner blocks, a pending declaration lost before a final return, a loop exit condition built after the body, unordered `clamp` bounds, constant `abs`/negation overflow, duplicate override ids, wide override initializers, bool vectors in arithmetic. All fixed in the generator.
- **Spec gaps**: none found.
- **Naga bugs (4)**, worked around in the generator. Repros in `tools/naga-repros/`:
  1. `select(vec4f(vec3f(1f), 2f), vec4f(1f), vec4<bool>(true))` in a `let`: panic, "entered unreachable code", `constant_evaluator.rs:3685`.
  2. `select(vec4f(3.5), vec4f(vec3f(1f, 2f, 3f), 8f), vec4<bool>(false, false, true, false))`: "Constructor expects 4 components, found 2".
  3. `let s = 0i; let v = vec2i() / s;`: rejected as division by zero. `s` is a `let`, so this is a runtime division, which WGSL defines.
  4. `let h = vec3i(1i, 2i, 0i); x % h`: the same with a vector.

Naga also can't parse `@diagnostic` on a statement, `enable subgroups`, `unrestricted_pointer_parameters` and `buffer<N>`, so those are snapshot-only.

## Measurements

### Fixture

`tests/internal/wgsir/procedural.ts`, built by hand with the IR builders. It mirrors the bench's "Procedural" workload (`apps/resolution-time/procedural.ts` at depth 7): a full binary tree of 255 functions plus `main`. Inner nodes (`wave`, `acc`, `rotate`) call both children and also run two leaf-style bodies. Leaves (`base`, `blend`, `threshold`, `filter`) read two uniforms and a 7×7 storage grid of a `Cell` struct. Plus 12 constants and an external `time` from a raw prelude. Hints repeat on purpose. Output: 270 declarations, 4,519 lines, 142,514 bytes, valid in Naga. The bench's own Procedural emits 118,928 bytes; v1's flatten fixture 126,830.

### Method

esbuild bundles of the flattener (ESM, ES2022, not minified). One process runs four variants interleaved: table or hand-written walker, each with the WGSL printer ("full") and with a no-op printer ("shared": discovery, order, names, commit; no locals). 40 warm-up rounds, then 40 rounds of 5 flattens per variant, order shuffled and then reversed every other round. Each flatten uses a fresh state, so it prints everything. Three processes per engine, run sequentially. Load average was 8.7–10.9 on 15 cores (other agents). Scripts in `tools/bench/`.

### Flatten time, median ms [p25–p75], three processes

| Variant | Node 26.15.1 | Bun 1.4.5 |
|---|---|---|
| full, table walker (kept) | 1.79 [1.76–1.84], 1.94 [1.85–2.25], 1.81 [1.78–1.87] | 1.25 [1.15–1.62], 1.17 [1.12–1.57], 1.13 [1.10–1.50] |
| full, hand walker | 1.76 [1.72–1.80], 1.90 [1.81–2.14], 1.78 [1.75–1.85] | 1.18 [1.07–1.56], 1.08 [1.02–1.43], 1.05 [1.01–1.39] |
| shared, table walker | 0.93 [0.92–0.95], 0.96 [0.93–1.06], 0.93 [0.92–0.94] | 0.52 [0.49–0.59], 0.50 [0.49–0.53], 0.49 [0.48–0.51] |
| shared, hand walker | 0.89 [0.87–0.90], 0.93 [0.90–0.99], 0.90 [0.88–0.92] | 0.43 [0.41–0.45], 0.42 [0.40–0.44], 0.41 [0.40–0.42] |

- The same code measured 3.2 ms (Node) earlier in the day under heavier load. Absolute numbers moved by more than 70% over time. Only comparisons inside one process are solid.
- v1 for reference, not run side by side (`S/ref` is read-only): its "direct" flattener took 1.00 ms on Node and 1.17 ms on Bun on its 126,830-byte fixture; inside a real resolve of the bench's Procedural, flattening took 1.03–1.26 ms on Node and 0.92–0.94 ms on Bun. This one is in the same range on Bun, and about 1.5–1.9× on Node. I didn't find a single hot spot: discovery is about 45% of a full flatten, the expression printer about 25%.
- One optimization kept: discovery no longer pushes leaf numbers (scalar types, `f16`, `rawSelf`) on its stack. A/B in one process: shared pass 1.06 → 0.96 ms on Node, 0.55 → 0.51 on Bun.

### Walker: kept the table

The hand-written walk (`tools/bench/childrenHand.ts`, one `switch` over all layouts) is 3–4% faster on the shared pass on Node and 17% on Bun. On a full flatten that's 2% and 7%. I kept the table walker because:
- The validator and `mapChildren` already need the table. Once either ships with the flattener, the hand walk adds 475 brotli bytes instead of replacing 630.
- It's a second encoding of 106 layouts that has to match the table by hand.
- Swapping is one line in `children.ts`, and the hand walk is proven equivalent on 128,397 nodes if someone wants it later.

### Size, minified and brotli-11 bytes

| Part | esbuild 0.25.12 | Rolldown 1.2.14 |
|---|---|---|
| Shared pass (`shared.ts`, `state.ts`, the table walker) | 8,310 / 3,170 | 8,507 / 3,095 |
| Shared pass with the hand walker | 8,467 / 3,000 | 8,678 / 2,952 |
| WGSL printer alone (shared pass external; includes the `nameUtils` sets) | 16,301 / 5,575 | 15,567 / 5,565 |
| Both, table walker | 24,496 / 8,457 | 24,007 / 8,346 |
| Table walker alone (`LAYOUT` + `forEachChild`) | 1,500 / 630 | |
| Hand walker alone | 1,672 / 475 | |

## Spec changes

None to the IR types, the kind table or the validator. `docs/ir.md` gained a "Flattening" section (enables, expression statements, negative literals, bindings, unspellable types) and one corrected sentence: "Nothing on the resolve path imports `meta.ts`" is only true until `tgpu.resolve` uses the flattener, since the flattener walks with `forEachChild`.

## What I didn't check

- Nothing goes through `tgpu.resolve`. No GPU ran any of this WGSL. Naga is the only validator; Tint/Dawn weren't run.
- No GLSL printer, so the `Target` shape is unproven for a second language.
- The 10,000-module runs use a script outside the repo (`tools/fuzz.ts`). The repo test runs 200 seeds through Naga, and skips that if `naga` isn't installed (CI doesn't have it).
- Memory allocation per flatten wasn't measured.
- `subgroups`, `unrestricted_pointer_parameters`, `buffer` and statement `@diagnostic` output is only snapshot-tested.
- Raw text is scanned with a small identifier lexer (comments, numbers, members after `.` skipped). It's conservative: any identifier raw text spells is reserved for everyone. It doesn't parse.

## Hurdles

- **Naga's constant evaluator** produced most of the false failures. I had to reduce each failure (`tools/reduce.py`, line deletion) to tell a Naga bug from a generator bug. Four were Naga bugs.
- **WGSL's const-expression rules** made the generator the largest file (1,584 lines): integer overflow and division by zero are errors in constants, and lets with constant initializers are still not const.
- **Noisy machine**: the same code ranged from 1.8 to 3.2 ms across the day. I only trust in-process interleaved comparisons.
- **A lint autofix changed generator output**: `oxlint --fix` turned a random-comparator `sort` into `toSorted`, and 1,250 of 2,000 seeds then printed differently. I caught it by diffing outputs and replaced the shuffle with a seeded Fisher–Yates, then reran both 10k sets.
- **zsh doesn't split unquoted variables**, so `oxfmt $FILES` saw "zero files" and passed. Passing directories fixed it.

## Where the brief or the plan was wrong

1. **"Roots in order"**: output order isn't root order. Following v1's research, roots are sorted by hint within runs, so swapping roots changes nothing. Declarations still come after their dependencies.
2. **The template-list ambiguity** isn't in the plan or the spec, but it's a real printer rule. Precedence alone produces invalid WGSL for `f(a < b, c > d)`.
3. **Spec Q11** says the generator must share `@group` nodes. It doesn't have to.
4. **Spec Q2** suggests `i32(-2147483647) - 1`. `i32(-2147483648)` is valid and simpler.
5. **"≥10,000 modules through Naga, each rejection classified"** assumes Naga is a reliable oracle. Four rejections were Naga bugs, so the generator now avoids patterns that are valid WGSL. Those patterns (vector `select` with a partial constructor, division by a zero `let`) aren't covered by the random runs.
6. **The comparable benchmark** (`ref/.../bench/`) times whole resolves, not flattening. The comparable v1 number is in `flatten-strategy.md` and the perf journal, on a different fixture, and couldn't be rerun.

## Tools

`tools/` holds the fuzz runner, the reducer, the Node/Bun hash check, the bench and size scripts with their raw output (`final-perf.jsonl`, `final-size.txt`), the hand walker, and the four Naga repros. They import from the worktree by absolute path.
