> Copied from the task's scratch folder. Links to logs and scripts point at files that stayed there.

# ir-v2-small-sweep: what the IR generator left unreferenced

Branch `ir-v2-small-sweep` in `<checkout>`, six local commits on
`023dc4115` (the `ir-v2-small` HEAD I was given). Head: `9245909701adfe7fa525c242ec9c2152c2978312`. Nothing is pushed.

`ir-v2-small` moved while I worked. Another session merged `ir-v2-lean-types` into it (now `1ea286823`, three
commits on top of `023dc4115`). This branch does not contain them. It applies to the new head with a rebase if wanted.

## 1. Lines of non-comment source in `packages/typegpu/src`

Counted with the TypeScript scanner: a line counts when it holds at least one token that is not a comment or
whitespace (`tools/loc.mjs`). This method gives 44,761 at the start and 36,795 for `main`, not the brief's
40,900 and 32,300. The method differs; the ratio is close.

| Commit | Lines | Change |
|---|---:|---:|
| `023dc4115` start | 44,761 | |
| `3366d4de5` Remove the snippet and pointer helpers nothing calls | 44,684 | −77 |
| `74d57c7d3` Remove type guards nothing calls | 44,630 | −54 |
| `2c9741f5f` Remove helpers, a flag and an error class nothing uses | 44,576 | −54 |
| `48cfd052b` Remove asComptime, isAbstractFloat and isAbstractInt | 44,554 | −22 |
| `5921a8d48` Drop re-exports nothing imports | 44,543 | −11 |
| `924590970` Stop exporting values only their own module uses | 44,540 | −3 |
| **Total** | **44,540** | **−221** |

`git diff --stat`: 39 files, 30 insertions, 340 deletions (physical lines, comments included).

The sweep is small. Most of the brief's suspects are live or sit behind the `typegpu/~internal` entry point,
which I treated as public (section 4). The biggest remaining win is a decision about `~internal`, not more sweeping.

## 2. What was removed

- `data/snippet.ts`: `fallthroughCopyOrigin`, `isStoredInMemory`, `isAddressableOrigin`, `isMutableOrigin`, the
  `originToPtrParams` table and its `OriginToPtrParams` type, `MapValueToSnippet`, `isSnippetNumeric`, `noSideEffects`.
- `data/ptr.ts`: `createPtrFromOrigin`, `explicitFrom`. `data/ref.ts`: `derefSnippet` (a deprecated stub that threw).
- `types.ts`: `isConstant`, then `asComptime` (only `isConstant` called it).
- `tgsl/stringifySnippet.ts`: whole module, nothing imported it.
- `shared/generators.ts`: whole module (`naturalsExcept`), nothing imported it.
- Type guards nothing calls: `isShelllessImpl`, `isTgpuRenderPass`, `isWgslSampler`, `isWgslComparisonSampler`,
  `isExternalTexture`, `isWgslExternalTexture`, `isTgpuRange`.
- `data/wgslTypes.ts`: `isAbstract`, `isHalfPrecisionSchema`, `isNaturallyEphemeral` with its `ephemeralTypes` list,
  then `isAbstractFloat` and `isAbstractInt` (only `isAbstract` called them).
- `TEST` in `shared/env.ts`, `INTERNAL_setCtx` in `execMode.ts`, the `BORROWED` fact in `tgsl/gen/facts.ts` (no code
  sets or tests bit 8), `accessed` in `tgsl/accessProp.ts`, `SignatureNotSupportedError` in `errors.ts`,
  `getAttributesString` in `data/attributes.ts`.
- Re-exports nothing imports: `RefOperator` from `data/ref.ts`, `typesEqual` from `wgsir/flatten/wgsl.ts`, the six
  texture write option types from `core/texture/texture.ts` (`indexNamedExports.ts` takes them from
  `textureWrite.ts`), `TgpuResourceSoul` from `serial/registry.ts`, `Scope` from `wgsir/parse.ts`.
- `export` dropped from 26 values that only their own module uses (listed in the last commit's message).
  Exported types nobody imports keep `export`, see section 4.
- Imports the removals left unused went with them.

Brief suspects that stay, and why:
- `tgsl/makeResolvable.ts`, `tgsl/makeDereferenceable.ts`: every resource (`bufferBinding`, `laidOutBuffer`,
  `tgpuConstant`, `tgpuVariable`, samplers, accessors, ...) and `typegpu-gl` call them. Live.
- `tgsl/generationHelpers.ts`: `numberLiteral`, `typedLiteral`, `boolLiteral` build IR literals for `accessProp`,
  `construct`, `expressions`, `vectorImpl`, `matrix`. Live.
- `snip`, `withValue`, `withDataType`, `withSideEffects`, `isSnippet`, `SnippetImpl`, `Snippet`, `ResolvedSnippet`:
  exported from `typegpu/~internal`. Kept, see section 4.
- `getOwnSnippet` and its neighbours in `types.ts`: used.

## 3. Referenced only by tests

Found by reachability over top-level declarations (`tools/reach.mjs`): roots are public declarations, statements that
declare nothing (registrations, side effects) and uses outside the package. These are reached only from tests.
Nothing is unreachable from both (no dead clusters).

### Leftovers: a user reaches the behaviour another way, or not at all

| Declaration | Test files | Note |
|---|---|---|
| `extractArgs` and its helper `compact`, `core/function/extractArgs.ts` | `tests/internal/extractArgs.test.ts` | On `main`, `fnCore.ts` called it on raw WGSL implementations. Now `rawSource.ts` uses `readHeader` from the same module. The header parsing is reachable through `tgpu.fn(...)` with a WGSL string; the test could go through that. |
| `implicitFrom`, `data/ptr.ts` | `tests/internal/schemasEqualNominally.test.ts`, `tests/internal/schemasEqualStructurally.test.ts` | On `main`, the old generator and `forOfUtils` made implicit pointers with it. It is now the only code that creates a pointer schema with `implicit: true`, so the tests check a case users cannot produce. The IR marks implicit pointers with the `IMPLICIT_PTR` fact instead. |

### Development tools by design

| Declaration | Test files | Note |
|---|---|---|
| `assertValidNode`, `wgsir/meta.ts` | `tests/wgsirTyping.test.ts`, `tests/internal/review-a.validation.test.ts`, `tests/internal/wgsirMeta.test.ts` | IR structure validator. Its sibling `assertValidModule` is exported from `~internal` and used by `typegpu-testing-utility`. |
| `Kind` (with the helper types `IR`, `KindName`), `wgsir/meta.ts` | `tests/internal/wgsirMeta.test.ts` | Checks that every kind has a `LAYOUT` entry. |
| `parseWgsl`, `parseFunction`, `parseFunctionBody`, `parseExpression`, `Signature`, `wgsir/parse.ts` (the whole module) | `tests/internal/wgsirParse.test.ts`, `tests/internal/jsTarget.test.ts`, `tests/internal/wgsirPasses.test.ts`, `tests/internal/wgsir/roundTrip.ts` | `docs/ir.md` calls it an optional entry point for targets that want structured WGSL. The parser it wraps (`wgsir/parse/parser.ts`) is live. |

Not in the tables: names whose only TypeScript references are in tests but that users reach by key or through
public types. These are the auto-IO builtins `$primitiveIndex` and `$fragDepth`, `vecInfixNotation.mod`,
`vecBitShiftNotation.bitShiftLeft/Right`, `matInfixNotation.sub`, the atomic compare-exchange result fields,
`HasIndexBuffer.hasIndexBuffer`, `RawMetadataV1.ast` (plugin metadata read through a spread) and
`LayeredFlattenState.nameOf` (public as `FlattenState` in `~internal`). Exports of `~internal` that only this
package's tests use are in section 4.

## 4. Kept, not sure

- **`typegpu/~internal` exports nothing in the repository imports.** Other packages do not use these, and some
  only appear in `packages/typegpu/tests`: `unptr`, `Box`, `box`, `isBox`, `Generator`, `entryPointOf`,
  `flattenWith`, `snip` (only `tests/internal/snippet.test.ts`), `withValue`, `withDataType`, `withSideEffects`,
  `stringifyObjectProperty`, `$gpuCallable`, `getLogResources`, `createJsTarget`, `UnknownData`,
  `serializeDataSchema`/`deserializeDataSchema`, `jsTarget`, `compileJs`, `jsRuntime` (tests only). Types:
  `TransferableResourceType`, `RestoreContext`, `LogResources`, `SerializedDataSchema`, `FunctionArgument`,
  `Snippet`, `ResolvedSnippet`, `AutoStruct`. `~internal` is in `package.json` `exports`, so by the brief's rule it
  is public. If it is not a contract, `data/snippet.ts` can shrink to the `Origin` type: apart from `internal.ts`,
  only `tgsl/gen/facts.ts` imports from it in `src` (and `tests/utils/parseResolved.ts` in tests), and only `Origin`.
- **54 exported types that no module imports** (`analysis/exports-end.txt`): e.g. `TgpuResolveOptions`,
  `TgpuExtendedResolveOptions`, `TextureChannels`, `TgpuRange`, `DeepReadonly`, the `IsValid*` checks in
  `shared/repr.ts`, the pipeline `*Internals` types. Their own module uses them. Many name the shape of a public
  signature. Dropping `export` would not shorten the source and could change how declaration output names them.
- **726 properties of internal tables** never named in source (`dataIO`, `compiledIO`, `schemaMemoryLayout`,
  `alignmentOf`, `vectorOps`, `typeNames`, ...). Each table is read by computed key (`table[schema.type]`).
- **Interface members flagged unreferenced** that describe runtime data or public shapes: vector component
  accessors on `Vec2/3/4`, matrix index accessors, `$`/`$name`/`write`/`read` on classes implementing public
  interfaces, sampler props, texture format info (`AspectInfo`), `SourceRef.start/end` (returned by `sourceOf` in
  `~internal`), and type maps used only through indexed access.
- **`GeneratedModule.usedBindGroupLayouts`, `.catchall`, `.usedImmediate`** in `resolutionCtx.ts`: never named, but
  they travel through object spreads into `ResolutionResult`.
- **`RawMetadataV2.filename`, `Metadata.filename`**: `unplugin-typegpu` writes `filename` into metadata
  (`babel.ts:60`), and `normalizeMetadata` spreads it through.
- **`toString` on `RefOperator`, `BoundOperator`, `RuntimeArgument`, `disarray`, `unstruct`, ...**: called
  implicitly.
- **Parameters.** No parameter fits "every caller leaves it out and every implementation ignores it". Some optional
  parameters are never passed, but the body uses their default: `createOffsetProxy(baseOffset = 0)`,
  `createIoSchema(..., autoInterpolateIntegers = false)`, `assertValidNode(path = 'node')`,
  `describeSchemas/reviveSchemas(path = new Set())`, `parseWgsl/parseFunction(scope?)`. Some `_`-prefixed parameters
  are ignored but passed by every caller, to keep handler signatures uniform (`numericLiteral(_g, ...)`,
  `continueStatement(g, _node, out)`). The `cpu*` stubs in `std/numeric.ts` and `std/texture.ts` take `_value` to
  match their WGSL signature.
- tsc with `noUnusedLocals` and `noUnusedParameters` reports nothing in `src` (`tools/unused.mjs`).

### Names that still describe the old design (used, not renamed)

- `data/snippet.ts`: the module is named after snippets, but in `src` it now only provides `Origin`.
- `getOwnSnippet`, `$ownSnippet`, `WithOwnSnippet` (`types.ts`, `shared/symbols.ts`): they hold and return an IR
  `Value`. The `$ownSnippet` doc still says "the snippet that represents them".
- `codegenMode.getBaseSnippet` in `makeDereferenceable` and every resource that passes it: returns a `Value`.
- `rawSnippet` symbol in `core/resolve/rawSource.ts`: carries raw WGSL source and externals.
- `SelfResolvable` doc (`types.ts`): says `$resolve` "returns a code string". It returns a `ResolvedNode` (IR).
- `normalizeMetadata.ts` comment mentions "the WgslGenerator". The generator is now `Generator` in `tgsl/gen/generator.ts`.
- `Ptr.implicit` and its check in `data/schemasEqual.ts`: an old-generator codegen flag. Nothing but `implicitFrom`
  sets it. Public type surface, so kept.
- Public names `tgpu['~unstable'].rawCodeSnippet`, `TgpuRawCodeSnippet`, `RawCodeSnippetOrigin`.
- Test files `tests/tgsl/wgslGenerator.test.ts`, `tests/internal/snippet.test.ts`, `tests/internal/capturedSnippets.test.ts`.

## 5. Checks

Logs are in `logs/`. Each commit was checked out in turn and the checks ran one at a time (`tools/percommit.sh`,
`tools/vitestonly.sh`).

- **`pnpm run test:types`**: clean on all six commits.
- **`pnpm run test:style`**: clean on all six commits.
- **`pnpm run test:circular-deps`**: clean on all six commits.
- **`vitest run --project='!browser'`**: every commit has a run with 5,406 passed and 0 failed (plus 1 expected
  fail, 2 skipped and 1 todo, as at the start). Clean runs: `c1-3366d4de5-vitest.log`,
  `rerun3-74d57c7d3-vitest.log`, `rerun4-2c9741f5f-vitest.log`, `rerun2-48cfd052b-vitest.log`,
  `rerun-5921a8d48-vitest.log`, `rerun-924590970-vitest.log`. Other runs had 1–3 failures from 5-second timeouts,
  and the start commit had the same failures. See Hurdles.
- **Public type surface: unchanged.** I built with `pnpm run --filter typegpu build` at the start and at the end.
  A TypeScript program over `dist/{index,data/index,std/index,common/index,cpu,internal}.d.ts` then listed every
  exported name (`tools/dtsnames.mjs`). It recurses into namespaces (`tgpu`, `tgpu['~unstable']`, `wgsir`, ...) and
  into the properties of exported objects, and prints each type. The listing has 3,356 names with their printed
  types. `dts-base.txt` and `dts-end.txt` are identical after normalizing TypeScript's internal symbol ids in
  names like `__@$repr@198`.
- **Bundles** (`appsize.mjs` and `bundle-size.mjs`, labels `sweep-0` and `sweep-6`, run one at a time):

  | Bundle | Minified before → after | Brotli before → after | gzip before → after |
  |---|---|---|---|
  | app, esbuild | 329,979 → 329,971 | 90,157 → 90,163 (+6) | |
  | app, Rolldown | 306,010 → 306,010 | 81,938 → 81,938 | |
  | resolve, esbuild | 327,674 → 327,666 | 89,560 → 89,575 (+15) | 106,801 → 106,797 |
  | data, esbuild | 33,491 → 33,491 | 8,996 → 8,982 | 10,283 → 10,282 |
  | all, esbuild | 376,649 → 376,641 | 101,892 → 101,881 | 122,529 → 122,525 |
  | resolve / data / all, Rolldown | identical | identical | identical |

  No minified or gzip size grows. Two esbuild brotli sizes grow by 6 and 15 bytes. Commit 3 is the cause. Removing
  `BORROWED` and `SignatureNotSupportedError` lets esbuild merge two `var` statements into their neighbours (8 bytes
  less). Its frequency-based renamer then hands out short names differently (`g`↔`y`, `Ge`↔`qe`, ...), and brotli
  compresses the new names slightly worse. No code was added. I left it.

## 6. Hurdles

- The machine had a load average of 15–90 (mostly around 40) on 15 cores from other sessions during most test runs. Under that load,
  three timing tests fail at random: `apps/typegpu-docs/tests/individual-example-tests/probability.test.ts` (5 s
  timeout), `tests/internal/jitPreference.lazyProbe.test.ts` (5 s timeout on a fresh `import('typegpu')`, then a
  follow-on assertion) and `tests/internal/wgsirFlattenState.test.ts` (a linear-time naming check). The untouched
  start commit `023dc4115` failed four tests this way (`rerun2-023dc4115-vitest.log`). Run alone, or with
  `--testTimeout=30000`, these tests pass at every commit. I re-ran each commit until it had a clean run with the
  default timeout.
- The reference analysis flags about 930 declarations as unreferenced. Nearly all are table properties read by
  computed key or members implementing public interfaces. I triaged them by hand (section 4). The analysis also does
  not see `export const FlattenState = LayeredFlattenState` as making the class's members public. I caught that by hand.
- My removal script first rewrote a type-only import as `import { type AnyData }`. Under `verbatimModuleSyntax` that
  keeps a runtime import. I fixed both cases (`data/snippet.ts` before committing commit 1, `types.ts` amended into
  commit 4 right after committing it) and changed the script to write `import type`.
- `ir-v2-small` moved during the work (section 1). The base for every comparison is `023dc4115`.
- The brief's line counts do not match my counter (section 1).

## Method and files

- `tools/analyze.mjs` collects every top-level declaration in `src` (functions, classes, interfaces, types, enums
  and their members, variables, properties of object-literal tables, class-expression members). It runs
  `LanguageService.findReferences` on each, with `packages/typegpu/tsconfig.json` (src and tests). For declarations
  without a use in `src`, it repeats the query in every other `tsconfig` of the repository whose program contains
  the file (36 configs: packages, apps, docs examples, CLI templates). A text search of the name first filters
  which configs to query. Public declarations come from the type checker's exports of the entry modules
  (`index.js`, `index.d.ts`, `indexNamedExports.ts`, `tgpu.ts`, `tgpuUnstableNamespace.ts`, `tgpuUnstable.ts`,
  `data/index.ts`, `std/index.ts`, `common/index.ts`, `internal.ts`, `cpu.ts`), followed through aliases,
  namespaces and object tables.
- `tools/exports.mjs` lists re-exports and `export`s that no module imports. It follows `export *` chains from the
  entries, `import()` types, dynamic imports and `vi.mock` paths.
- `tools/modules.mjs` lists modules nothing imports. `tools/optparams.mjs` lists optional parameters no call site
  passes. `tools/reach.mjs` is the reachability pass of section 3.
- I ran the analysis again after each round. The second round found `asComptime`, `isAbstractFloat` and
  `isAbstractInt`. The third found nothing new.
- `analysis/r0.json` and `analysis/r3.json` hold the start and end analyses. `analysis/*-end.txt` hold the final
  listings.
