# Task `ir-v2-lean-entry`: entry IO, resources, the resolution context and function shells

Read `<scratch>/rebase/lean/COMMON.md` first. It holds the goal, the numbers, what you may and may not do, the checks and the report format.
Branch `ir-v2-lean-entry` from `ir-v2-small` (`023dc4115`). Report folder `<scratch>/rebase/lean/entry/`. Source paths below start at
`packages/typegpu/src/`. Row names are those of the two cost reports; each has a patch of the same name that shows the
lines.

## Your files

`tgsl/gen/{entry,resources,fixedDecl,moduleResources,functions}.ts` (in `functions.ts` only what concerns entry
functions and shells; the body walk belongs to `ir-v2-lean-walk`), `data/autoStruct.ts`, `core/resolve/{bindingTable,
probe,effects}.ts`, `resolutionCtx.ts`, `core/function/{fnCore,tgpuFn,tgpuVertexFn,tgpuFragmentFn,tgpuComputeFn,
ioSchema,shelllessImpl}.ts`, `core/{constant,variable,declare,slot,buffer/bufferUsage}` where they hand themselves to
the generator, and the places where pipelines read generated IO (`core/pipeline/renderPipeline.ts` 995–1015,
`core/vertexLayout`).
Not yours: `wgsir/entryIo.ts` and `wgsir/flatten` (`ir-v2-lean-print`, ask with a `SHARED:` commit), the raw string
path of `fnCore.ts` (`ir-v2-lean-raw`).

## Known cases

1. **Entry lowering costs 3 kB minified more than on `main`** (report row "Entry lowering": structured parameters,
   output members and attributes, and reading generated IO for pipeline locations; `tgsl/gen/entry.ts` 22–322,
   `wgsir/entryIo.ts`, `data/autoStruct.ts` 32–216). `main` builds schema structs and routes access through snippets.
   Here both seem to exist: schemas build structs for IO (`ioSchema.ts`, `autoStruct.ts`) and the generator builds
   structured parameters again. In the tree-shake suite `tgpu.computeFn`, `tgpu.vertexFn` and `tgpu.fragmentFn` alone
   each grew by 17 kB. Find what a shell pulls in that it does not need until it is resolved, and what is said twice.
   The three shells themselves are nearly the same file three times on both branches: with entry IO described as data,
   one implementation with three small descriptions is the reduction the IR should allow.
2. **Resource reachability walks what discovery already walked** (row "Reachable resources", 767 B; reusing
   discovery's reachable set avoids 400–650 B). The first-use order still comes from reported effects.
3. **The context** is already 4.3 kB smaller than `main`'s. `GenerationMemo`, `#capture`, probe replay, slot-aware
   recursion (362 B): look for one mechanism where there are two (items, lazies, shell-less functions and stage uses
   each have a cache).
4. **`DEV` candidates**: "Entry validation" (812 B: duplicate builtins, vertex position, return shapes, workgroup
   dimensions; WGSL rejects most of these, confirm each), "Duplicate pinned groups" (311 B; here the second layout
   would silently overwrite the first, which is a valid shader bound to the wrong data, so it probably stays).
5. **Constants, variables, declarations, slots, buffer usages**: `main` gave each its own resolve method that printed
   text. Check that each now only describes itself (a node, a name hint, an attribute) and that nothing of the old
   text-building shape is left around it. `tgpu.fn` alone grew by 5.8 kB in the tree-shake suite: find out what it
   imports now that it did not.
6. **Live entry parameters** (127 B, and removing it made the bundle larger) and **discarded values** are fine as they
   are.
