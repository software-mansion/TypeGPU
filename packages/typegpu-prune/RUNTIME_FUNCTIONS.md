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

const blur = precompile((root) => createBlur({ root, radius: 4 })); // pruned
const blur = createBlur({ root, radius: 4 });                       // the same function, on full TypeGPU
```

## How it works

1. `src/compiler/markRuntime.ts` instruments modules that import `runtime` while a `precompile()`
   arrow is bundled for Node. Every JS function in them gets its IR, and getters of what it captures.
   Only `runtime()` ones can be returned from the arrow; the rest come along when one of those uses them.
2. `src/ir/` is that IR: tinyest, plus the nodes shaders have no use for (closures, `await`, spread...).
3. `src/compiler/capture.ts` runs the arrow, then follows captures from what it returned.
   Plain values are inlined, GPU objects become table entries, objects keep their identity, and
   variables that change become `cells`, one per scope that was entered.
4. `src/compiler/emit.ts` prints the IR back to JS in a closure per root it is attached to.

- `d.*` calls in runtime functions that only use what's known at build time are evaluated then.
  `d.arrayOf(T, n)` with an `n` from runtime becomes `d.arrayOf(T)(n)`.
- `runtime.init(fn)` runs `fn` once attached, or right away outside of `precompile()`.
- Functions imported from modules that don't use TypeGPU stay imports.
- Textures and texture views can be created in the arrow, and are created again at runtime.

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
  its own copy of (`c.fork()`). Pipelines, layouts and samplers are shared by all calls.
- Objects from outside of the function are taken for constant, unless something returned from the
  arrow could change them. Those are read at runtime, and `Object.freeze()` says that they won't.
- Data TypeGPU was given at build time is frozen if the residual code uses it too.

Not supported yet, and reported: getters, `var`, `arguments`, labels, `continue` in `for` loops that
end at runtime, `break` and `continue` that depend on runtime in loops that don't.

Tracing with a `Proxy` in place of the size instead was tried in `test/tracing.test.ts`. It stops at
the first `size.width / 8`, and gives wrong results for `===`, `!`, `?:` and `typeof` without any
sign of it.

## Trying it out

Fixtures are in `test/fixtures/runtime/`. `runBoth()` (`test/utils/runBoth.ts`) runs an app on full
TypeGPU and precompiled on a mock GPU, to compare the work both do.

    npx vitest run --project '*prune*' packages/typegpu-prune/test/runtimeFunctions.test.ts
