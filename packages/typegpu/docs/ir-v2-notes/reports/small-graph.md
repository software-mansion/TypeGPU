# ir-v2-small-graph: what a resolve bundle imports at all

Branch `ir-v2-small-graph`, from `ir-v2` `ffe1a478d`. `ir-v2-main` has a `GATE:` commit (`971f49a20`, "ir-v2 on main
70edd1efe, all checks pass"). I merged it with `git -c rerere.enabled=false merge ir-v2-main` into **`7e78156ef`**. The
final numbers and checks below are taken there and compared with the gate commit itself.

Headline, Rolldown resolve, minified / brotli:

| | `ir-v2` `ffe1a478d` | my last pre-merge step `19d280708` | gate `971f49a20` | merged head `7e78156ef` |
| --- | ---: | ---: | ---: | ---: |
| Rolldown resolve | 214,689 / 60,246 | 182,146 / 53,139 | 214,692 / 60,213 | **182,897 / 53,399** |
| Δ against its base | | −32,543 / −7,107 | | **−31,795 / −6,814** |

The target was 15 kB minified. Every other entry shrinks too (section 5). `main` `70edd1efe` is 176,221 / 43,333. The
merged head is 6.7 kB minified and 10.1 kB brotli above it, and the other three tasks cover what the IR added.

The esbuild `export * as default` step is **not committed**. No library-only change does it without changing the
public API. Section 3 has the measurements and section 4 the route that works.

## 1. Design

### Before

A resolve bundle carried large amounts of code it never runs. The causes were structural:

- **Resource modules were reached through guards and a shared helper.**
  - `tgsl/gen/resources.ts` had `fixedDecl`, which built the catch-all bind group. That needs `TgpuBindGroupImpl` and
    `bindGroupLayout`, so `resources.ts` imported `tgpuBindGroupLayout.ts`.
  - That module imports the sampler, texture and buffer-binding modules for their guards and laid-out classes.
  - `tgpuResolve.ts` imported `isBindGroupLayout` from `tgpuBindGroupLayout.ts`, and the sampler, texture and buffer
    guards from the modules that define the classes.
  - So `tgpu.resolve` with no resources still pulled in every resource class, the bind group machinery, and the
    laid-out sampler and buffer classes. Their `static {}` blocks keep them alive.
- **Console.log support was created by the resolution context.** `resolutionCtx.ts` did `new LogGeneratorImpl(root)`, so
  every resolve carried the log generator, its serializers and the log buffer schemas, whether `console.log` was used or
  not.
- **The generator held `publicSchema`.** `std.typeOf` reached reflection through the generator, so every resolve
  carried all of reflection.
- **`VectorOps` was one object, and matrix multiplication was a table keyed by matrix kind.**
  - The object kept every operation of every vector kind in any bundle that used one of them.
  - The tables imported `mat2x2f`, `mat3x3f` and `mat4x4f`, which made `vectorOps.ts` depend on the whole matrix module.
  - `generalizeFn.ts` had a kind→constructor table for the same reason.
- **Several top-level calls weren't pure to a bundler.**
  - Unannotated top-level `comptime(...)` calls in `data/` (`sizeOf`, `alignmentOf`, `arrayOf`, `disarrayOf`, the two
    `schemasEqual` helpers).
  - The `mat*` IIFEs in `data/index.ts`.
  - Matrix classes that `extends MatBase` and have a computed `[$resolve]` member.
  - Matrix op signatures that read `wgsir.f32` off a namespace import.
  - Each of these kept the whole matrix module, about 5.4 kB minified, in every bundle that imports `typegpu/data`.

### After

- **Only fixed resources depend on the catch-all bind group.**
  - `fixedDecl` moved to its own module, `tgsl/gen/fixedDecl.ts`, imported only by the resources that are fixed (bound
    automatically): sampler, texture, buffer usage.
  - The function that builds the catch-all group travels with the binding the resource reports: a new `catchall` field
    on `FixedBindingConfig`.
  - `bindingTable.ts` calls `first.catchall(...)` and imports only types.
  - A resolve without fixed resources has no bind group code.
- **Type guards that import no class.**
  - New modules: `core/sampler/typeGuards.ts`, `core/texture/typeGuards.ts`, `core/buffer/typeGuards.ts` (tag and soul
    checks) and `core/bindGroup/typeGuards.ts`.
  - The laid-out classes moved to `core/sampler/laidOutSampler.ts` and `core/texture/laidOutTextureView.ts`.
  - The old modules re-export the guards, so the public API is unchanged.
  - `tgpuResolve.ts` and `tgpuBindGroupLayout.ts` import the guards from the new modules.
- **The root creates the log generator.**
  - `root[$internal].createLogGenerator()` makes the log generator.
  - The resolution context asks the root for one and falls back to `nullLogGenerator` when it has no root.
  - Console.log support is in the bundle only when there is a root (an app that runs shaders); a bare `tgpu.resolve`
    doesn't carry it.
- **`std.typeOf` imports `publicSchema` itself.** Reflection is in the bundle only when `typeOf` is used.
- **Vector and matrix math build results with the operand's own schema.**
  - Vector and matrix prototypes carry `.schema`, so `mulMxV`, `mulVxM` and `mulMxM` are three generic functions, not
    tables over kinds.
  - `generalizeFn` uses `schemaOf(value)` instead of a kind table, and its error message is unchanged.
  - `VectorOps` is one export per operation, imported as `import * as VectorOps`, so each operation shakes on its own.
- **Pure where a bundler can't prove it.**
  - `/* @__PURE__ */` on the top-level `comptime` calls in `data/`.
  - `/* @__PURE__ */` on the three matrix IIFEs in `data/index.ts`. The vector IIFEs stay unannotated and keep
    installing the operators in every bundle that imports the module, so this changes nothing at run time.
  - `/*#__NO_SIDE_EFFECTS__*/` on `vecOf` and `matOf` (SHARED).
  - `matrix.ts` imports `f32` by name instead of reading `wgsir.f32`.
  - `[$resolve]` moved from the three matrix classes to `MatBase`, which extends nothing. It reads `this.schema` and
    `this.elementIndices`, as `VecBase` already did with `this.schema`.

### Why smaller

- Each change removes an import edge, or a reason a bundler can't drop a statement. What shrank is code that was never
  executed on a resolve.
- I traced it with V8 precise coverage on an unmangled Rolldown build, mapped through its source map to modules and
  top-level statements, plus a reference graph from parsing that build.
- The dropped code includes:
  - the bind group, laid-out sampler and laid-out texture classes;
  - the log generator and its serializers;
  - reflection;
  - the matrix module (classes, schemas, identity and transform ops);
  - memory layout and alignment;
  - the schema comparisons.

### Costs

- **Indirection.**
  - The catch-all builder is a function carried on a reported binding.
  - The log generator comes from the root.
  - Matrix resolution goes through `this.schema` and `this.elementIndices`.
  - Each one is typed: an interface field or abstract member, not an untyped symbol.
- **More files.** Four `typeGuards.ts` modules, two `laidOut*` modules and `fixedDecl.ts`.
- **Matrix multiply is a generic loop.** It replaces hand-written tables. Same results; the corpus and the matrix tests
  are unchanged.
- **`std.typeOf` pays for reflection itself.** A bundle that uses `typeOf` and never resolves grows:
  - tree-shake case `std_typeOf`: +5,163 B against the gate;
  - `STATIC_std`: +1,529 B.

  Every resolve that doesn't use `typeOf` is 2.6 kB minified smaller. `typeOf` works only inside shaders, so a real app
  that calls it also resolves.

## 2. Steps

Sizes are minified / brotli from `bundle-size.mjs`. Each step's corpus was compared with `diff -r` against the
`ffe1a478d` capture (seeded), and the merge against the gate capture. All identical. The suite was 405 files and 5,250
passed before the merge; 415 files and 5,406 passed after it, the same as the gate.

| Commit | What | Rolldown resolve min | resolve rd br | resolve es br | data rd br | data es br | Time |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `ffe1a478d` | base | 214,689 | 60,246 | 90,589 | 10,590 | 11,271 | |
| `dbe2e3a11` | SHARED: `VectorOps` one export per operation | 213,734 | 60,014 | 90,485 | 10,220 | 10,928 | proc −2.8 %, part +2.1 % |
| `70f6d2ebd` | SHARED: vector and matrix math by operand schema | 211,682 | 59,755 | 90,248 | 9,968 | 10,715 | proc +3.1 %, part +0.5 % |
| `8d023348a` | SHARED: root creates the log generator | 207,732 | 58,499 | 90,334 | 9,968 | 10,715 | |
| `72c7eb50b` | SHARED: `std.typeOf` imports `publicSchema` | 205,077 | 57,849 | 90,326 | 9,968 | 10,715 | proc −2.7 %, part +17 % (noise) |
| `6bc4bc98e` | SHARED: only fixed resources depend on the catch-all; guards without classes | 194,925 | 55,734 | 90,328 | 9,968 | 10,715 | proc +2.8 %, part +3.0 % |
| `55d6b0cf9` | pure comptime calls in `data/` | 189,768 | 54,608 | 90,206 | 8,443 | 9,109 | |
| `f489396ca` | bind group guards in their own module | 188,027 | 54,165 | 90,309 | 8,443 | 9,109 | proc +4.7 %, part +9.8 % |
| `1705e78fe` | SHARED: `vecOf` and `matOf` have no side effects (no effect alone) | 188,027 | 54,165 | 90,309 | 8,443 | 9,109 | |
| `19d280708` | matrix code drops from bundles without matrices | 182,146 | 53,139 | 90,231 | 7,001 | 9,115 | proc +2.1 %, part +6.3 % |
| `971f49a20` | gate (`ir-v2-main`) | 214,692 | 60,213 | 91,171 | 8,875 | 11,100 | |
| `7e78156ef` | merge of the gate | **182,897** | **53,399** | **90,886** | **6,956** | **9,076** | equal or better than the gate, see 5 |

- The "Time" column comes from one interleaved run of all intermediate builds against `final`: Node, 16 rounds, paired
  median, load average 9.
- At that load the spread was ±20 %, so these per-step values are noise. Section 5 has the repeated runs.

All-exports entry, minified / brotli:

| | Rolldown | esbuild |
| --- | ---: | ---: |
| `ffe1a478d` | 375,793 / 97,837 | 381,382 / 101,810 |
| `19d280708` | 373,659 / 97,604 | 379,236 / 101,670 |
| gate | 378,273 / 98,564 | 383,959 / 102,719 |
| merged | 376,222 / 98,359 | 381,940 / 102,608 |

- After `dbe2e3a11`, esbuild all-exports brotli read 101,919 (+109 over base). It came back below base at the next
  step, and stays below at every later step.

SHARED commits and the other tasks' files they touch:

- `dbe2e3a11`: imports in `std/bitcast.ts`, `std/boolean.ts`, `std/numeric.ts`, `std/operators.ts`.
- `70f6d2ebd`: the three matrix calls in `std/operators.ts`.
- `8d023348a`: `resolutionCtx.ts`, `core/root/init.ts`, `core/root/rootTypes.ts`.
- `72c7eb50b`: `tgsl/gen/generator.ts` (removed the `publicSchema` field), `std/typeOf.ts`. This partly reverts
  size-2's T3 (`acc7696ef`); see Costs in section 1.
- `6bc4bc98e`: new `tgsl/gen/fixedDecl.ts`, `tgsl/gen/resources.ts`, `core/resolve/bindingUse.ts`,
  `core/resolve/tgpuResolve.ts`.
- `1705e78fe`: `wgsir/typeNodes.ts` (two annotations).
- `f489396ca` is not marked SHARED but changes one import line in `core/resolve/tgpuResolve.ts`.

The merge had three conflicts:

- `bufferBinding.ts`: `main` removed `isBufferShorthand`. I took that, and dropped the import that only it needed.
- `std/bitcast.ts`: took `main`'s rewrite, which no longer uses `VectorOps`.
- `vectorOps.ts`: kept my split, and removed the three bitcast tables `main` deleted.

## 3. What did not pay

| Tried | Result | Why |
| --- | --- | --- |
| `declare` fields on `TgpuTextureImpl` | 0 B | Rolldown's minifier already dropped the class. `attr.mjs` counted it as about 7 kB, but the minified bundle had none of it. |
| A `$bufferBinding` symbol for the buffer guard | +38 B on the data entry | Top-level `Symbol()` calls are always kept, in every bundle. Replaced by a soul check (`binding[$soul].buffer` is a buffer). |
| First catch-all design: factory imported into `resources.ts` | 5 import cycles (dpdm) | Redesigned as `fixedDecl.ts` plus the guard and laid-out modules. |
| Matrix, each fix alone: data IIFE pure, or `[$internal]` set in the constructor, or `[$resolve]` on `MatBase`, or the `vecOf`/`matOf` annotation | 0 B each | Four independent roots. Only all of them together drop the module (−5.9 kB resolve, −7.1 kB data). |
| Vector classes: `[$internal]` getter on `VecBase`, pure on the h/i/u/b IIFEs | resolve −68 B min (brotli −143, within noise for a 68 B change); data −474 B min, −37 brotli | The f16 vector classes are still reached another way. Reverted: too small for the readability cost. |
| Pure on the h/i/u/b vector IIFEs alone | −72 B min | Same. |
| esbuild `export * as default`, library-only | 0 B in all 8 shapes | See below. |

**The esbuild default export, in detail.**

- esbuild turns `ns.x` into a direct binding only when the importer itself writes `import * as ns`.
- Any namespace that is re-exported as a value becomes a full object. I tried, with a two-member module and a consumer
  reading one member:
  - `export * as default`;
  - `export * as tgpu`;
  - `import * as t` + `export default t`;
  - `import * as t` + `export { t as default }`;
  - a two-hop re-export;
  - an object of getters;
  - a default namespace of named re-exports;
  - destructuring at the consumer.
- All eight keep the unused member.
- So no change inside `typegpu` fixes `import tgpu from 'typegpu'` for esbuild users. size-speed.md found the same.

## 4. What more is available

- **The esbuild namespace.** Measured on `19d280708`: an entry using `import * as tgpu` straight from `dist/tgpu.js`
  takes esbuild resolve from **333,481 / 90,231 to 192,835 / 56,756** (−140.6 kB minified, −33.5 kB brotli). That is
  more than the brief's 42 kB, because the namespace also keeps `~unstable`.
  - The route that works: `unplugin-typegpu`, which every user runs, rewrites `import tgpu from 'typegpu'` into
    `import * as tgpu from 'typegpu/~tgpu'`. A new export subpath points at `tgpu.js`.
  - Semantics are unchanged: the default export *is* that module's namespace object.
  - Costs, which need a decision I can't make:
    - a new package subpath;
    - plugin output changes for every esbuild user (I'd scope it to esbuild, with new plugin tests);
    - `bundle-size.mjs` and `mattr`-style builds alias `typegpu` to a file, so they need one more alias entry, or their
      esbuild build breaks.
- **Namespace member reads in top-level pure calls.**
  - Rolldown 1.0.0-beta.45 keeps a pure call whose arguments read `ns.member` (`import * as ir`). esbuild keeps
    top-level calls to functions declared in another file unless the call site is annotated.
  - A scan of `dist` lists such reads in:
    - `std/numeric`, `std/packing`, `std/bitcast`, `std/boolean`, `std/texture`;
    - `data/numeric`, `data/texture`, `data/autoStruct`;
    - `core/function/signatureFamilies`;
    - `tgsl/accessIndex`, `tgsl/accessProp`, `tgsl/gen/typeName`;
    - and in the parser and validator tables.
  - Named imports fix them one file at a time. On resolve it is worth little, since most of these are used there.
- **Classes that extend another and have a computed member** stay in every bundle that includes their module.
  `Vec2hImpl`, `Vec3hImpl` and `Vec4hImpl` (`get [$internal]()`) are the remaining case here, about 0.5 kB. Fixing them
  needs the getter on `VecBase` and a way to drop the f16 schemas, which the two rows in section 3 didn't reach.
- **Code the generator reaches but this resolve never runs.** In my files:
  - `nameUtils.js` 5.2 kB, mostly the reserved-word list;
  - `data/ref.js` 3.6 kB;
  - `autoStruct.js` 3.3 kB;
  - `moduleResources.js` 2.3 kB;
  - `errors.js` 2.3 kB;
  - `tgpuConstant.js` 1.3 kB;
  - `bindingTable.js` 1.1 kB.

  (Unmangled sizes.) These are live paths for other shaders. Moving them off the default path means the generator
  reaching them through methods on the values it's handed, as done here for resources. Outside my files the large ones
  are `ResolutionCtxImpl`, the `tseynit` stringifiers, and `createFn`/`createBoundFunction`/`createGenericFn` in
  `tgpuFn`.
- **Error text in production** (size-speed.md: about 6 kB brotli on Rolldown) is still untouched.

## 5. Checks of "What must hold"

| Rule | Result |
| --- | --- |
| Generated output byte-identical | Seeded corpus capture over the whole non-browser suite, `diff -r`. Each step against `ffe1a478d`: identical. Merged head against the gate's own capture: identical. |
| Error messages not less specific | No message changed. The `generalizeFn` error keeps its text. Guards return the same answers; the buffer guard still separates a WebGL uniform from a buffer usage, via the soul. |
| Suite | `timeout 900 vitest run --project='!browser'`: 405 files, 5,250 passed, 1 expected fail, 2 skipped, 1 todo, at every pre-merge step. Merged head: 415 files, 5,406 passed, the same counts as the gate. |
| `tsc --noEmit -p packages/typegpu` | clean before and after the merge |
| `tsc --noEmit -p packages/typegpu-gl` | clean before and after the merge (not touched, checked anyway) |
| `pnpm run test:style` | clean |
| `pnpm run test:circular-deps` | clean ("no circular dependency was found") |
| IR validator, zero rejections | It runs on every generated module in the suite; the suite passes with the counts above. |
| Data-only entry does not grow | Rolldown 10,590 → 7,001 brotli (gate 8,875 → merged 6,956). esbuild 11,271 → 9,115 (gate 11,100 → 9,076). |
| All-exports entry does not grow | Smaller at every committed step and after the merge (table in section 2). |
| 358 tree-shake cases | `ffe1a478d` → `19d280708`: 153 smaller, 196 same, **9 larger** (`STATIC_std` +1,426 B; eight matrix ops `std_identity*`, `std_rotation*`, `std_scaling4`, `std_translation4` +2 B each). Gate → merged: 131 smaller, 217 same, **10 larger** (`std_typeOf` +5,163 B, `STATIC_std` +1,529 B, the same eight at +2 B). Total −1.07 MB; `tgpu_resolve` −34.8 kB. |
| Resolve time | Pre-merge head against `final`, Node, five 2-variant runs: paired medians particles +3.3, +6.3, +0.8, +5.3, −1.1 %; procedural +1.5, +9.5, +2.9, −7.1, +0.7 %. Bun: particles 0.0 %, procedural +1.4 %. Load average 8 to 14 throughout (other tasks). Signs are mixed, so it is not a repeatable change above 2 %, but it leans slightly positive. Merged head against the gate, 3 Node and 1 Bun: paired medians against `base` are particles −40.8 / −29.2 / −30.3 / Bun −46.8 % for the merged head versus −38.5 / −27.2 / −29.7 / −45.1 % for the gate, and procedural −41.1 / −42.8 / −39.3 / −44.6 % versus −40.9 / −40.7 / −39.9 / −43.0 %. No loss on the final head. |
| Other consumers | Linker, parser, GLSL target, JS target and validator tests are in the suite and pass. `link.ts` still makes its own `LogGeneratorImpl`. |

## 6. Hurdles, and where the brief was wrong

- **`attr.mjs` per-module numbers overstate what the minified bundle holds.** It minifies each plain module alone, and
  Rolldown's minifier drops more in the full bundle. The brief's "`texture.js` 7 kB" was already 0 B in the minified
  Rolldown resolve. I used a source-map attribution of the real minified bundle instead.
- **Rules about what bundlers keep that I didn't expect**, each checked with a minimal case:
  - Rolldown and esbuild keep an unused class that extends another and has a computed member.
  - Classes with `static {}` blocks are always roots. Rolldown keeps the side-effect statements of any module it
    includes, even with `sideEffects: false`, so a guard import can pull in a module's static-block classes.
  - Rolldown keeps a pure call whose arguments read a namespace member.
  - A top-level `Symbol()` is kept in every bundle.
- **`unplugin-typegpu` processes the library's own dist files too.**
  - It wraps `/* @__PURE__ */ comptime(...)` into `(globalThis.__TYPEGPU_AUTONAME__ ?? …)(comptime(...), "range")`.
    The inner call loses its annotation, so `std.range` stayed in every resolve.
  - `main`'s `b07adc507` and `7f59f142a` fix this; after the merge `std.range` is gone. I didn't redo them, as asked.
- **The brief assumed a small library change fixes the esbuild default export.** None exists (section 3). The size is
  also 140 kB minified on this branch, not 42 kB.
- **Timing was measured on a loaded machine** (load average 8 to 16 from the other tasks). Per-step timings are within
  noise; the repeated runs are in section 5.
- **The merge moved the corpus baseline.** After merging the gate, the corpus has to be compared with the gate's own
  capture, not with `ffe1a478d`. I captured the gate separately and diffed against that.
- **Small things.**
  - `tsx` for `generateTests.ts` is in `apps/treeshake-test/node_modules/.bin`, not the root.
  - The tree-shake base needed a detached checkout of `ffe1a478d` and of the gate, each rebuilt.
