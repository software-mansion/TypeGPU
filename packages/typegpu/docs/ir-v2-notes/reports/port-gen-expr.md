# gen-expr report

Branch `ir-v2-gen-expr`, head `e87c809b1`, started from `c7238c12d`, with `ir-v2` merged last at `eab8fbefc` (d65f27f11). Nothing pushed.

## What was built

Expressions now generate IR nodes: literals, identifiers, member and index access, swizzles, unary/binary/logical operators, the ternary, calls, array and object literals, and values known at generation time. The v1 snippet code they replace is gone.

- `src/tgsl/gen/expressions.ts`: all expression cases.
  - Operand checks happen before the std op is called (comparisons need scalars; equality also takes bool). Error messages describe each operand's type, or its JS `typeof` when there is no type.
  - `!` of a non-scalar constant composite folds to `false`, as JS objects are truthy.
  - Outer-scope `d.ref` values are rejected.
  - `index()` reproduces v1's lazy `ArrayExpression`. With a known index, `[a, b][i]` is the picked element and the array is never built, unless dropping the other elements would drop side effects. Only when the array really is built does the reference check run ("'x' reference cannot be used in an array constructor"). It now covers every non-scalar whose origin is not runtime/constant, vectors and matrices included.
  - Array literals with an expected array type check their length. Without one they unify, concretize and convert their elements.
- `src/tgsl/gen/calls.ts`: arguments for strict signatures.
  - Known JS objects and arrays get the parameter's struct/array type.
  - Array and struct schema callees convert their argument before the call, so conversion errors carry no callee frame, as in v1. An array literal passed to an array schema is a copy, so it skips the reference check.
  - A value passed for a pointer parameter is referenced by `d.ref`'s rules.
- `src/tgsl/gen/construct.ts` (`constructKnown`): a known value with its own snippet resolves through it. Known JS arrays must match a fixed array length. The default type is `ctx.expectedType`.
- `src/tgsl/accessProp.ts`, `accessIndex.ts`: property, swizzle, struct-member and index access onto nodes.
  - A construct element is folded at a known index only when its origin is constant.
  - Runtime indices into known vectors and matrix columns work.
- `src/data/ref.ts` (`d.ref`):
  - Void and unrepresentable values are rejected.
  - Pointers are returned as they are, before the constant check.
  - A constant root tells global constants (always rejected) from local `let`/`const` (rejected for non-scalars). Local scalars get the "scalar value" message.
  - std-rest's `std.copy` handling is kept: a copied value skips the constant check and gets its own storage.
- `src/data/{array,struct,ptr,schemaCallWrapper}.ts`, `src/core/valueProxyUtils.ts`: schema calls and proxies onto nodes. The unused `schemaCallWrapperGPU` is removed.
- Deleted: `src/tgsl/swizzle.ts`, `src/tgsl/accessStructProp.ts`, and the throwing snippet stubs in `generationHelpers.ts`.
- `src/tgsl/gen/describe.ts` (new): describes values for messages (functions by name).
- Tests rewritten onto nodes: `capturedSnippets`, `memberAccess`, `sideEffects`, `swizzleAssignment`, `internal/generationHelpers` (13 tests), plus the expression half of `wgslGenerator.test.ts`. That file's 57 statement cases are left in place, marked `// gen-stmt: a statement case, left for that package`. New file: `tests/gen/expressions.test.ts`.

### Contract commits (each alone, `CONTRACT:` prefix)

| Commit | Change |
|---|---|
| 187451d7b | `Generator.hoist` / `withoutHoisting`: struct arguments evaluate in source order (decision 11). Output: `let second = secondImpure(); return Struct(firstImpure(), second);` where the member order differs from the argument order. |
| 30a477eb3 | `Generator.describe`: values spelled with name hints for error messages. Keeps the printer out of the data-only bundle. |
| 4d041acc3 | `originOf` derives the old origins (decision 3). Literal/const/override → `constant`; `tgpu.const` → `constant-immutable-def`. A runtime index makes a constant `runtime` (or `runtime-immutable-def`); a constant index keeps the origin. `*`/`&` keep the operand's origin. A constructor of constants is `constant`. |
| 9397a3126 | A multi-component swizzle of a constant is `constant`, otherwise `runtime`; one component keeps the origin. |

## Checks

| Check | Before (c7238c12d) | After (e87c809b1) |
|---|---|---|
| Type errors in my files (same `node_modules/.bin/tsc`) | 116 (61 src, 55 tests); 1958 package-wide | **0**; 3 package-wide (`switch.test.ts:248`, `shellless.test.ts:1024,1108`, not mine) |
| My 22 test files | 219 failed / 238 passed (457) | 184 failed / 543 passed (727) |
| Whole package, non-browser | — | 603 failed / 3376 passed (3979); no failure that the run before my last fixes didn't already have |
| Bundle bench `gen-expr-final` | — | Built and linked as ESM with both bundlers. esbuild data 56,639 B / 15,347 brotli (gate: 61,981 / 16,549); rolldown data 54,354 / 14,430 (gate: 59,803 / 15,578) |

The before count for test files is lower (457) because several of my files failed to load at c7238c12d. The before tsc count was measured in a throwaway worktree at c7238c12d, since removed.

Two whole-package tests fail on and off under load and pass alone: `wgsirFlattenState` "names 5,000 locals ... in linear time" and `link.test` "describes an item that binds resources" (3/3 passes alone).

### Corpus (my 21 test files + gen/expressions)

434 candidate entries; 433 resolved WGSL (383 distinct). Compared against `corpus-3/base`:

| Category | Count |
|---|---|
| Missing | 2875 (base entries from files outside my set, or from my tests that throw/fail) |
| Equivalent | 185 |
| Different | 232 |
| Annotation | 5 |
| Added | 10 |
| Unreachable in old | 1 |

The 232 differences:

| Cause | Count |
|---|---|
| v1 test helpers emitted `fn item() -> {}` (invalid WGSL) | 84 |
| v1 test helpers emitted a body without `return`; v2 helpers return the captured expression | 41 |
| Same-type casts such as `i32(index)`, `vec3i(input)`, `mat2x2f(m)` (std-ops) | 51 |
| Declaration kind `let`/`var`/`const` (gen-stmt) | 23 |
| Literal suffix or parentheses only (`arr[1i]` → `arr[1]`, `0i` → `0`, redundant parens) | 18 |
| `const X: T =` annotation dropped (resources/flattener) | 4 |
| `enable f16;` / `enable subgroups;` directives (resources) | 3 |
| Float literal printing (`0.` → `0f`, `16.` → `16.0`) | 2 |
| `return &v` from `d.ref(local)` (gen-fn should reject) | 2 |
| Binding numbers (see below) | 1 |
| `console.log` empty statement | 1 |
| Constant array literal indexed by a constant, folded to `6u` (equivalent) | 1 |
| Decision-11 hoist of an out-of-order struct argument (intended) | 1 |

Naga: 18 entries that base rejected are now valid. 8 entries are newly rejected:

- `enable subgroups` is unsupported by Naga (resources' directive).
- 2× `return textureStore(...)` / `return workgroupBarrier()` in void functions (gen-fn).
- 3× functions returning `ptr<function, ...>` to a local: ref "fails when returning a ref" and sideEffects "creating ref from implicit pointer ..." (gen-fn should reject).
- `fn item() -> i32 { return 120000000000; }`: my rewritten numeric-literal test returns `CAPTURE(12e10)`, and the inferred return type `i32` can't hold it. The test only checks that the captured literal is `abstractInt`, which passes. The old helper emitted an empty function. I did not check what v1 does for `return 12e10`.
- "enforces length of array literal" was one of them: an external JS array of the wrong length was built. **Fixed** in fafd3c774; it now throws.

No file of mine is fully equivalent, so I updated no snapshots from the corpus (decision 10). The one snapshot update is my own new `tests/gen/expressions.test.ts` (an "added" entry with no v1 counterpart, Naga-valid). It follows gen-stmt's `let` for never-written locals.

oxfmt `--check` passes on all 25 files changed on my first-parent line.

### Not checked

- Browser tests.
- The corpus on files outside my set.
- v1's output for `return 12e10`.

## Changes outside my files

- `src/tgsl/gen/generator.ts`, `facts.ts`: the contract commits above.
- `src/tgsl/gen/describe.ts`: new, mine.
- `src/data/matrixColumnsAccess.ts`, `vectorImpl.ts`, `matrix.ts`: snippet construction replaced by nodes (+18/−57 total) so that known vectors and matrix columns index at runtime.
- `src/tgsl/shellless.ts` (gen-fn), 2 lines: known vectors/matrices and `d.ref` values reach shell-less functions through `constructKnown`.
- `tests/internal/generationHelpers.test.ts`: rewritten onto nodes, since it tests my `generationHelpers.ts`.
- `tests/tgsl/wgslGenerator.test.ts`: the expression half, as assigned.

## Diff against c7238c12d, my paths

- Source (14 files): **+1478 / −837**.
  - Removed lines: 775, of which 282 deal with types/schemas/snippets (`dataType`, `snip(`, `isWgsl*`, `AnyWgslData`, `concretize`, `unify`).
  - Largest: `gen/expressions.ts` +767; `accessProp.ts` 242 changed; `ref.ts` 240 changed; `accessIndex.ts` 204 changed; `generationHelpers.ts` −164 net of stubs; `swizzle.ts` −155 (deleted).
  - `ref.ts` includes gen-stmt's `markWritten` line and std-rest's `std.copy` handling, both arrived by merges.
- My test files: +56 / −30 in the 5 files changed on my first-parent line.
- Plus `describe.ts`, `facts.ts`, `wgslGenerator.test.ts`, `internal/generationHelpers.test.ts`, `gen/expressions.test.ts`: +420 / −229.

## Hurdles

- `git rerere`'s shared cache replayed my own earlier `calls.ts` resolution. Later merges used `-c rerere.enabled=false`.
- The last `ir-v2` merge conflicted in `ref.ts` with std-rest's `std.copy` change. I kept both: a copy skips the constant-root check.
- zoxide's `cd` took a relative `packages/typegpu` to the main checkout once (one vitest run there; that checkout is clean). I used absolute paths only after that.
- Converting every strict-signature argument before the call broke the buffer-view pointer tests, so it is limited to array and struct schemas.
- Folding construct elements at known indices broke the `runtime` origin test, and removing it broke an accessor default-value test. Folding now requires a constant origin, and array literals are handled in `index()` at the tinyest level.
- Typing literal indices as `i32` broke 3 accessor tests: v1 itself printed `[0]` in some places and `[0i]` in others. Reverted.

## Where the brief, plan, contract or package was wrong

- `ctx.expectedType` as a list can't be told apart from a compound type node. It is treated as one node (the coordinator's note agrees).
- `originOf` lacked v1's origins (constant-immutable-def, constant index vs runtime index, pointer origins). Fixed by CONTRACT commits.
- v1's array literal was lazy. Matching it needs tinyest-level handling in `index()`; a node-level fold can't tell `[x, y][0]` from an indexed constant.
- `valueOf` types integers as `abstractInt`, so a captured `12e10` concretizes to `i32` in a returned position.
- Hoisting (decision 11) needs statement context; `withoutHoisting` exists for conditions and loop headers.
- IMPLICIT_PTR facts are keyed by the declaration node. So `d.ref(implicitPtrLocal)` can't produce an explicit pointer without a wrapper node (ref.test "turns an implicit pointer into an explicit one").
- Error traces: v1 had no callee frame for argument conversion errors, while v2 calls add one unless the conversion happens first. Only array and struct schemas convert first.
- Binding numbers are allocated when a resource's node is generated, not when the module is printed. `[u1.$, u2.$][0]` therefore still numbers `u2` although it is pruned (array.test "prunes definitions ...": `u4` gets `@binding(3)` instead of `1`). v1 resolved lazily. The fix belongs where bindings are numbered (number the surviving globals).

## Blocked by another package

- **gen-fn**:
  - The return rule rejects vectors, matrices, textures and samplers as references, and `Boid(a)` copies of arguments. v1 allowed naturally ephemeral types. This blocks accessIndexOrigin matrix columns, memberAccess variables, typeInference "coerces argument to a struct" and 4 sideEffects texture/sampler cases.
  - `return voidCall()` is emitted.
  - Returning `&local` is not rejected.
  - Others: `autoReturnValue` on AutoStruct values; "single return type" for `[void, abstractInt]`; parameter naming (`_arg_0` vs `item`); declaration order.
- **gen-stmt**:
  - Declaration initializers are generated under the enclosing function's expected return type. So `const unrelated = {...}` doesn't throw "No target type", and `const a = null/undefined/'str'/arr` doesn't throw "cannot determine WGSL type".
  - Known if/else conditions are not pruned.
  - `var x = -1i` typing.
  - Local-def origins read `runtime`.
  - Swizzle-assignment messages.
  - Loop conditions need `withoutHoisting`.
  - for...of now uses `let` for value iterables, and `>>=` is printed as `x = x >> 4u`.
- **std-ops**:
  - `convertNode` messages differ from v1's "Cannot convert '<src>' of type ... to any of the target types".
  - Same-type constructors emit casts.
  - `std.neg` vec2u message; implicit-conversion warning text; typed literals in vector constructors.
- **resources/flattener**: const type annotations, `enable f16`, struct blank lines, binding numbering (above). `tgpu.unroll` still reads snippets ("Cannot read properties of undefined (reading '0')").

## Left undone

- 184 failures in my files. Nearly all are blocked as listed, or are wording/snapshot differences I may not update before the corpus is clean:
  - `ctx.gen.describe` prints WGSL type names: `array<Struct, 2>` vs v1 `arrayOf(struct:Struct, 2)`.
  - Printer parentheses.
  - `const b = a + 1` vs `let b = (a + 1i)`.
- The `ref.test` explicit-pointer case needs a contract decision on IMPLICIT_PTR keys.
- I didn't push or open a PR, as instructed.
