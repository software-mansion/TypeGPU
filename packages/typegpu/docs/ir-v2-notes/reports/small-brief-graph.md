# Task `ir-v2-small-graph`: what a resolve bundle contains, and why

Common rules: `<scratch>/rebase/small/COMMON.md`. Read them first. Branch `ir-v2-small-graph`. Report folder
`<scratch>/rebase/small/graph/`.

## Your part

Three other tasks shrink the parts the IR added (printer, type rules, raw WGSL). Together they can at best close the gap
to `main`. **Going below `main` needs bytes that `main` has too.** A bundle that resolves one lit surface (three vectors,
a struct, a few std calls, no texture, no buffer, no pipeline) contains, Rolldown minified:

| Group | `main` | `ir-v2` |
| --- | ---: | ---: |
| Data schemas and IO | 36,245 | 32,902 |
| Resources (textures 13.9 kB, bind group layouts 3.5 kB, samplers, buffer bindings, variables, slots) | 25,743 | 26,470 |
| Resolution context and memo | 21,303 | 13,076 |
| Std descriptors and signatures | 13,338 | 12,367 |
| console.log support | 6,461 | 4,483 |
| Everything else, errors | 17,046 | 14,446 |

That is 104 kB of 214 kB, and most of it does nothing in this resolve. `core/texture/texture.js` alone is 7 kB in a bundle
with no texture.

**Target: 15 kB minified or more off these groups on the Rolldown resolve entry** (about 5 kB brotli), with every other
entry equal or smaller.

## Method

1. **Find out what runs.** Build the plain (unminified) Rolldown resolve bundle (`attr.mjs` writes it), run it under V8
   precise coverage (`NODE_V8_COVERAGE` or the inspector's `Profiler.startPreciseCoverage` with `callCount` and `detailed`)
   while it resolves the lit surface, and report per module: bytes, bytes never executed, and whether the module's
   top-level code does anything but define. Then run the same over a wider set of resolves (the two benchmark workloads
   in `<bench>/wl/final/`) to see what a larger shader touches.
2. **For every module that is mostly dead in the bundle, find the import that keeps it.** Rolldown and esbuild keep a
   module when something reachable imports a binding from it and uses it, or when it has side effects. Typical causes
   here: the generator or the resolution context imports a resource class for an `instanceof` or a type guard; a
   module-level registration; a schema file that carries CPU IO, GPU layout and generation in one class; a barrel file.
3. **Change the structure so the import is not needed.** This is the "how the generation system works" part. Directions:
   - **Resources describe themselves to the generator.** Where the generator asks "is this a texture view, a sampler, a
     buffer usage, a variable, a slot, an accessor" and then does something specific, the resource can carry that as a
     method behind a symbol (the branch already has `$gpuCallable`, `$resolve`, `$internal`, and the size task's rule
     "a schema or a std function never imports the generator, it calls a method on the generator it is handed"). Then the
     generator imports no resource module, and a bundle without textures has no texture code.
   - **Type guards that import a class** become checks of a tag or a symbol.
   - **Schemas.** What of `data/*` does a resolve need? Vector and matrix classes carry CPU arithmetic
     (`vectorOps` 3.2 kB, `vectorImpl` 4.2 kB, `matrix` 4.2 kB), IO (`schemaMemoryLayout` 2.5 kB,
     `vertexFormatData` 1.8 kB) and generation. Constant folding at generation time needs CPU arithmetic for the functions
     a shader calls, and nothing else. Find what is separable.
   - **`console.log` support** (4.5 kB) in a bundle that logs nothing, `nameUtils.js` (3.5 kB, look at how the reserved
     word list is stored), `errors.js`.
   - **`tgpu.simulate` is being removed** by the merge task (`main` removed it). Code that existed for it (execution modes,
     the simulate branches of `makeDereferenceable.ts`, `bufferBinding.ts`, `tgpuVariable.ts`) is that task's to delete. Do
     not spend time there, and expect those files to change under you.
4. **esbuild, separately.** esbuild keeps about 42 kB minified of pipeline, root and encoder code in this bundle on both
   branches because `packages/typegpu/src/index.ts` has `export * as default from './tgpu.ts'` (22.7 kB brotli,
   `size-speed.md`). It is the largest single number of the whole exercise and it is not about generation. Find the
   smallest change that fixes it without changing the public API (`import tgpu from 'typegpu'` and the named exports both
   keep working, types included), measure it, and commit it **last and alone**, so that its effect can be reported apart
   from everything else.

## What to watch

- A method behind a symbol is a virtual call and an import inversion. Keep the type checking: the generator's side is an
  interface, the resource implements it.
- `main` just landed "Let bundlers drop unused tgpu definitions" (`b07adc507`) and "Keep pure annotations on auto-named
  definitions" (`7f59f142a`). They arrive with the merge. Do not redo them. Read them, they show what the maintainers
  consider an acceptable way to help bundlers.
- The 358 tree-shake cases are your real test of "no other entry grows". Run them at the start too, to have a base.

Files you own: `core/texture/*`, `core/sampler/*`, `core/buffer/*` (except what the merge changes for simulate),
`tgpuBindGroupLayout.ts`, `core/slot/*`, `core/variable/*`, `core/constant/*`, `tgsl/gen/resources.ts`,
`tgsl/gen/moduleResources.ts`, `core/resolve/bindingTable.ts`, `nameUtils.ts`, `errors.ts`, `tgsl/consoleLog/*`,
`data/*` except `data/assignInfixOperators.ts` and `data/wgsirNode.ts`, `src/index.ts`, `src/tgpu.ts`. The generator
(`tgsl/gen/*` other than the two resource files) belongs to the merge task for now: where you need the generator to stop
importing something, make that change small and mark the commit `SHARED:`.
