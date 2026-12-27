# `runtime()` functions (exploration)

> Working notes of the `explore/prune-runtime-functions` branch. Not a decided API.

The question: can one function hold both what runs at build time and what runs at runtime, so that
modules of the ecosystem need no split between a definition and an instance?

```ts
export function createBlur({ root, radius }: { root: TgpuRoot; radius: number }) {
  const layout = tgpu.bindGroupLayout({ /* ... */ });
  const pipeline = root.createComputePipeline({ /* ... */ }); // resolved to WGSL at build time
  let runs = 0;

  return {
    // Kept as JS, together with whatever it uses from the outside
    forSize: runtime((count: number) => {
      const scratch = root.createBuffer(d.arrayOf(d.f32, count));
      return { run: (input: GPUBuffer) => { runs++; pipeline.with(/* ... */) } };
    }),
  };
}

const blur = precompile((root) => createBlur({ root, radius: 4 })); // shaders resolved at build time
const blur = createBlur({ root, radius: 4 });                       // the same function, on full TypeGPU
```

`runtime` is exported by `typegpu`, so libraries don't depend on `@typegpu/prune`, which has the compiler.
Both sides meet at `__TYPEGPU_PRUNE_FUNCTIONS__` and `__TYPEGPU_PRUNE_INIT__` on `globalThis`, which only
exist while a build evaluates an arrow. A bundle that uses the marker without the plugin has 345 bytes of it.

## How it works

1. `src/compiler/markRuntime.ts` instruments modules that import `runtime` or anything else of TypeGPU while a `precompile()`
   arrow is bundled for Node. Every JS function in them gets its IR, and getters of what it captures.
   Only `runtime()` ones can be returned from the arrow; the rest come along when one of those uses them.
2. `src/ir/` is that IR: tinyest, plus the nodes shaders have no use for (closures, `await`, spread...).
3. `src/compiler/capture.ts` runs the arrow, then follows captures from what it returned.
   Plain values are inlined, GPU objects become table entries, objects keep their identity, and
   variables that change become `cells`, one per scope that was entered.
4. `src/compiler/emit.ts` prints the IR back to JS in the arrow that replaces the original one, next to
   the TypeGPU calls that recreate what the functions use. There is no other runtime: `root`, buffers, passes,
   schemas and vectors that runtime functions see are the ones of TypeGPU. `buildOnly()` of
   `typegpu/~internal` is the one helper it has for this, and stands for what's gone after the build.

- `d.*` calls in runtime functions that only use what's known at build time are evaluated then.
  `d.arrayOf(T, n)` with an `n` from runtime becomes `d.arrayOf(T)(n)`.
- `runtime.init(fn)` runs `fn` once attached, or right away outside of `precompile()`.
- Functions imported from modules that don't use TypeGPU stay imports.
- Textures and texture views can be created in the arrow, and are created again at runtime.

- A runtime function can be called in the arrow too. It runs at build time then, and the functions,
  getters and setters it makes are ones for runtime, as if each was marked.
- Module-level state is shared within one `precompile()` only, and per root.

## What porting `@typegpu/algorithm` and `@typegpu/noise` showed

- When all arguments are known in the arrow, signatures don't change. Methods are wrapped in
  `runtime()`, and first dispatches in `runtime.init()`.
- When a buffer or a size is known only at runtime, something has to be called at build time without
  it. There, passing a type in place of a buffer returns `runtime((buffer) => ...)`. That's
  currying, and the one part of the split that stays.
- What such a function gets can't be baked into WGSL. Sizes are read with `arrayLength()`, and yes/no
  choices become a pipeline each.
- Whatever is called in the arrow decides at build time. Limits of the device are the defaults of
  the spec then, so a choice based on them can differ from what full TypeGPU would do.
- Runtime functions capture whole variables. Take the layouts out of an object that also has GPU
  functions before using them, and call `d.arrayOf(T)` outside when `T` may be `undefined`.

## Sizes known only at runtime

Two ways to have pipelines made at build time and sized resources at runtime:

```ts
// By hand: the library is split into what doesn't depend on the size, and a runtime function
export const prepareJumpFlood = ({ root, ...gpu }) => {
  const pipelines = /* ... */;
  return runtime((size) => /* ... */);
};
export const createJumpFlood = (options) => prepareJumpFlood(options)(options.size);

// Staged: the library stays as it was, and whoever calls it says what is known only at runtime
const forSize = runtime.staged((size) => createJumpFlood({ root, size, classify, getSdf, getColor }));
```

`src/compiler/stage.ts` does the split of `runtime.staged()`: it interprets the function at build
time, along with every function it calls, with parameters standing for unknown values.

- What's known is evaluated. What isn't becomes the code of a residual function, in the same order.
  Objects and variables start out as known, and are moved to the residual code once something at
  runtime could see them change.
- Pipelines have to be known. If one depends on a parameter, it's an error that names the parameter.
- Buffers and textures that pipelines or bind groups hold on to are a template, which each call has
  its own copy of, declared at the start of the function. Pipelines, layouts and samplers are shared by all calls.
- Objects from outside of the function are taken for constant, unless something returned from the
  arrow could change them. Those are read at runtime, and `Object.freeze()` says that they won't.
- Data TypeGPU was given at build time is frozen if the residual code uses it too.

- The type of elements of a buffer is known when it's made with `d.arrayOf(T, n)`. For buffers given to
  the function, it's told: `runtime.staged((buffer) => ..., [d.arrayOf(d.u32)])`.

What happens to packages as they were before being ported, with a size or buffer from runtime:

| package                      | staged as it was                                                              |
| ---------------------------- | ----------------------------------------------------------------------------- |
| `sdf`, `radiance-cascades`   | works                                                                         |
| `algorithm`, scan            | works without its cache of pipelines, a `WeakMap` of the module (reported)    |
| `algorithm`, radix, bitonic  | reported, as sizes are constants of the shader. `arrayLength()` is needed      |
| `noise`, `staticCache()`     | reported, as the cache holds GPU functions                                    |

Not supported yet, and reported: getters, `var`, `arguments`, labels, `continue` in `for` loops that
end at runtime, `break` and `continue` that depend on runtime in loops that don't.

Tracing with a `Proxy` in place of the size instead was tried in `test/tracing.test.ts`. It stops at
the first `size.width / 8`, and gives wrong results for `===`, `!`, `?:` and `typeof` without any
sign of it.

## What staging `@typegpu/kit` showed

33 uses of `@typegpu/kit` 0.1.3, unmodified, each inside of one `runtime.staged()`. `exploration/kit/run.ts` compares
the results, passes, buffer writes and textures of each with full TypeGPU, on the mock GPU.

- **19 are the same**: targets, camera, clock, bloom (2), fxaa, exposure, bloom + finish, taa, dof, ao, sorter,
  mipmaps, baker, counters, readback, history, live lists and profiler. Their bundles go from 101-140 kB to 101-130 kB,
  minified and gzipped, as all of TypeGPU still ships with them.
- **1 differs in the name of a WGSL variable** and the order of the first buffer writes: grid.
- **13 don't work.**

None did before the evaluator learned what modules of the kit are made of: getters, symbols, `WeakMap`s, functions in
`Map`s, files that don't import `typegpu`, and TypeGPU calling staged functions back while it resolves shaders.

What stops the others:

| Where | Why |
| --- | --- |
| passes, lines, trails, particles, lighting | `passes.create` reads formats and sample counts from `screen.textures`, which are made again when the canvas resizes. `screen.specs` has the same, known at build time. That isn't enough, as its options are read both by functions left for runtime and by the code that makes pipelines later |
| table (2) | It counts tables within the definition, so the definition changes at runtime. Its parts hold GPU buffers next to state that changes |
| machines | Reads `~parts` of a definition that runtime code may change |
| sorter, given a count at runtime | The number of tiles is baked into the shader |
| mesh pool | A texture made at runtime is a fixed binding of a pipeline |
| environment | Makes a GPU function within a function left for runtime |
| picker | Builds, but calls something at runtime that works only at build time |

An object that is both read at build time and used by code left for runtime becomes a runtime object as a whole, since
nothing says it won't change. That is behind most of the first two rows. Either the evaluator has to prove that a field
never changes, or modules have to keep what pipelines are made of apart from what changes each frame.

Functions of a library that need build time, such as `inject()`, throw when they are called at runtime, and there is one
warning about them. Pipelines of the app that use them have to be made in the same staged function.

`passes`, `lines`, `trails`, `particles` and `lighting` stop at a `tgpu.bindGroupLayout()` given something known only
at runtime. The evaluator still reports calls like this one, from when there was no TypeGPU at runtime to make them.
Now it could leave them in the residual code, unless a pipeline needs the result. Not tried yet.

## Trying it out

Fixtures are in `test/fixtures/runtime/`. `runBoth()` (`test/utils/runBoth.ts`) runs an app on full
TypeGPU and precompiled on a mock GPU, to compare the work both do.

    npx vitest run --project '*prune*' packages/typegpu-prune/test/runtimeFunctions.test.ts

Ecosystem packages are compared the same way in `test/ecosystem.test.ts`, and on a real GPU with

    pnpm --filter @typegpu/prune test:gpu

## Is tinyest the right IR?

Not as it is today, and not for JS output. Numbers of `exploration/corpus.ts`, on functions that run
on the CPU and contain no shaders. "Converts" means that they also come back as the same AST:

| functions of           | count | tinyest | with the nodes of `src/ir` | source text, captures renamed |
| ---------------------- | ----: | ------: | -------------------------: | ----------------------------: |
| packages               |   428 |   51.4% |                      94.4% |                         96.5% |
| docs examples          |  1718 |   76.9% |                      97.9% |                         98.8% |
| typegpu itself         |  1644 |   46.4% |                      85.9% |                             - |
| three, wgpu-matrix     |  1345 |   32.9% |                      96.2% |                             - |

- **JS output is better off with source text.** Finding captures needs the AST of Babel, not the IR.
  With the captures known, the text only needs them renamed. It covers all syntax, a bug in the
  printer can't change a function, and source maps come with it. Printed functions have none now.
- **Other hosts need an IR**, and tinyest with the nodes of `src/ir` is enough of one. It can be made
  from the same captures only when the target asks for it.
- tinyest isn't one-to-one with JS: `tinyest-for-wgsl` drops nested, defaulted and rest properties of
  destructured parameters without an error, folds `a.b.c` into one external name, and has no closures.

Adding nodes to tinyest itself makes `wgslGenerator.ts`, `tseynit.ts` and `obfuscate.ts` fail to type
check until they handle or reject them, as they are exhaustive. They would need a type of their own,
such as `JsAnyNode`, next to the `AnyNode` that shaders use.

## Another host

`exploration/host/host.py` runs the functions of an artifact in Python on a mock GPU, with no JS.
`compare.ts` runs one app on both: results, contents of buffers and all GPU calls match.
`adversarial.ts` gives it the cases of `exploration/adversarial`: it matches or refuses all of them,
other than the ones that read clocks or random numbers at build time.

What seems reasonable to promise to other hosts:

- **Yes**: closures, cells, control flow, exceptions, destructuring, spread, optional chains, plain
  objects, arrays, `Map`, `Set`, typed arrays, numbers with the int32 operators, strings by UTF-16
  units, `d.*` schemas and vectors, buffers, bind groups, pipelines.
- **Only from a fixed list**: `Math`, `Number`, `Object.*`, `Array` and `String` methods, `Promise`. The
  artifact names the globals it uses, so a host can refuse when it loads. It doesn't name methods.
- **`async`** when the host has a queue of jobs. The order of jobs can be observed.
- **No**: imports, the DOM, `Date`, `RegExp`, `Intl`, `JSON`, `Proxy`, `arguments`,
  digits of `Math.sin()` and such.

## Known limits

- Values the arrow reads at build time are baked in. Clocks, random numbers and limits warn, and what
  only a browser knows is an error. `root.enabledFeatures` is silent, see the `features` option.
- Variables and objects of modules are copied. State shared with the rest of the app, with another
  `precompile()` or another root, is not shared anymore. Warns when a function changes a variable.
- These still differ silently: `root.enabledFeatures` in the arrow, objects of a module the app uses
  too, and state of a module that stays an import.
- Functions of `typegpu` that a runtime function calls are run at build time or reported, other than `isTexture()`,
  `isPipeline()`, `readFromArrayBuffer()` and `writeToArrayBuffer()`, which stay imports. More of them could.
- Not kept, with an error: class instances, `Date`, matrices, labels, generators, `let` changed in the
  head of a loop, `this` of a function around.
- `RegExp`, `WeakMap` and symbols are kept only where a runtime function uses them. A `WeakMap` starts
  empty at runtime, with a warning.
- Getters are kept on objects made in a staged function. On other objects they are an error, unless the
  object is a namespace of a module.
- `runtime.staged()` over `@typegpu/kit` ran only on the mock GPU, and with 0.1.3, not with 0.2.0.

## Exploration scripts

    node packages/typegpu-prune/exploration/corpus.ts [--failures]
    node packages/typegpu-prune/exploration/adversarial/run.ts [filter] [--shard 1/2]
    node packages/typegpu-prune/exploration/host/compare.ts
    node packages/typegpu-prune/exploration/host/adversarial.ts [filter] [--shard 1/2]
    node packages/typegpu-prune/exploration/kit/run.ts [filter] [--shard 1/3] [--full] [--keep]
    packages/typegpu-prune/exploration/kit/all.sh
    packages/typegpu-prune/exploration/kit/shaders.sh <case>
