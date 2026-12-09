import { describe, expect } from 'vitest';
import { tgpu, d, std } from 'typegpu';
import { dualGlOptions, glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

describe('GlslGenerator - resolveWithContext declarations', () => {
  it('reports each module-scope declaration with its resolved name', () => {
    const Boid = d.struct({
      pos: d.vec3f,
      vel: d.vec3f,
    });

    const getSpeed = tgpu.fn([Boid], d.f32)((boid) => boid.vel.x);

    const isFast = tgpu.fn([Boid], d.bool)((boid) => getSpeed(boid) > 1);

    const { code, declarations } = tgpu.resolveWithContext([isFast], {
      ...glOptions(),
      names: 'strict',
    });

    expect(declarations.map((decl) => decl.name)).toEqual(['Boid', 'getSpeed', 'isFast']);
    // The code is exactly the declarations, joined.
    expect(declarations.map((decl) => decl.code).join('\n\n')).toBe(code);
  });

  it('names structs', () => {
    const Point = d.struct({ x: d.f32, y: d.f32 });

    const make = tgpu.fn([d.f32], Point)((v) => Point({ x: v, y: v }));

    const { declarations } = tgpu.resolveWithContext([make], { ...glOptions(), names: 'strict' });

    expect(declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "struct Point {
        float x;
        float y;
      };",
          "name": "Point",
        },
        {
          "code": "Point make(float v) {
        return Point(v, v);
      }",
          "name": "make",
        },
      ]
    `);
  });

  it('names module-scope constants and private variables', () => {
    const scale = tgpu.const(d.f32, 2);
    const offsets = tgpu.const(d.arrayOf(d.f32, 2), [1, 2]);
    const counter = tgpu.privateVar(d.u32);
    const seed = tgpu.privateVar(d.f32, 0.5);

    const main = () => {
      'use gpu';
      counter.$ += 1;
      return seed.$ * scale.$ + (offsets.$[1] as number);
    };

    const { declarations } = tgpu.resolveWithContext([main], { ...glOptions(), names: 'strict' });

    expect(declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "uint counter;",
          "name": "counter",
        },
        {
          "code": "float seed = 0.5;",
          "name": "seed",
        },
        {
          "code": "const float scale = 2.0;",
          "name": "scale",
        },
        {
          "code": "const float offsets[2] = float[2](1.0, 2.0);",
          "name": "offsets",
        },
        {
          "code": "float main() {
        counter += 1u;
        return ((seed * scale) + offsets[1]);
      }",
          "name": "main",
        },
      ]
    `);
  });

  it('names uniforms, texture uniforms and their flip uniforms', () => {
    const layout = tgpu.bindGroupLayout({
      tint: { uniform: d.vec4f },
      albedo: { texture: d.texture2d() },
      albedoSampler: { sampler: 'filtering' },
    });

    const shade = tgpu.fn(
      [d.vec2f],
      d.vec4f,
    )((uv) => {
      'use gpu';
      return std.textureSample(layout.$.albedo, layout.$.albedoSampler, uv) * layout.$.tint;
    });

    const { declarations } = tgpu.resolveWithContext([shade], {
      ...glOptions(),
      names: 'strict',
    });

    expect(declarations.map((decl) => decl.name)).toEqual([
      'albedo',
      'albedo_flipY',
      'flipYConditionally',
      'tint',
      'shade',
    ]);
    expect(declarations.slice(0, 2)).toMatchInlineSnapshot(`
      [
        {
          "code": "uniform sampler2D albedo;",
          "name": "albedo",
        },
        {
          "code": "uniform bool albedo_flipY;",
          "name": "albedo_flipY",
        },
      ]
    `);
    expect(declarations[3]).toStrictEqual({ name: 'tint', code: 'uniform vec4 tint;' });
  });

  it('names entry point inputs and outputs', () => {
    const vertex = tgpu.vertexFn({
      in: { position: d.location(0, d.vec2f) },
      out: { pos: d.builtin.position, uv: d.vec2f },
    })((input) => {
      'use gpu';
      return { pos: d.vec4f(input.position, 0, 1), uv: input.position };
    });

    const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })((input) => {
      'use gpu';
      return d.vec4f(input.uv, 0, 1);
    });

    const options = dualGlOptions();
    const vertexResult = tgpu.resolveWithContext([vertex, fragment], {
      ...options.vertex,
      names: 'strict',
    });
    const fragmentResult = tgpu.resolveWithContext([vertex, fragment], {
      ...options.fragment,
      names: 'strict',
    });

    expect(vertexResult.declarations).toContainEqual({
      name: '_in_position',
      code: 'layout(location=0) in vec2 _in_position;',
    });
    expect(vertexResult.declarations).toContainEqual({
      name: 'vary_uv',
      code: 'out vec2 vary_uv;',
    });
    expect(fragmentResult.declarations).toContainEqual({
      name: 'vary_uv',
      code: 'in vec2 vary_uv;',
    });
    expect(fragmentResult.declarations).toContainEqual({
      name: '_fragColor',
      code: 'layout(location=0) out vec4 _fragColor;',
    });
  });

  it('names fragment outputs declared with a location', () => {
    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f() };
    });

    const fragment = tgpu.fragmentFn({ out: { color: d.location(0, d.vec4f) } })(() => {
      'use gpu';
      return { color: d.vec4f(1) };
    });

    const options = dualGlOptions();
    tgpu.resolveWithContext([vertex, fragment], { ...options.vertex, names: 'strict' });
    const { declarations } = tgpu.resolveWithContext([vertex, fragment], {
      ...options.fragment,
      names: 'strict',
    });

    expect(declarations).toContainEqual({
      name: 'vary_color',
      code: 'layout(location=0) out vec4 vary_color;',
    });
  });

  it('reports only newly emitted declarations when sharing a namespace', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const getX = tgpu.fn([Boid], d.f32)((boid) => boid.pos.x);
    const getY = tgpu.fn([Boid], d.f32)((boid) => boid.pos.y);

    const names = tgpu['~unstable'].namespace();

    const first = tgpu.resolveWithContext([getX], { ...glOptions(), names });
    const second = tgpu.resolveWithContext([getY], { ...glOptions(), names });

    expect(first.declarations.map((decl) => decl.name)).toEqual(['Boid', 'getX']);
    // Boid is memoized in the namespace, so it is neither re-emitted nor re-reported.
    expect(second.declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "float getY(Boid boid) {
        return boid.pos.y;
      }",
          "name": "getY",
        },
      ]
    `);
  });
});
