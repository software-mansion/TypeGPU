# IR v2 spec: report

Branch `ir-v2-spec`, worktree `<worktree>`, based on `7036dcd12` (the IR scaffold). Head: `638b01295`.

## What I built

| File | What |
|---|---|
| `packages/typegpu/src/wgsir/index.ts` | The whole node set: types (existing), attributes (existing plus 10), expressions, value declarations, statements, module-scope declarations, directives, the `Module` interface, union types, category predicates as range checks. Every new kind has a doc comment with its grammar production and an example tuple. |
| `packages/typegpu/src/wgsir/meta.ts` | The kind table `LAYOUT` (one string per kind), `forEachChild`, copy-on-write `mapChildren`, `assertValidNode`, `assertValidModule`. |
| `packages/typegpu/src/wgsir/source.ts` | Source references in a side `WeakMap`: `withSource`, `sourceOf`. |
| `packages/typegpu/src/wgsir/entryIo.ts` | `entryPointOf(fn)`: stage, inputs and outputs of an entry function as a flat list. |
| `packages/typegpu/tests/internal/wgsirMeta.test.ts` | One valid example per kind (typed `Record<Kind, unknown>`, so a missing example is a type error), 31 malformed nodes, module checks, walker tests, entry IO test. |
| `packages/typegpu/docs/ir.md` | New section "The whole language" with the decisions below. |

Nothing outside `wgsir/` imports the new code. No generator, parser or printer was touched.

## Kinds: 106 in total

| Tag | Count | Kinds |
|---|---:|---|
| Types (256) | 46 | unchanged set: scalars, abstract, void, vec2-4, mat2x2-4x4, struct, array, atomic, ptr, externalName, intrinsicType, buffer, 7 sampled, 5 depth, external, 4 storage textures, 2 samplers |
| Attributes (512) | 16 | align, size, location, interpolate, builtin, invariant (existing); **group, binding, id, blendSrc, workgroupSize, diagnostic, mustUse, vertex, fragment, compute** |
| Expressions (768) | 18 | literal, construct, unary, binary, call, builtinCall, member, swizzle, index, rawExpr, externalValue; value declarations param, override, globalVar, globalConst, let, var, const (1017-1023) |
| Statements (1024) | 20 | block, assign, incDec, if, switch, loop, for, while, break, breakIf, continue, return, discard, exprStmt, constAssert, attributedStmt, comment, use, rawStmt; caseClause (only inside switch, outside the `isStmt` range) |
| Declarations (1280) | 6 | fn, rawDecl, alias, enable, requires, rawSelf |

Layout choices that make category checks single range compares:

- Value declarations sit at the end of the expression block, right before the statement block. `isExpr` is `768 <= k < 1024` (references are expressions), `isStmt` is `letKind <= k <= rawStmtKind` (local declarations are statements). `isValueDecl`, `isGlobalValueDecl`, `isLocalDecl` are sub-ranges.
- Stage attributes are contiguous (`isStageAttribute`).
- `isDecl` and `isRoot` need two to four ranges, because struct types (a type) and `const_assert` (a statement) are also roots.

## Differences from v1's node set (105 kinds), with reasons

| v1 | v2 | Why |
|---|---|---|
| `arrayExprKind` (type) | gone, `arrayKind` count is `number \| ExprNode` | One array kind. Expressions are always tuples, so a number in that slot is never confused with a bare node. |
| `attributeKind` (generic `[name, args]`) | gone, a kind for each WGSL attribute (`id`, `blend_src`, `diagnostic`, `must_use`) | The grammar has a fixed attribute set. A generic kind needs string matching in every consumer. |
| `addressOfKind`, `derefKind` | folded into `unaryKind` (`'&'`, `'*'`) | The grammar has them as unary operators. One less shape for walkers. |
| `incrementKind`, `decrementKind` | `incDecKind` with `'++'` / `'--'` | Same shape, op as a token like `assignKind`. |
| `blankLineStmt` | gone | Formatting flag. |
| `bare` on unary, binary, addressOf; `compactSignature` on fn; block-comment flag on comment | gone | Formatting flags. The printer decides parentheses from precedence. |
| `assignKind` with `undefined` lhs (phony) | lhs required; phony assignment is `exprStmtKind` | `f();` and `_ = e;` both evaluate and drop a value, so one node. The printer prints a `voidType` call bare and anything else as `_ = e;`. Keeps the lhs slot required. |
| `exprStmtKind` only for non-calls, calls valid as statements directly | every expression statement is `exprStmtKind` | Statement position holds statements only, so `isStmt` is one range and the validator can check categories. |
| `switchKind` clauses `[[selectors \| undefined], block]` | `caseClauseKind` nodes `[isDefault, selectors, block]` | No holes in expression lists, no un-kinded sub-tuples to special-case in the table. `case 1, default:` and `default:` normalize to one form. |
| `directiveKind` `[name, args[]]` | `enableKind`, `requiresKind` (one extension each); the `diagnostic` directive reuses the `diagnosticKind` attribute | One node per extension (`enable a, b;` and two `enable`s are the same). `diagnostic_control` is one production in the grammar for both uses. |
| `Module.enables: string[]` | `Module.directives: DirectiveNode[]` | Enables, requires and diagnostics in one place, as nodes. |
| `Module.template`, `Module.fixedNames` | gone | A template is a `rawDeclKind` root placed last. `fixedNames` is a raw-lowering detail, not part of the IR. See open questions. |
| raw decl contains itself in its parts | bare `rawSelf` placeholder | The IR has no cycles, so generic walkers can't loop forever. Immutable tuples can't contain themselves without mutation anyway. |
| raw nodes without language | `language: 'wgsl' \| 'glsl'` on all three raw kinds | Report step 7. |
| `externalValueKind` wraps an `externalNameKind` | `[externalValueKind, type, identifier]` | One less node per use. Name reservation looks at both kinds anyway. |
| group/binding index `-1` for "per module" | index `undefined` | No magic number. Same `Module.bindings` table keyed by attribute node. |
| `workgroupSizeKind` `[x, y?, z?]` numbers | `[x, y, z]`, each `number \| ExprNode`, all required | Override-sized workgroups; `(8)` and `(8, 1, 1)` are one form. |
| `globalVarKind` `[type, name, space?, access?, init, attrs]` | `[type, name, init, attrs, space, access]`, space always given, access exactly for 'storage' | `var` and `var<handle>`, `var<storage>` and `var<storage, read>` were two spellings each. Init and attributes now sit at the same positions as in `overrideKind`. |
| literal `[type, value: number \| boolean, wgsl?: string]` | `[type, value: number \| bigint \| boolean]` | Exact without a second representation. See "Literals" below. |
| fn `[..., compactSignature?]` | `[returnType, nameHint, params, body, attributes, returnAttributes]` | Flag dropped, rest unchanged. |

Kept from v1 unchanged in shape: `constructKind`, `binaryKind` (minus flag), `callKind`, `builtinCallKind` (template = node type, so `bitcast<T>` needs no slot), `memberKind`, `swizzleKind`, `indexKind`, `rawExprKind`/`rawStmtKind`/`rawDeclKind` (plus language), `useKind`, `commentKind`, `attributedStmtKind`, `constAssertKind`, `breakIfKind`, all value declarations except `globalVarKind`, `aliasKind`, and every type kind.

## Changes to the existing type and attribute nodes, and why the grammar forces them

1. **Vector and matrix component types are required and can be abstract.** `[vec2Kind, abstractInt]`, `[mat2x2Kind, abstractFloat]`. `vec2(1, 2)` is a `vec2<AbstractInt>`, `vec2(1.0, 2)` a `vec2<AbstractFloat>`. With `[vec2Kind]` (no basis, the old `AbstractTypeNode` form) the expression has no type that says which. Every schema already sets a basis, so no producer changed.
2. **`ArrayTypeNode` count is `number | ExprNode`.** `array<f32, capacity>` with an override.
3. **`@align`, `@size`, `@location` values are `number | ExprNode`.** The grammar takes an expression in every attribute that takes a number (`@location(LOC)`). Existing producers pass numbers and still type-check.
4. No other existing node changed. `interpolateKind` has two spellings (`[flat]` and `[flat, 'first']` can mean the same for some types, and `[perspective]` vs `[perspective, 'center']`). Not forced by the grammar, so I left it. **Suggest normalizing it.**

## How each rule from the brief is handled

- **Whole language up front.** Directives (`enable`, `requires`, `diagnostic`), `alias`, `const_assert` (statement and root), `override` with `@id`, attributes with expression arguments, override-sized arrays and workgroup sizes, expression statements and phony assignment, abstract numerics and composites, exact wide literals. Grammar parts without a kind are listed in `ir.md` (parentheses, `;`, attributes on loop/switch bodies, `@const`).
- **`typeOf(expr) === expr[1]` for every expression.** Value declarations are expressions and keep their type at 1. The validator checks slot 1 is a type for every expression kind (table code `t`), and a test checks it over all examples.
- **No formatting flags.** None exist. Every place with two spellings has one form (listed in the table above).
- **Raw nodes carry a language tag.** Validated against `'wgsl' | 'glsl'`.
- **Per-resolve facts not on nodes.** `@group`/`@binding` without an index read `Module.bindings`, keyed by attribute node. `assertValidModule` fails when a reachable one has no number.
- **Entry-point IO as nodes.** `entryPointOf(fn)` returns `{ stage, inputs, outputs }`, each `{ type, attributes, param, member }`. Derived from the function and cached in a `WeakMap`, so there is one source of truth. 605 B minified / 325 B brotli (esbuild).
- **Evaluation order for struct construction.** A rule, not a slot: operands of every expression are evaluated in tuple order. A generator that sees a JS object with keys out of member order and side-effecting values hoists them into `let`s. Then every target gets the right order for free, instead of each target reordering. The alternative (an order permutation on `constructKind`) would make every target do the hoisting.
- **Source references.** Side `WeakMap` in `source.ts`. A trailing slot would cost memory on every node of producers that never set it, can't exist on bare-number nodes, would make the kind table describe a variable tail, and every walker would have to copy it. The `WeakMap` costs nothing until used and is read only when an error is raised. `mapChildren` copies the reference to the copy (one `WeakMap.get` per rebuilt node, only on change). Cost when imported: 182 B minified.

### Literals

`value` is a JS number, except a bool is a boolean and an `abstractInt` outside the safe integer range is a bigint. Each value has one form: a safe abstract int as a bigint is rejected. Reasons: a JS number holds every f64 exactly, so every float literal, i32 and u32 fits. Only AbstractInt (i64) does not. A string token for every literal would make constant folding parse strings on the hot path, and v1's "number plus optional token" had two sources of truth (review found rounding bugs there). Negative values are literals; the parser folds `-` applied directly to a literal.

## The kind table

`LAYOUT[kind]` is a string, one character per tuple slot after the kind: `_` data; lowercase one child (`t e o s p b q i c d v a`); uppercase a list (`E S A P K`, plus `R` raw parts and `M` struct members). 106 entries.

- Typed `{...} satisfies Record<Kind, string>`, where `Kind` is derived from the numeric exports of `index.ts` (excluding `TAG_*`). I checked by deleting the `rawSelf` entry: `tsc` fails with TS1360. A test also checks every export has an entry and kinds are unique.
- Walkers only branch on: `_`, upper vs lower case, `v` (skip if a number), `R` (skip strings), `M` (members). The other letters exist for the validator.
- `mapChildren` returns the same node when nothing changed (tested over every example) and copies only the changed path (tested).

Notes for the sibling research task on alternatives:

- **Layout bits in the kind number:** the table has only 7 distinct walker shapes per slot (data, child, optional child, value, list, raw parts, members), and at most 6 slots per kind. 3 bits per slot × 6 = 18 bits. Kinds are < 2048 (11 bits), so a 32-bit kind could carry its layout, but that changes every kind number the lead's convention fixes. A cheaper middle ground: a `Uint8Array` per kind built from these strings at load.
- **Uniform layouts:** expressions are `[kind, type, ...]`, declarations `[kind, type, nameHint, ...]`, and global value declarations `[kind, type, nameHint, init, attributes, ...]`. Statements vary. Struct members and switch clauses were the irregular parts; clauses are now nodes, members stay (not mine to change).
- **Generated code:** the table is the source a generator would read. A generated `forEachChild` would be a 106-case switch.

## Checks run

| Check | Result |
|---|---|
| `pnpm exec tsc --noEmit -p packages/typegpu` | clean |
| Table completeness as a type error (deleted one entry) | TS1360, restored |
| `vitest run` on `wgsirMeta.test.ts`, `internal/wgsir.test.ts`, `wgsir.test.ts` | 177 passed |
| Full unit suite (`--project='!browser' --exclude individual-example-tests`), after the main commits | 281 files, 4,347 passed, 2 skipped, 0 failed |
| Full unit suite on the final head (`638b01295`) | 281 files, 4,348 passed, 2 skipped, 0 failed |
| `oxlint --type-aware --max-warnings=0` on `src/wgsir` and `tests/internal` | 0 warnings, 0 errors |
| `oxfmt --check` on changed files | clean |
| Treeshake app (`apps/treeshake-test`, named, tsdown), base `index.ts` vs this branch | 358 bundles, 0 differ in size |
| Own esbuild bundles of `tgpu.resolve` and a schema-only import, base vs branch | identical length; the only text differences are minifier-renamed identifiers. No layout strings or validator messages in either. |

Not checked: the full `pnpm test` (attest, built-package tests, circular deps), the webpack and namespace variants of the treeshake app, Naga (nothing prints WGSL yet). `packages/typegpu/dist` was last built from the **base** `index.ts` during the treeshake comparison, so a `TEST_BUILT=1` run in this worktree needs a rebuild first.

## Sizes

Minified, ESM, ES2022, brotli quality 11. esbuild 0.25.12, rolldown 1.2.14. Sizes are deterministic, measured once.

| Entry | esbuild min / br | rolldown min / br |
|---|---:|---:|
| `export * from wgsir/index.ts`, base (`7036dcd12`) | 1,763 / 711 | 1,760 / 702 |
| `export * from wgsir/index.ts`, this branch | 4,176 / 1,451 | 4,173 / 1,460 |
| only the category predicates + `typeOf` + `kindOf` | 983 / 326 | 982 / 320 |
| `export * from wgsir/meta.ts` (table, walkers, validator) | 8,641 / 3,101 | 8,727 / 3,033 |
| `forEachChild` + `mapChildren` only | 2,057 / 878 | 2,049 / 871 |
| `assertValidNode` + `assertValidModule` only | 7,628 / 2,672 | 7,732 / 2,663 |
| `source.ts` | 182 / 118 | 199 / 127 |
| `entryIo.ts` | 605 / 325 | 619 / 337 |
| `tgpu.resolve` bundle, base vs branch | 311,842 / 74,828 vs 311,842 / 74,955 | 175,396 / 42,844 vs same |

`export * from index.ts` is the worst case: it keeps every kind constant as an export. A real consumer pays only for the functions it calls, since both bundlers inline the constants. The +127 B brotli on the esbuild resolve bundle is identifier renaming noise (same length, different minified names), not code.

The validator is the bulk of `meta.ts`. It belongs in tests and DEV only. If it has to run in DEV builds of the library, guard its import behind the DEV flag.

## Open questions a parser or generator author will hit first

1. **Abstract typing in the parser.** `vec2(1, 2)` must get `[vec2Kind, abstractInt]`, and `vec2(1, 2.0)` `[vec2Kind, abstractFloat]`. The parser needs WGSL's conversion rank for constructor arguments and for binary operators mixing abstract and concrete. v1's parser had a version of this.
2. **Printing negative literals.** `-2147483648` as i32 can't be written as a literal (`2147483648i` is out of range). The printer needs `i32(-2147483647) - 1`-style output for the minimum of i32 and AbstractInt. Also `a - -1` must keep the space (`--` is a token).
3. **bigint in constant folding.** The generator folds abstract ints. Above 2^53 it has to use BigInt arithmetic and keep WGSL's overflow rule (an error, not wraparound). Targets that can't handle bigints throw.
4. **`exprStmtKind` spelling.** The rule "void call bare, otherwise `_ = e;`" changes `atomicAdd(&x, 1u);` to `_ = atomicAdd(&x, 1u);`. Both are valid. If the printer should print non-`@must_use` calls bare, it needs the `@must_use` list of builtins (user functions carry `mustUse` in their attributes).
5. **Side effects for hoisting struct arguments.** The generator needs a "may have side effects" predicate to decide when to hoist (calls to user functions, and builtins such as atomics or `textureStore`). Not in the IR yet.
6. **Type equality.** Struct and override-sized array types compare by node identity (WGSL: same override identifier means same type). Nobody has written `typesEqual` yet. Parser and flattener both need it.
7. **Aliases lose their name at use sites.** Type positions hold the aliased type, so a parsed `var c: Color` prints as `var c: vec3f`. Fine for round-tripping meaning, not for keeping user text.
8. **`tgpu.resolve` templates.** v1 had `Module.template`. Here a template is a `rawDeclKind` root with `voidType` placed last in `roots`. Whether raw-lowering still needs `fixedNames` (identifiers a template spells after its declarations are lowered) is for the raw-WGSL task to decide.
9. **Where enables come from.** Most are derivable from content (`f16` types, `clip_distances` and `dual_source_blending` builtins and attributes, subgroup builtins). The flattener can collect them during discovery. Explicit ones (from raw code) go in `Module.directives`. Nobody decided yet which producer owns this.
10. **Literal range checks.** The validator checks i32/u32 ranges and finiteness, but not f32/f16 ranges (`1e40` as f32).
11. **Bind group nodes.** `Module.bindings` is keyed by attribute node identity, so the generator must share one `@group` node per bind group and one `@binding` node per resource across all declarations of one layout.
12. **Entry IO for raw entry functions.** `entryPointOf` works on `fnKind` only. A raw WGSL entry function has to be parsed first.

## Hurdles

- The worktree was on branch `wgsl-ir-v2-spec` at `7036dcd12`, the task names `ir-v2-spec`. I created `ir-v2-spec` from it. Same base commit.
- `node_modules` wasn't installed, the first `pnpm exec tsc` installed it (20 s).
- esbuild doesn't drop the `LAYOUT` object when only an unrelated export of `meta.ts` is used. Importing just `withSource` cost 1,240 B instead of 182 B, so source references moved to their own module.
- A first test run failed on three of my own mistakes: the validator accepted a tuple kind written as a bare number, and `rawSelf` can only be validated inside a raw declaration. Both fixed, both now tested.
- An existing test (`kinds live in the block of their tag`) hardcoded that only types and attributes exist. Updated it to accept the five tags.
- Measuring the base treeshake numbers meant temporarily swapping `index.ts` and moving the new files out of the tree. Restored, `git status` clean.

## Where the brief or the plan was wrong

1. **"Explicit evaluation order for struct construction" (plan step 8) doesn't need IR data.** Defining tuple order as evaluation order and having the generator hoist gives every target the right order. A permutation slot would push the same hoisting into each target.
2. **"Entry-point inputs and outputs readable as nodes" doesn't need new nodes.** Storing IO lists in the function node duplicates what params and struct members already say, and a `mapChildren` that replaces a param would have to keep both in sync. A cached derived view gives targets the same thing.
3. **"Expression statements and phony assignment" are one thing**, not two. In WGSL only calls are expression statements, and phony assignment covers every other expression. v1 printed `1 + 2;`, which isn't valid WGSL.
4. **The kind order "expressions, statements, declarations"** in the brief is kept for the tags, but value declarations belong at the end of the expression block, not in the declaration block. A reference *is* the declaration node, so they are expressions, and this placement makes `isExpr` and `isStmt` single range checks.
5. **"Directives as nodes"**: `enable` and `requires` are nodes, the `diagnostic` directive reuses the attribute node rather than getting its own kind. The grammar defines one `diagnostic_control` for both.
6. **"Do not change the existing nodes unless the grammar forces it"** had to give way in four places (listed above). All four keep existing producers compiling.
