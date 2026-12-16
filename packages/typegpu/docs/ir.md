# WGSIR

WGSIR is an intermediate representation that the shader generator outputs, and that gets flattened into WGSL afterwards. Splitting generation this way should allow:

- a much cleaner `@typegpu/gl`,
- more generation targets (optimized JS, WASM),
- introspection from the user's side (once the IR stops being internal and is user-facing),
- optimizations implemented as passes over the IR.

The IR lives in `src/wgsir/index.ts`.

## Decisions so far

### Nodes are tuples, kinds are numbers

A node is either a bare number (a node without parameters, like `f32` or `sampler`), or a readonly tuple whose first element is the node's kind (e.g. `[vec3Kind, f32]`).

Kinds are plain numbers rather than string literals. This was benchmarked on a synthetic IR before committing to it:

- `switch` dispatch over node kinds was ~20% faster with numbers in V8.
- Number kinds can be checked with ranges. `isMatrixType` as a range check was ~3x faster than a 9-way `===` chain, which is why related kinds are kept contiguous and in order (there are comments next to each such group).
- Minified + brotli'd output was 20-25% smaller with rolldown and rollup+terser, which inline the constants. esbuild only inlines them when the module defining them is imported directly, not through an `export * as` re-export, so internal code should import `src/wgsir/index.ts` directly. A `#wgsir` subpath import was considered and dropped: it would require bundlers and test runners to support `imports`, and inside the monorepo the built `dist` would resolve it to the source.
- Allocating nodes cost the same either way.

Kinds are grouped into blocks of 32 under a tag: types live in `TAG_TYPE` (256-511), attributes in `TAG_ATTRIBUTE` (512-767).

Operands that are WGSL tokens (address spaces, access modes, texel formats, builtin names, interpolation types) are kept as strings in their WGSL spelling. They appear once per node, so the benefits above don't really apply to them.

### Schemas expose their node under `'~wgsir'`

Every TypeGPU schema with a WGSL representation carries its type node under the `'~wgsir'` key, readable through `wgsir.nodeOf(schema)`. The key is intentionally left out of the public schema types.

Schemas that only depend on scalars (scalars, vectors, matrices, textures, samplers, buffers) get a plain property. Schemas that depend on other schemas (structs, arrays, atomics, pointers, decorated schemas, loose schemas) get a non-enumerable getter that computes the node on first access and caches it. Computing it lazily means struct names have usually been assigned by then, and caching it means each struct has exactly one node (see below for how later names are picked up).

Loose schemas get the node of the WGSL type they resolve to (an `unstruct` is a struct, a `disarray` is an array, `unorm8x4` is `vec4<f32>`).

### Attributes belong to whatever holds a type

There is no "decorated" type in the IR. Attributes aren't part of a type in WGSL, so a decorated schema has the node of its inner type, and its attributes are attached to whatever holds it instead. For now that's struct members (`[name, type, attributes]`), and function parameters and return types will get the same treatment down the road.

### Struct names are hints

Struct nodes are `[structKind, nameHint, members]`. Just like for TypeGPU structs, the name is only a suggestion. Members typed as a struct reference that struct's node directly, and the flattening process replaces each distinct struct node with a unique name of its choosing (ideally based on `nameHint`).

The node is cached, so each struct has exactly one node, but its name hint isn't frozen: the first time each resolution reads the node of a schema (directly, or through a schema that contains it), the hint is read from the schema again and written into the cached node. Naming a struct after its node was read therefore still takes effect in the next resolution, including in the nodes of schemas that contain it:

```ts
// An inline struct isn't auto-named
const Particles = d.arrayOf(d.struct({ pos: d.vec3f }), 16);
wgsir.nodeOf(Particles); // also computes, and caches, the node of the struct (hint `undefined`)
Particles.elementType.$name('Particle');
tgpu.resolve([Particles]); // the cached node's hint is now `Particle`
```

This means the hint of a node can change after the node was handed out (e.g. in a module returned by `resolveToIR`), when the struct is renamed and resolved again. A namespace that already flattened the struct keeps the name it gave it.

Frozen schemas can't hold their cached node, so it's kept in a `WeakMap` for them.

The members, on the other hand, are read once from the props object passed to `d.struct`, so mutating that object afterwards doesn't update the node.

### External names

```ts
// e.g. [externalNameKind, 'LightSource']
export type ExternalNameNode = readonly [typeof externalNameKind, identifier: string];
```

An external name references a definition outside of the IR by its identifier, e.g. a struct or a function declared in raw WGSL that the user brings along. The IR doesn't need to know what's behind it. It's valid in type positions, and down the road anywhere else a definition can be referenced (like calling an already declared function).

Unlike struct names, which are generated, an external name is fixed. Before generating any names, the naming process walks the IR and collects every external name as reserved, so generated names avoid them (a struct hinted as `LightSource` would become `LightSource_1` when an external `LightSource` exists). The same reserved set is a natural place for WGSL keywords, reserved words and builtin function names.

External names are compared by identifier, while struct nodes are compared by node identity. Passes that deduplicate definitions have to handle both.

### Intrinsic types

```ts
// e.g. [intrinsicTypeKind, [structKind, '__frexp_result_f32', [...]]]
export type IntrinsicTypeNode = readonly [typeof intrinsicTypeKind, inner: TypeNode];
```

An intrinsic type node wraps another type, and all it does is signal that the wrapped type is part of the language, so its declaration must never be emitted. The wrapped node carries the full type information, so consumers of the IR (the shader generator, passes, etc.) can type e.g. `r.fract` without any knowledge of their own.

In TypeGPU, these are the `abstruct` schemas for the result structs of `frexp`, `modf` and `atomicCompareExchangeWeak`. They take the type's name in the WGSL spec (e.g. `'__frexp_result_vec2_f32'`, or `'__atomic_compare_exchange_result<i32>'` for the one the spec defines as generic), which becomes the wrapped struct's name hint. Their nodes are computed lazily and cached like other struct nodes.

WGSL doesn't allow these particular types to be spelled out either, so the flattener relies on type inference wherever one would appear (`let r = frexp(x);` with no type annotation), and should throw if it has to spell one out.

### `void`

`voidType` is a bare node for the return type of functions that don't return anything. It isn't a WGSL type, the flattener omits it from function signatures. `d.Void` carries it.

### Schemas without a node

`d.u16` only exists for index buffers and has no WGSL type, so it has no node. `AutoStruct` has no node either, since its members keep being added while a shader is generated. Reading a node early would freeze its member list (`completeStruct` caches itself).
