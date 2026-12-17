# gen-stmt report

Branch `ir-v2-gen-stmt`, head `175f2e8fb` (GATE). Not pushed. Merged in, with `rerere.enabled=false` from the second round on: `ir-v2`, `ir-v2-gen-expr`, `ir-v2-gen-std-ops`, `ir-v2-gen-std-rest`, `ir-v2-gen-resolution`, `ir-v2-gen-fn`, `ir-v2-gen-raw`, `ir-v2-gen-resources`, all at their heads as of the last round.

## What was built

Every statement kind now goes through the IR: `const`/`let` declarations, `=` and compound assignment, `++`/`--`, `if` (a known condition keeps only the branch taken), `for`, `while`, `for...of` (index loop, `std.range` loop, `tgpu.unroll`), `switch` (known values pruned, JS-only values such as strings included), `break`/`continue`, `return`, expression statements, `std.discard()`, and unreachable code after `return`/`break`/`continue`.

| Commit | What |
| --- | --- |
| `3eb57ad0e` CONTRACT | `FnScope.unrolling`. `generator.ts` sends blocks, identifiers and unreachable code to gen-stmt. First full port. |
| `d60c13be0` CONTRACT | `FnScope.markWritten`, and `setFlags(MUTATED)` turns a `let` that holds its own value into a `var`. |
| `c18009caa` | Compound assignment converts the right-hand side to the target type (`res += i32(x)`, not `res = i32(f32(res) + x)`). Switch pruning compares JS values. A `for...of` over values keeps the iterable a `let`. The `wgsl-equiv` parser reads a lone `default:`. |
| `106e11d37` | A string in statement position throws. `if (null)` throws. Switch conversion errors use the v1 messages. `tgpu.unroll([a, b])` unrolls over the written items. Flatten snapshot updated. |
| `3d7658237` | An iterable named in the `for...of` header becomes a `var`, like v1. Abstract ints convert with no cast (see "Changes outside my files"). |
| `09656a4a3` | A switch pruned to one case no longer ends the statement list, like v1. A `const` initialized from a local `const` is a `let`, like v1. |
| `b1570ffc7` | Snapshots of `indent.test.ts` and `tgsl/assignment.test.ts` updated, one file at a time. Both compare fully equivalent. |
| `175f2e8fb` GATE | Empty commit marking the milestone: no gen-stmt not-ported errors remain anywhere, and known `if`/`switch` conditions prune. |

Answer to the open question in the work package, a `const` struct written through later: it is created as `letKind` with recorded origin `local-def`. The first write (assignment, update, `&`, `d.ref`, a by-reference argument through `convertNode`'s `ACTION_REF`, or a pointer `for...of` element) calls `FnScope.markWritten`, which flips `node[0]` to `varKind` in place. This is safe because the declaration belongs to the function still being generated, so no memo entry holds it yet.

### Shared versus copied nodes

- A declaration is shared by design: it is its own reference.
- Each unrolled iteration is generated again from tinyest, so locals declared in the body are new per iteration.
- An unrolled element node is used by one iteration only. Index targets after the first are copied with `copyExpr`, which goes through copy-on-write `mapChildren` and stops at declarations.
- The `for...of` length expression uses `copyExpr(iterable)`, not the iterable node itself.
- A binding (a loop variable bound to an element, `&var` for a `d.ref` local, a handle alias, a box) returns the same node on every use within one function. These nodes contain only declaration references, so sharing them inside one function is safe.
- The fallback for compound assignment generates the left-hand side again instead of sharing it.
- Nothing is shared between functions. P09 (sharing a local declaration between two functions broke the flattener) can't happen here.

## Counts

- **Type errors** (whole `packages/typegpu`): 148 after the first merge round, 6 now. In my files: 1 before and 1 now, the pre-existing `tests/switch.test.ts(248,36) Property 'origin' does not exist on type '{}'` (the `captureSnippets` helper is typed `{}`). The rest are in `gen/calls.ts`, `gen/expressions.ts`, `generationHelpers.test.ts` and `shellless.test.ts`.
- **My test files** (switch, unroll, indent, mutabilityTracking, lazy, tgsl/letDeclaration, tgsl/assignment, tgsl/expressionStatements, tgsl/handleAliases, tgsl/wgslGenerator, tgsl/codeGen, tgsl/argumentOrigin, std/range, ref): 17 passed / 299 failed of 316 at the start, 188 passed / 149 failed of 337 now. Apart from the failures listed under "Blocked", every failure is a snapshot that differs in spelling only.
- **gen-fn's test files** (as listed in their report): 186 passed / 74 failed of 260. None stops at a gen-stmt error. Their three `if`-folding tests and the recursion tests pass ("base first", "step first", "detects recursion in a specialization after another one was cached"). "treats omitted optional parameters as comptime-known undefined" and "folds comparisons of runtime values against undefined" differ only in parentheses.
- **Full non-browser suite:** 3449 passed / 532 failed of 3981.
- **Corpus over my 14 files:** equivalent 175, different 58, annotation 8, missing 8, now Naga valid 3, unreachable in old 1, new Naga rejection 1, added 2. At the first comparison it was equivalent 125, different 100, missing 22.
  - Different, from other packages: literal spelling (`1` → `1i`, `2.5` → `2.5f`, `16.` → `16.0`), identity casts (`vec4u(arg)`, `i32(index)`, `vec3f(v)`, `f32(a)`), parentheses, decision 11 hoisting, `@binding(0)` → `(1)`, `enable f16`, folding (`array<u32,4>(…)[3i]` → `6u`).
  - Annotation: module `const` declarations printed without a type (`const myConst = 1i`). The flattener omits the type when it can be inferred.
  - Mine, deliberate: `let k = 1f` → `const k = 1f` (gen-expr folds `x ** 0` into a plain literal, so the node no longer says it came from a runtime value). `let arr` → `var arr` / `var arr` → `let arr` in two unroll tests: v1 marked a `for...of` iterable as a `var` only when it was written as a name (`arr`, not `cond ? tgpu.unroll(arr) : arr`). I match that rule now. The one left is "unrolls when continue or break is used in nested loop", where v1 itself printed `var` for a never-written array.
  - Flattener: `// raw comment` followed by `;` on the next line (`std/range`, 4 entries). This is on purpose in `flatten/wgsl.ts:564`, so the `;` isn't swallowed by the comment. `array<i32,1>()[0]` as a statement prints as `_ = …` (`flatten/wgsl.ts:721`), which is valid WGSL. v1's output wasn't.
  - Test helpers: `expectDataTypeOf` / `expectSnippetOf` records (`{}` → `u32`, `letDeclaration`) changed shape in the helper, not in the generator.
  - New Naga rejection: `return 120000000000;` from `capturedType(() => CAPTURE(12e10))`. gen-fn types the inferred return as `i32`.
- **Strict ESM linking:** `bundle-size.mjs --label gen-stmt` builds with esbuild and rolldown (`results/bundle-gen-stmt.json`).
- `git diff --stat c7238c12d -- <my paths>`: 5 files changed, 1264 insertions(+), 244 deletions(-) (`statements.ts` +981, `forOfUtils.ts` +425, `tgpuUnroll.ts` 42, `indent.test.ts` 52, `assignment.test.ts` 8).

## Changes outside my files

- `wgsir/flatten/wgsl.ts` `typedName`: a `let`/`var` omits its type when it equals `concretize(init type)` (`let x = 1;`, not `let x: i32 = 1;`). As a result, one line in `tests/internal/wgsirFlatten.test.ts:239` became `let arr = array(1.5, 2.0);`, which is valid and the same type. I updated that snapshot (`106e11d37`), as the orchestrator asked.
- `data/ref.ts` (gen-expr): `ctx.fn?.markWritten(value)` before the origin checks. In the last merge the file conflicted between gen-expr (owner) and std-rest's `52d82fc37` ("a copied value gets its own storage"). I took the owner's version and added std-rest's lines back: the `copied` check (`Copy` box), skipping `markWritten`/`constantRoot` for copies, and `RefOperator.copied` with the `std.copy(...)` message. Plus an `arg !== undefined` guard for the type checker (`4a1fc5c1e`). gen-expr should check this.
- `core/function/callArguments.ts` (std-ops), two changes:
  - `ACTION_REF` calls `ctx.fn?.markWritten(node)`.
  - `ACTION_ABSTRACT_CAST` of a non-literal returns the node unchanged instead of `i32(node)`. An abstract expression is a constant expression, and WGSL converts it by itself. v1 printed `a = temp` for `const temp = 0`. Full suite: 2 more tests pass, no test changes status the other way.
- `typegpu-testing-utility/wgsl-equiv/parser.ts` (resolution): a lone `default:` is parsed like `case default:`. `checks.ts` still passes.
- `tests/internal/generationHelpers.test.ts`: gen-expr (`0c67a04be`) and std-ops (`634a7e260`) each rewrote the whole file. The merge conflicted on every line. I kept gen-expr's version (already in my HEAD). std-ops' rewrite is not in my branch, and the integrator will hit the same conflict.

## Blocked by another package

- **gen-expr, `&&` with a known left side:** `Tonemap[key] && …` with `Tonemap[key] === undefined` throws "undefined has no shader representation" instead of folding to `false` ("allows for emulating dynamic dispatch", unroll).
- **gen-expr, array literals:** `d.arrayOf(Boid, 2)([b1, b2])` throws "'b1' reference cannot be used in an array constructor", although the schema call copies ("unrolls named iterable of complex types"). `tgpu.unroll([b1, b2])` written directly now works, because `for...of` takes the items itself.
- **gen-expr, `d.ref`:**
  - `d.ref(d.f32(a))` lowers to `d.ref(a)` and is rejected as a local scalar. This broke in the last merge ("fails when taking a reference of an naturally ephemeral local definition" and "…piece of tgpu.const").
  - `d.ref(arg.x)` is rejected as an argument ("resolves pointed variable").
  - "turns an implicit pointer into an explicit one": `Property '$' not found on 'value'`.
- **gen-fn / std-ops, pointer conversion:** `ptr<function, vec3f>` passed for a `ptr<storage, vec3f, read_write>` parameter now throws. v1's snapshot pinned invalid WGSL ("resolves a function with a pointer parameter").
- **gen-fn / gen-expr, missing errors:** returning a ref, a reference to void, an implicit non-ref passed for a pointer, and returning a reference don't throw yet. These are not statement checks.
- **Test helpers:** `expectSnippetOf` (letDeclaration) and `captureSnippets(...).origin` compare v1-shaped snippets.
- **resolution:** the recursion error path shows an extra `fn*:increment(u32, u32)` line.

## Left undone

- Snapshot updates for `switch`, `unroll`, `mutabilityTracking`, `lazy`, `letDeclaration`, `wgslGenerator`, `std/range`, `ref`, `handleAliases`. None compares fully equivalent yet, because of the spellings and blockers above. The 56 statement cases gen-expr marked in `wgslGenerator.test.ts` all resolve. Their remaining differences are expression spellings.
- `tgsl/codeGen.test.ts` and `tgsl/argumentOrigin.test.ts` compare equivalent but belong to other packages, so I left their snapshots alone. argumentOrigin differs only in the function label `foo(struct:Foo)` vs `foo(Foo)`.
- v1's `// unrolled iteration #n` comments are not emitted. The comparison ignores comments, but the snapshots will lose them once updated.

## Hurdles

- `rerere` is shared between worktrees. After the orchestrator's note I merged with `-c rerere.enabled=false` and read the diff of my files after each round. Other packages had edited them:
  - std-rest: `constLocal` cases for `runtime-immutable-def` and raw constants, and an explicit-pointer dereference in `elementLoop`.
  - std-ops: `>>>=` on `u32` becomes `>>=`.
  - All of them kept.
- New origins from other packages (`constant-immutable-def`, `runtime-immutable-def`) changed which `for...of` elements are addressable, partway through the work.
- `std.copy(x)` and `Struct(x)` lower to `x` itself. A declaration can't tell a copy from an alias without looking at the callee again (`isCopyCall` → `calleeOf`).
- A comptime-pruned `switch` in v1 never ended the enclosing statement list, but a pruned `if` did. Matching both needs a check on the source statement kind.

## Where the contract, the decisions or the work package was wrong

- "A JS `const` becomes a WGSL `let`, a JS `let` a `var`": v1 printed `let` for both unless the local was written, and `const` for literal-valued constants. I followed v1, using deferred `let` and `markWritten`.
- The work package says to decide how a `const` struct written through later becomes a `var` "without patching a memo-held node". Patching is needed, but only of a declaration in the function being generated, which no memo holds yet (decision 7's exception). This needed `FnScope.markWritten` in the contract (`d60c13be0`), because `data/ref.ts` and `callArguments.ts` must mark too, and importing `statements.ts` there would pull the generator into the data bundle.
- `wgsl-equiv` didn't parse `default:` on its own, so every switch looked different before `c18009caa`.
- Comptime `if` folding was listed as a gen-stmt dependency, but it already worked. gen-fn's three failures were caused by gen-fn having merged an older gen-stmt head.
