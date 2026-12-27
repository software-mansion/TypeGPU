# @typegpu/prune

> Work in progress.

Write TypeGPU as usual, mark the parts to compile at build time with `precompile()`, and ship
WGSL instead of the code it is generated from.

```ts
import { tgpu, d } from 'typegpu';
import { precompile } from '@typegpu/prune';

const sim = precompile((root) => {
  const Params = d.struct({ speed: d.f32 });
  const params = root.createUniform(Params, { speed: 1 });
  // ... shaders, layouts
  // Targets without a format use the preferred canvas format, picked at runtime
  const render = root.createRenderPipeline({ /* ... */ });
  return { Params, params, render };
});

const root = await tgpu.init();
const gpu = sim(root);
gpu.params.write({ speed: 2 });
```

- **In dev** (or without the plugin), the arrow runs at runtime on full TypeGPU.
- **In a precompiling build**, the plugin evaluates the arrow in Node, and replaces it with one that
  recreates the same result by calling TypeGPU:

```ts
const sim = precompile((root) => {
  const shader0 = '@group(0) @binding(0) var<uniform> params: Params; /* ... */';
  const schema0 = d.struct({ speed: d.f32 }).$name('Params');
  const layout0 = tgpu.bindGroupLayout({ 0: { uniform: schema0 } });
  const buffer0 = root.createBuffer(schema0, /* ... */).$usage('uniform');
  // ...
  return { Params: schema0, params: buffer0.as('uniform'), render: renderPipeline0 };
});
```

The arrow returns regular TypeGPU objects either way. Only pipelines are made in a special way:
`createResolvedComputePipeline` and `createResolvedRenderPipeline` of `typegpu/~internal` take WGSL
and the layouts it uses, and skip generating the shader.

## Rules for the arrow

- It may use imports, and module-level constants with literal values.
- Schemas, layouts and shader functions are defined inside of it, or imported.
- It receives only the root. Settings known only at runtime are precompiled as variants and
  picked from at runtime. Variants share their WGSL.
- The canvas format is the exception: render pipeline targets without a `format` use
  `navigator.gpu.getPreferredCanvasFormat()` at runtime, like in TypeGPU. Calling it inside of the
  arrow is an error.
- It may return plain data, schemas, buffers, samplers, bind group layouts, bind groups, vertex
  layouts and compute, guarded compute, and render pipelines.
- Schemas include texture schemas, and runtime-sized arrays: `d.arrayOf(T)` and `d.disarrayOf(T)`
  without a count. Call them with a length at runtime, as in TypeGPU:
  `root.createBuffer(gpu.Particles(count))`. Functions of one parameter are tried as such arrays,
  and rejected unless they are one.
- Textures are created at runtime, not in the arrow.
- `console.log` in shaders is compiled out.

## Bundle size

TypeGPU itself is still in the bundle, including the parts that generate shaders, which precompiled
pipelines never run. Making those possible to leave out is up to TypeGPU.

## Setup

```ts
// vite.config.ts
import prune from '@typegpu/prune/vite';

export default { plugins: [prune()] };
```

The prune plugin runs unplugin-typegpu itself, so it replaces it in the config (pass its options
through `prune({ typegpu: { ... } })`).

Also available for Rollup, Rolldown, esbuild and webpack. Precompiling is on for `vite build`, and
otherwise when `NODE_ENV` is `production`; pass `{ precompile: true | false }` to override.
