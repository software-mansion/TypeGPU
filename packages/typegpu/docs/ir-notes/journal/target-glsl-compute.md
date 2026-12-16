# GLSL target: vertex/index buffers, storage as data textures, map-style compute (`@typegpu/gl`)

Started 03:23. Baseline: 252 passed, 2 skipped.

## Item 1: vertex and index buffers

What shipped:
- `src/buffers.ts`: `WebGLBufferImpl`, a TypeGPU buffer whose data lives on the CPU (`arrayBuffer`, TypeGPU's layout).
  GL objects are made from it on use and remade after writes (version counter): `ARRAY_BUFFER` / `ELEMENT_ARRAY_BUFFER`
  (two GL buffers if both usages, WebGL 2 forbids rebinding an index buffer to another target), uniform values for
  `.as('uniform')`. `root.createUniform` is now `createBuffer(...).$usage('uniform').as('uniform')`.
- Root: `createBuffer`, `pipeline.with(layout, buffer)`, `withIndexBuffer(buffer, offsetElements?, sizeElements?)`,
  `draw(vertexCount, instanceCount, firstVertex, firstInstance)`, `drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance)`.
- Every WebGPU vertex format but `unorm8x4-bgra` maps to `vertexAttribPointer`/`vertexAttribIPointer`
  (8/16/32-bit ints, unorm/snorm 8/16 normalized, float16 → HALF_FLOAT, unorm10-10-10-2 → UNSIGNED_INT_2_10_10_10_REV, same bit order).
  Step mode → `vertexAttribDivisor`.
- **firstInstance and baseVertex, which WebGL 2 lacks**: attributes start `firstInstance * stride` (instance step)
  or `baseVertex * stride` (vertex step) bytes later, and the stage lowering adds `uniform uint instanceBase` to
  `gl_InstanceID` and `uniform int vertexBase` to `gl_VertexID` for `instance_index`/`vertex_index`. This is the
  "base as a uniform" sketch from the e2e journal: the builtin input is one place in the stage lowering.
  (Negative baseVertex that would make an offset negative → unsupported error.)
- Validation WebGL doesn't do: format/shader type mismatch (uint32x4 into a vec4f) is an error like WebGPU's
  pipeline validation (WebGL silently reads garbage). Stride > 255 → unsupported (WebGL 2 cap). BGRA → unsupported.
  `'indirect'` usage, raw GPUBuffers, `pipeline.with(bindGroup)` → unsupported.

Decisions:
- **Matching attributes to inputs by location, through core's `connectAttributesToShader`.** First tried keys from
  the IR: entry-function parameters of `tgpu.vertexFn` are named after the *local binding* (`({ pos: p })` → `p`),
  and unused ones are stripped, so neither names nor order identify the attribute. The location attribute on the
  parameter survives, and `connectAttributesToShader(shell.in, attribs)` gives each attribute its `shaderLocation`
  exactly like the WebGPU path. Plain 'use gpu' vertex functions take one struct whose members *are* the attribute
  keys, so those match by key (`StageIO.key` for vertex inputs). Plumbing: one export line in
  `packages/typegpu/src/internal.ts` (`connectAttributesToShader`).
- **One shared VAO, set up per draw** (enable/pointer/divisor, then disable after the draw) instead of a VAO per
  pipeline: buffers change through `.with()` between draws anyway, and it keeps the root's existing single VAO.
- `with`/`withIndexBuffer` mutate the pipeline and return `this`, like the GL root's `withColorAttachment` already
  did (core's are immutable). Kept consistent with the existing GL pipeline; noted as a divergence.
- Uploads are lazy (on bind, if the version changed) rather than on `write`, so writing several times between draws
  uploads once.

Hurdles / bugs:
- **The TypeGPU plugin names objects after local variables in library source too.** `let view = createView(...)`
  inside `WebGLBufferImpl.as()` got the uniform named `view`, and the user's `const time = root.createUniform()`
  didn't rename it (autonaming only names unnamed objects). 5 uniform snapshots caught it. Fix: no local variable.
- Mock context lacked attribute/element functions and constants; added.

Tests:
- Unit (mock gl), `tests/vertexBuffers.test.ts` (12): "points each vertex input at its attribute, with the layout of its format",
  "uploads a buffer once, and again only after it changed", "starts instance attributes at the first instance, and tells the shader",
  "draws indexed with u16 and u32 indices, from the first index and base vertex", "adds the base vertex to vertex_index",
  "reads 10-10-10-2 attributes as packed normalized integers", "deletes its GL buffers when destroyed, and with the root",
  + 5 error tests.
- Pixel (`e2e.test.ts` › "vertex and index buffers", 4): per-vertex + per-instance attributes with firstInstance
  (`instance_index` = first + i, flat ivec2 from sint16x2, unorm8x4); snorm16x2 / unorm10-10-10-2 / float16x4 / uint8x4;
  indexed u16 with offsetElements + baseVertex and u32 with firstIndex (vertex_index checked against a stored id);
  re-upload after write. All passed on the first replay; a mutation (dropping the base offsets) fails 2 of them.

## Item 2: read-only storage buffers as data textures

What shipped:
- `src/glsl/storageTextures.ts`, `lowerReadonlyStorage(module) → { module, dataTextures, arrayLengths }`, run at the
  start of `flattenGlslStages` and `glslTarget.flatten`.
  - Each `var<storage, read>` the module reaches gets a `texture_2d<u32>` global (RGBA32UI, 16 bytes per texel,
    1024 texels per row, marked with an `[attributeKind, 'webgl_data_texture']` attribute so the flattener doesn't
    add a Y-flip uniform for it).
  - Every load becomes a call to a generated IR function `xLoad(wordOffset: u32) -> T`. Scalars: one word +
    `bitcast`. vec3/vec4: one texel (they're 16-byte aligned) + `.xyz` + bitcast. vec2: two words. Matrices: one
    vector per column at the column stride. Structs: constructor of member loads at member offsets. Fixed arrays:
    a loop into a `var` (they can be large). Generated: `xTexel(t)` (`textureLoad` with `t & 1023`, `t >> 10`) and
    `xWord(w)` (`texel(w >> 2)[w & 3]`).
  - The word offset is folded from the access chain: constant bytes (members, literal indices) + `u32(index) * stride/4`
    per dynamic index; layouts from the same `alignOf`/`sizeOf` the uniform leaf walk uses (now exported).
  - **Pointers become word offsets**: `let p = &buf[i]` (TypeGPU's implicit pointers, e.g. `const p = buf.$[i]`) is
    rewritten to `let p: u32 = <offset>`, and chains rooted at `p` add to it. WGSL's "index evaluated once at the
    let" semantics come for free.
  - `arrayLength`: fixed size → literal; runtime-sized → a `u32` uniform global the root fills from the buffer's
    byte length (`manifest.arrayLengths`).
- Root: `createReadonly`, `buffer.$usage('storage').as('readonly')`; data texture created/uploaded lazily on bind
  (`texImage2D` RGBA32UI, NEAREST filters because integer textures are incomplete with the default mipmap filter),
  re-uploaded after writes (same version counter as vertex buffers).
- Rejected with clear errors: reading storage from raw WGSL functions (text can't be rewritten), storage pointers as
  function params, other address-of storage, f16/bool, loading a whole runtime-sized array.
- Cut: large uniform arrays as data textures (optional; the same pass could take `var<uniform>` with arrays over a
  threshold, by adding them to `findReadonlyStorage`; not done for time).

Decision: **a pre-pass that rewrites the module (IR → IR)** vs logic in the flattener's member/index printing.
- Pre-pass, pros: the output is ordinary IR (valid WGSL even: `textureLoad`, `bitcast`, constructors, a loop),
  so the GLSL flattener needs one line (no flip for marked textures); the generated helpers go through the normal
  naming, tree shaking, per-stage emission and real-compiler checks; pointers are a declaration rewrite (let of ptr
  → let of u32), which in the printer would mean threading "this local is secretly an offset" through `#localNames`
  and the alias machinery; testable on its own (`lowerReadonlyStorage(module).module === module` when unused); reusable
  by any other target without storage buffers.
- Pre-pass, cons: IR nodes are immutable tuples linked by identity, so rewriting a load means rebuilding every node
  on the path from a root to it, and every function that calls a rebuilt function (copy-on-write by reachability).
  Implemented generically: one memoized "does this node reach a lowered buffer" walk, then a rebuild that registers
  the copy before filling it (cycles: raw declarations contain themselves). Identity of untouched nodes (uniforms,
  textures, structs, bind attributes) is preserved, which the root's node→resource map depends on.
- Printer approach, pros: no copying. Cons: the access chain is printed inside-out (`expr(memberKind)` recurses into
  the object first), so the printer would need a look-ahead anyway to compute the offset of the whole chain; and the
  pointer case touches statement printing. Chose the pre-pass.

Hurdles:
- `d.mat` elements in 'use gpu' code are only reachable through `.columns` (TypeGPU rule), fine for the IR side.
- Nothing pixel-level broke: all 3 pixel tests passed on the first replay. A mutation (row width 512 in the shader)
  fails the multi-row test, so they bite.

Tests:
- Unit `tests/storageTextures.test.ts` (6): "rewrites loads into texel fetches, pointers into word offsets" (snapshot,
  compiled for real), "loads whole structs, matrices and arrays, and turns arrayLength into a uniform", "leaves modules
  without read-only storage as they are", "binds the data texture and the array length, and uploads only after writes",
  "rejects them in raw WGSL, which can not be rewritten", "still rejects mutable storage buffers".
- `webglFallback.test.ts`: "throws ... for createReadonly" became "creates read-only storage buffers, which shaders
  read through textures" (edited by hand: createReadonly is now supported).
- Pixel (`e2e.test.ts` › "read-only storage buffers", 3): 3000 structs (vec3f, vec2f, u32 near 2^32, i32, mat2x2f)
  across 15 texture rows read at two windows that cross row boundaries; whole struct with mat3x3f + array<f32,5> +
  vec3u loaded by value and iterated, fixed `arrayLength`; re-upload after write (vec4i incl. -2e9).

## Item 3: map-style compute

### Where things live
- `src/glsl/mapKernel.ts`: `analyzeMapKernel(entry)` (the check, standalone, IR in / `MapKernel` or `MapKernelError` out) and `lowerMapKernel(module, kernel)` (IR → IR).
- `src/glsl/stages.ts` `flattenGlslMapKernel`: analysis → lowering → `lowerReadonlyStorage` → GLSL with a `main()` that writes `uvec4 _texel`.
- `src/buffers.ts`: `beginGpuWrite` / `finishGpuWrite` / `#syncCpu`, the GPU ping-pong and lazy readback.
- `src/tgpuRootWebGL.ts`: `TgpuWebGLComputePipelineImpl` (`dispatchWorkgroups`) and `TgpuWebGLGuardedComputePipelineImpl` (`dispatchThreads`).

### Decisions
- **Analysis on the IR, not on the JS AST or on WGSL text.** The IR has resolved declarations (node identity says "this is that storage var"), types on every expression, and calls point at the callee's `FnDecl`, so an interprocedural walk is just following `callKind[2]`. Alternatives: the tinyest AST, which has neither resolution nor types; regex on WGSL, which is a non-starter.
- **What counts as the index:** `gid.x` / `gid[0]`, `let`/`const` of one, `u32()` of one, and a callee param whose argument is one. Each function is checked once per set of index params (memo key = fn id + param set). That covers `createGuardedComputePipeline((x) => ...)` without special-casing it. Alternative: full value-numbering / SSA-ish dataflow. Overkill for map kernels, and it would accept things like `i + 0u` that nobody writes.
- **Lowering: the written element becomes a private variable.** `buffer[index]` is replaced by `outElement`, which is initialised from a read-only stand-in `outPrevious` (lowered to a data texture by item 2's pass) and packed into the texel after the entry ran. Pointers into the buffer become `ptr<private>`. This keeps WGSL read-after-write semantics for free. Alternative: rewrite each write into a "return value". That needs control-flow restructuring (writes inside ifs and loops, early returns).
- **One fragment per 16-byte texel, 4/2/1 invocations per fragment** (`mapMain(texel)` runs the entry once per lane). Elements of 4, 8 or 16 bytes (vec3 is 16, as in WGSL) map onto the RGBA32UI layout that the read path already uses. So the target texture *is* the next data texture, and nothing is re-uploaded. Alternatives:
  - one invocation per fragment with an R32UI target for f32/u32/i32. That needs a second texture layout, and the read path would need to know which one is current;
  - float render targets. Not bit-exact, and they need EXT_color_buffer_float.
- **Invocations past the dispatch keep the previous value** (the `if (invocation < invocationCount)` guard around the call). Those past the buffer fall in texel padding and are dropped.
- **GPU ping-pong with lazy CPU readback.** After a dispatch the buffer's data texture is swapped with its spare, and the CPU copy is marked stale. `arrayBuffer` became a getter that syncs through `readPixels(RGBA_INTEGER, UNSIGNED_INT)`, so `read`, partial `write`/`patch`, `copyFrom`, uniforms and vertex/index uploads see GPU results without each needing a hook. Alternative: read back after every dispatch. Simpler, but a sync stall per dispatch, and compute → render chains would round-trip through the CPU.
- **Only 1-D:** workgroup size y/z ≠ 1, `dispatchWorkgroups(x, y>1)` and guarded callbacks with >1 parameter throw. 2-D would need a second index (the analysis currently only tracks `.x`).
- Guarded pipelines reuse core's `createGuardedComputeMain` (plumbing export, see below) with a WebGL `vec3u` uniform for the size. The analysis sees the callback as a callee with an index param.

### Plumbing in packages/typegpu/src (logged)
- `packages/typegpu/src/internal.ts`: `export { createGuardedComputeMain } from './core/root/guardedComputeMain.ts';` (one line, next to the `connectAttributesToShader` export from item 1).

### Bugs found by pixel checks
- **Feedback loop on the first dispatch** (`drawArrays: GL error 1282`). `beginGpuWrite` creates the spare texture with `bindTexture` on the *active* unit. The active unit was the last one `ProgramBindings.apply` had bound, which was the program's `outPrevious` sampler. So the program sampled the texture it rendered into. The mock tests can't see this. Fix: make the target before binding the program's textures, so `apply` rebinds every unit the program samples.
- Mutation checks: `<` → `<=` in the invocation guard fails "keeps the elements a dispatch does not reach…". Packing every lane into component 0..k fails all three e2e tests.

### Hurdles
- `console.log` in vitest is swallowed here. I dumped scratch output to a file instead.
- The recording WebGL context can't answer `readPixels`, so `buffer.read()` after a dispatch is unusable in pixel tests (it would read zeros). I added `replay.readBuffer(buffer)`, which records an integer readback of the current data texture and decodes it with `readFromArrayBuffer`. The CPU sync path is tested in the mock instead (`readPixels` mocked to fill the array).
- Error messages printed raw kind numbers (`#258(gid.x)`), because `describeType` only knows a few kinds. Added `typeName` in mapKernel.ts (WGSL spelling: `f32`, `vec2<f32>`, `struct S`, `array<T, N>`).

### Tests
- `tests/mapKernel.test.ts` (8):
  - analysis accepts:
    - "accepts writes at global_invocation_id.x, directly or through lets, calls and pointers";
    - "accepts the callback of a guarded pipeline, and packs 4, 2 or 1 elements into a texel";
  - analysis rejects, with exact messages:
    - "rejects writes and reads of other elements, with the offending expression" (`out[(gid.x + 1u)] = 1f`, `out[gid.y] = 1f`, the read `out[0i]`, `single = f32(gid.x)`);
    - "rejects atomics, barriers, workgroup memory, and more than one written buffer" (+ struct elements, no writes);
  - mock root:
    - "render into a texture laid out like the data texture, which then takes its place" (ping-pong, no re-upload);
    - "reads the data back when the CPU needs it, once" (guarded, partial patch keeps GPU data);
    - "deletes the spare texture and its framebuffer with the buffer";
    - "rejects dispatches and workgroups in more than one dimension".
- `tests/e2e.test.ts` "map-style compute" (3, real WebGL):
  - "computes every element like the CPU does, for scalar and vector elements across rows": f32, vec2f, vec3f, vec4f, u32, i32, vec4u; 2500 elements each; expected = the same `tgpu.fn` called in JS;
  - "keeps the elements a dispatch does not reach, and reads its own element back": partial dispatches, a uniform and a read-only input, two dispatches ping-ponged;
  - "runs guarded pipelines, and render pipelines read what they wrote": compute → render with no CPU round trip.
- Replaced (createMutable is implemented now):
  - webglFallback "creates mutable storage buffers, which map-style compute pipelines write";
  - storageTextures "reads mutable buffers in render pipelines, and rejects writes to them".

## Extra items from the orchestrator

### Flatten state rollback (GLSL mirror of the flattenWgsl fix)
- Bug: `GlslFlattener.nameOf` wrote `state.names` as soon as a declaration was flattened, and `#nameGlobal` / `reserveGlobal` added to `state.takenGlobalNames` directly. A resolve that threw half-way left declarations marked as emitted. The next resolve in the same namespace then referenced them without emitting them: the output was `""` for the regression case.
- Fix: `#names` is staged per flattener, and `GlslFlattener.run(fn)` writes it to `state.names` only on success. Taken global names go through `#takeGlobal`, which records only names it newly added (raw code may spell a name an earlier flattening already took), and `run` deletes them on failure. All three entry points (`glslTarget.flatten`, `flattenGlslStages`, `flattenGlslMapKernel`) run inside `fl.run`.
- Test: flattener.test.ts "namespaces > forgets the names of a resolution that failed half-way". `bump` calls `makeBoid` (which reaches the struct `Boid` and the const `scale`), then throws on `atomicAdd`. Resolving `makeBoid` in the same namespace then gives all three, unsuffixed. Mutation (commit names on failure instead of rolling back) → received `""`.

### Circular dependency
- `storageTextures.ts → flattener.ts → builtins.ts → storageTextures.ts` (builtins needed `isDataTexture`). Moved `DATA_TEXTURE_WIDTH`, `DATA_TEXTURE_ATTRIBUTE` and `isDataTexture` into `glsl/helper.ts` (the leaf module that already broke the earlier flattener/builtins cycle). `pnpm run test:circular-deps` exits 0.

### Lint / format
- Type-aware oxlint (`--max-warnings=0 --report-unused-disable-directives`) on packages/typegpu-gl had 60 warnings:
  - mostly `no-unnecessary-type-assertion`, many in flattener.ts and storageTextures.ts from IR typing changes, fixed with `oxlint --fix`;
  - 5 by hand.
- `oxfmt --check` failed on 45 files; formatted with oxfmt. That moved two `any` casts in vertexBuffers.test.ts away from their disable comments, so I rewrote them as `unknown` casts without disables.
- Now: oxlint 0 warnings / 0 errors, oxfmt clean, tsc clean.
