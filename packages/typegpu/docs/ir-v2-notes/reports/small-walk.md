# Walk: the generator carries the language, features carry their own generation

Branch `ir-v2-small-walk`, head `4f702178b` (merge of `ir-v2-main` at `GATE: 971f49a20`), never pushed.

The walk is the code that turns a function body into IR: the generator, the expression, statement and call modules,
and the helpers they use.

| Final, merged head against the gate `971f49a20` | Gate | Head | Change |
| --- | ---: | ---: | ---: |
| Resolve, Rolldown, minified | 214,692 | 204,977 | −9,715 |
| Resolve, Rolldown, brotli | 60,213 | 57,740 | **−2,473** |
| Resolve, esbuild, brotli | 91,171 | 91,075 | −96 |
| Data only, Rolldown, brotli | 8,875 | 8,875 | 0 |
| Data only, esbuild, brotli | 11,100 | 11,100 | 0 |
| All exports, Rolldown, minified / brotli | 378,273 / 98,564 | 378,284 / 98,658 | +11 / +94 |
| All exports, esbuild, minified / brotli | 383,959 / 102,719 | 383,965 / 102,835 | +6 / +116 |
| Walk group, Rolldown minified (see §6 for what it counts) | 55,493 | 48,604 | −6,889 |

The walk group target was 40 kB. It is 48.6 kB, so the target is **not reached**. §1 says why the rest is not the same
kind of problem, and §4 says what is left.

## 1. The design

### Before

The walk recognized features by identity and generated them itself:

- `generateFunction` branched on `functionType !== 'normal'` into the entry-point code. That code covers input routing,
  `@builtin` and `@location` parameters, `AutoStruct` outputs, automatic returns and stage attributes.
- `forOfStatement` imported `unroll`, `UnrollableIterable` and `isTgpuRange`, and held the code for unrolled and
  range loops.
- `calls.ts` compared callees with `callee === constant` and `callee === _ref || callee === unroll`.
- `d.ref`'s GPU implementation lived in `data/ref.ts`. The walk imported that module for `RefOperator`, and with it
  `_ref` and the origin analysis.

Any program that resolved a shader carried all of this, because the walk imported it. Rolldown drops the members of
`tgpu.*`, `std.*` and `d.*` that a program doesn't use. It could not drop these, because the walk referred to them
directly.

### After

The walk handles language syntax. A feature that changes how some syntax is generated brings that generation with it:

- **Entry points.** `createFnCore(implementation, functionType, workgroupSize, generateEntry?)` takes the
  generator of entry functions. Only the vertex, fragment and compute shells and `autoIO` pass it (`entryFunction`,
  in the new `tgsl/gen/entry.ts`). `FnScope.autoReturn()` is how `return { ... }` reaches the entry scope without the
  walk importing it.
- **Hooks.** `tgsl/gen/hooks.ts` holds four symbols: `$forOf`, `$forOfCall`, `$notInShader` and `$writesArgument`.
  - `tgpu.unroll` puts `$forOfCall` and `$writesArgument` on itself, and `$forOf` on `UnrollableIterable`. Its code is in
    `tgsl/gen/unroll.ts`.
  - The value `std.range(...)` returns carries `$forOf`, with its code in `tgsl/gen/rangeLoop.ts`.
  - `tgpu.const` carries `$notInShader` with its error message.
  - `d.ref` carries `$writesArgument`. Its GPU implementation moved to `tgsl/gen/ref.ts`, which the walk also uses for
    implicit pointer arguments.
- **Loop bodies.** `Generator.loopBody()` replaces `inLoop`, so a feature's loop can reset the unrolling depth without
  importing statements.

### Why it is smaller

In the resolve entry, none of these features is used, so none of their generation is bundled: −9.7 kB minified,
−2.5 kB brotli on Rolldown.

The same is true for most single imports in the tree-shake suite:

| Single import | Change |
| --- | ---: |
| `tgpu.fn` | −10.2 kB |
| `resolve` | −9.7 kB |
| `tgpu.init` | −3.8 kB |
| entry shells, accessors, vars | about −2.1 kB each |

### Why the walk is still larger than `main`'s

The remaining difference is not misplaced feature code. I looked for more and found none worth moving (§3). What is
left is generation `main` didn't do:

| What main didn't do | Where | Units (§6) |
| --- | --- | ---: |
| Evaluation order | `after`, `ordered`, `hoist`, `#capture`, `inMemberOrder` | about 2,000 |
| Origins and mutability facts | `originOf`, `assertWritable`, `immutabilityReasons` | about 2,400 |
| The implicit-pointer and reference model | `refCall`, `RefOperator`, `isReference`, `constantRoot` | about 2,100 |
| Switch semantics | `switchStatement` | 2,549 |

About 10 kB of the group is error message text, which must not change.

### The cost

- **One more indirection for a reader.** To see how `for (const x of tgpu.unroll(...))` is generated, you follow
  `$forOfCall` from `forOfStatement` to `gen/unroll.ts`. The comments in `hooks.ts` and at the top of `forOfUtils.ts`
  name both places.
- **Features now import walk modules.** `core/unroll`, `std/range.ts` and `data/ref.ts` import from `tgsl/gen/*`. For
  `tgpu.unroll` that means the walk itself, so a bundle that imports only `tgpu.unroll` grows from 5.0 kB to 35.8 kB.
  - A program that uses `tgpu.unroll` resolves a shader, so it carries the walk anyway. Only the isolated test case
    grows.
  - §4 says what it would take to avoid it.
- **Per-call symbol lookups.** Every call looks up two symbol properties on its callee, where it used to compare
  identities. No timing difference shows above noise (§5).
- **All exports.** The four symbol names make the all-exports entry 6 to 11 B larger, minified.

## 2. Steps

Sizes are bytes. "RD" is Rolldown and "ES" is esbuild. Resolve and data columns are brotli, except RD resolve min.

| Commit | What | RD resolve min | RD resolve | ES resolve | RD data | ES data | Group | Time |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `ffe1a478d` | base | 214,689 | 60,246 | 90,589 | 10,590 | 11,271 | 55,171 | — |
| `4d3b1277c` | SHARED: entry function shells carry the generation of their inputs and outputs | 209,006 | 58,707 | 90,556 | 10,590 | 11,271 | 49,670 | not separate |
| `bb0ad4437` | SHARED: `tgpu.unroll` and `std.range` generate their own `for...of` loops | 206,009 | 57,857 | 90,366 | 10,590 | 11,271 | 47,086 | not separate |
| `51178ec95` | SHARED: `tgpu.const` and `d.ref` keep their objects out of the walk | 204,971 | 57,572 | 90,416 | 10,590 | 11,271 | 48,700 † | two runs, noise (§5) |
| `8f04b8d7c` | SHARED: the generator drops the port's scaffolding and an unread counter | 204,738 | 57,676 | 90,295 | 10,590 | 11,271 | 48,564 | not separate |
| `9929dbbef` | SHARED: `isUntyped` lives beside `knownValue`, out of the expression walk | 204,738 | 57,559 | 90,419 | 10,590 | 11,271 | 48,426 | not separate |
| `4f702178b` | merge of `ir-v2-main` (gate `971f49a20`) | 204,977 | 57,740 | 91,075 | 8,875 | 11,100 | 48,604 | noise (§5) |
| gate `971f49a20` | for comparison | 214,692 | 60,213 | 91,171 | 8,875 | 11,100 | 55,493 | control |

† Step 3 moved `d.ref`'s GPU code from `data/ref.ts`, which is outside the group, into `tgsl/gen/ref.ts`, which is
inside it. So the group grows by 1.6 kB while the bundle shrinks by 1.0 kB.

The all-exports entry at each step:

| Commit | RD min / brotli | ES min / brotli |
| --- | ---: | ---: |
| base | 375,793 / 97,837 | 381,382 / 101,810 |
| 1 | 375,828 / 97,835 | 381,427 / 102,066 |
| 2 | 375,941 / 98,044 | 381,530 / 102,009 |
| 3 | 376,037 / 97,962 | 381,617 / 102,245 |
| 4 | 375,804 / 97,837 | 381,388 / 102,013 |
| 5 | 375,804 / 97,756 | 381,388 / 102,001 |

What the last two steps did:

- **Step 4** removed `NotPortedError`, `notPorted` and `WorkPackage`. They were left over from the port, and the only
  caller was the default of a switch that covers every expression kind; that default now calls `assertExhaustive`.
  Step 4 also removed the `itemDepth` counter, which nothing read. This paid for the hooks' plumbing in the
  all-exports entry.
- **Step 5** fixed a regression that steps 1 to 3 caused. `entry.ts` imported `isUntyped` from `expressions.ts`, and
  any import from that module keeps its operator tables. So `tgpu.computeFn` alone carried 8 kB of operator typing.
  The plain bundle went from 236,497 to 224,977 bytes; the base was 228,729.

## 3. What did not pay

| Idea | Result | Why not |
| --- | --- | --- |
| Short hook symbol names (`'typegpu:forOf'`) against the codebase's versioned `typegpu:${version}:$forOf` | 41 B smaller minified. Brotli moved in opposite directions: resolve −183, all-exports RD +175 | Brotli noise, not content. I kept the codebase's convention. |
| A table for `Generator.#expression` and `#statement` | about 150 B minified, close to nothing in brotli | Not done |
| A hook on `tgpu.comptime` for comptime arguments (`comptimeArgument`, `knownArray`, `RuntimeArgument`) | — | `comptime` is in every bundle (`data/array`, `sizeOf`, `alignmentOf`, `std/*`). A hook would move this code into the data-only entry. |
| Moving `std` lowerings out (`lowerPow`, `lowerArrayLength`, matrix transforms) | — | They already live with their std functions. The resolve entry reaches them for language reasons: `**` lowers through `powOperator` and `.length` through `arrayLength`. The matrix ones are reached from `data/matrix.ts`. |
| `withShaderStage` into the entry shells | about 250 B minified, about 80 B brotli | It needs the memo's `stagedUses` exposed. Not done. |
| Implicit pointer arguments without `refCall` | — | This is `d.ref`'s rule applied to pointer parameters. It is walk work. |
| `switchStatement` rewrite | about 200 B estimated | Most of it is behaviour and error text. Not done. |

## 4. What more is available

| Item | What it would take | Estimated gain |
| --- | --- | --- |
| `tgpu.unroll` without the walk | `gen/unroll.ts` reaches the walk's helpers through `g` instead of importing `statements.ts` and `forOfUtils.ts`. The helpers are `statementsOf`, `pushInlined`, `endsControlFlow`, `copyExpr`, `asBlock`, `stableIterable`, `iterated` and `literal`. | Fixes the +30.7 kB isolated case. Costs about 400 B in the resolve entry, so only worth it if isolated imports matter. |
| The compute `workgroupSize` check into `tgpuComputeFn` | Small, but `createFnCore` conflicts with raw's `1bf3a440a`, which adds a `read` parameter. Do it after raw merges. | about 200 B minified |

Larger modules in the resolve entry that belong to other tasks:

| Module | Size | Task | Why it is there |
| --- | ---: | --- | --- |
| `core/texture/texture.js` | 7.0 kB | graph | `core/resolve/tgpuResolve.ts` imports `texture.ts` |
| `readHeader` in `rawSource.ts` | 925 units | raw | Raw's branch already lets shells supply their reader |
| `wgsir/typing.js` | 13.8 kB | typing | |
| `wgsir/flatten/*` | | print | |
| `tsover-runtime` | 1.4 kB | | |

Reaching the 40 kB group target would mean dropping semantics the IR v2 walk added (evaluation order, origins, the
reference model) or rewording errors. Neither is allowed here.

## 5. Checks of "What must hold"

1. **Byte-identical output.** The seeded corpus capture was identical to `corpus-0` after every step (1 to 5). After
   the merge, a capture at the gate `971f49a20` and one at the head are identical.
2. **Error messages unchanged.**
   - Moved messages are verbatim. The `tgpu.const` message is now the value of `$notInShader`.
   - The only message removed is `Not ported to the IR yet [gen-expr]: …`, which nothing can reach. That default
     now throws `assertExhaustive`'s `Failed to handle … at Generator#expression`.
3. **Suite.**
   - Per step: 5,250 passed, 1 expected fail, 2 skipped, 1 todo.
   - Merged head: the captures pass 5,406. One run of `timeout 900 vitest run --project='!browser'` had one timeout
     (`probability.test.ts`, 5,000 ms) at a load average of 17. It passes alone in 1.9 s.
   - `tsc --noEmit` is clean for `packages/typegpu` and `packages/typegpu-gl`.
   - `pnpm run test:style` is clean, with 0 oxlint warnings.
   - `pnpm run test:circular-deps` finds no cycles.
   - The IR validator runs in the suite with zero rejections.
4. **No other entry grows.**
   - **Data only:** identical in every step and after the merge.
   - **All exports:** minified is +11 B (RD) and +6 B (ES), from the four symbol names. Brotli is +94 and +116. Step
     4's experiment shows brotli on these bundles moves by ±200 B on content-neutral edits (§6).
   - **Tree-shake suite**, 358 cases, gate against head, `dist` rebuilt at each commit: 17 shrank, 334 stayed the
     same, **7 grew**:

     | Case | Growth | Why |
     | --- | ---: | --- |
     | `tgpu_unroll` | +30,729 | Carries the walk (§1) |
     | `std_range` | +728 | `rangeLoop` |
     | `STATIC_std` | +691 | The same |
     | `std_arrayLength` | +195 | `d.ref` plumbing through `isRef` |
     | `STATIC_d` | +186 | `d.ref` plumbing |
     | `d_ref` | +183 | The `d.ref` hook and the `gen/ref.ts` import |
     | `STATIC_allImports` | +11 | Symbol names |
5. **Resolve time.**
   - Medians of paired deltas against `final`, three Node runs and one Bun run, at a load average of 8 to 17:

     | Build | Particles | Procedural |
     | --- | --- | --- |
     | Merged head | −6.0, +1.3, +1.4, +3.0% | −4.0, −1.0, +5.1, +0.1% |
     | Gate (control, unchanged code) | −14.1, −15.7, +0.4, −1.9% | −0.5, −4.4, +5.4, +0.4% |
     | `walk3`, first run | +1.7, +1.0, +1.8, −2.7% | +1.3, +4.9, +7.5, +4.7% |
     | `walk3`, second run | +2.8, +3.1, −6.4, +0.1% | +6.4, −3.5, −1.1, +1.3% |

   - The control spreads as widely as the head. No change is repeatable above 2%, so I see no regression. A quieter
     machine would give a tighter answer.
6. **Other consumers.**
   - The GLSL target (`typegpu-gl`) typechecks and its tests pass.
   - The linker, parser, JS target and validator are untouched, and their tests pass.
   - `typegpu/~internal` no longer exports `NotPortedError` or `WorkPackage`. Nothing in the repo imports them.

## 6. Hurdles, and where the brief was wrong

- **Brotli noise is about ±200 B on these bundles, not ±50 B.**
  - In step 4, changing four symbol names (+41 B minified) moved resolve RD brotli by +183 and all-exports RD by −175.
  - Step 1 added 45 B minified to the all-exports entry and 256 B of ES brotli.
  - I judged steps by minified size and by the direction across several entries.
- **The group needs care.**
  - The new files `gen/{entry,ref,unroll,rangeLoop,hooks}.ts` have to be in the group's regex. With them, the base is
    55,171 B; the brief said 54.9 kB.
  - Code moved in from outside, like `d.ref`, raises the group while the bundle falls.
  - Per-function figures in "units" come from `fns.cjs`, which minifies with esbuild. They are about 1.37× real
    minified bytes.
- **The tree-shake runner bundles whatever `packages/typegpu/dist` holds**, through the `typegpu/$built$` export. It
  doesn't build typegpu. My first gate run reused the head's `dist` and reported 358 equal results. I rebuilt `dist`
  at each commit (`builddist.sh`, the same tsc emit as `bench/common.mjs`) for the numbers above.
- **A class method is kept whenever its class is.** Moving the automatic return onto `EntryScope` pulled
  `isUntyped`, and with it `expressions.ts`'s operator tables, into every entry shell. Step 5 fixes it.
- **The merge.**
  - `ir-v2-main` changed `inputRouter` (the `wholeInput` proxy with a `$resolve` that throws) in `functions.ts`,
    where my branch had removed the entry code. I ported the change to `entry.ts`.
  - `docs/ir-generation.md` conflicted in its last section. I kept main's new Targets paragraph and dropped
    "Not ported yet".
  - The lockfile changed, which needed `pnpm install --frozen-lockfile --offline`.
- **Conflict with raw.** `createFnCore`'s signature here (`generateEntry`) and raw's `1bf3a440a` (`read`) both add a
  trailing parameter. Whichever branch merges second has to combine them.
- **Load.** The machine ran at a load average of 8 to 17 throughout, which made timing noisy and caused the one
  example-test timeout.

### SHARED changes, by file outside the walk's list

| Commit | Files |
| --- | --- |
| `4d3b1277c` | `core/function/fnCore.ts`, `tgpuVertexFn.ts`, `tgpuFragmentFn.ts`, `tgpuComputeFn.ts` |
| `bb0ad4437` | `std/range.ts` |
| `51178ec95` | `core/constant/tgpuConstant.ts`, `data/ref.ts` |
| `8f04b8d7c` | `types.ts` (`ItemStateStack.itemDepth`), `internal.ts`, `docs/ir-generation.md` |
| `9929dbbef` | `core/function/callArguments.ts` (typing's file: `isUntyped` added beside `knownValue`) |
