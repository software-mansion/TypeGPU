# Fix A2: typing, layout and validator findings of review A

Branch `ir-v2-fix-a2` in worktree `<worktree>`, head `43c9fbce8` (on top of `ir-v2-review-a` at `fba58439a`, which fast-forwarded onto `252de3cbf`). Not pushed.

Commits:

- `b588542d8` Split the type rules into WGSL rules and TypeGPU casts, fix the review's typing and layout cases
- `04214021b` Make assertValidModule check scope, types, control flow and module rules
- `26d58043a` Keep the validator out of production bundles and the WGSL rules off TypeGPU's casts
- `43c9fbce8` Document the type rule layers and the validator, fix lint

Files: `src/wgsir/typing.ts`, `layout.ts`, `meta.ts`, `docs/ir.md`, `tests/wgsirTyping.test.ts`, and one helper in `tests/internal/wgsirFlatten.test.ts` (see "Tests I changed"). Nothing in `src/wgsir/flatten/*` changed.

## Result

All 60 cases (T01 to T30, V01 to V30) pass. No review test was changed: I found none of them wrong against the WGSL spec. I05 (a flattener-section case) passes too, because the cause was the validator's recursion.

The other 20 review cases (P01 to P09, S01 to S07, I01 to I04) still fail. They belong to the flattener agent. Each of them now gets past `assertValidModule` and fails later in the printer or the state, so none fails because of the validator.

## Cases by root cause

### Typing and layout (T01 to T30)

| Root cause | Cases | Fix |
|---|---|---|
| WGSL operator overloads and TypeGPU's unify casts were one function. `binarySignature` cast a mismatched pair to a common type, which WGSL doesn't do (`i32 + u32` is ill-typed) | T02, T03, T04, T06, T07, T08 | `binarySignature` and `unarySignature` are now strict WGSL: no `^` on bool, no arithmetic on bool vectors, matrix `+ -` only with an equal matrix, `*` only with a scalar, a vector of the right size or a matrix, `==` only on scalars and vectors. The casts moved to `addSignature`, `mulSignature`, `divSignature` and `withCasts`, which end by calling `binarySignature` on the cast types |
| No unary minus on matrices | T05 | `unarySignature('-')` takes signed and float scalars and vectors only |
| The abstract shift overload was concretized | T01 | New optional `runtime` parameter on `binarySignature`. An abstract left side stays abstract in a const-expression, as WGSL says |
| `constructorSignature` cast its arguments (TypeGPU) instead of checking WGSL's overloads, and didn't know which types are constructible | T09, T10, T11, T12, T13, T14, T15, T29, T30 | `constructorSignature` is now WGSL's constructor and conversion overloads. New `isConstructible`. Array counts known at creation are evaluated (`constantInt`). The old behaviour is `castConstructorSignature`, which casts and then passes the cast types through `constructorSignature` |
| Array counts compared by node identity | T16, T17 | `typesEqual` follows WGSL's array type equality: creation-time counts by value, an override count only as the same override, any other override-expression a new type per array node |
| Intrinsic result structs had no conversion rank and didn't concretize | T18, T19 | `__modf_result_abstract` and the like convert to `_f32` at rank 1 and `_f16` at rank 2. `concretize` maps them to one shared `_f32` node |
| `floatReductionSignature` forced an abstract float to f32 and depended on argument order | T20, T21 | It picks the best conversion over all arguments, gives every argument the target type, and keeps an abstract result abstract |
| `variadicUnifySignature` passed arguments through when there was no common type | T22 | It throws `SignatureError` |
| `bestConversion` deduplicated the candidates and reported an index into the deduplicated list | T23 | The index is into the list the caller passed. `findBest` skips repeats without removing them |
| JS shifts wrap at 32, so operand 32 read operand 0's implicit-pointer bit | T24 | `i < 32 &&` guard |
| An implicit dereference could also convert the value | T25 | Dereference and reference only when the value matches exactly. Struct casts are a TypeGPU conversion only (`conversion(..., true)`) |
| A buffer view could change the access mode | T26 | `bufferViewAccepts` requires the same access |
| `layout.ts` treated every expression count as an override | T27 | Counts go through `constantInt` |
| Handles and other non-memory types got a 4-byte layout | T28 | `alignOf` and `sizeOf` throw for types with no memory layout |

### Validator (V01 to V30)

| Root cause | Cases | Fix |
|---|---|---|
| A recursive walk with one shared `seen` set: a back edge looked like a second visit, and deep chains overflowed the stack | V01, I05 | `checkStructure` is iterative with an explicit stack and an ACTIVE/DONE state per node. A node reached while its own children are being checked is a cycle. That also rejects recursive functions, since a callee is a child |
| Lists were walked with `forEach`, which skips holes | V02 | Index loops |
| Raw holes accepted any node | V03 | A hole is a type, an expression or a declaration, or `rawSelf` inside a raw declaration, which is what the printer can fill |
| Data checks were loose | V04, V06, V07, V08, V10, V11, V12 | Interpolation types and samplings (`flat` only with `first` or `either`), AbstractInt within i64, f32 and f16 values within range (the magnitude at which rounding gives infinity), member names through `validateProp` (keywords and reserved words), the access modes each address space allows, storage only `read` or `read_write`, texel formats from `templateEnumerants` |
| Rules one node can check alone weren't checked | V09, V18, V19, V20, V29, V30 | Unique member names, `break if` last in `continuing`, the statements a `for` header takes, exactly one `default`, a runtime-sized array only last, at most one stage attribute (and `@workgroup_size` exactly on compute) |
| Binding indices from the side table were only checked for presence | V05 | They must be non-negative integers |
| No type checks | V13, V14, V21, V23, V25, V26 | `assertValidModule` checks the type at index 1 of operators, constructors, member, swizzle, index and user calls against the WGSL rules in `typing.ts`, and that initializers, assignments, arguments and returns convert (`autoConversion`). Swizzles within the vector width, integer indices (constant ones within bounds), call arity, integer `@workgroup_size` values known by pipeline creation |
| No scope checks | V15, V16 | A per-function scope stack: a local or parameter is used inside its function, after its declaration, inside its block, and declared once |
| No control flow placement | V17 | `break` inside a loop or switch, `continue` inside a loop, neither leaving a `continuing` block, `return` not in `continuing` |
| No reference rules | V22, V24 | A place analysis (variables, `*p`, members and indices of them) gives the address space and access. `&` needs a place that isn't a vector component. The left side of an assignment, `++` and `--` needs a writable place |
| No module rules | V27, V28 | Diagnostic directives with conflicting severities for one rule. Override-sized arrays only in workgroup memory (runtime-sized ones only in storage, textures and samplers only in handle, atomics only in workgroup or read_write storage, no bool in host-shareable memory) |

## The type rules: what changed

`typing.ts` now says which layer each function is in (module doc and `docs/ir.md`, "Type rules"):

- WGSL rules, used by the parser and the validator: `typesEqual`, `autoConversion` (new export, the same as `conversion(src, dest, false)`), `concretize`, `isConstructible`, `constantInt`, `evaluationStage`, `unarySignature`, `binarySignature`, `constructorSignature`, and the access queries. Inside this layer nothing calls TypeGPU's conversions, so a bundle with only these doesn't pull them.
- TypeGPU calls, used by the generator: `conversion(src, dest, true)`, `convertTo`, `bestConversion`, `unify`, `unifyStrict`, `addSignature`, `mulSignature`, `divSignature`, `bitShiftSignature`, the std families, `castConstructorSignature`. The operator and constructor ones end in the WGSL rule, so whatever they return is well-typed WGSL (a cast that can't be made throws).

`tests/wgsirTyping.test.ts` compares the rules with the schema-side rules on every pair. The new classes of disagreement are in the inline snapshot and in `S/fix-a2/disagreements.json`: 143 schema signatures that have no WGSL overload (matrix plus or minus a scalar, bool arithmetic), 42 splatted shift amounts, 562 std family pairs with no common type, 6 abstract float results, 22 + 7 references to an abstract value, 2 buffer views with another access mode.

### Every exported signature that changed

`typing.ts`:

- `binarySignature(op, lhs, rhs, runtime = false)`: new optional 4th parameter. Now strict WGSL, so it throws where it used to cast (`i32 + u32`, `mat + scalar`, `bool ^ bool`, `-` on a matrix through `unarySignature`).
- `unarySignature(op, operand)`: same parameters, throws on matrix negation.
- `constructorSignature(target, args)`: same parameters, now strict WGSL (no casts, throws for types without a constructor and abstract zero values). The old behaviour is the new `castConstructorSignature(target, args)`. The generator must switch to `castConstructorSignature`.
- `conversion(src, dest, allowImplicit, srcImplicitPtr?)`: same parameters. Struct-to-struct is now a TypeGPU cast (`allowImplicit` only). Dereference and reference only when the value types match exactly.
- `bestConversion(types, restrictTo?)`: `candidateIndex` indexes the list the caller passed (it used to index a deduplicated copy).
- `typesEqual(a, b)`: array counts follow WGSL (see above). Two override-expression arrays with a shared count node are now different types.
- `concretize(t)`: also maps abstract intrinsic result structs.
- `variadicUnifySignature(args)`: throws when there's no common type.
- `floatReductionSignature(args)`: every argument takes the target type, the return type is the target's component (abstract stays abstract).
- `bitShiftSignature(lhs, rhs)`: the shift amount is splatted to `vecN<u32>` for a vector left side.
- `addSignature`, `mulSignature`, `divSignature`: throw where WGSL has no overload after casting (matrix plus or minus a scalar, bool arithmetic).
- `arrayLengthType(array)`: a count known at creation (also a `const` or an expression) gives AbstractInt.
- New: `autoConversion`, `isConstructible`, `castConstructorSignature`, `constantInt`, `evaluationStage`, `STAGE_CONST`, `STAGE_OVERRIDE`, `STAGE_UNKNOWN`, `STAGE_RUNTIME`.
- Removed: none. (The private `uniqueTypes` helper went away.)

`layout.ts`: `alignOf(t)` and `sizeOf(t)` throw for types with no memory layout (abstract, void, textures, samplers, pointers). `bufferViewAccepts(src, dest)` also requires the same access mode.

`meta.ts`: `assertValidNode(node, path?)` and `assertValidModule(module)` keep their signatures and get stricter, as above. `LAYOUT`, `forEachChild`, `mapChildren` are unchanged.

For the parser agent: the names it uses (`SignatureError`, `binarySignature`, `concretize`, `constructorSignature`, `derefType`, `indexType`, `isIntegerScalar`, `isScalar`, `isValidSwizzle`, `isVector`, `memberType`, `structOf`, `swizzleType`, `unarySignature`) all still exist. Its own abstract-shift handling can use the `runtime` flag instead. Expect textual merge conflicts in `typing.ts`, `layout.ts` and `meta.ts`, since that branch edits them too.

## Size

Harness from `S/typing-final/size/` (esbuild and rolldown from `apps/treeshake-test`, minified, brotli quality 11), copied to `S/fix-a2/size/` with two env switches (`SRC` for the source root, `ENTRIES`). "Before" is the source at `252de3cbf`, extracted with `git archive` (identical to the merge base). Bytes, minified / brotli:

| Entry | esbuild before | esbuild after | rolldown before | rolldown after |
|---|---|---|---|---|
| `typing.ts`, the default resolve path | 9,891 / 3,348 | 14,533 / 4,624 | 9,776 / 3,260 | 14,383 / 4,536 |
| `typing.ts`, every export | 9,898 / 3,350 | 15,136 / 4,840 | 9,776 / 3,260 | 14,987 / 4,733 |
| `typing.ts`, what the validator uses | | 9,979 / 3,168 | | 9,837 / 3,090 |
| `typing.ts`, what the parser imports | 7,823 / 2,723 | 9,463 / 3,011 | 7,681 / 2,607 | 9,350 / 2,936 |
| `layout.ts`, every export | 1,626 / 681 | 2,911 / 1,128 | 1,601 / 650 | 2,860 / 1,103 |

The default resolve path is the export list from `typing-final`, plus `castConstructorSignature`, `isConstructible` and `constantInt` after (the generator needs the first, the others come with it anyway). It grows by about 4.6 kB minified, 1.3 kB brotli. Where it comes from (esbuild, minified, each export alone, before → after): `typesEqual` 759 → 1,923 (the integer constant evaluator for count equality, 1.3 kB), `constructorSignature` 1,721 → 6,088 and `castConstructorSignature` 6,880 (WGSL's overloads plus the cast layer on top), `add/mul/div/shiftSignature` 4,995 → 8,621 (they now end in the strict WGSL rule with its matrix checks), `conversion` 1,819 → 3,246. Full numbers in `size/parts-before.json` and `size/parts-after.json`. Most of it is the cost of answering WGSL's question and TypeGPU's question separately; `evaluationStage` (1 kB) only matters to the parser and validator and isn't on the resolve path.

### The validator

| Entry | esbuild | rolldown |
|---|---|---|
| `assertValidModule` (with the type rules and name lists it pulls) | 35,069 / 10,936 | 34,295 / 10,635 |
| `assertValidNode` | 13,299 / 4,577 | 12,781 / 4,492 |
| before: `assertValidModule` | 7,867 / 2,757 | 7,826 / 2,728 |
| `forEachChild` + `mapChildren` (production walker) | 2,070 → 1,932 / 801 | 2,038 → 1,916 / 787 |
| flattener (`wgslTarget` + `createFlattenState`) | 24,508 → 24,371 / 8,342 | 23,475 → 23,353 / 8,190 |

`assertValidNode` alone is 13 kB because member names go through `validateProp`, which pulls the list of WGSL keywords and reserved words.

Out of production bundles: a bundle of `wgslTarget`, `createFlattenState`, `forEachChild` and `mapChildren` (esbuild and rolldown, minified) contains none of `Invalid IR`, `is not in scope`, `a cycle`, `break if can only`, or the keyword list. With esbuild, `new Set('...'.split(' '))` at the top of `meta.ts` counts as a side effect, which kept 32 bytes in the walker bundle before this branch, and my first version kept 306 more (the i64 and f32 limits as expressions, a top-level call, an object with computed keys). Those are array literals now, the float and i64 limits are literals, and the one top-level call is marked `/* @__PURE__ */`. The walker and flattener bundles are a little smaller than before.

### Running time on the 255-function module

`S/fix-a2/tools/perf.ts`, Node 26.15.1, `proceduralModule()` (`tests/internal/wgsir/procedural.ts`), 30 warm-up rounds, then 40 rounds of 5 runs each, interleaved in one process with a shuffled then reversed order. Three processes, median (p25 to p75) in ms:

| Variant | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| old `assertValidModule` | 3.46 (3.29 to 3.81) | 3.48 (3.31 to 3.69) | 3.98 (3.66 to 4.38) |
| new `assertValidNode` on each root | 4.51 (4.23 to 4.93) | 4.66 (4.46 to 4.87) | 5.17 (4.86 to 5.61) |
| new `assertValidModule` | 5.94 (5.62 to 6.49) | 6.07 (5.89 to 6.45) | 6.94 (6.48 to 7.47) |
| flatten, for scale | 2.43 (2.24 to 2.75) | 2.52 (2.41 to 2.74) | 2.86 (2.58 to 3.10) |

About 1.7 times the old validator and 2.4 times a flatten. The structural pass is the larger share; it builds a path string for every child so errors can say where they are. If it matters, paths can be built lazily on failure.

## Checks run

- Review and IR tests: `timeout 600 pnpm exec vitest run --project='!browser' packages/typegpu/tests/internal/wgsir packages/typegpu/tests/internal/review-a. packages/typegpu/tests/wgsir`: 337 passed, 20 failed (the 20 flattener cases above). Before this branch: 81 failed.
- Full unit suite, `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'`, three times: 20 failed (the same 20), 4715 passed. One run also failed `wgsirFlattenState.test.ts > names 5,000 locals with the same hint in linear time` (ratio 9.2 against a limit of 8). It passed in the other two full runs and three runs alone, so it's a timing test under load.
- `tsc --noEmit -p packages/typegpu`: clean. `pnpm run test:style` (oxlint type-aware, prettier, oxfmt): clean.
- The flattener's random modules, `S/fix-a2/tools/fuzz.ts` (the flattener's tool with paths to this worktree): seeds 0 to 19,999, each through `assertValidModule`, the flattener and Naga. 0 rejected by the validator, 0 rejected by Naga.
- The hand-built "every kind" module (`everything.ts`) and the 255-function module pass `assertValidModule` (in the flattener tests and the timing script).
- Mutation run, `S/fix-a2/tools/mutate.ts`, log in `mutation.log`: seeds 0 to 2,999, one random mutation each (change an expression's type, drop a statement, or put another expression of the module in an expression slot), then the validator and Naga on the printed code:
  - Validator rejects, Naga accepts: 768 retypes (the type at index 1 isn't printed, so the text stays valid while the IR lies), 4 swapped expressions (same thing: a binary's declared type no longer matches its new operands), and 1 dropped statement where the dropped local's references printed as a global of the same name (name capture). I looked at the five that aren't retypes: each is a real IR defect that the text hides, not a validator false positive.
  - Validator accepts, Naga rejects: 35 of 3,000. 18 dropped statements that remove the last `return` (behavior analysis, see below), 5 `const_assert false` (the validator checks that the condition is a bool const-expression, not its value), 12 retypes of builtin call arguments (`dot`, `transpose`, `mix`, `select`, `reverseBits`: the IR has no builtin overload table).
  - 40 mutants were rejected by the validator and not printed: the flattener threw, or the mutant had a cycle, which the script skips because the flattener doesn't terminate on it (see recommendations).

Not checked: browser tests, examples, a merge with `ir-v2-parser`, bundle size of the full `tgpu.resolve` path (the generator doesn't use the IR yet).

## Tests I changed

- `tests/internal/wgsirFlatten.test.ts`, helper `printExpr`: it wrapped every literal in `let v: <type> = literal`, including AbstractInt and AbstractFloat literals. A `let` can't have an abstract type in WGSL (it takes the concretized type, and `let v = 9223372036854775807;` doesn't compile). The new validator rejects it. The helper now uses a `const` for abstract values and the regex accepts `const v`. The printed literals the test asserts are unchanged.
- `tests/wgsirTyping.test.ts`: the comparison classes and the snapshot above, the struct cast now needs `allowImplicit`, two override-expression arrays with a shared count are now unequal (with the spec reason), the shift and constructor tests follow the new rules. Snapshot updated with `-u` on this one file only.

## What the IR doesn't carry, so the validator can't check

- Builtin function overloads: `builtinCallKind` holds a name and a result type, and there's no table of WGSL's builtin overloads in the IR or `typing.ts`. Arguments and results of builtin calls are unchecked (12 of the 35 mutation misses).
- Behavior analysis: that a function with a return type returns on every path, and that a loop without an exit is an error. It needs a pass over statement behaviors (the spec's "behavior analysis"); the IR has everything needed, I didn't write it (18 misses).
- Constant evaluation beyond integers: `constantInt` evaluates integer const-expressions. `const_assert` values, float and bool constants, and builtin calls in const-expressions aren't evaluated (5 misses).
- Raw code and external values: nothing inside them is checked. Raw code with a concrete type can't be classed as a const-expression or not (`STAGE_UNKNOWN`), so rules that depend on the stage accept both readings.
- `discard` only reachable from a fragment shader, builtin values matching their stage and type (`@builtin(position)` on a vertex output), and IO attributes on entry-point parameters and results: possible from the IR with a call graph and a table of builtin values; not done.
- Uniformity analysis.

## Recommendations for the flattener agent

- I01: the printer has its own `typesEqual` (`flatten/wgsl.ts`, around line 579) that compares intrinsic structs by node identity. Using `typing.typesEqual` fixes the disagreement.
- I02: a `let` whose type is an intrinsic result struct (`__frexp_result_f32`) can't spell its type. The printer should leave the annotation out for intrinsic types, since WGSL infers it.
- The flattener doesn't terminate on a node that contains itself (found by the mutation run). In DEV it can rely on `assertValidModule`, which reports the cycle with a path.
- Raw holes: the validator now only accepts types, expressions and declarations (and `rawSelf` in raw declarations), which matches what `wgsl.ts` prints. If the printer learns other holes, `checkShape` in `meta.ts` must follow.

## Hurdles

- The first 3,000-seed mutation run hung for ten minutes. The cause was the flattener walking a cyclic mutant forever. I stopped it (my own process) and made the script skip mutants the validator calls cyclic.
- esbuild kept 306 bytes of validator code in a walker-only bundle. Rolldown didn't. Found by bundling `forEachChild` alone and reading the output.
- The flattener's fuzz tool hard-codes another worktree's paths. I used a copy with mine.
- `pnpm` output in this environment starts with a zoxide warning, which I filtered out of the logs.

## Where the brief or the plan was wrong

- I05 is listed with the flattener's integration cases, but the failure was the validator's recursion. It's fixed here.
- The brief expects the default resolve path to pull "the typing rules". With the split it pulls both layers, since the generator's functions end in the WGSL rules. That's 14.5 kB minified (4.6 kB brotli), 4.6 kB more than the `typing-final` estimate. Answering the WGSL question correctly (strict constructors, count equality, matrix rules) costs that much. A generator that trusts its own casts could skip the final WGSL check in production, but then the guarantee that its result is well-typed only holds in tests.
- "Keep every exported name that exists unless it is wrong": `constructorSignature` kept its name but changed meaning (WGSL now, casts in `castConstructorSignature`). The generator, which used it for casts, has to switch names. I chose this over a new name for the WGSL rule because the parser already calls `constructorSignature` and wants WGSL's answer.
- One flattener test helper built IR that isn't valid WGSL (abstract `let`). An eager validator would have caught it; the previous validator didn't look at types.
