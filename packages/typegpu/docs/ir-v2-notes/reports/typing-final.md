# Node typing, final form for the v2 generator

Branch `ir-v2-typing-final`, head `552b57228`. It's `ir-v2` at `6e1535876` with `ir-v2-typing` merged (`a25af93db`), plus three commits. Nothing is wired into the generator.

## What changed

Three modules under `packages/typegpu/src/wgsir/`:

| Module | Lines | What | Who imports it |
|---|---:|---|---|
| `typing.ts` | 959 | The type rules. 56 runtime exports, each with a one-line doc | Nothing yet. The generator port |
| `typeNodes.ts` | 75 | `vecOf`, `matOf` (one node per vector and matrix type), open structs | Vector and matrix schemas, `meta.ts` |
| `layout.ts` | 140 | `sizeOf`, `alignOf`, `bufferViewAccepts` | Nothing yet. The buffer view lowering |

Spec and validator (`index.ts`, `meta.ts`, `docs/ir.md`):

- `unknownType = 264`, a bare type node that exists only during generation. `assertValidNode` rejects it. `conversion` gives `NO_CONVERSION` for it, also to itself.
- Open structs: `openStruct(nameHint)`, `addMember`, `closeStruct`, `isOpenStruct`. The open set is a `WeakSet` (marked pure). `assertValidNode` rejects an open struct and, per WGSL, a struct without members.
- `AbstractTypeNode` is now just the two abstract scalars. The spec had already made the component of vectors and matrices required and allowed it to be abstract (`[vec2Kind, abstractInt]`). The elementless form was gone from `VectorTypeNode`, but `AbstractTypeNode` still listed abstract vectors and matrices as a second spelling. Now there's one.
- `docs/ir.md`: shared vector and matrix nodes, a section "Types during generation", and the equality rule (structs and expression counts by identity).

Schemas: `d.vecNx` and `d.matCxR` take their node from `vecOf` / `matOf`. So `nodeOf(d.vec3f)`, the swizzle type of `v.xyz`, the column type of `mat3x3f`, the node of `d.location(0, d.vec3f)` and of `d.unorm8x4`'s WGSL type are all one object. Tests check this with `toBe`.

`std/numeric.ts` exports `floatReduction` and `variadicUnifySignature` (internal module, `std/index.ts` re-exports by name, public API unchanged), so tests can compare against them.

### Recommendations from the earlier report, applied

- **Integer id table removed**, and `conversionUncached` with it. `conversion` computes the rules directly.
- **Structural equality, identity first, no cache.** `typesEqual` starts with `a === b`, and its own internal callers (`uniqueTypes`, array elements, pointees) inline the check before calling it. Structs are nominal. External names compare by identifier. Intrinsic structs compare by spec name, since they're language types. Everything else compares slot by slot. The old version recursed into every object slot, so it would have compared an override count expression as if it were a type. It now compares array counts with `===`.
- **One table of canonical vector and matrix nodes**, in `typeNodes.ts`, used by schemas and rules. It's a separate module so schema-only bundles don't get the rules (checked, see tree shaking).
- **Abstract vectors and matrices**: `vecOf` and `matOf` take abstract components. Conversion of `vecN<S>` and `matCxR<S>` ranks like `S` (`vec3<abstractInt>` to `vec3f` is rank 6, `mat2x2<abstractFloat>` to `mat2x2f` rank 1). Before, matrices only converted to themselves. `concretize` handles vectors, matrices and arrays of abstract components. Binary operators unify the components of two same-shape composites (`vec3<abstractInt> + vec3f` is `vec3f`) and turn an abstract composite concrete when it meets a scalar (`vec3<abstractInt> + f32` is `vec3f`). Concrete composites keep the old rule: `vec3i + vec3f` throws.
- **Generation-only types**: I agree they're needed, with one caveat on `unknownType`:
  - Open structs are needed. The inputs of an auto IO entry function are known only after its body is generated, but expressions in the body already hold values of that struct type. With nominal structs, holding the node and adding members later costs nothing. The alternative (v1's opaque external name, replaced at the end) means rewriting every expression that holds the type. `memberType` works on an open struct, so `in.uv` can add the member and then type the access.
  - `unknownType` is needed only if the generator keeps one `type` field on everything it returns, GPU expressions and JS values alike. Today 54 sites compare `dataType === UnknownData`, and a bare node makes that a mechanical port. The typing inventory recommends keeping JS values boxed outside the IR. If the port does that fully, `unknownType` can go. It costs one constant and one validator line.

### Rules (WGSL, not the old tag comparison)

- Arrays: `array<S, N>` to `array<T, N>` with the rank of `S` to `T`, same count (numbers equal, or the same count node). Struct-to-struct casts are allowed only at the top level, not as array elements. The earlier module allowed `array<StructA, 2>` to `array<StructB, 2>` by recursing into the struct rule.
- Pointers, atomics, textures: only to an equal type.
- Structs: the TypeGPU rule stays (any struct casts to any struct at rank 1, member by member, failing later with a specific error). WGSL has no struct conversions, but the brief limits the tightening to arrays, pointers, atomics and textures, and the existing errors are good.
- The buffer view rule (a pointer to `d.buffer` accepts any large enough memory in the same address space) left `conversion` for `layout.bufferViewAccepts`. It's a TypeGPU rule, it needs `sizeOf`, and only the buffer view lowering needs it. That keeps the layout code off the resolve path.
- **`legacyTagCompatible(src, dest)`**: the separately exported compatibility predicate. True for arrays, pointers, atomics and textures of the same kind, whatever their parameters. Its doc names the three places that need it: `arrayLength`'s signature (pointer in another address space), pointer parameters given a pointer in another address space, and nested comptime arrays with no common element type. The port can use it as a fallback where `conversion` says `NO_CONVERSION`, then delete it once those places are fixed.
- **`mat × vec` checks dimensions and components.** `matCxR * vecC` is `vecR`, `vecR * matCxR` is `vecC`, `matKxR * matCxK` is `matCxR`. Both sides must have one float component (an abstract float vector converts). `mat3x3f * vec3i` and `mat3x3f * vec3h` throw now.
- Implicit pointers are still an argument (`conversion(..., srcImplicitPtr)`, bit masks in `convertTo` and `bestConversion`). Nothing on type nodes.
- Override-sized arrays: equal exactly when they hold the same count node, per the spec. So `array<f32, n>` twice with one override `n` is one type. `array<f32, n * 2>` built twice from two expression nodes is two types (WGSL says the same for override expressions that aren't a bare identifier). `arrayLengthType` gives the count expression's type for them. The task also says "overflow-sized arrays". I found no such concept in the spec, the IR or the code, so I read it as the same rule for every count that's an expression. If it means something else, it isn't covered.

### Entry points

Each has a one-line doc in the file. Grouped as the task listed them:

| Group | Exports |
|---|---|
| Categories | `isNumericScalar`, `isScalar`, `isFloatScalar`, `isIntegerScalar`, `isAbstract`, `isVector`, `isMatrix`, `isStruct`, `isArray`, `isPtr`, `isAtomic`, `componentOf`, `componentCount`, `matrixColumns`, `matrixRows` |
| Equality | `typesEqual` |
| Conversion rank | `conversion` (packed `rank * 8 + action`), `rankOf`, `actionOf`, `castTarget`, `ACTION_*`, `NO_CONVERSION`, `legacyTagCompatible` |
| Best conversion, one target | `convertTo(types, target, implicitPtrMask)` |
| Best conversion, list of targets | `bestConversion(types, candidates?, implicitPtrMask)`, `BestConversion` |
| Unification | `unify`, `unifyStrict`, `concretize` |
| Operators | `unarySignature('-' \| '!' \| '~' \| '*')`, `binarySignature` (all WGSL binary operators, WGSL rules: integer `/` stays integer, comparisons give `bool` or `vecN<bool>`), `addSignature`, `mulSignature`, `divSignature` (JS `/`: scalars divide as floats), `bitShiftSignature` (`std.bitShift*`), `Signature`, `SignatureError` |
| Std families | `unifyRestrictedSignature`, `floatReductionSignature`, `variadicUnifySignature`, `anyFloat`, `anyFloatVec`, `anyConcreteInteger` |
| Constructors | `constructorSignature(target, args)`: scalars, vectors, matrices, structs, fixed arrays, with WGSL arity (a matrix takes all components or all columns, not a mix) |
| Access | `isValidSwizzle`, `swizzleType`, `matrixColumnType`, `structOf`, `memberType`, `indexType` (arrays, vectors, matrices, through pointers), `arrayLengthType` |
| Pointers | `derefType`, `pointerTo`, `isWritablePtr` |

Removed from the earlier module: `typeId`, `conversionUncached`, `findBest` (now internal), `scalarOf` (now `componentOf`, abstract included), `isBuffer`, `isNaturallyEphemeral` (same as `isScalar`), `operatorResultType` and `comparisonOperandsValid` (replaced by `unary/binarySignature`), `shiftAmountType` (inside `binarySignature`), `unaryIdentitySignature`, `dotSignature`, `mixSignature` (single-use, they belong with their std row), `constructorArgTypes` and `constructorArityValid` (now `constructorSignature`), `vecOf`/`matOf` (moved to `typeNodes.ts`), `sizeOf`/`alignOf` (moved to `layout.ts`).

### Size

Bundled from source with the earlier task's harness (`S/typing-final/size/`, esbuild and rolldown, minified, brotli quality 11). Bytes, min / brotli:

| Entry | esbuild | rolldown |
|---|---:|---:|
| `typing.ts`, every export | 9,894 / 3,337 | 9,776 / 3,260 |
| `typing.ts`, the exports the default resolve path will pull (all except types) | 9,891 / 3,334 | 9,776 / 3,260 |
| `typing.ts`, conversion, best conversion, unify only | 3,508 / 1,328 | 3,423 / 1,263 |
| `typing.ts`, operators and constructors only | 7,311 / 2,525 | 7,180 / 2,413 |
| `typeNodes.ts`, `vecOf` + `matOf` | 207 / 150 | 208 / 156 |
| `typeNodes.ts`, open structs | 260 / 179 | 257 / 176 |
| `layout.ts`, every export | 1,626 / 674 | 1,601 / 650 |
| resolve a lit surface (today's generator) | 299,297 / 73,719 | 175,920 / 44,307 |
| same + the default resolve path exports + open structs | 309,515 / 76,695 | 186,158 / 47,235 |

The default resolve path will pull practically all of `typing.ts`, plus open structs from `typeNodes.ts`. That's +10.2 kB minified and +2.9 to 3.0 kB brotli on top of today's resolve bundle. It isn't a net number: the schema-side rules that leave when the generator switches are about 5.2 kB minified (earlier report). Not on the resolve path: `layout.ts` (buffer views only), `legacyTagCompatible` once the three sites are fixed.

The module grew from the earlier 7.1 kB "like-for-like" figure because it now does more: WGSL binary and unary operators, struct and array constructors, abstract composites, matrix products.

## Checks

| Check | Result |
|---|---|
| `pnpm exec tsc --noEmit -p packages/typegpu` | Only the `namespace` errors in other test files remain. 0 others |
| `tests/wgsirTyping.test.ts` | 21 passed |
| `tests/internal/wgsirMeta.test.ts` | passed (151 with the above: 172 in the two files) |
| Full unit suite (`--project='!browser'`, examples excluded) | 4,502 passed, 4 failed, 52 expected fail, 2 skipped. All 4 failures are `tgpu['~unstable'].namespace is not a function` (`declarationNames` ×2, `pipeline-resolution`, `resolve`). The brief said 19 known failures, the base has only these 4 now |
| oxlint (type-aware, max warnings 0) on `packages/typegpu/src` and `tests` | 0 warnings, 0 errors (after fixing two of mine) |
| `oxfmt --check` on changed directories | clean |
| `dpdm` circular dependencies, `packages/typegpu/src/index.js` | no cycles |
| Tree shaking (`apps/treeshake-test`, tsdown, both import styles) | see below |
| `mat × vec` experiment | see below |

### Disagreements with the schema rules

208, in four classes (all in `S/typing-final/disagreements.json`):

| Class | Count | Breakdown |
|---|---:|---|
| Conversion, tag comparison (schema rules compare arrays, pointers, atomics by tag) | 111 | ptr to ptr 62, array to array 28, implicit ptr to ptr 15, array to ptr 4, atomic to atomic 2 |
| Common type, tag comparison | 8 | mixed implicit pointers |
| Conversion, buffer view rule, now in `layout.ts` | 5 | `ptr<storage, array<f32,4>>` to `ptr<storage, buffer<16>>` and `<0>`, buffer to smaller buffer |
| Signature, matrix product checks | 84 | `mat * vec` and `vec * mat` 42 each: 12 right dimensions but a non-f32 vector, 6 wrong dimensions with f32, 24 both wrong |

The first two classes are unchanged from the earlier run (111 + 8). The buffer view class is the 5 pairs that rule covered in `conversion` (the earlier report said 2, it was 5 counting buffer to buffer). Every other comparison agrees: equality (all 45×45 pairs), categories and `concretize`, about 35,000 best-common-type, `unify` and `unifyStrict` combinations, `add`, `div` and `bitShift` over all numeric pairs, `mul` apart from the 84, `unifyRestrictedSignature` for both candidate sets, and now `floatReduction` and `variadicUnifySignature` over all numeric singles and pairs. Swizzles, columns and matrix indexing return the schema's node by identity.

### Tests the `mat × vec` fix changes

In this branch: only the disagreement snapshot in `wgsirTyping.test.ts` (the new class of 84). To see what the fix would change once the generator uses it, I put the same check (dimensions and component) into the schema rule `makeBinarySignature` and ran the full suite (`S/typing-final/matvec-experiment.log`), then reverted. The only new failure was that same snapshot. No generator, std or example test multiplies a matrix by a vector of the wrong size or component type. Matrix schemas are square f32 only, so the fixed rule agrees with the old one on every valid input.

### Tree shaking

`apps/treeshake-test`, generated tests, tsdown (rolldown), raw minified bytes per bundle. Baseline: `6e1535876` (pre-merge). After: head. Results in `S/typing-final/treeshake/`.

| Import style | Bundles | Smaller | Same | Larger | Median | Max |
|---|---:|---:|---:|---:|---:|---:|
| namespace | 360 | 0 | 120 | 240 | +75 | +174 |
| named | 358 | 0 | 118 | 240 | +74 | +169 |

The growth is `vecOf` (about 74 B) in every bundle with a vector schema, and `matOf` (about 94 B more) when matrices come along. Before, the schemas built an inline tuple. That's the price of one node per vector type. `STATIC_d` +168 B on 78 kB, `STATIC_allImports` +168 B on 325 kB.

The expectation that schema-only bundles don't get the type rules holds. I searched all 718 bundles for strings unique to `typing.ts` (`'dimension mismatch'`, `'only pointers can be dereferenced'`, `'booleans can only be compared'`, `'operands must have the same float component type'`), to `layout.ts` (`'override-sized part'`) and to open structs (`' is closed'`): 0 hits each.

### Not checked

- The rules aren't wired, so no WGSL came out of them, and no Naga run.
- No timing. The earlier report measured rules against schemas. I removed the int table, which it measured as no faster than the rules.
- `binarySignature`, `unarySignature` and struct and array `constructorSignature` have no schema counterpart to compare with. They're covered by hand-written cases against the WGSL spec.
- Textures, samplers and atomics as operator or constructor inputs.
- Brotli for the tree-shake bundles (the app reports raw bytes only). The size table above has brotli for the modules.
- The optional webpack matrix in the tree-shake app.

## Hurdles

- **The tree-shake baseline failed to build at first.** I used the merge commit as the baseline, but its `typing.ts` doesn't type-check (the errors this task fixes), and the typegpu build runs `tsc`. I re-ran it on `6e1535876` with the three new wgsir files moved aside. That cost one run (about 5 minutes).
- **Running `bun build.mjs` directly fails** (`tsc` not on PATH). It works through `pnpm run build`. After the baseline swap I rebuilt `dist` that way.
- **The earlier `typesEqual` would have recursed into count expressions** as if they were types. Nothing caught it because no producer makes expression counts yet. Found by reading, now tested.
- **The earlier array rule let struct arrays convert** (`array<StructA, 2>` to `array<StructB, 2>`) through the struct cast. Found by reading, now tested.
- My first matrix arity check accepted `mat2x2f(vec3f, f32)` (4 components). WGSL takes either all components or all columns. A test caught it.
- oxlint with explicit file paths said "0 files". With directories it works.

## Where the brief or the plan was wrong

- **"Abstract vectors as the spec now defines them, and the elementless form gone if the spec dropped it."** The spec had already done both for `VectorTypeNode` and `MatrixTypeNode`. What was left was a duplicate spelling in `AbstractTypeNode`, now removed.
- **"The 19 known failures."** The suite on this base has 4, all `namespace`.
- **"Overflow-sized arrays"** isn't a concept anywhere I looked. Covered as expression counts, see above.
- **`unknownType` may not be needed.** It's needed only if the generator gives JS values a type node. The typing inventory argues they should stay boxed outside the IR. Decide in the port, and drop it if unused.
- **Size expectations.** The rules a generator needs (operators with WGSL results, constructors for every type, abstract composites) put the module at 9.9 kB minified, 3.3 kB brotli, above the earlier 7.1 kB estimate. Shared vector nodes cost every schema bundle 74 to 168 bytes minified. Both are real costs of the design, not regressions to chase. The savings have to come from the schema-side rules leaving the resolve path in the port.

## Files

- `packages/typegpu/src/wgsir/typing.ts`, `typeNodes.ts`, `layout.ts`
- `packages/typegpu/src/wgsir/index.ts`, `meta.ts`, `docs/ir.md`
- `packages/typegpu/src/data/vector.ts`, `matrix.ts`, `src/std/numeric.ts`
- `packages/typegpu/tests/wgsirTyping.test.ts`, `tests/internal/wgsirMeta.test.ts`
- `S/typing-final/`: `disagreements.json`, `suite.log`, `matvec-experiment.log`, `size/` (harness, entries, `size-results.json`), `treeshake/` (before and after JSON and logs)
