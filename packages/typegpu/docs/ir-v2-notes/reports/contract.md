# Step 5, contract commit: generation returns IR nodes

Branch `ir-v2-contract`, head `0cd541bf0` (three commits on `f68ea99c7`). Not pushed.

## Changes to the decisions (read first)

- **Decision 7, `let` becoming `var`: not needed for JavaScript `let`.** A JavaScript `let` is a `var` local from the start (the old generator printed `var` for every `let` too), and `const` a WGSL `let`. So no node is patched after it's built in the slice. The exception may still be needed for a `const` holding a struct that is later written through, and `gen-stmt` decides.
- **Decision 3, side effects: the walk must stay off the call path.** `mayHaveSideEffects` walks with `forEachChild`, which pulls the kind table (`meta.ts`). If it sits in the module that the typed-call choke point imports, every callable schema drags the kind table into the data-only bundle. It is in its own module (`tgsl/gen/sideEffects.ts`); the effect bits stay in `facts.ts`.
- **Not a change, a gap in the brief:** "the package must import" is not the same under Vitest and under real ESM. Vitest turns a missing named import into `undefined`, Node and the bundlers refuse to link. My first commit passed the slice under Vitest and did not link as ESM. The size bench caught it. Every removed export someone still imports now has a throwing stub, and `WORKPACKAGES.md` makes "still links" a rule for every package.

## What I built

The contract in code (all in `packages/typegpu/src`):

| Piece | Where |
| --- | --- |
| `Value` = expression node or `Box`, `isBox` by `instanceof`, `NotPortedError` with a work-package tag | `tgsl/gen/value.ts` |
| Facts on bindings: `FnScope` (bindings per block, flags per declaration node, recorded origins of locals, return types), `IMPLICIT_PTR`, `ALIAS`, `OWNS_COPY`, `BORROWED`, `MUTATED`, `originOf` derived from nodes, effect bits of builtins | `tgsl/gen/facts.ts`; side-effect walk in `sideEffects.ts` |
| The walk, a complete dispatch over every tinyest node kind into area modules, one module per work package | `tgsl/gen/generator.ts` |
| Areas: expressions, calls, construction, statements, functions, raw, resources | `tgsl/gen/{expressions,calls,construct,statements,functions,raw,resources}.ts` |
| The resolution context: `resolve` returns a `ResolvedNode` (table in `types.ts` and the doc), `resolveType`, `valueOf`, `toNode`, `report`, slots, modes, `withFnScope` | `types.ts` (`ResolutionCtx`), `resolutionCtx.ts` (rewritten, 1,481 to about 530 lines) |
| Memo: one entry = item + slot values read + node + effects; effects replayed on every hit, lazies included; recursion checked on items in progress only | `resolutionCtx.ts` (`#memoized`) |
| Effects table (7 effects, 5 key inputs as slots), in code and in the doc | `core/resolve/effects.ts`, `docs/ir-generation.md` |
| Module assembly: roots, explicit roots, directives, `Module.bindings` from layout uses (catch-all numbering left to `resources` with a `NotPortedError`) | `generateModule` in `resolutionCtx.ts` |
| `tgpu.resolve` → `generateModule` → `target.flatten(module, createFlattenState())`; option `unstable_target` replaces `unstable_shaderGenerator` | `core/resolve/tgpuResolve.ts` |
| Typed-call choke point: overload, CPU folding, conversion (`convertNode` on `typing.conversion`), node building, effect bits | `core/function/callArguments.ts` (`callTyped`), `dualImpl.ts` on top |
| Shared `@group` node per layout, `@binding` with the layout's entry index | `tgsl/gen/resources.ts` |
| Test-only hook: every generated module goes through `assertValidModule`, set by `typegpu-testing-utility` on import | `core/resolve/moduleHook.ts` |
| `captureSnippets` / `CAPTURE` without subclassing: a lowering that records the node | `typegpu-testing-utility/src/capture.ts` |
| Raw: the contract written at the top of `raw.ts` (header checked by node, references as nodes in `parts`, directives as an effect, declared names reserved by the flattener) | `tgsl/gen/raw.ts` |
| Target for `@typegpu/gl`: a `Target` whose `flatten` runs its lowering passes as copy-on-write rewrites, then `flattenWith(glslPrinter, ...)`; `glLinkOptions()` becomes `{ unstable_target: glslTarget }`. Not ported. | `docs/ir-generation.md`, "Targets"; `WORKPACKAGES.md` package 9 |

Deleted: `tgsl/wgslGenerator.ts` (2,428 lines) and `tgsl/shaderGenerator.ts` (148 lines). Their exports are gone from `typegpu/~internal` and the deprecated re-exports in the main entry.

Choices the decisions left open, one line each:

- `ctx.resolve` returns nodes only, never boxes. `ctx.valueOf` is the one place that boxes, so a resolver can't hand back a box by accident.
- `[$ownSnippet]` keeps its symbol but holds a `Value`; the getter reaches the context with `getResolutionCtx()`. Renaming the symbol would touch every resource for no gain now.
- Operators are std functions called through `[$gpuCallable]`, so `a * b` and `std.mul(a, b)` share one path.
- Facts are keyed by the declaration node in a `Map` on `FnScope`, so a reference (which is its declaration) is its own key.
- A layout's `@binding` carries its index in the node: it belongs to the layout, not to a resolve. Only `@group` and catch-all bindings go through `Module.bindings`.
- Extensions and the target language are slots bound at the bottom of the stack, so reading them puts them in the memo key (v1's mechanism).
- Std signatures: the schema helpers in `std/signatures.ts` map their candidate schemas to nodes once and call `typing.ts`; `add`, `mul`, `div` and the comparisons use `typing.ts` directly. This is the pattern for the rest of std.

## The slice

`packages/typegpu/tests/gen/slice.test.ts`, through the public API: `tgpu.resolve([step])` for a `tgpu.fn([Particle, d.i32], d.vec2f)` with `std.normalize`, `p.speed + n` (i32 converted to f32), member access on a struct parameter, a local reassigned, an `if`, two `return`s, and `layout.$.params.scale` (a uniform of a bind group layout).

- Old output captured on `f68ea99c7` before any change: `S/generator/slice-old.wgsl`. New output: `S/generator/slice-new.wgsl`.
- Differences: `Particle` is declared before `Params` (reachability order instead of resolution order), no redundant parentheses (`var v = normalize(p.pos) * (p.speed + f32(n));`, `if (v.x > 1f)`). Bind group numbers are the same (`@group(0) @binding(0)`).
- Naga 30.0.1: both validate.
- `wgsl-equiv` (`compare` from `packages/typegpu-testing-utility/wgsl-equiv/equiv.ts`, run through `S/generator/equiv-slice.mts`): `{"category":"equivalent"}`.
- `assertValidModule` runs on the module (the hook is on for every test that imports `typegpu-testing-utility`).
- A second test checks that a template throws `Not ported to the IR yet [gen-raw]`.
- I updated the new test's inline snapshot once, after the equivalence check. No other snapshot was touched.

## Checks

| Check | Result |
| --- | --- |
| Slice test | 2 of 2 pass |
| `pnpm exec tsc --noEmit -p packages/typegpu` | **501 errors** at the head. 0 in the contract files. Split by package in `WORKPACKAGES.md`: std 259, gen-expr 69, resources 59, resolution 44, gen-fn 34, gen-raw 16, tests of removed internals 14, gen-stmt 6 |
| Full unit suite (`--project='!browser'`, examples excluded), at the first commit | 4,109 tests: 2,689 pass, 1,420 fail. 27 test files fail to load, all because they subclass the deleted generator (13 `@typegpu/gl`, 4 `@typegpu/three`, 10 typegpu tests of generator internals). Failures by first `NotPortedError` tag: gen-fn 435, gen-raw 193, resolution 156, gen-expr 71, gen-stmt 22, resources 1; 542 other (246 snapshot mismatches where output was produced, 205 resolution errors wrapping a type error, the rest assertions on old internals) |
| Strict ESM link | the size bench bundles `dist` with esbuild and Rolldown and runs it: links at `0cdc4a98f` |
| Bundle size (`S/generator/bench`, a copy of `S/bench` that emits `dist` despite type errors and skips the run check; three identical repeats) | resolve 277,540 / 71,533 (esbuild), 131,382 / 36,090 (Rolldown); data 66,610 / 17,779 and 64,074 / 16,732; all 330,283 / 85,093 and 324,945 / 81,560. Row added to `S/bench/CHECKPOINTS.md` |

What the size numbers mean: the resolve bundle is smaller because most of the generator is missing, so it is only a reference for the next checkpoint, not a result. The data-only entry grew by 1.8 kB brotli (esbuild) against the end of the string-generator phase: callable schemas reach `callTyped` and with it `wgsir/typing.ts`, while the schema conversion code (`tgsl/conversion.ts`) is still there through `createCallableSchema.ts`. It should come back when `std-ops` deletes `conversion.ts`.

Not checked: the corpus comparison of the whole suite (nearly every test still throws, the comparison is per package now); browser tests; docs examples; `pnpm run test:style` (I ran `oxfmt` on the files I wrote); performance.

## Hurdles

- **Vitest hid a broken link.** Covered at the top. It cost one bench round.
- **The bench builds `dist` with `tsc` and runs the bundle.** Both fail on a contract commit by design. I made a copy that emits despite errors and skips the run check. The bundled code is the same, but the checkpoint row says how it was made.
- **The type checker undercounts the work.** Files that use the `Snippet` type still compile: the type exists and nothing they call changed shape. About 13,800 lines in 50 files still import `data/snippet.ts`. `WORKPACKAGES.md` makes "no import of `data/snippet.ts`" part of done, and the last package deletes the file. Deleting the type now would have made the count honest but also unreadable.
- **Shell-less functions gate the test suite.** 435 of 1,420 failures stop at `gen-fn`, mostly return type inference, because most tests write shell-less helpers. The order in `WORKPACKAGES.md` puts that first.
- **A first slice draft returned `p.pos`.** The old generator rejects returning a non-scalar argument reference ("Copy the argument before returning it"). I kept that rule in the slice (`originOf` derives `argument` from the parameter node) and returned `p.pos * 2`.
- **`erasableSyntaxOnly`.** Parameter properties are not allowed in this package; four classes had to be rewritten after the first type check.

## Where the brief or the plan was wrong

- "The package must import" needs "as strict ESM" (above). Vitest is not evidence.
- The type-error count is a worklist only for interfaces. v1's 403 had the same blind spot; the contract should say how hidden work is tracked (here: imports of `data/snippet.ts`).
- The suggested cut had std as one package. By type errors it is half of the total, and by work it splits cleanly: signatures and operators (`std-ops`) and lowerings, textures, atomics and logging (`std-rest`). With that split there are ten packages, none above about 14% of the work by my estimate.
- The bench is not usable on a commit that is incomplete on purpose. A `--no-build`/`--no-run` flag in the shared script would save the next person the copy.

## Files

- `S/generator/WORKPACKAGES.md`: ten packages with owned files, v1 files, tests, checklist rows, linker defects, done, dependencies, the commands to check a package and the snapshot rule.
- `S/generator/slice-old.wgsl`, `slice-new.wgsl`, `equiv-slice.mts` (two-file `wgsl-equiv`).
- `S/generator/bench/` (contract copy of the size bench), `bundle-size.log`, results in `bench/results/bundle-contract.json`.
- In the repository: `packages/typegpu/docs/ir-generation.md` (new), `docs/ir.md` (pointer to it).
