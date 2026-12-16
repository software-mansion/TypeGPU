import { describe, expect, vi } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { lowerReadonlyStorage } from '../src/glsl/storageTextures.ts';
import { resolveGlsl } from './utils/glslCompiler.ts';
import { it } from './utils/extendedTest.ts';

const Boid = d.struct({ pos: d.vec3f, vel: d.vec2f, id: d.u32, m: d.mat3x3f });

const fullscreen = ({ $vertexIndex: i }: { $vertexIndex: number }) => {
  'use gpu';
  const pos = [d.vec2f(-1, -1), d.vec2f(3, -1), d.vec2f(-1, 3)];
  return { $position: d.vec4f(pos[i] as d.v2f, 0, 1) };
};

describe('read-only storage buffers as data textures', () => {
  it('rewrites loads into texel fetches, pointers into word offsets', ({ gl }) => {
    const root = initWithGL({ gl });
    const boids = root.createReadonly(d.arrayOf(Boid, 4));
    const fragment = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })(({
      position,
    }) => {
      'use gpu';
      const i = d.u32(position.x);
      // An implicit pointer into the buffer
      const boid = boids.$[i] as d.Infer<typeof Boid>;
      return d.vec4f(
        boid.pos.x + (boids.$[i + 1] as d.Infer<typeof Boid>).vel.y,
        d.f32(boid.id),
        (boids.$[0] as d.Infer<typeof Boid>).m.columns[1].z,
        1,
      );
    });

    expect(resolveGlsl([fragment]).fragment).toMatchInlineSnapshot(`
      "#version 300 es
      precision highp float;
      precision highp int;

      uniform highp usampler2D boids;

      uvec4 boidsTexel(uint texel) {
        return texelFetch(boids, ivec2(int((texel & 1023u)), int((texel >> 10u))), 0);
      }

      vec3 boidsLoad(uint offset) {
        return uintBitsToFloat(boidsTexel((offset >> 2u)).xyz);
      }

      uint boidsWord(uint word) {
        uvec4 texel = boidsTexel((word >> 2u));
        return texel[(word & 3u)];
      }

      vec2 boidsLoad_1(uint offset) {
        return uintBitsToFloat(uvec2(boidsWord(offset), boidsWord((offset + 1u))));
      }

      uint boidsLoad_2(uint offset) {
        return boidsWord(offset);
      }

      vec4 fragment(vec4 position) {
        uint i = uint(position.x);
        uint boid = (i * 20u);
        return vec4((boidsLoad(boid).x + boidsLoad_1((4u + ((i + 1u) * 20u))).y), float(boidsLoad_2((boid + 6u))), boidsLoad(12u).z, 1.0);
      }

      uniform float targetHeight;

      layout(location=0) out vec4 _fragColor;

      void main() {
        _fragColor = fragment(vec4(gl_FragCoord.x, (targetHeight - gl_FragCoord.y), gl_FragCoord.zw));
      }"
    `);
  });

  it('loads whole structs, matrices and arrays, and turns arrayLength into a uniform', ({ gl }) => {
    const root = initWithGL({ gl });
    const Item = d.struct({ m: d.mat2x2f, values: d.arrayOf(d.f32, 3), flag: d.i32 });
    const items = root.createReadonly(d.arrayOf(Item, 0 as number));
    const fn = tgpu.fn(
      [d.u32],
      d.f32,
    )((i) => {
      'use gpu';
      const item = Item(items.$[i] as d.Infer<typeof Item>);
      return (
        item.m.columns[1].x +
        (item.values[2] as number) +
        d.f32(item.flag) +
        d.f32(std.arrayLength(items.$))
      );
    });
    const { fragment, manifest } = resolveGlsl([
      tgpu.fragmentFn({ out: d.vec4f })(() => {
        'use gpu';
        return d.vec4f(fn(0));
      }),
    ]);
    expect(fragment).toContain('float[3] itemsLoad_1(uint offset) {');
    expect(fragment).toContain('for (uint i = 0u; (i < 3u); i++) {');
    expect(fragment).toContain('result[i] = itemsLoad_2((offset + i));');
    // mat2x2f is two vec2 columns, then the array at byte 16 and the i32 at byte 28
    expect(fragment).toContain(
      'return Item(mat2(uintBitsToFloat(uvec2(itemsWord(offset), itemsWord((offset + 1u)))), uintBitsToFloat(uvec2(itemsWord((offset + 2u)), itemsWord((offset + 3u))))), itemsLoad_1((offset + 4u)), int(itemsWord((offset + 7u))));',
    );
    expect(fragment).toContain('uniform uint itemsLength;');
    expect(manifest.arrayLengths).toEqual([expect.objectContaining({ offset: 0, stride: 32 })]);
    expect(manifest.dataTextures).toHaveLength(1);
  });

  it('leaves modules without read-only storage as they are', () => {
    const module = tgpu['~unstable'].resolveToIR([tgpu.fn([], d.f32)(() => 1)], {});
    expect(lowerReadonlyStorage(module).module).toBe(module);
  });

  it('binds the data texture and the array length, and uploads only after writes', ({ gl }) => {
    const root = initWithGL({ gl });
    const data = root.createReadonly(d.arrayOf(d.u32, 6), [1, 2, 3, 4, 5, 6]);
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: () => {
        'use gpu';
        return d.vec4f(d.f32(data.$[2]), d.f32(std.arrayLength(data.$)), 0, 1);
      },
    });
    pipeline.draw(3);
    pipeline.draw(3);
    const uploads = vi.mocked(gl.texImage2D).mock.calls;
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.slice(0, 8)).toEqual([
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      2,
      1,
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
    ]);
    expect([...(uploads[0]?.[8] as Uint32Array)]).toEqual([1, 2, 3, 4, 5, 6, 0, 0]);
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    expect(gl.uniform1i).toHaveBeenCalledWith(expect.objectContaining({ name: 'data' }), 0);

    data.write([6, 5, 4, 3, 2, 1]);
    pipeline.draw(3);
    expect(uploads).toHaveLength(2);
    expect([...(uploads[1]?.[8] as Uint32Array)].slice(0, 6)).toEqual([6, 5, 4, 3, 2, 1]);
  });
});

describe('read-only storage buffer errors', () => {
  it('rejects them in raw WGSL, which can not be rewritten', ({ gl }) => {
    const root = initWithGL({ gl });
    const data = root.createReadonly(d.arrayOf(d.f32, 4));
    const read = tgpu.fn([d.u32], d.f32)`(i) { return data[i]; }`.$uses({ data });
    expect(() =>
      resolveGlsl([
        tgpu.fragmentFn({ out: d.vec4f })(() => {
          'use gpu';
          return d.vec4f(read(0));
        }),
      ]),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'read-only storage buffers used in raw WGSL code' (loads from them are rewritten into texture fetches, which raw code can not be). Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('reads mutable buffers in render pipelines, and rejects writes to them', ({ gl }) => {
    const root = initWithGL({ gl });
    const data = root.createMutable(d.arrayOf(d.f32, 4));
    const reading = tgpu.fragmentFn({ out: d.vec4f })(() => {
      'use gpu';
      return d.vec4f(data.$[1] as number);
    });
    expect(resolveGlsl([reading]).fragment).toContain('return vec4(dataLoad(1u));');

    const writing = tgpu.fragmentFn({ out: d.vec4f })(() => {
      'use gpu';
      data.$[1] = 2;
      return d.vec4f();
    });
    expect(() => resolveGlsl([writing])).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'writing to storage buffers outside of map-style compute pipelines' (WebGL 2 shaders can only write their outputs). Use WebGPU for full TypeGPU functionality.]`,
    );
  });
});
