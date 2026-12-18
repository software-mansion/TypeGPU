# Task `cost-back`: what the raw front end, the printer, flattening and resources do beyond `main`, and what each costs

Common rules: `<scratch>/rebase/small/COST-COMMON.md`. Read them first. Report folder `<scratch>/rebase/small/cost-back/`.
A second task, `cost-front`, does the same for the walk over `'use gpu'` functions and the type rules (`tgsl/gen/*` except
`raw.ts`, `entry.ts`, `resources.ts`, `moduleResources.ts`, `fixedDecl.ts`; `wgsir/typing.ts`; `callArguments.ts`; `std/*`).
Stay out of those.

## Your part

In the app bundle, Rolldown minified:

| Here | Bytes | On `main` | Bytes |
| --- | ---: | --- | ---: |
| **Raw WGSL front end**: `core/resolve/rawSource.js` | 5,079 | `core/resolve/externals.js` | 1,314 |
| `tgsl/gen/raw.js` | 2,975 | `core/function/extractArgs.js` | 1,830 |
| `core/resolve/externals.js` | 2,065 | `minify.js` | 1,050 |
| `wgsir/tokenize.js`, `wgsir/typeNames.js`, `core/function/extractArgs.js`, `minify.js` | 2,611 | | |
| **Printer**: `wgsir/flatten/wgsl.js` | 10,395 | text is written inside `tgsl/wgslGenerator.js` (32,894, the other task's) | |
| **Flattening**: `wgsir/flatten/shared.js`, `state.js` | 6,100 | `resolutionCtx.js` (names, declarations, scopes, memo, slots) | 14,171 |
| **IR itself**: `wgsir/meta.js`, `index.js`, `layout.js`, `typeNodes.js`, `data/wgsirNode.js` | 6,307 | | |
| **Context**: `resolutionCtx.js`, `core/resolve/effects.js`, `probe.js` | about 7,300 | `core/function/fnCore.js` | 2,788 |
| **Resources**: `tgsl/gen/moduleResources.js`, `resources.js`, `fixedDecl.js`, `core/resolve/bindingTable.js`, `laidOutSampler.js`, `laidOutTextureView.js` | about 4,500 | `tgpuVariable.js`, `tgpuConstant.js`, `tgpuDeclare.js`, parts of buffer, texture, sampler and layout modules | about 6,000 |
| **Entry IO**: `tgsl/gen/entry.js`, `wgsir/entryIo.js`, `data/autoStruct.js` | 6,513 | `data/autoStruct.js`, `core/function/entryInputRouter.js`, `ioSchema.js` | about 2,400 |
| **console.log**: `tgsl/consoleLog/*`, `std/packing.js` (2,604 here, 375 on `main`) | | | |

About 54 kB here against about 30 kB on `main` plus whatever share of `wgslGenerator.js` writes text and declarations
(size that share from `main`'s source: the template strings, `stitch`, indentation, parentheses, `resolve` calls that emit
declarations).

## Items to look for (none verified, the journal and the `raw-*`, `fix-*`, `review-*` reports list more)

- Raw front end: scope tracking in `rawFragment` (locals shadowing externals), deferred external lookups and getters,
  header snippet expansion (`functionTokens`, `rawSnippet`), struct alias inference from a signature, leading directives
  lifted out of templates (`directiveEnd`) with their comments, the GLSL declarator branch, `declared`/`used`/`locals`
  sets and who reads them, `templateNames`/`structNamesOf`, the identifiers of raw text reserved during flattening
  (`rawIdentifiers`, the lexer). `main` replaces external names with a regular expression: say exactly which inputs come
  out differently.
- Printer: minimal parentheses by precedence (`opForms`, `leftOperands`, `rightOperands`, `formOf`, `exposesLessThan`)
  against parenthesizing every binary operand, literal range checks and suffix rules, omitted type annotations
  (`typedName`), `isSpellable`, line-comment and line-break guards, the kinds only the parser or a linker can produce
  (which kinds can the generator never emit? the printer cases for those could live with the parser), texture and
  storage-format spellings, attribute spellings.
- Flattening: what `flattenWith` and `Discovery` compute that only a linker reads (`deps`, `inferredTypes`, per-declaration
  `enables`, layered state), `orderRoots` and `namePriority` (imitation of `main`'s naming order), directive comments,
  diagnostic severity conflicts, `externalHints`, extension inference (`builtinEnables`), `checkEnable`. The scan visits
  every node once and the printer visits every node again: say what merging them would save and what it would change.
- Context: probes and replay (`ProbeFrame`, `#capture`, `#replay`, `effectsByNode`, `stagedUses`) against the fields
  `main`'s context mutates, recursion detection by slot values, `GenerationMemo`.
- Resources: binding numbering after generation (`moduleResources`, `reachableResources`, `bindingTable`), fixed
  resources and the catch-all group, what `main` does at resolve time instead.
- Entry IO: what `entry.ts` and the `entryIo` pass do that `main`'s router and `ioSchema` do not.
- `std/packing.js` is in the app bundle only because `tgsl/consoleLog/deserializers.ts` imports `unpack2x16float`. That
  one is an accident, not a behaviour: note it, do not measure it.
- Imitations of `main`: anything commented as matching the old generator's names, order or wording.

`unstable_link`, the parser (`wgsir/parse*`), the GLSL target and the JavaScript target are not in the app bundle. Leave
them out, except to say which shipped code exists only for their sake.
