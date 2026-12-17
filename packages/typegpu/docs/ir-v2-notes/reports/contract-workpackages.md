# Work packages for the generator port (step 5)

Branch `ir-v2-contract`. Read `packages/typegpu/docs/ir-generation.md` first: it is the contract (values and boxes, facts on bindings, typed calls, what `ctx.resolve` returns, memo and effects, module assembly, targets). `docs/ir.md` is the IR. Paths below are under `packages/typegpu/` unless they name another package.

Every unported path throws `NotPortedError` with the package's tag (`Not ported to the IR yet [gen-fn]: ...`). Grep the tag to find your entry points. The type checker is the shared worklist: `pnpm exec tsc --noEmit -p packages/typegpu` showed **501 errors** at the contract commit (split below). The type errors only show the interface boundary. Files that still use the `Snippet` type compile today and are dead code (list per package); a package is done when none of its files imports `data/snippet.ts`. The last package to finish deletes `data/snippet.ts`, `tgsl/conversion.ts` and the deprecated stubs in `core/function/callArguments.ts` and `dualImpl.ts`.

## Rules for everyone

- Stay in your files. A change in a file you don't own is a few lines of plumbing, logged in your report. The contract files (`tgsl/gen/value.ts`, `facts.ts`, `generator.ts`, `types.ts` `ResolutionCtx`, `core/resolve/effects.ts`) change only with a reason written in the report, because everyone builds on them.
- Nothing builds strings of code, invents identifiers or keeps declaration lists. Nothing reads or writes state outside `ctx` (`docs/ir-generation.md`, "Memo and effects"). A new effect is a new row in `core/resolve/effects.ts` and in the doc.
- No formatting flags, no node to reproduce an old spelling.
- Snapshots: nobody updates an inline snapshot until the corpus comparison for that test file is clean (decision 10). Then one file at a time, file before flag (`pnpm exec vitest run path/to/file.test.ts -u`), `git status` after.
- The package must link as strict ESM at every commit. Vitest tolerates a missing named import, Node and the bundlers do not. If you remove an export someone imports, leave a throwing stub (see `callArguments.ts`) and note it. `node S/generator/bench/bundle-size.mjs "$PWD" --label <name>` fails loudly on a broken link.

## Order

Most tests resolve shell-less functions or call one function from another, so **`gen-fn`'s shell-less path and `gen-expr`'s calls of `tgpu.fn` gate most other test files**: 435 of 1,420 failing tests stop at a `gen-fn` throw. Land these first, in the first hour if possible:

1. `gen-fn`: shell-less functions with return type inference, calls of `tgpu.fn` (a `[callKind, returnType, fnDecl, args]` built through `callTyped` with the shell's signature).
2. `gen-expr`: `constructKnown`, logical and unary operators, index access, the remaining identifiers.

Everything else can start at once against the contract and use the slice test (`tests/gen/slice.test.ts`) style for its own tests until the gates land.

## Packages

Sizes are estimates of the work, not of the type errors (std has half of the type errors and they are mechanical). Failing tests are from the full suite at the contract commit (4,109 tests, 2,689 pass, 1,420 fail), counted by the first `NotPortedError` tag in the failure.

### 1. `gen-expr`: expressions, access, calls, values known at generation time (~12%)

- **Owns:** `src/tgsl/gen/expressions.ts`, `calls.ts`, `construct.ts`; `src/tgsl/{accessProp,accessIndex,accessStructProp,swizzle,jsPolyfills,generationHelpers,makeDereferenceable}.ts`; `src/data/{ref,array,struct,schemaCallWrapper,ptr}.ts`; `src/core/valueProxyUtils.ts`.
- **Type errors:** 69 (`data/ref.ts` 41, `tests/internal/capturedSnippets.test.ts` 7, `data/array.ts` 5, `data/struct.ts` 4, `tests/vector.test.ts` 4, `swizzle.ts` 3, ...).
- **v1 to consult:** `S/ref/packages/typegpu/src/tgsl/wgslGenerator.ts` (expression half), `accessProp.ts`, `accessIndex.ts`, `irBuilders.ts`; journal `S/ref/packages/typegpu/docs/ir-notes/journal/gen-expr.md`. Old v2 code: `git show f68ea99c7:packages/typegpu/src/tgsl/wgslGenerator.ts` lines 440-1100.
- **Tests:** `tests/tgsl/{ternaryOperator,typeInference,binaryLogicalOps,memberAccess,accessIndexOrigin,multiplication,sideEffects}.test.ts`, `tests/{array,struct,vector,matrix,ref,swizzleAssignment,swizzleMixedValidation,externalPropAccess,infixOperators,primitiveCast,abstractCast}.test.ts`, `tests/internal/capturedSnippets.test.ts`. Checklist rows 4.5, 5.6, 6.B. Struct construction order: decision 11 (hoist into `let`s when JavaScript key order differs and an argument may have side effects; `mayHaveSideEffects` in `tgsl/gen/sideEffects.ts`).
- **Done:** those files pass or differ only in snapshots whose corpus comparison is clean; no file above imports `data/snippet.ts`; `capturedSnippets` tests read node types at index 1.
- **Depends on:** contract only. `std-ops` for operators beyond `+ - * / % < <= > >= == !=`.

### 2. `gen-stmt`: statements and control flow (~8%)

- **Owns:** `src/tgsl/gen/statements.ts`, `src/tgsl/forOfUtils.ts`, `src/core/unroll/**`.
- **Type errors:** 6 (`core/unroll/tgpuUnroll.ts` 4, `forOfUtils.ts` 1, `tests/switch.test.ts` 1).
- **v1 to consult:** `S/ref/.../tgsl/wgslGenerator.ts` (statement half), journal `gen-stmt.md`. Old v2: `wgslGenerator.ts` lines 1468-2300 at `f68ea99c7`.
- **Tests:** `tests/{switch,unroll,indent,mutabilityTracking,lazy}.test.ts`, `tests/tgsl/{letDeclaration,...}.test.ts`. Checklist rows 1.5, 2.3 (switch pruning with raw `break`), 3.5.
- **Done:** every statement kind, `const`, declarations without an initializer, compound assignment, `++`/`--`, `for`, `while`, `for...of` and unrolling, `switch` with pruning, unreachable code after `return`/`break`; locals holding boxes (a `const` of a value known at generation time defines a box binding, no declaration).
- **Depends on:** `gen-expr` for most tests.

### 3. `gen-fn`: functions, shell-less functions, entry points with inputs and outputs (~14%, the gate)

- **Owns:** `src/tgsl/gen/functions.ts`; `src/core/function/**` except `dualImpl.ts`, `callArguments.ts`, `createCallableSchema.ts`; `src/tgsl/shellless.ts`; `src/data/autoStruct.ts`.
- **Type errors:** 34 (`tgpuFn.ts` 12, `autoIO.ts` 4, `comptime.ts` 3, `tgpuFragmentFn.ts` 3, `tgpuVertexFn.ts` 3, ...).
- **v1 to consult:** `S/ref/.../core/function/`, `tgsl/shellless.ts`, `wgsir/entryIo.ts` (v2 has `entryPointOf`), journal `wgsl-functions.md`.
- **Tests:** `tests/tgsl/shellless.test.ts`, `tests/{tgslFn,function,tgpuGenericFn,entryFnBuiltinArgs,entryFnHeaderGen,inferInput,builtin,interpolate,invariant,location,autoIO...}.test.ts`, `tests/tgsl/nameClashes.test.ts`, `tests/internal/{metadata,ioSchema}.test.ts`. Checklist 2.14, 3.5 (recursion vs. cached specialization), 5.3, K1. Linker defects: "a cached specialization hides recursion", "a live linker retains a shell-less closure" (`ShelllessRepository.cache` must not be a strong map in a linker).
- **Done:** return type inference from `FnScope.returnTypes`; omitted arguments and defaults; destructured parameters; `tgpu.fn` calls build `callKind` through `callTyped`; vertex, fragment and compute entry points with `@builtin`/`@location` attributes on parameters and results; auto-IO structs built with `openStruct`/`addMember`/`closeStruct`; varying locations read through `varyingLocationsSlot` (part of the memo key).
- **Depends on:** contract only. Everything else waits for it.

### 4. `gen-raw`: raw functions, templates, `declare`, raw snippets (~10%)

- **Owns:** `src/tgsl/gen/raw.ts`; `src/core/resolve/{externals,stitch,resolvableString}.ts` (`rawSource.ts` exists and stays); `src/core/declare/**`; `src/core/rawCodeSnippet/**`; `resolveFromTemplate` in `src/core/resolve/tgpuResolve.ts`.
- **Type errors:** 16 (`externals.ts` 11, `tgpuDeclare.ts` 3, ...).
- **v1 to consult:** `S/ref/.../core/resolve/` (raw handling), journal `resolution.md`; `S/raw/REPORT.md`, `S/raw-reconcile/REPORT.md`.
- **Tests:** `tests/{rawFn,rawSource,declare,functionTagged,resolve,minification}.test.ts`, `tests/internal/{rawSource,externals}.test.ts`, `tests/tgsl/rawCodeSnippet.test.ts`. Checklist rows 1.2, 1.3, 1.4, 2.2, 2.4, 2.5, 3.3, 3.6, 3.7, 3.11, 4.1, 4.6-4.8, 4.11, 4.12, 5.1, 5.2, 5.4, 5.7-5.9, 6.A, 6.C, 6.D. Linker defect "compact WGSL header compared with a name token" disappears with tokens.
- **Done:** the contract in the header of `tgsl/gen/raw.ts`: header checked against the shell's types by node (`typesEqual`), references are nodes in `parts`, directives through `directiveProbe`, declared names reserved by the flattener, no second scan of text.
- **Depends on:** `resources` for most externals in tests.

### 5. `resources`: buffers, variables, constants, textures, samplers, layouts, slots, accessors, lazies, struct name hints (~12%)

- **Owns:** `src/tgsl/gen/resources.ts`; `src/core/{buffer,texture,sampler,variable,constant,immediate,slot}/**`; `src/core/resolve/resolveData.ts`; `src/tgpuBindGroupLayout.ts`; `src/tgsl/makeResolvable.ts`; `src/data/vertexFormatData.ts`.
- **Type errors:** 59 (`resolveData.ts` 13, `accessor.ts` 10, `texture.ts` 8, `sampler.ts` 6, `externalTexture.ts` 6, ...).
- **v1 to consult:** `S/ref/.../core/` same folders, `data/wgsirNode.ts`; journal `resolution.md`.
- **Tests:** `tests/{buffer,bufferBindings,variable,constant,texture,accessor,slot,lazy,bindGroupLayout,immediates,vertexLayout,declarationNames,generatedDeclarations,struct}.test.ts`. Checklist 1.1, 1.6, 1.7, 1.13, 2.1, 2.6, 2.7, 2.15, 3.4, 5.5.
- **Done:** every resource's `$resolve` returns its declaration node and reports its effect (layout, catch-all binding, immediate); the catch-all group numbered in `generateModule` from `bindingUseProbe` (`catchallGroup` and per-resource `@binding` nodes without an index); accessors resolve to a node or a box; struct name hints refreshed from `schemaReadProbe` at assembly.
- **Depends on:** contract; `resolution` owns `generateModule` and takes the catch-all numbering from this package as a function.

### 6. `resolution`: resolution context, pipelines, the linker (~14%)

- **Owns:** `src/resolutionCtx.ts`; `src/core/resolve/{tgpuResolve,link,linkCapture,bindingTable,bindingUse,effects,probe,moduleHook}.ts`; `src/core/pipeline/**`; `src/core/root/**`; `src/core/simulate/**`; `tests/utils/**`; `packages/typegpu-testing-utility/**`.
- **Type errors:** 44 (`renderPipeline.ts` 10, `computePipeline.ts` 7, `linkCapture.ts` 7, `tests/utils/parseResolved.ts` 6, `link.ts` 4, `root/init.ts` 3, ...).
- **v1 to consult:** `S/ref/.../resolutionCtx.ts`, `S/ref/.../core/resolve/link.ts` (records and transaction on the flattener), `moduleRoots.ts`, `bindingTable.ts`; journal `resolution.md`, `orchestrator.md`.
- **Tests:** `tests/{link,link.review,resolve,renderPipeline,computePipeline,pipelineInit,commandEncoder,root,garbageCollection,guardedComputePipeline,serial,minification,simulate}.test.ts`, `tests/internal/computePipeline.test.ts`, `tests/internal/wgsirFlattenState.test.ts`. Checklist 1.10, 2.8, 2.13, 3.1, 3.2, 3.8, 4.3, 4.4, 4.10, K1, K2. **All five linker defects in `S/tests-linker/REPORT.md`** are tests of the memo: varying locations in the key, log uses replayed and the log generator in the key, no name tokens, recursion on in-progress items only, no strong map of closures in a live linker.
- **Done:** pipelines call `generateModule` + `target.flatten` with a fresh state; the linker replaces `linkCapture.ts` with the flattener's records (`FlattenedDeclaration.deps`) and one `FlattenState` per linker with a layer per request, keeps one `ResolutionCtxImpl` memo per linker, and passes its unchanged contract tests; `unstable_target` replaces `unstable_shaderGenerator` on `tgpu.resolve`, roots (`unstable_shaderGeneratorClass`) and linkers; `names: 'random'` decided (the flattener has no random strategy; drop it or add a naming rule); `withRenamed` is gone (name hints come from `getName(providing)` into the node).
- **Depends on:** contract; tests need `gen-fn` and `resources`.

### 7. `std-ops`: signatures on nodes, operators, numeric, boolean, matrix, bitcast, packing (~10%)

- **Owns:** `src/core/function/{dualImpl,callArguments,createCallableSchema}.ts`; `src/std/{numeric,operators,boolean,matrix,bitcast,packing,signatures}.ts`; `src/data/{numeric,vectorImpl,matrix}.ts` (their callable parts); `src/tgsl/{conversion,infixDispatch}.ts` (to delete).
- **Type errors:** about 170 of std's 259 (`numeric.ts` 45, `packing.ts` 32, `tests/internal/dualImpl.test.ts` 17, `data/matrix.ts` 16, `std/matrix.ts` 14, `boolean.ts` 10, `bitcast.ts` 10, `createCallableSchema.ts` 7, `operators.ts` 7, ...).
- **v1 to consult:** `S/std/REPORT.md` (std as data), `wgsir/typing.ts` families (`unifyRestrictedSignature`, `variadicUnifySignature`, `floatReductionSignature`, `binarySignature`, `constructorSignature`).
- **Tests:** `tests/std/{numeric,boolean,matrix,...}/**`, `tests/std/bitcast.test.ts`, `tests/internal/dualImpl.test.ts`, `tests/tgsl/conversion.test.ts`, `tests/internal/getBestConversion.test.ts`, `tests/{numeric,matrix,vector}.test.ts`. Checklist 1.12, 4.5, P1.
- **Done:** every signature is on type nodes; schemas are `GPUCallable` through `constructorSignature` + `callTyped`; `tgsl/conversion.ts` and the deprecated stubs are deleted; the data-only bundle loses the schema conversion code (it carries both at the contract commit, +1.8 kB brotli).
- **Depends on:** contract; `gen-expr` for tests through shaders.

### 8. `std-rest`: textures, atomics, subgroups, buffer views, arrays, `discard`, `copy`, `typeOf`, environment, `console.log` (~8%)

- **Owns:** `src/std/{texture,atomic,subgroup,bufferView,array,discard,copy,typeOf,comptime,extensions,environment,derivative,...}.ts` (every std file not in `std-ops`); `src/tgsl/stdLowering.ts`; `src/tgsl/consoleLog/**`.
- **Type errors:** about 90 (`std/texture.ts` 29, `stdLowering.ts` 14, `atomic.ts` 13, `bufferView.ts` 10, `subgroup.ts` 8, `array.ts` 3, ...).
- **v1 to consult:** `S/ref/.../tgsl/consoleLog/`, `irImplementation.ts` (library functions as IR), journal `std.md`.
- **Tests:** `tests/std/**` not in `std-ops`, `tests/tgsl/consoleLog.test.ts`, `tests/internal/tgpuLogger.test.ts`. Checklist 2.8, 3.8, 4.10, K2.
- **Done:** lowerings return nodes; `discard` is a statement (`std.discard` call in statement position becomes `discardStmt`; agree with `gen-stmt`); `getTargetShaderLanguage` reads `targetLanguageSlot`, `extensionEnabled` reads `extensionsSlot` (both memo keys); `console.log` reports `logUseProbe` and its generator is the `logGeneratorSlot` key; serializers are IR built in code, not strings.
- **Depends on:** `std-ops` for the shape of `callTyped`; `resources` for log buffers.

### 9. `gl`: `@typegpu/gl` as a target (~8%)

- **Owns:** `packages/typegpu-gl/**`.
- **State:** all 13 test files fail to load (they subclass the deleted `WgslGenerator`).
- **Interface:** `glslTarget: Target` with `languageKey: 'glsl'`. Its `flatten(module, state)` runs its lowering passes (entry-point inputs and outputs as `in`/`out` globals from `entryPointOf`, texture-sampler pairing, raw WGSL rejected unless parsed) as copy-on-write rewrites, then `flattenWith(glslPrinter, lowered, state)`. `glslPrinter: Printer` with GLSL naming rules. `glLinkOptions()` returns `{ unstable_target: glslTarget }`; the root option becomes `unstable_target`. No generator subclass.
- **v1 to consult:** `S/ref/packages/typegpu-gl/` (GLSL flattener), v1 report "Hurdles" on GLSL.
- **Tests:** `packages/typegpu-gl/tests/**`. Checklist rows on GLSL (P2, P3 cross-target probes). GLSL corpus entries stay byte-exact against `S/corpus-3/base` except where the IR changes meaning (explain each).
- **Depends on:** `gen-fn` (entry points), `resolution` (`unstable_target` plumbing).

### 10. `packages`: other packages and the docs examples (~6%)

- **Owns:** `packages/typegpu-{three,sdf,algorithm,noise,color,radiance-cascades,react,...}/**` except `typegpu-gl` and `typegpu-testing-utility`; `apps/typegpu-docs/src/examples/**`.
- **State:** `typegpu-three` 4 test files fail to load (through `@typegpu/gl`); `typegpu-algorithm` 25 failing, `typegpu-sdf` 4, `typegpu-radiance-cascades` 3, `typegpu-react` 1.
- **Tests:** each package's tests; `pnpm exec vitest run --project='!browser'` over `apps/typegpu-docs/tests/individual-example-tests/**` at the end.
- **Done:** the corpus comparison of every docs example is clean and Naga accepts what it accepted before.
- **Depends on:** all others. Starts last; meanwhile it can port library code that builds shaders from strings to IR builders.

## Split of the 501 type errors

| Package | Errors |
| --- | --- |
| std-ops + std-rest | 259 |
| gen-expr | 69 |
| resources | 59 |
| resolution | 44 |
| gen-fn | 34 |
| gen-raw | 16 |
| tests of removed internals (`tests/tgsl/wgslGenerator.test.ts` 7, `tests/wgsirTyping.test.ts` 7) | 14 |
| gen-stmt | 6 |

`tests/tgsl/wgslGenerator.test.ts` tests the deleted class; its cases move to the owners of the paths they exercise (`gen-expr`, `gen-stmt`). `tests/wgsirTyping.test.ts` compares node typing with the schema typing it replaces and goes with `std-ops`.

## How to check a package

From the repository root, with `S` as in the brief.

```sh
# your tests (one file, or several)
timeout 600 pnpm exec vitest run --project='!browser' packages/typegpu/tests/<file>.test.ts

# types: no error left in your files
timeout 600 pnpm exec tsc --noEmit -p packages/typegpu 2>&1 | grep -E '<your paths>'

# Naga on one shader
naga file.wgsl

# corpus comparison (full; restrict with vitest file filters if needed)
tool=packages/typegpu-testing-utility/wgsl-equiv
candidate="$S/<your-folder>/candidate"
SHADER_CORPUS="$candidate" SHADER_CORPUS_CONTINUE=1 timeout 900 pnpm exec vitest run \
  --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
timeout 600 node --stack-size=6144 "$tool/compare.ts" "$S/corpus-3/base" "$candidate"
timeout 300 node "$tool/validate.ts" "$candidate" > "$S/<your-folder>/candidate-naga.json"

# two shaders by hand
node S/generator/equiv-slice.mts old.wgsl new.wgsl   # prints {"category":"equivalent"} or the difference

# package still links as strict ESM, and its size
node S/generator/bench/bundle-size.mjs "$PWD" --label <name>
```

Snapshot rule (decision 10): update an inline snapshot only after the corpus comparison for that test file reports every entry equivalent and Naga accepts what it accepted before. One file at a time, file before flag, `git status` after. v1's regression tests: an `it.fails` whose finding your package fixes flips to `it` in the same commit.
