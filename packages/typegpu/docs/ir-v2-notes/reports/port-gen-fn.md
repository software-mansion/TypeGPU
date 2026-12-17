# gen-fn report

Branch `ir-v2-gen-fn`, head `3a9d609a9`. Not pushed. Merged in: `ir-v2`, `ir-v2-gen-expr`, `ir-v2-gen-stmt`, `ir-v2-gen-raw`, `ir-v2-gen-resources`, `ir-v2-gen-std-ops`, `ir-v2-gen-std-rest`, `ir-v2-gen-resolution` (all at their heads as of the last merge round).

## What was built

Commits of mine, in order:

| Commit | What |
| --- | --- |
| `85a9412c2` CONTRACT | `FnScope.returns`: the `return` nodes of a function whose return type is inferred (decision 7 exception: patched while the function is still being generated). |
| `e9b392129` GATE | Shell-less functions infer their return type; `tgpu.fn` calls build `[callKind, returnType, fnDecl, args]` through `callTyped` with the shell's signature. Both gates in one commit (they share `fnCore.resolve` and the return path). |
| `871025efc` CONTRACT | `FnScope.isEntry`; `varyingLocationsSlot` defaults to `{}` (`readSlot` throws on an `undefined` default). |
| `13ade0c8c` | Entry points (vertex, fragment, compute) with `@builtin`/`@location`/`@interpolate`/`@invariant` on parameters and results, shell inputs as a struct parameter plus positional builtins, destructured inputs, only used builtins kept, auto-IO structs on `openStruct`/`addMember`/`closeStruct`, varying locations read from `varyingLocationsSlot`, omitted arguments and defaults, destructured parameters, comptime on values, recursion per specialization. |
| `825b123ee` | Shell-less calls accept known vectors and matrices (vectors became self-resolvable after the gen-expr merge, my guard rejected them). Also gave `AutoStruct` a `completeStruct` schema again; gen-resources solved the same thing better by reading the generated entry points, so I took their `autoStruct.ts` in the merge (`6033f60f3`) and the schema rebuild is gone. |
| `37f67ebe9` | A `d.ref(...)` default of an omitted parameter becomes a `var` and the parameter is bound to `&var`; an unstored `d.ref(...)` passed to a shell-less function gets RefOperator's own message. |
| `28b6713fd` | Omitted literal defaults get the type a passed argument would have (`const factor = 2i;`, uses typed `i32` as in v1); inferred returns leave values WGSL concretizes at the `return` unconverted (`return 1;` in an `i32` function, as v1 printed). |
| `3a9d609a9` | `entryFnHeaderGen.test.ts` snapshots updated after a clean comparison (one space less before raw return types). |

Main pieces:

- `tgsl/gen/functions.ts`: `generateFunction`, `returnValue`, `inferReturnType`, `callShellless`, `entryFunction` with `EntryScope`, `autoReturnValue` (struct construction in member order, out-of-order side effects hoisted into `let`s, decision 11), `referencedParams` (walks with `forEachChild`), `stageAttributes`.
- `tgsl/shellless.ts`: `ShelllessRepository` keyed by a `WeakMap<fn, ShelllessImpl[]>` (linker defect "a live linker retains a shell-less closure"), argument types from nodes (`concretize`, implicit pointers to pointees, `undefined` to `voidType` = omitted), variants matched with `typing.typesEqual`.
- `core/function/*`: `FnCore.resolve(ctx, { argTypes | argSchemas, returnType, entryInput })` returning `FnDecl | RawDecl`; `tgpuFn` lowering builds `callKind`; bound/generic functions resolve their inner function under `ctx.withSlots`; comptime takes values through `knownValue`; vertex/fragment read `varyingLocationsSlot`; `entryInputRouter.ts` is an empty deprecated stub (still imported by `tgsl/accessProp.ts`).
- `data/autoStruct.ts`: node-based `AutoStruct` (`node`, `accessProp`, `provideProp`, `complete`, `ioAttributesOf`).
- `tgsl/gen/typeName.ts` (new): types spelled for error messages and `ShelllessImpl.toString` (`fn*:foo(f32, i32)`).
- `tests/gen/functions.test.ts` (new): 31 tests, all pass.

Recursion: the resolution owner's version of the per-specialization guard (slot values compared per layer inside `#memoized`) won the merge of `resolutionCtx.ts` over mine; it does the same thing. My tests for it use slot-held functions so they don't need `if` pruning.

## Checks run

- `tsc --noEmit -p packages/typegpu`: 60 errors in the merged branch, 0 in my files.
- My 15 test files: 141 passed, 105 failed (per file below). `tests/gen/functions.test.ts` 31/31.
- `garbageCollection.test.ts` "collects shell-less functions described by a linker that outlives them" passes (flipped from `it.fails` by resolution in `f407f7fa4`; it needs both their weak memo and my weak repository).
- Corpus: captured `S/ir-v2-gen-fn/candidate` for my 14 v1 test files, compared against the same files copied from `S/corpus-3/base` into `S/ir-v2-gen-fn/base`. Output in `S/ir-v2-gen-fn/compare.txt`.
- Naga 30.0.1 by hand on: auto vertex, auto fragment, fragment varyings struct, compute with builtins, shell-less specializations, `const a = 2i; return f32(a) * 0.5f;`, `return 1;`/`return 0.5;` in concrete functions, `var remainder = 0i;` default. All "Validation successful". The comparison reports no new Naga rejections (1 entry is newly valid).
- `bundle-size.mjs` before each commit: links as strict ESM every time. Last (`gen-fn-refdefault`): esbuild resolve 307,464 B / 81,567 br, data 55,897 / 15,105 br; rolldown resolve 179,648 / 50,457 br, data 53,623 / 14,186 br. The data-only growth I saw at the gate (+~300 B br) is gone after the merges (15,105 br, contract 17,779).

Not checked: `validate.ts` over the whole candidate folder (relied on the comparison's Naga categories), browser tests, the full corpus outside my test files.

## Counts

- Type errors in my files: 34 at the contract commit, 0 now.
- My test files: before my work 435 failures across the suite stopped at a gen-fn `NotPortedError`; after the gate commit (before merges) my files were 93 passed / 152 failed; now 141 passed / 105 failed, and no failure stops at a gen-fn throw.

  | File | Passing |
  | --- | --- |
  | entryFnBuiltinArgs, entryFnHeaderGen | 8/8, 8/8 |
  | inferInput, interpolate, invariant, location, internal/ioSchema | all |
  | builtin | 7/8 |
  | function | 9/15 |
  | tgpuGenericFn | 6/15 |
  | tgslFn | 28/67 |
  | tgsl/shellless | 18/46 |
  | tgsl/nameClashes | 1/13 |
  | internal/metadata | 3/13 |
  | gen/functions (new) | 31/31 |

  Remaining failures: 58 snapshot spelling, ~35 gen-stmt `NotPortedError` (`const` declarations mostly, also known locals, `for`, `+=`), 4 `toContain` spelling checks in `function.test.ts`, 3 gen-stmt `if` pruning (`undefined` folding, recursion "base first"), 2 `d.ref` of vectors (ref.ts), 1 `d.ref([0,0,0])`.
- Corpus over my files: 143 old entries, 95 new. equivalent 73 (+2 equivalent records), missing 48 (tests that still throw), different 17, annotation 3, newly Naga-valid 1.
  - Mine, deliberate: 6 × omitted literal default spelled with a suffix (`const factor = 2i;` vs `const factor = 2;`). v1 printed an abstract `const` but typed its uses as `i32` (`v * f32(factor)`); the declaration now agrees with the typing, the uses are identical to v1.
  - Mine, deliberate: 1 × memory-backed default (`v = state.$`) is a copy `let v = state;`, v1 made it a pointer `let v = &state;` (and printed an invalid `v;`). A passed `state.$` is a value too, so the parameter behaves the same whether passed or omitted.
  - Printer: `@workgroup_size(1, 1, 1)` printed as `@workgroup_size(1)` (flatten/wgsl.ts drops trailing 1s on purpose).
  - gen-stmt: `const N = 1u` without annotation (3 annotation + 3 different), `var a = 1i` vs `var a = 1` / `let` vs `var` (3), `if (true)` not folded (1).
  - gen-expr: `f32(color.w)` identity cast kept (1), `mat4x4f(...)[0i].x` folded to `0f` (1).
- `git diff --stat c7238c12d -- <my paths>`: 14 files, +1,765 / −291. Of the 275 removed lines (excluding unchanged deprecated stubs), 47 dealt with types or schemas during generation (`dataType`, `snip`, schema conversion, `ResolvedSnippet`, `stitch`, `isWgsl*`, `UnknownData`, ...).

## Changes outside my files

- `tgsl/gen/statements.ts` (gen-stmt): `returnStatement` calls my `returnValue` and records the return node in `ctx.fn.returns` when the return type is inferred.
- `tgsl/gen/calls.ts` (gen-expr): a plain function callee goes to `callShellless` (replaced the gen-fn `notPorted`).
- `resolutionCtx.ts` (resolution): providing items resolve under `withSlots`; a function with tinyest metadata resolves through `shelllessRepo.get(this, fn, undefined)` inside `#memoized`. My recursion guard was dropped in the merge in favour of the owner's equivalent.

Contract commits: `85a9412c2` (`FnScope.returns`), `871025efc` (`FnScope.isEntry`, `varyingLocationsSlot` default `{}`).

## Blocked by another package

- gen-stmt: `const` declarations and known locals (most remaining failures); folding `if` with a known condition, which blocks "treats omitted optional parameters as comptime-known undefined", "folds comparisons of runtime values against undefined", "can be resolved directly if every parameter defaults to undefined", and the recursion tests in `tgslFn.test.ts` ("base first" now fails, "step first" and "detects recursion in a specialization after another one was cached" stay `it.fails`: all three hit `if (flag.$)` generating the call in the dead branch). Storing `d.ref(...)` in a local is also gen-stmt's, so passing a stored ref to a shell-less function (`divide_1(..., &r1)`) is untested here.
- gen-expr / resources (`data/ref.ts`): `d.ref` of a private or uniform vector says "cannot take a reference to a scalar value"; `d.ref([0, 0, 0])`.
- Test helpers: `captureSnippets` is typed `{}` (2 type errors in `tests/tgsl/shellless.test.ts`).

## Left undone

- Snapshot updates for my v1 files other than `entryFnHeaderGen`: none of them compares fully equivalent yet (missing entries from gen-stmt throws, or the differences above).
- Flipping the two recursion `it.fails` (blocked, above).

## Hurdles

- rerere is shared across worktrees: the gen-expr merge auto-resolved `resolutionCtx.ts` with another agent's resolution and silently dropped my recursion guard. The owner's code does the same, so I kept it, but a resolution recorded elsewhere can drop code without a conflict marker.
- Vectors became self-resolvable in gen-expr after my gate commit, so my "resource" guard started rejecting `d.vec2f(1, 2)` arguments. The guard was redundant with `constructKnown` (which only builds scalars, vectors and matrices without a target type) and is gone.
- `renderPipeline.ts` still read `AutoStruct.completeStruct.propTypes` after my node-based rewrite. I restored a schema view, then gen-resources rewrote the pipeline to read the generated entry points; theirs won.
- `readSlot` throws on a slot whose default is `undefined`, so `varyingLocationsSlot` needed a `{}` default.
- `objectLiteral`/`arrayLiteral` tested `!Array.isArray(expected)`, which excludes every compound type node (they are arrays). gen-expr fixed it on their branch before I got to it.
- zsh doesn't word-split unquoted variables; test file lists need arrays.

## Where the contract, decisions or work package was wrong

- `ctx.expectedType: TypeNode | readonly TypeNode[]`: the list variant can't be told apart from a compound type node by shape (GENERATOR.md rule 2 says never tell them apart by shape). Nobody assigns a list; it should go.
- Decision 7's exception (patch only inside the function being generated) is needed less than expected: with abstract values left to WGSL at the `return`, only real conversions (`abstractInt` returned next to `f32`) patch a return node.
- The work package says recursion "vs. cached specialization" (3.5) is gen-fn's; the guard lives in `#memoized` (resolution), and the tests that show it depend on gen-stmt's `if` folding.
- The two gates are one change in practice (both go through `fnCore.resolve` and `returnValue`), so there is one `GATE:` commit, not two.
