# Task `ir-v2-small-walk`: the generator walk

Common rules: `<scratch>/rebase/small/COMMON.md`. Read them first. Branch `ir-v2-small-walk`. Report folder
`<scratch>/rebase/small/walk/`.

## Your part

The code that walks a `'use gpu'` function's syntax tree and builds IR. Rolldown minified, in the resolve bundle:

| Module | `main` | `ir-v2` |
| --- | ---: | ---: |
| `tgsl/wgslGenerator.js` (the string generator, all of it) | 30,508 | 0 |
| `tgsl/gen/statements.js` | 0 | 11,426 |
| `tgsl/gen/expressions.js` | 0 | 9,116 |
| `tgsl/gen/functions.js` | 0 | 7,224 |
| `tgsl/forOfUtils.js` | 1,454 | 4,361 |
| `tgsl/gen/generator.js` | 0 | 3,855 |
| `tgsl/gen/calls.js` | 0 | 2,683 |
| `data/autoStruct.js` | 924 | 1,974 |
| `tgsl/stdLowering.js` | 0 | 1,839 |
| `tgsl/gen/facts.js` | 0 | 1,607 |
| `tgsl/accessProp.js`, `accessIndex.js` | 2,426 | 3,006 |
| `tgsl/shellless.js` | 1,268 | 1,534 |
| `tgsl/gen/construct.js`, `typeName.js`, `value.js`, `describe.js`, `sideEffects.js` | 0 | 3,317 |
| `core/function/fnCore.js`, `extractArgs.js`, `ioSchema.js`, `swizzle.js`, others | 9,824 | 2,939 |
| Sum of the group | 46,404 | 54,881 |

`resolutionCtx.js` (6,076, was 13,135 on `main`) is yours too.

**Target: the group at 40 kB or less**, about 5 kB brotli off the resolve entry. `main` walks the same syntax in 46 kB and
does the type conversion (5.5 kB more) and the printing inside those bytes. Here the walk builds nodes and leaves types
to `wgsir/typing.ts` and text to the printer, so it should be smaller than `main`'s, and it is larger.

Two size tasks before you (raw WGSL, type rules) ended at 0.5 and 0.8 kB brotli by trimming. Trimming will not do here
either. Look for the structural reason first.

## Direction

- **Find where the bytes are, per method**, by parsing the plain Rolldown bundle with a real parser. Then find out why
  the walk is larger than a walk that also prints. Candidates, none verified: the same decision written out per node kind
  (capture, copy, place or value, hoist) where one helper on the generator would do; statement kinds that expand into
  hand-built node trees (`forOfUtils.ts` tripled); entry function IO in `functions.ts` (7.2 kB, where `main` has
  `ioSchema` and an input router of 1.4 kB together); error text built eagerly; facts kept beside nodes that the node
  already says; adapters between snippets and nodes left over from the port.
- **Node construction.** If building a node costs a call with five positional arguments in two hundred places, look at
  what a smaller construction interface would do (the print task is reworking the kind table at the same time: its
  branch is `ir-v2-small-print`, look at its commits before designing anything that touches `wgsir/index.ts` or
  `wgsir/meta.ts`, and stay out of those files).
- **A feature the user has to import can bring its generation code with it.** Std functions already do (a descriptor
  carries its signature family and lowering). Check what else could: `tgpu.unroll`, `std.range`, `d.ref`, slots,
  accessors, `tgpu.comptime`, the console.log support. A bundle that never imports the feature then has no code for it.
  Syntax (loops, switch, ternaries) cannot do this.
- **Run the lit-surface resolve and the two benchmark workloads under V8 precise coverage** on the plain bundle and list
  the functions of this group that never run. For each, say whether it is syntax (stays), an imported feature (can move
  to the feature), or dead.
- `resolutionCtx.ts`: what is left of the old context that the generator class now does itself.

The rules the generator implements were hard to get right (capture rule, numeric rule, places: read
`ir-v2-notes/reports/fix-d-places.md`, `fix-d-numbers.md`, `fix-f1.md`). Do not change what is decided, change how it is
written. The corpus (3,500 shaders, byte-identical) and the review tests (`tests/review-*.test.ts`, `tests/fix-*.test.ts`)
are the guard.

## Coordination

`ir-v2-main` is porting `main`'s recent changes into these files while you work. Its changes to this group are small
(`git diff --stat ffe1a478d ir-v2-main -- packages/typegpu/src/tgsl packages/typegpu/src/resolutionCtx.ts`): look at them
before restructuring a file, and merge `ir-v2-main` as soon as its `GATE:` commit exists, before your larger rewrites
if it is there by then. It also removes `tgpu.simulate` and what exists for it (`makeDereferenceable.ts`, the simulate
branches of `bufferBinding.ts` and `tgpuVariable.ts`, the simulate mode in `types.ts`): leave that alone.

Other tasks' files: `tgsl/gen/raw.ts` (raw, finished, branch `ir-v2-small-raw`, it also changed `fnCore.ts`, `tgpuFn.ts`,
the three entry function files and the declaration check in `statements.ts` in commit `1bf3a440a`),
`tgsl/gen/schemaCalls.ts` and `core/function/callArguments.ts` (typing, finished, branch `ir-v2-small-typing`),
`tgsl/gen/resources.ts` and `moduleResources.ts` (graph, running), `wgsir/*` (print, running).

Files you own: `tgsl/gen/{statements,expressions,functions,generator,calls,facts,construct,typeName,value,describe,sideEffects,copy}.ts`,
`tgsl/forOfUtils.ts`, `tgsl/stdLowering.ts`, `tgsl/accessProp.ts`, `tgsl/accessIndex.ts`, `tgsl/shellless.ts`,
`data/autoStruct.ts`, `core/function/{extractArgs,shelllessImpl,comptime,createCallableSchema,autoIO}.ts`,
`core/unroll/*`, `resolutionCtx.ts`.
