# @typegpu/three on the linker, in a real renderer

> Agent report, as delivered, for the first combined version at `9099c3484` plus its own fix. The name collision listed as not fixed was fixed afterwards with `reservedNames`.

Branch `ir-linker-three-render` (from `9099c3484`), head `933bac4b9`. Three r181, headless system Chrome 159 on macOS, WebGPU, and WebGL 2 through `forceWebGL: true`.

Tags: **[run]** I ran it and saw the result. **[read]** I read it in code or in the output. **[inferred]** My conclusion, not checked directly.

## Setup

- [run] The app was kept in the session's scratch folder and is not in the repository. `vite.config.mjs` aliases `typegpu`, `@typegpu/three`, `@typegpu/gl` and `@typegpu/noise` to `packages/*/src` in the worktree. It runs `unplugin-typegpu/vite` from source through jiti, the way the package's vitest config does. `three` comes from the repo's `node_modules`.
- [run] `run.mjs` starts Vite on a free port and launches Chrome with the flags from the brief. It opens one fresh page per case and backend, and stops Vite by its pid when it's done. All non-localhost requests are aborted. None were made (`blocked requests: 0` on every run).
- [run] Errors are collected from several places: `uncapturederror`, validation error scopes around `createShaderModule` and the `create*Pipeline` calls, `getCompilationInfo`, the GLSL `COMPILE_STATUS`/`LINK_STATUS`, `console.error`/`console.warn` with stacks (this catches Three's `error()`/`warn()`), page errors and unhandled rejections. Every shader Chrome compiled is saved in `out/<old|new>/<name>.<backend>.shaders.txt`.
- [run] **Old** means `packages/typegpu-three/src/typegpu-node.ts` from `typegpu-ir-scaffold` (copy in `old/`), swapped in by a Vite resolve hook, with the rest of this branch unchanged. It built against the new core, so I didn't need a second worktree.
- Re-run: `node run.mjs cases|examples [--old] [--only a,b] [--backend webgpu|webgl]`, `node diff.mjs new old`.

## Results

**New** is the branch head, with the fix below. "✗ at 9099c34" means it failed before the fix. All results are [run].

| Case | WGSL old | WGSL new | GLSL old | GLSL new |
|---|---|---|---|---|
| s01 inspect A, build B | ✗ ¹ | ✓ | ✗ ¹ | ✓ |
| s02 then expose H, then A | ✗ ² | ✓ | ✗ ² | ✓ |
| s03 reverse order | ✗ ² | ✓ | ✗ ² | ✓ |
| s04 same fn twice, 1 and 2 nodes | ✓ | ✓ | ✓ | ✓ |
| s05 helper in vertex and fragment | ✗ ¹ | ✓ | ✗ ¹ | ✓ |
| s06 second builder (two materials) | ✓ | ✓ | ✓ | ✓ |
| s07 bridge before every caller (B in an untaken branch, then A) | ✗ ³ | ✓ | ✗ ³ | ✓ |
| s08 bridge of a helper reached while inspecting | ✗ ¹ | ✓ | ✗ ¹ | ✓ |
| s09 nested toTSL, inner first | ✓ | ✓ | ✓ | ✓ |
| s10 nested toTSL, outer reached H first | ✓ | ✓ | ✓ | ✓ |
| s11 failed nested describe, caught | ✓ | ✓ | ✓ | ✓ |
| s12 void fn as a statement (on a TSL stack) | ✗ ⁴ | ✓ (✗ at 9099c34) | ✗ ⁴ | ✓ (✗ at 9099c34) |
| s15 std helper shared by two fns | ✓ ⁵ | ✓ | ✓ ⁵ | ✓ |
| s16 fromTSL: uniform, uv().x, varying | ✓ | ✓ | ✓ | ✓ |
| s17 names like Three's globals (extra) | ✗ ⁶ | ✗ ⁶ | ✗ ⁶ | ✗ ⁶ |
| c2a `positionNode` in Three's POSITION sub-build | ✗ ¹ | ✓ | ✗ ¹ | ✓ |
| c2b `Fn().once(['XYZ'])` under `subBuild`, plus same node outside | ✓ | ✓ | ✓ | ✓ |
| attractors | ✓ | ✓ | ✗ ⁷ | ✗ ⁷ |
| compute-cloth | ✓ | ✓ | ✗ ⁷ | ✗ ⁷ |
| compute-geometry | ✓ | ✓ | ✗ ⁷ | ✗ ⁷ |
| compute-particles | ✓ | ✓ | ✗ ⁷ | ✗ ⁷ |
| compute-particles-snow | ✓ | ✓ | ✗ ⁷ | ✗ ⁷ |
| simple | ✓ | ✓ | ✓ | ✓ |
| test-reused-functions | ✓ | ✓ | ✓ | ✓ |
| texture-access | ✓ | ✓ | ✓ | ✓ |
| varyings | ✓ | ✓ | ✓ | ✓ |

How a case passes:

- **s/c rows:** an 8×8 render target is read back. Every pixel must be within 2/255 of the hand-computed colour: bridged x = 0.25, A = 1.25, B = 2.25, values divided by 4. s16 is per column. Also: no errors, and each listed TypeGPU declaration appears exactly once per stage, before its first use. Some cases also check that a declaration is absent. Any name declared twice in a shader fails the case.
- **Examples:** 90 frames with fake time and a seeded `Math.random`. No compile, link, validation or console errors. The frame is not blank. A screenshot is saved in `out/<old|new>/<example>.<backend>.png`.

Failures:

1. The old integration omits `S`/`H` from the shader when a node is inspected before the node that installs them is built. WGSL: `unresolved call target 'H'`. GLSL: `'H' : no matching overloaded function found`. Nothing is drawn. [run]
2. Old WGSL renders correctly, but `H` is declared after `A`/`B` use it. WGSL allows that, but it fails the declared-before-use check. In GLSL that is a compile error (`'H' : no matching overloaded function`). [run]
3. Old: A's bridge assignment only happens inside the branch that is not taken, so A reads 0. Got 64/255, want 80/255. The new integration assigns it again before A's call; the shader text shows it. [run]
4. `toTSL(V).toStack()` in an `Fn`: the call `V()` was never emitted, so the variable V writes stays 0. This happened in both old and new, and is fixed now (see Fixes). [run]
5. Both render correctly. Old GLSL declares the same helper twice, as `select_1` and `select_2`. New declares it once. [read, in the shader dumps]
6. Not fixed. A TypeGPU declaration named like a global Three declares in the same shader collides with it. WGSL: `redeclaration of 'object'`, `redeclaration of 'output'`. GLSL: `'fragColor' : redefinition`. The same happens in old. [run]
7. WebGL only, and the same in old and new. The TypeGPU compute code indexes storage buffers (`nodeVarying0[instanceIndex] = …`), but Three's WebGL fallback exposes a storage buffer in a compute pass as a single per-vertex transform-feedback varying. So the GLSL fails to compile (`dimension mismatch`, `left of '[' is not of type array`). After that, every frame logs `INVALID_OPERATION: useProgram: program not valid`. Only the non-compute parts of the scene draw. Not a linker issue. [run, read]

Old against new for the docs examples:

- [run] All 18 screenshots (9 examples × 2 backends) are **pixel-identical** between old and new at frame 90 (`node diff.mjs new old`: mean abs diff 0, 100% identical).
- [read] The assembled shader texts differ only in blank lines, and in the order of two bridge assignments inside one flow block. compute-geometry has `var_2 = …; var_1 = instanceIndex;` where old has the reverse.
- [run] The examples' shaders have no duplicated declaration and no TypeGPU name used before its declaration, in either variant (`out/scan.mjs`).

## Assembled shader, one case per backend (s05, new) [run]

WGSL, from `out/new/s05-second-stage.webgpu.shaders.txt`, with Three's header cut:

```wgsl
// vertex
struct S {
  v: f32,
}
var<private> var_1: f32;
fn H() -> S {
  return S(var_1);
}
fn A() -> f32 {
  return (H().v + 1f);
}
@vertex
fn main( @location( 0 ) position : vec3<f32> ) -> VaryingsStruct {
	var nodeVar0 : f32;
	nodeVar0 = ( object.nodeUniform0 * 2.0 );
	var_1 = nodeVar0;
	varyings.nodeVarying0 = A();
	var_1 = nodeVar0;
	varyings.Vertex = vec4<f32>(position.xy * (A() / 1.25), 0.0, 1.0);
	return varyings;
}

// fragment
struct S {
  v: f32,
}
var<private> var_1: f32;
fn H() -> S {
  return S(var_1);
}
fn B() -> f32 {
  return (H().v + 2f);
}
@fragment
fn main( @location( 0 ) nodeVarying0 : f32 ) -> OutputStruct {
	var nodeVar1 : f32;
	nodeVar1 = ( object.nodeUniform1 * 2.0 );
	var_1 = nodeVar1;
	output.color = vec4<f32>( ( nodeVarying0 / 4.0 ), ( B() / 4.0 ), 0.0, 1.0 );
	return output;
}
```

GLSL, from `out/new/s05-second-stage.webgl.shaders.txt`:

```glsl
// vertex
float var_1;
struct S {
  float v;
};
S H() {
  return S(var_1);
}
float A() {
  return (H().v + 1.0);
}
void main() {
	float nodeVar0;
	nodeVar0 = ( v_nodeUniform0 * 2.0 );
	var_1 = nodeVar0;
	nodeVarying0 = A();
	var_1 = nodeVar0;
	gl_Position = vec4(position.xy * (A() / 1.25), 0.0, 1.0);
	gl_PointSize = 1.0;
}

// fragment
float var_1;
struct S {
  float v;
};
S H() {
  return S(var_1);
}
float B() {
  return (H().v + 2.0);
}
void main() {
	float nodeVar1;
	nodeVar1 = ( f_nodeUniform1 * 2.0 );
	var_1 = nodeVar1;
	fragColor = vec4( ( nodeVarying0 / 4.0 ), ( B() / 4.0 ), 0.0, 1.0 );
}
```

## Cost [run]

This is the prototype's micro-bench with mocked builders (`bench/zz-three-bench.test.ts`). It timed the analysis and generation passes separately, with N `toTSL` nodes sharing h0 → h1 → h2. 60 iterations per run, old and new alternating, the first 10 dropped. The table shows the median of 3 vitest runs, with the range in brackets, in ms.

| backend | N | analyze old | analyze new | generate old | generate new | codes old / new (B) |
|---|---|---|---|---|---|---|
| WGSL | 1 | 0.088 (0.080–0.154) | 0.089 (0.082–0.157) | 0.108 (0.097–0.178) | 0.136 (0.117–0.200) | 240 / 233 |
| WGSL | 8 | 0.194 (0.169–0.279) | 0.196 (0.156–0.281) | 0.241 (0.198–0.314) | 0.263 (0.205–0.343) | 597 / 590 |
| WGSL | 32 | 0.510 (0.494–0.577) | 0.509 (0.499–0.565) | 0.618 (0.596–0.681) | 0.632 (0.613–0.728) | 1888 / 1880 |
| GLSL | 1 | 0.059 (0.056–0.065) | 0.060 (0.060–0.072) | 0.073 (0.072–0.081) | 0.084 (0.083–0.093) | 216 / 209 |
| GLSL | 8 | 0.183 (0.177–0.210) | 0.182 (0.180–0.203) | 0.238 (0.230–0.267) | 0.223 (0.220–0.251) | 559 / 552 |
| GLSL | 32 | 0.624 (0.591–0.770) | 0.609 (0.587–0.748) | 0.822 (0.791–1.018) | 0.742 (0.696–0.932) | 1802 / 1794 |

- Analysis is now level with old at every N: 0.51 against 0.51 ms at N=32 WGSL. The prototype's 0.45 → 0.77 regression is gone.
- Generation is 2 to 25% slower in WGSL, most at N=1, where it costs about +0.02 ms.
- GLSL generation is about 10% faster at N=8 and N=32, and slower at N=1.

## Fixes

- `fcf62bc31` fix(@typegpu/three): Call void toTSL functions as statements. [run]
  - Problem: `TgpuFnNode.generate` returned `V()` as a value snippet. Three's `StackNode` builds its nodes with output `'void'` and drops their snippets, so `toTSL(V).toStack()` inside an `Fn` never called V.
  - Fix: a void function now adds its call to the flow and returns `''`, like Three's void `ExpressionNode`. `ComputeNode` skips empty snippets, so compute is unchanged: the compute shaders' text and the screenshots are identical to old.
  - Tests in `installation.test.ts`: a `StackNode` test, and the void test now checks the flow. Both were red before the fix and green after. Package tests: 55 pass, plus 2 expected failures. `tsc`, oxlint and oxfmt are clean.

## Bugs found, not fixed

- **TypeGPU names can redeclare Three's** (s17). The failing test is in `933bac4b9`, as `it.fails` in `installation.test.ts`, "names next to Three". [run]
  - **Input:** `tgpu.fn([], d.f32)(…).$name('main')` writing `tgpu.privateVar(d.f32).$name('output')`, used through `toTSL` in a material. In the browser case, also helpers named `object` and `fragColor`.
  - **Actual:** the linker emits `fn main`, `var<private> output`, `fn object`, `float fragColor;` next to Three's own `main`, `output`, `object` and `fragColor`. The shader doesn't compile on either backend. Old does the same.
  - **Expected:** TypeGPU declarations get names that are free in the assembled shader, for example `main_1`.
  - **Cause** [read/inferred]: `TgpuLinkOptions` in `packages/typegpu/src/core/resolve/link.ts` has no way to reserve host names. The namespace knows the target's reserved words (GLSL `sample` becomes `sample_1`), but not Three's identifiers. In the dumps, Three declares these at module scope:
    - WGSL: `main`, `output`/`OutputStruct`, `object`/`objectStruct`, `render`/`renderStruct`, `varyings`/`VaryingsStruct`, `instanceIndex`, `NodeBuffer_N`, `nodeUniformN`.
    - GLSL: `fragColor`, `positionLocal`, `nodeVaryingN`, `v_*`.

    Unplugin names declarations after their variables, so `const output = …` or `const main = …` is enough to hit this [inferred].
  - **Possible fixes** [inferred]: a linker option to reserve names; or, in the integration, describing placeholder declarations with those names first in each `StageCatalogue`. The second only covers a fixed list.
- **Compute examples don't work on the WebGL backend** (footnote 7). This is pre-existing, identical in old, and comes from how `fromTSL` storage buffers map onto Three's transform-feedback compute. It isn't in the linker or in the port. [run]

## Not verified

- Other GPUs, browsers and operating systems. Only Chrome 159, headless, on this Mac with ANGLE/Metal for WebGL.
- Three versions other than r181.
- The docs examples' interactive controls (`controls` exports), resizing and `onCleanup`.
- More than 90 frames. Animated examples are compared at one fixed fake time.
- compute-cloth with its real HDR environment: no network, so a stand-in `UltraHDRLoader` returns a gradient (`app/shim-ultrahdr.js`). The cloth simulation is unaffected [inferred].
- Real WebGPU compilation of every scenario on unusual node types: storage textures, workgroup arrays (only through the examples), struct arrays.
- Timing inside the real renderer. The cost table uses mocked builders, the same as the prototype.
- Scenario 14 of `installation.test.ts` (simulated `subBuilds`). c2a and c2b replace it with Three's real sub-builds.
- Scenario 13 (snapshot): s02 builds the same order.
