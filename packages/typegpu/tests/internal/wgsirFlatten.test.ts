import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule, forEachChild, LAYOUT } from '../../src/wgsir/meta.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { withSource } from '../../src/wgsir/source.ts';
import { everything } from './wgsir/everything.ts';
import { hasNaga, naga } from './wgsir/naga.ts';
import * as b from './wgsir/build.ts';

function flatten(module: ir.Module) {
  assertValidModule(module);
  return wgslTarget.flatten(module, createFlattenState()).code;
}

function kindsIn(module: ir.Module): Set<number> {
  const kinds = new Set<number>();
  const seen = new Set<unknown>();
  const stack: ir.IRNode[] = [...module.roots, ...module.directives];
  while (stack.length > 0) {
    const node = stack.pop() as ir.IRNode;
    kinds.add(ir.kindOf(node));
    if (typeof node === 'object' && !seen.has(node)) {
      seen.add(node);
      forEachChild(node, (child) => stack.push(child));
    }
  }
  return kinds;
}

describe('WGSL printer', () => {
  it('prints a module with every kind', () => {
    expect(flatten(everything)).toMatchInlineSnapshot(`
      "enable f16;
      enable dual_source_blending;
      requires pointer_composite_access;
      diagnostic(off, derivative_uniformity);

      struct Light {
        color: vec3f,
      }

      const exposure = 2.0;

      alias Color = vec3f;

      struct FsOut {
        @location(0) @blend_src(0) color: vec4f,
        @location(0) @blend_src(1) blend: vec4f,
      }

      @fragment fn fs(@location(0) @interpolate(perspective, center) uv: vec2f) -> FsOut {
        if (uv.x < 0f) {
          discard;
        }
        return FsOut(vec4f(uv, 0f, 1f), vec4f());
      }

      struct Inner {
        @size(16) a: f32,
        @align(16) b: vec3f,
        h: vec4h,
      }

      struct Particle {
        pos: vec3f,
        inner: Inner,
        weights: array<f32, 4>,
      }

      @group(0) @binding(0) var<storage, read_write> particles: array<Particle>;

      fn bump(p: ptr<function, f32>) -> f32 {
        *p += 1f;
        return *p;
      }

      const PI = 3.141592653589793;

      const SCALE: f32 = 0.5;

      var<private> counter = 0i;

      fn touch() {
        counter += 1i;
      }

      @must_use fn square(x: f32) -> f32 {
        return x * x;
      }

      fn log_1(y: f32) -> f32 {
        return y;
      }

      var<workgroup> hits: atomic<u32>;

      fn twice(a: f32) -> f32 {
        return a * 2.0;
      }

      const magic = 42u;

      @id(0) override blockSize = 64u;

      var<workgroup> tile: array<f32, blockSize>;

      override gain: f32;

      @group(0) @binding(1) var<uniform> light: Light;

      @group(1) @binding(0) var<uniform> fixed: u32;

      var<immediate> pushed: f32;

      var<private> flags: vec3<bool>;

      const BIG = 9007199254740993;

      const MIN_I64 = (-9223372036854775807 - 1);

      var<private> m: mat2x2f;

      var<private> m_1: mat2x3f;

      var<private> m_2: mat2x4f;

      var<private> m_3: mat3x2f;

      var<private> m_4: mat3x3f;

      var<private> m_5: mat3x4f;

      var<private> m_6: mat4x2f;

      var<private> m_7: mat4x3f;

      var<private> m_8: mat4x4f;

      var<private> mh: mat2x2h;

      @group(0) @binding(2) var tex: texture_1d<f32>;

      @group(0) @binding(3) var tex_1: texture_2d<f32>;

      @group(0) @binding(4) var tex_2: texture_2d_array<i32>;

      @group(0) @binding(5) var tex_3: texture_3d<u32>;

      @group(0) @binding(6) var tex_4: texture_cube<f32>;

      @group(0) @binding(7) var tex_5: texture_cube_array<f32>;

      @group(0) @binding(8) var tex_6: texture_multisampled_2d<f32>;

      @group(0) @binding(9) var tex_7: texture_depth_2d;

      @group(0) @binding(10) var tex_8: texture_depth_2d_array;

      @group(0) @binding(11) var tex_9: texture_depth_cube;

      @group(0) @binding(12) var tex_10: texture_depth_cube_array;

      @group(0) @binding(13) var tex_11: texture_depth_multisampled_2d;

      @group(0) @binding(14) var tex_12: texture_external;

      @group(0) @binding(15) var tex_13: texture_storage_1d<rgba8unorm, write>;

      @group(0) @binding(16) var tex_14: texture_storage_2d<r32float, read_write>;

      @group(0) @binding(17) var tex_15: texture_storage_2d_array<rgba8unorm, read>;

      @group(0) @binding(18) var tex_16: texture_storage_3d<rgba16float, write>;

      @group(0) @binding(19) var tex_17: sampler;

      @group(0) @binding(20) var tex_18: sampler_comparison;

      @compute @workgroup_size(blockSize) @diagnostic(off, derivative_uniformity) fn main(@builtin(local_invocation_index) li: u32, @builtin(global_invocation_id) gid: vec3u) {
        // every statement
        let a = particles[gid.x].pos.x;
        var acc: f32;
        var local = 1f;
        const k = 3;
        var n = 0i;
        acc = bump(&local);
        acc += a * PI;
        n++;
        n--;
        if (acc > 1f) {
          acc = -acc;
        } else if (acc < -1f) {
        } else {
          acc *= SCALE;
        }
        switch (n) {
          case 1i, 2i: {
            break;
          }
          case 3i, default: {
          }
        }
        loop {
          if (n > 4i) {
            break;
          }
          n += 1i;
          continuing {
            n++;
            break if n > 10i;
          }
        }
        for (var j = 0i; j < 4i; j++) {
          if (j == 2i) {
            continue;
          }
          acc += f32(j);
        }
        while (n < 20i) {
          n = n + 1i;
        }
        touch();
        _ = square(acc);
        log_1(acc);
        atomicAdd(&hits, 1u);
        _ = n + 1i;
        let bits = bitcast<u32>(acc);
        let r = frexp(acc);
        acc = r.fract;
        const_assert k > 2;
        {
          let scoped = acc;
          _ = twice(scoped);
        }
        acc = twice(acc) + f32(magic);
        acc += f32(bits);
        acc += acc * exposure;
        n = ~n;
        let v2: vec2f = vec2(1, 2);
        let arr: array<f32, 2> = array(1.5, 2.0);
        let zero = mat3x3f();
        let made = Particle(vec3f(1f, 2f, 3f), Inner(0f, vec3f(), vec4h()), array<f32, 4>());
        let ints = 7i;
        n = n + ints;
        n = n - ints;
        n = n * ints;
        n = n / ints;
        n = n % ints;
        n = n & ints;
        n = n | ints;
        n = n ^ ints;
        n = n << 1u;
        n = n >> 1u;
        _ = n == ints;
        _ = n != ints;
        _ = n < ints;
        _ = n <= ints;
        _ = n > ints;
        _ = n >= ints;
        _ = n < ints && !true;
        _ = n < ints || !true;
        tile[0u] = acc * gain;
        acc += f32(0.5h);
        _ = light.color;
        _ = fixed;
        _ = pushed;
        _ = flags.x;
        _ = BIG / 4294967296;
        _ = MIN_I64 / 4294967296;
        _ = m;
        _ = m_1;
        _ = m_2;
        _ = m_3;
        _ = m_4;
        _ = m_5;
        _ = m_6;
        _ = m_7;
        _ = m_8;
        _ = mh;
        return;
      }

      @vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) @interpolate(flat) id: u32) -> @builtin(position) @invariant vec4f {
        return vec4f(f32(vi), f32(id), 0f, 1f);
      }

      const_assert PI > 3;
      "
    `);
  });

  it.skipIf(!hasNaga)('prints valid WGSL for every kind', () => {
    expect(naga(flatten(everything))).toBeUndefined();
  });

  it('reaches every kind but the ones Naga can not validate', () => {
    const reached = kindsIn(everything);
    const missing = Object.keys(LAYOUT)
      .map(Number)
      .filter((kind) => !reached.has(kind));
    // `buffer` isn't WGSL yet, Naga doesn't implement `@diagnostic` on statements
    expect(missing).toStrictEqual([ir.bufferKind, ir.attributedStmtKind]);
  });
});
