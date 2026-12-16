import { describe, expect, vi } from 'vitest';
import { common, d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { findRawNodes } from '../utils/rawNodes.ts';

/**
 * Raw nodes hold code the user wrote in WGSL, and only the WGSL flattener can print them as is
 * (every other target has to parse them first). Code that TypeGPU generates itself, for programs
 * that don't contain any user-written WGSL, has to be fully structured.
 */
function rawNodesOf(items: Parameters<(typeof tgpu)['~unstable']['resolveToIR']>[0]) {
  const module = tgpu['~unstable'].resolveToIR(items as never);
  return findRawNodes(module).map(({ path, text }) => `${path}: ${text}`);
}

describe('IR purity', () => {
  it('finds raw nodes in user-written WGSL (sanity check of the walker)', () => {
    const add = tgpu.fn([d.f32, d.f32], d.f32)`(a: f32, b: f32) -> f32 { return a + b; }`;
    const main = tgpu.fn([], d.f32)(() => add(1, 2));

    expect(rawNodesOf([main])).toStrictEqual([
      "fnKind 'main' > blockKind > returnKind > callKind > rawDeclKind 'add': fn $(a: f32, b: f32) -> f32 { return a + b; }",
    ]);
  });

  it('math, vectors and comparisons', () => {
    const shade = (n: d.v3f, l: d.v3f, t: number) => {
      'use gpu';
      const diffuse = std.max(std.dot(std.normalize(n), std.normalize(l)), 0, t);
      const reflected = std.reflect(std.neg(l), n);
      const mixed = std.mix(d.vec3f(0.1), d.vec3f(1), std.clamp(diffuse, 0, 1));
      const swz = mixed.zyx.mul(std.sin(t)).add(std.cos(t));
      const close = std.isCloseTo(diffuse, 0.5) || std.isCloseTo(mixed, d.vec3f(0.5));
      const len = std.length(std.cross(reflected, swz));
      const picked = std.select(d.vec3f(1), swz, close && !std.allEq(n, l));
      return std.pow(len, 2) + picked.x + std.atan2(t, 1) + d.f32(d.u32(t) % 3);
    };

    const main = tgpu.fn([d.vec3f, d.vec3f, d.f32], d.f32)(shade);

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('matrices, including the rotation helpers', () => {
    const transform = (angle: number, offset: d.v3f) => {
      'use gpu';
      let m = d.mat4x4f.identity();
      m = std.rotateX4(m, angle);
      m = std.rotateY4(m, -angle);
      m = std.rotateZ4(m, angle * 2);
      m = std.translate4(m, offset);
      m = std.scale4(m, d.vec3f(2));
      const r = d.mat4x4f.rotationX(angle).mul(d.mat4x4f.rotationY(angle));
      const t = d.mat4x4f.translation(offset).mul(d.mat4x4f.scaling(offset));
      const m3 = d.mat3x3f(d.vec3f(1), d.vec3f(2), d.vec3f(3));
      return m.mul(r).mul(t).mul(d.vec4f(m3.columns[0], 1));
    };

    const main = tgpu.fn([d.f32, d.vec3f], d.vec4f)(transform);

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('atomics, barriers and workgroup variables', () => {
    const layout = tgpu.bindGroupLayout({
      counter: { storage: d.atomic(d.u32), access: 'mutable' },
      bins: { storage: d.arrayOf(d.atomic(d.i32), 16), access: 'mutable' },
    });
    const shared = tgpu.workgroupVar(d.u32);

    const main = tgpu.computeFn({ workgroupSize: [16], in: { lid: d.builtin.localInvocationId } })(
      ({ lid }) => {
        if (lid.x === 0) {
          shared.$ = std.atomicLoad(layout.$.counter);
        }
        std.workgroupBarrier();
        const value = std.workgroupUniformLoad(shared.$);
        std.atomicAdd(layout.$.counter, value);
        std.atomicStore(layout.$.counter, 0);
        std.atomicMax(layout.$.bins[lid.x]!, d.i32(value));
        std.atomicCompareExchangeWeak(layout.$.bins[0]!, 1, 2);
        std.storageBarrier();
      },
    );

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('buffers, buffer views and array lengths', ({ root }) => {
    const Header = d.struct({ indexCount: d.u32, vertexCount: d.u32 });
    const layout = tgpu.bindGroupLayout({
      mesh: { storage: d.buffer() },
      values: { storage: d.arrayOf(d.f32), access: 'mutable' },
    });
    const params = root.createUniform(d.struct({ scale: d.f32, count: d.u32 }));
    const readonly = root.createReadonly(d.arrayOf(d.vec2f, 8));
    const scratch = root.createMutable(d.buffer(64));

    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const header = std.bufferView(Header, layout.$.mesh, 0);
      const indices = std.bufferArrayView(
        d.arrayOf(d.u32),
        layout.$.mesh,
        8,
        header.indexCount * 4,
      );
      let sum = d.f32(0);
      for (const index of indices) {
        sum += d.f32(index) * params.$.scale;
      }
      for (let i = d.u32(0); i < layout.$.values.length; i++) {
        layout.$.values[i] = sum;
      }
      const word = std.bufferView(d.u32, scratch.$, 0);
      word.$ = std.bufferLength(layout.$.mesh) + std.arrayLength(layout.$.values);
      sum += readonly.$[params.$.count]!.x + d.f32(readonly.$.length);
    });

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('textures and samplers', () => {
    const layout = tgpu.bindGroupLayout({
      tex: { texture: d.texture2d(d.f32) },
      samp: { sampler: 'filtering' },
      out: { storageTexture: d.textureStorage2d('rgba8unorm', 'write-only') },
      depth: { texture: d.textureDepth2d() },
    });

    const main = tgpu.computeFn({
      workgroupSize: [8, 8],
      in: { gid: d.builtin.globalInvocationId },
    })(({ gid }) => {
      const size = std.textureDimensions(layout.$.tex);
      const uv = d.vec2f(gid.xy).div(d.vec2f(size));
      const color = std.textureSampleLevel(layout.$.tex, layout.$.samp, uv, 0);
      const texel = std.textureLoad(layout.$.tex, d.vec2i(gid.xy), 0);
      const depth = std.textureLoad(layout.$.depth, d.vec2i(gid.xy), 0);
      std.textureStore(layout.$.out, gid.xy, color.add(texel).mul(depth));
    });

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('pointers and refs', () => {
    const Particle = d.struct({ pos: d.vec3f, vel: d.vec3f });
    const particles = tgpu.privateVar(d.arrayOf(Particle, 4));

    const advance = (p: d.ref<d.Infer<typeof Particle>>, dt: number) => {
      'use gpu';
      p.$.pos += p.$.vel * dt;
    };

    const bump = tgpu.fn([d.ptrFn(d.vec2f)])((value) => {
      value.$.x += 1;
    });

    const main = () => {
      'use gpu';
      const local = d.ref(d.vec2f());
      bump(local);
      let counter = d.vec2f(2);
      bump(d.ref(counter));
      const particle = particles.$[1]!;
      advance(d.ref(particle), local.$.x + counter.y);
      particles.$[2]!.pos.x = -particles.$[3]!.pos.y;
    };

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('control flow: loops, unroll, switch, comptime statements', () => {
    const Item = d.struct({ weight: d.f32, kind: d.u32 });
    const items = tgpu.const(d.arrayOf(Item, 3), [
      Item({ weight: 1, kind: 0 }),
      Item({ weight: 2, kind: 1 }),
      Item({ weight: 3, kind: 2 }),
    ]);

    const body = (seed: number) => {
      'use gpu';
      let total = d.f32(0);
      for (const item of items.$) {
        switch (item.kind) {
          case 0:
            total += item.weight;
            break;
          case 1: {
            total -= item.weight;
            break;
          }
          default:
            total *= 2;
        }
      }
      for (const v of tgpu.unroll([d.vec2f(1), d.vec2f(2)])) {
        total += v.x;
      }
      let i = d.i32(seed);
      while (i > 0) {
        i -= 1;
        if (i === 3) {
          continue;
        }
        if (i < -10) {
          break;
        }
      }
      for (let j = 0; j < 4; j++) {
        total = -total;
      }
      // A comptime-known expression statement
      d.arrayOf(d.i32, 1)()[0];
      return total;
    };
    const main = tgpu.fn([d.i32], d.f32)(body);

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('structs, arrays, slots and accessors', () => {
    const Light = d.struct({ dir: d.vec3f, color: d.vec4f });
    const lightsSlot = tgpu.accessor(d.arrayOf(Light, 2));
    const gain = tgpu.accessor(d.f32, 2);
    const tintSlot = tgpu.slot(d.vec3f(1, 0, 0));

    const lighting = (n: d.v3f) => {
      'use gpu';
      const lights = lightsSlot.$;
      let acc = d.vec3f();
      for (let i = 0; i < 2; i++) {
        const light = Light(lights[i]!);
        acc += light.color.xyz * std.max(std.dot(n, light.dir), 0) * gain.$;
      }
      const copy = [d.vec3f(acc), tintSlot.$];
      return copy[0]!.add(copy[1]!);
    };

    const main = tgpu
      .fn(
        [],
        d.vec3f,
      )(() => lighting(d.vec3f(0, 1, 0)))
      .with(lightsSlot, [
        Light({ dir: d.vec3f(0, 1, 0), color: d.vec4f(1) }),
        Light({ dir: d.vec3f(1, 0, 0), color: d.vec4f(0.5) }),
      ]);

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('guarded compute pipelines and common.fullScreenTriangle', ({ root }) => {
    const data = root.createMutable(d.arrayOf(d.u32, 8));
    const guarded = root.createGuardedComputePipeline((x: number, y: number) => {
      'use gpu';
      data.$[x] = y;
    });
    const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) =>
      d.vec4f(uv, 0, 1),
    );
    const render = root.createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment,
      targets: { format: 'rgba8unorm' },
    });

    expect(rawNodesOf([guarded.pipeline])).toStrictEqual([]);
    expect(rawNodesOf([render])).toStrictEqual([]);
  });

  it('console.log outside of a pipeline', () => {
    using _ = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const main = () => {
      'use gpu';
      console.log(d.u32(1));
    };

    expect(rawNodesOf([main])).toStrictEqual([]);
  });

  it('console.log in a pipeline', ({ root }) => {
    const Data = d.struct({ a: d.f32, b: d.arrayOf(d.vec2u, 2) });
    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      console.log('values:', d.u32(1), d.vec3f(1, 2, 3), d.mat2x2f(), Data());
    });
    const pipeline = root.createComputePipeline({ compute: main });

    expect(rawNodesOf([pipeline])).toStrictEqual([]);
  });
});
