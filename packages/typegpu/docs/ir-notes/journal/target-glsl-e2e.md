# GLSL target: pixel checks and MRT (`@typegpu/gl`)

## Harness decision

Options weighed for running real programs:
1. Bundle typegpu + @typegpu/gl into a page and drive `tgpuRootWebGL` in the browser. Needs a bundler step per test run (esbuild/vite with the unplugin for 'use gpu'), slow and fragile.
2. Hand-written WebGL harness in the page fed with GLSL + manifest. Fast, but re-implements the root (leaf setters, flips, framebuffers): bugs in the root would be invisible.
3. **Chosen: record and replay.** The real root runs in Node (vitest, with the unplugin) against a recording `WebGL2RenderingContext` (a Proxy). Every call is logged (handles as ids, typed arrays copied at call time). The log is replayed in Chromium's headless shell (ANGLE/SwiftShader), and `#readTexture`/`#readCanvas` pseudo-calls read pixels back. Queries are answered optimistically in Node (compile OK, framebuffer complete, every uniform location exists) and the replay checks each of them plus `gl.getError()` after every call.
   - Constants and method names come from the browser once per process (no checked-in table).
   - ~0.2-0.3 s per test (one browser launch each).
   - `tests/utils/webglReplay.ts`; `runPage`/`findHeadlessShell` shared with `glslCompiler.ts`.
   - Pixels are returned in WebGPU orientation (y down), using the texture's `needsYFlipWhenSampling` flag to know whether WebGL stored it bottom-up.
   - Tests skip (with a warning) without a headless shell.

## Bugs found by pixel checks

1. **Float render targets were never renderable.** The root didn't enable `EXT_color_buffer_float`, so rgba16float/rgba32float framebuffers are incomplete (36054) on every real implementation. Mock tests answered "complete". Fix: the root asks for `EXT_color_buffer_float` and `EXT_color_buffer_half_float` at construction.
2. **Clip-space depth convention.** WebGPU's clip z is in [0, w], GL's in [-w, w]. A vertex at z=0.5 landed at depth 0.75. Fix: the vertex `main()` remaps `gl_Position.z = 2z - w` after writing outputs. (Snapshots: 8 inline snapshots in glslGenerator/textureSampling gained that line, edited by script, not `-u`.)
3. **Fragment `position` was bottom-up.** `gl_FragCoord.y` counts from the bottom, WGSL `position.y` from the top. Fix: `position` becomes `vec4(gl_FragCoord.x, H - gl_FragCoord.y, gl_FragCoord.zw)` with a `uniform float targetHeight` the root sets per draw (`manifest.targetHeightName`).
4. **Integer `%` with a negative operand.** `-7 % 2` gave `1` on SwiftShader (WGSL: `-1`). GLSL ES 3.00 leaves `%` undefined for negative operands and for a zero divisor, and `/` by zero too. WGSL defines all of them (`x / 0 = x`, `x % 0 = 0`, `INT_MIN / -1 = INT_MIN`, remainder takes the dividend's sign). Fix: `divideInt`/`remainderInt` helpers (int, uint, vectors component-wise), skipped only when the divisor is a literal that makes GLSL well-defined (non-zero, not -1, and never for int `%`). Snapshot "translates % with floating-point arguments…" now has `remainderInt(value, 5)`; edited by hand (the old `(value % 5)` is undefined for negative `value`). The int helper is named `remainderInt` so the float `remainder` keeps its name.
5. **Shifts by 32 or more.** WGSL takes the shift amount modulo 32, GLSL leaves it undefined. Fix: `(a << (s & 31u))` unless the amount is a literal below 32. (SwiftShader happened to mask already; the test pins the semantics for other drivers.)
6. **Compound assignments of lowered operators** (`%=` on floats was emitted as GLSL `%=`, which only exists for integers, so it didn't compile; `/=`, `%=`, `<<=`, `>>=` on integers inherited 4/5). Fix: `x op= y` becomes `x = lowered(x, y)` when the target is a pure place, else an `inout` helper so the target is evaluated once.

## Not GL bugs, found on the way (CPU side of TypeGPU)
- `pack4x8unorm` etc. on the CPU compute in double precision: `0.9 * 255` is `229.4999…` in doubles and `229.5` in f32, so the CPU packs 229 where WGSL (and the GL fallback) packs 230. Test values moved away from x.5.
- No CPU implementation for `extractBits`, `insertBits`, `countOneBits`, `reverseBits`, `firstLeadingBit`, `firstTrailingBit`, `countLeadingZeros`, `countTrailingZeros`, `modf`, `frexp`, `determinant`, `quantizeToF16`, `dot4*Packed`. Those tests compare against a small WGSL-semantics reference written in the test.
- `/` on integers in 'use gpu' TS is float division (JS semantics); integer division only appears in WGSL-string functions, which is where the test exercises it.
7. **`dot` wasn't in the builtins table at all.** Any shader calling `std.dot` (or WGSL `dot`) threw `WebGLFallbackUnsupportedError: 'dot'`. The capability test only grepped for leaks and never called it. Fix: `dot` for float vectors, a helper (sum of products) for integer vectors, which GLSL's `dot` doesn't take. A scan of every `codegenImpl` name in `src/std` against the table found no other gap (subgroup/quad/atomic are deliberately unsupported).
8. **A texture sampled with two samplers threw** ("GLSL combines each texture with a single sampler"). WebGL 2 has sampler objects, so the same texture can sit on two texture units with different samplers. Fix: `fl.sampledTexture(texture, sampler)`; the first sampler pairs with the texture's own uniform, others get an alias uniform (`tex_1`) with its own manifest entry (same node, own sampler, shared flip flag). Test "throws when a texture is sampled by two different samplers" became "samples a texture with two different samplers, on two texture units". Pixel test samples one rendered texture with nearest and linear.
9. **Root: `draw(n, instanceCount)` ignored `instanceCount`** (always `drawArrays`). Fixed while rewriting `draw()` for MRT (`drawArraysInstanced` when > 1); the instancing pixel test pins it (4 instances into 4 columns, flat `u32` varying).
10. **Texel offsets on rendered textures went the wrong way.** Rendered textures are stored bottom-up and sampled with `y → 1 - y`, but the offset wasn't mirrored, so `textureSample(rendered, s, uv, vec2i(0, 1))` read one texel *up*. Offsets must be constant expressions in GLSL, so the lowering picks between two calls on the (uniform) flip flag: `(flip ? textureOffset(t, c, (off * ivec2(1, -1))) : textureOffset(t, c, off))`.

Checked and found right (no change needed): `front_facing` and `cullMode` (CCW front, same as WebGPU without flipping geometry), `discard`, `roundEven` ties, `sign`/`abs` on u32, `quantizeToF16`, `dot4U8Packed`/`dot4I8Packed`, `ldexp`, `trunc`, `frexp`/`modf` (incl. 1e-30, 7e30, negatives), all bit polyfills over edge inputs (0, 1, 0x80000000, 0xffffffff…, counts 0 and 32, offset 32), all packing functions, `select` (float vector via `mix`, int vector helper, scalar ternary), `any`/`all`, struct/array/matrix uniforms incl. re-writes, `d.ref` inout incl. a struct member, arrays of arrays, switch with grouped cases, `continue` in `for`, private vars, const arrays of structs, raw WGSL with `$uses`, `var x: vec3<f32>`, integer vector shifts, blending, instancing.
    - Bug 6 confirmed separately: `float x = 7.5; x %= 2.0;` fails to compile on ANGLE ("cannot convert from 'const float' to 'highp float'").
11. (Own bug, caught by a mock unit test before any pixel test hit it) `#colorAttachments` returned a sparse array for gapped locations (0 and 2), and `.map` skipped the hole, so `drawBuffers` got `[CA0, <hole>, CA2]`. Fixed with `Array.from`.

## Goal 1: MRT, depth, and the rest of the render state in the root

`src/renderTargets.ts` (new) + `TgpuWebGLRenderPipelineImpl.draw()` rewrite:
- `withColorAttachment(single | { [outputKey]: attachment })`, keyed like core (`manifest.fragmentOutputs[].key`, added to `StageIO`). Views: canvas context, render view, sampled view, or the texture itself (level 0, like core's `ColorTextureConstraint & RenderFlag`).
- `withDepthStencilAttachment({ view, depthClearValue, depthLoadOp, depthReadOnly, ... })`. Depth formats added: depth16unorm, depth24plus, depth24plus-stencil8, depth32float (attached at DEPTH/DEPTH_STENCIL_ATTACHMENT, also by `WebGLTextureRenderView`).
- Framebuffer choice: canvas alone → default framebuffer; one texture without depth → the view's own framebuffer (unchanged path, existing tests intact); anything else → one root-owned `ScratchFramebuffer` that re-attaches only what changed and calls `drawBuffers` with `NONE` in the gaps.
- A canvas mixed with textures or depth renders into a root-owned `CanvasStandIn` texture, then `blitFramebuffer`s to the default framebuffer before `transferToImageBitmap`. Alternatives weighed: use the default framebuffer's own depth buffer (fails for user contexts without `depth: true`, and the depth texture never gets written), or reject canvas+depth (it's the most common 3D setup).
- Per-attachment clears via `clearBufferfv(COLOR, location)` / `clearBufferfv(DEPTH, 0)` with masks reset first.
- Pipeline state from the descriptor: `depthStencil` (compare, write, bias → polygonOffset; stencil ops throw unsupported), `primitive.topology`/`cullMode`/`frontFace`, `targets[].blend`/`writeMask` (must be equal across targets: per-draw-buffer state needs OES_draw_buffers_indexed → unsupported), `instanceCount` → `drawArraysInstanced`.
- Unit tests (mock gl, `webglFallback.test.ts` "render targets", 9 tests) + pixel tests (MRT with mixed formats and keys out of location order, gap + canvas + depth32float, frag_depth vs depth test, blending, instancing, culling).

## Pixel-check feature table (tests/e2e.test.ts, 31 tests, all passing)

| Feature | Expected from | Result |
|---|---|---|
| Solid color, 8-bit target | hand (`mix` → 128, 64, 0) | pass |
| Float target (rgba32float) | hand | pass after bug 1 |
| `position` builtin orientation | WebGPU convention (x+0.5, y+0.5 top-down) | pass after bug 3 |
| Canvas presentation orientation | WebGPU convention | pass |
| MRT, 3 targets, mixed 8-bit/float, locations 0/2/1 | hand | pass |
| Canvas + texture (gap at location 1) + depth32float, `position.z` | hand | pass after bug 2 |
| `frag_depth` + depth test across two pipelines | hand (0.125…0.875 vs plane 0.5) | pass after bug 2 |
| `d.ref` → inout, incl. reference to a struct member | CPU (same function) | pass |
| Arrays as args/returns, arrays of arrays, assigning a row | CPU | pass |
| Bool vectors, `select` (float/int/uint/scalar), `any`/`all`/`allEq` | CPU | pass |
| countOneBits, reverseBits, clz, ctz, firstLeadingBit (u/i), firstTrailingBit, vector form | WGSL reference in test | pass |
| extractBits (u/i), insertBits, incl. count 0/32, offset 32 | WGSL reference | pass |
| pack/unpack 4x8unorm/snorm, 2x16unorm/snorm, 4xI8, 4xU8Clamp | CPU | pass (test values moved off x.5, see CPU note) |
| modf, frexp (scalar + vector, 0, 1e-30, 7e30, negatives) | WGSL reference | pass |
| Integer `/`, `%` (negatives, by zero, INT_MIN/-1), shifts ≥ 32 (WGSL fn) | WGSL reference | pass after bugs 4, 5 |
| Float `%` (scalar + vector, negatives) | CPU | pass |
| Matrices: m*v, v*m, columns, transpose, determinant 2/3/4 | CPU / hand | pass |
| switch with grouped cases, continue/break, while, early return | CPU | pass |
| GLSL-reserved names (`texture`, `sample`, `mix`, `output`, `active`, `filter`, `common`) | CPU | pass |
| Compound `%=` float, `%=`/`>>=` int, impure target `a[next()] %= 4` evaluated once | WGSL reference | pass after bug 6 |
| Struct/array/matrix uniform, leaf by leaf, then re-written | CPU (same fn on the data) | pass |
| WGSL-string fn (`var`, `let`, loops, `select`, `array<f32,3>`, `vec3<f32>`, vector shifts, `$uses`) called from TS | hand JS mirror | pass after bug 7 (`dot`) |
| `dot` on vec3f, vec2i, vec4u; `length` | CPU | pass after bug 7 |
| tgpu.const arrays of structs, privateVar | hand | pass |
| Sampling uploaded + rendered textures, textureLoad, textureDimensions, linear filter, two samplers on one texture | hand | pass after bug 8 |
| Texel offsets on rendered vs uploaded textures (`textureSample`, `textureSampleLevel`) | hand | pass after bug 10 |
| Instancing (`instance_index`, flat u32 varying, f32 varying) | hand | pass (bug 9) |
| Blending (src-alpha / one-minus-src-alpha) | hand, ±2/255 | pass |
| front_facing, cullMode back, discard | WebGPU convention | pass |
| round (ties to even), sign/abs on u32 and i32, clamp, saturate, step, smoothstep, fma, fract, atan2, exp2/log2 | CPU | pass |
| trunc, quantizeToF16, ldexp, dot4U8Packed, dot4I8Packed | JS reference (`Math.f16round`) | pass |

Tolerances: integer-valued results are compared exactly (u32s as two 16-bit halves in a float target); floats at 1e-5 relative (1e-6/1e-7 where exact); 8-bit targets exactly when the value is a clean byte, ±2/255 for blending.

## Test counts

- `pnpm vitest run --project='!browser' packages/typegpu-gl packages/typegpu-three`: **252 passed, 2 skipped** (was 210 / 2). +31 pixel tests, +9 render-target unit tests, +1 rewritten sampler-pairing test, + whatever the concurrent agent added (dualGlOptions).
- Without a headless shell: e2e.test.ts reports 31 skipped and prints a WARNING line (via `process.stderr.write`, because vitest drops `console.warn` from a file whose tests are all skipped).
- `tsc --noEmit -p packages/typegpu-gl/tsconfig.json`: clean. `oxlint packages/typegpu-gl`: 0 warnings, 0 errors.

## Snapshot edits (by hand, no `-u`)
- 8 vertex-stage snapshots (glslGenerator ×6, textureSampling ×2) gained `gl_Position.z = ((2.0 * gl_Position.z) - gl_Position.w);` (bug 2).
- "translates % with floating-point arguments…": `(value % 5)` → `remainderInt(value, 5)` plus the helper (bug 4).
- "quotes texture features in error messages exactly once": the supported-format list now includes the depth formats.

## Plumbing in packages/typegpu
None.

## Concurrency notes
- Another agent edited `packages/typegpu-gl` at the same time (moved `Helper`/`unsupported` to `src/glsl/helper.ts`, restored `dualGlOptions`). Our edits didn't overlap; re-ran everything after noticing.

## What the fallback still can't do, and whether the IR makes it feasible

| Missing | Feasible through the IR? | Sketch |
|---|---|---|
| Compute pipelines | Yes, for "map"-shaped kernels | Flatten the compute entry as a fragment stage: one fragment per invocation over a W×H float/int render target (or several via MRT), `global_invocation_id` = `gl_FragCoord.xy` (+ `vertex`-less fullscreen triangle). Outputs must be expressible as "each invocation writes its own element"; the IR shows the stores, so the flattener can check that every storage write's index is the invocation id and reject scatter. Alternative: transform feedback (vertex shader + `RASTERIZER_DISCARD`), one vertex per invocation, outputs captured into buffers: no texture size limits, 1D natural, also gather-only. Workgroup memory, barriers and atomics remain impossible. |
| Storage buffers (read-only) | Yes | Lower `var<storage, read>` to a texture (RGBA32F/R32UI `texelFetch`) or a UBO for small ones. The IR's typed loads (`indexKind`/`memberKind` on the buffer) give the element path, so the flattener rewrites each load into texel fetches + bitcasts by layout (the same leaf/offset walk as uniforms). |
| Storage buffers (read-write) | Partially | Only via the compute-as-fragment/transform-feedback route above (writes become outputs, ping-pong between two textures/buffers for read-after-write across dispatches). Arbitrary scatter writes: no. |
| Vertex buffers / `attribs` | Yes, and simple | The manifest already lists `vertexInputs` with locations and types; the root needs `createBuffer` with `vertex` usage → `vertexAttribPointer`/`vertexAttribIPointer` + divisor for instance step mode. No IR work. |
| Index buffers, `drawIndexed`, indirect | Indexed yes, indirect no | `drawElementsInstanced`; indirect needs a CPU readback. |
| `firstInstance`, `instance_index` with base | With `WEBGL_draw_instanced_base_vertex_base_instance` only | Or add the base as a uniform added to `gl_InstanceID` in the stage lowering (IR-level: the builtin input is one place). |
| Flat varyings from the first vertex | Without `WEBGL_provoking_vertex`, no | Already warns. |
| Stencil | Yes | Map `GPUDepthStencilState.stencil*` + `withStencilReference` onto `stencilFuncSeparate`/`stencilOpSeparate`; root work only. |
| Per-target blend/write mask | With `OES_draw_buffers_indexed` | `blendFuncSeparateiOES` etc. |
| `clip_distances` | With `WEBGL_clip_cull_distance` (SwiftShader has it) | Stage lowering maps the builtin output to `gl_ClipDistance[i]` and adds `#extension GL_ANGLE_clip_cull_distance : require`. |
| `linear` interpolation | With `NV_shader_noperspective_interpolation` (SwiftShader has it) | `noperspective` qualifier behind the extension. |
| Depth/comparison sampling, `texture_depth_2d`, cube/3D/array views in the root | Yes | The flattener already lowers the calls (`texture()` on `sampler2DShadow` would need the comparison sampler mode: `TEXTURE_COMPARE_MODE` on the sampler object); the root restricts views to `texture_2d`. Root work. |
| Storage textures, `textureStore` | Only as render targets | A `textureStore(t, id, v)` where `id` is the invocation id is the compute-as-fragment case above. |
| Workgroup vars, barriers, atomics, subgroups | No | No GLSL ES 3.00 equivalent. |
| `console.log` | Possibly | Compute-as-fragment could write log records to an extra MRT output; low value. |
| f16 | Partly | `mediump` is not a guarantee of f16 semantics; `quantizeToF16` already emulates rounding. |
