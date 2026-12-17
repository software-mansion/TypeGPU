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

    const { code, declarations } = tgpu.resolveWithContext([isFast], glOptions());

    expect(declarations.map((decl) => decl.name)).toEqual(['Boid', 'getSpeed', 'isFast']);
    // The code is exactly the declarations, joined.
    expect(declarations.map((decl) => decl.code).join('\n\n')).toBe(code);
  });

  it('reports the unique identifier when a name is taken', () => {
    const Boid = d.struct({ pos: d.vec3f });
    const OtherBoid = d.struct({ vel: d.vec3f }).$name('Boid');

    const getX = tgpu.fn([Boid, OtherBoid], d.f32)((a, b) => a.pos.x + b.vel.x);

    const { declarations } = tgpu.resolveWithContext([getX], glOptions());

    expect(declarations.map((decl) => decl.name)).toEqual(['Boid', 'Boid_1', 'getX']);
    expect(declarations[1]?.code).toContain('struct Boid_1 {');
  });

  it('reports declarations that have no name', () => {
    const declaration = '/* my declaration */';
    const myDecl = tgpu['~unstable'].declare(declaration);

    const main = () => {
      'use gpu';
      myDecl;
    };

    const { declarations } = tgpu.resolveWithContext([main], glOptions());

    expect(declarations[0]).toStrictEqual({ name: undefined, code: declaration });
  });

  it('names structs', () => {
    const Point = d.struct({ x: d.f32, y: d.f32 });

    const make = tgpu.fn([d.f32], Point)((v) => Point({ x: v, y: v }));

    const { declarations } = tgpu.resolveWithContext([make], glOptions());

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

    const { declarations } = tgpu.resolveWithContext([main], glOptions());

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
          "code": "float main_1() {
        counter += 1u;
        return ((seed * scale) + offsets[1]);
      }",
          "name": "main_1",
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

    const { declarations } = tgpu.resolveWithContext([shade], glOptions());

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
    const vertexResult = tgpu.resolveWithContext([vertex, fragment], options.vertex);
    const fragmentResult = tgpu.resolveWithContext([vertex, fragment], options.fragment);

    // The code is exactly the declarations, joined.
    for (const { code, declarations } of [vertexResult, fragmentResult]) {
      expect(declarations.map((decl) => decl.code).join('\n\n')).toBe(code);
    }

    expect(vertexResult.declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "out vec2 vary_uv;",
          "name": "vary_uv",
        },
        {
          "code": "layout(location=0) in vec2 _in_position;",
          "name": "_in_position",
        },
        {
          "code": "void main() {
        vec2 position = _in_position;
        {
          gl_Position = vec4(position, 0.0, 1.0);
          vary_uv = position;
          gl_Position.z = 2.0 * gl_Position.z - gl_Position.w;
          return;
        }
      }",
          "name": "main",
        },
      ]
    `);
    expect(fragmentResult.declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "layout(location=0) out vec4 _fragColor;",
          "name": "_fragColor",
        },
        {
          "code": "struct fragment_Input {
        vec2 uv;
      };",
          "name": "fragment_Input",
        },
        {
          "code": "in vec2 vary_uv;",
          "name": "vary_uv",
        },
        {
          "code": "void main() {
        fragment_Input _arg_0 = fragment_Input(vary_uv);
        _fragColor = vec4(_arg_0.uv, 0.0, 1.0);
      }",
          "name": "main",
        },
      ]
    `);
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
    tgpu.resolveWithContext([vertex, fragment], options.vertex);
    const { declarations } = tgpu.resolveWithContext([vertex, fragment], options.fragment);

    expect(declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "layout(location=0) out vec4 vary_color;",
          "name": "vary_color",
        },
        {
          "code": "void main() {
        {
          vary_color = vec4(1);
          return;
        }
      }",
          "name": "main",
        },
      ]
    `);
  });

  it('declares no entry functions when no stage is emitted', () => {
    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f() };
    });

    const { code, declarations } = tgpu.resolveWithContext([vertex], glOptions());

    expect(declarations).toStrictEqual([]);
    expect(code).toBe('');
  });

  it('renames helper functions called `main`, as entry functions are declared as `main`', () => {
    const main = tgpu.fn([d.f32], d.f32)((x) => x * 2);

    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(main(1)) };
    });

    const { declarations } = tgpu.resolveWithContext([vertex], dualGlOptions().vertex);

    expect(declarations.map((decl) => decl.name)).toEqual(['main_1', 'main']);
    expect(declarations[0]?.code).toContain('float main_1(float x)');
  });

  it('declares no entry functions implemented as strings when no stage is emitted', () => {
    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })('{ return Out(vec4f()); }');

    const { declarations } = tgpu.resolveWithContext([vertex], glOptions());

    expect(declarations).toMatchInlineSnapshot(`
      [
        {
          "code": "struct vertex_Output {
        vec4 pos;
      };",
          "name": "vertex_Output",
        },
      ]
    `);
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

  describe('resolving shader stages in a shared namespace', () => {
    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f() };
    });

    const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
      'use gpu';
      return d.vec4f(1);
    });

    it('throws when the fragment stage follows the vertex stage', () => {
      const options = dualGlOptions();
      const names = tgpu['~unstable'].namespace();

      tgpu.resolveWithContext([vertex, fragment], { ...options.vertex, names });

      expect(() =>
        tgpu.resolveWithContext([vertex, fragment], { ...options.fragment, names }),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: The fragment stage can't be resolved in a namespace that was already used to emit a vertex stage. Each stage is a separate GLSL shader, so it would leave out anything the vertex stage already emitted. Resolve each stage in its own namespace.]`,
      );
    });

    it('throws when the vertex stage follows the fragment stage', () => {
      const options = dualGlOptions();
      const names = tgpu['~unstable'].namespace();

      tgpu.resolveWithContext([fragment], { ...options.fragment, names });

      expect(() =>
        tgpu.resolveWithContext([vertex, fragment], { ...options.vertex, names }),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: The vertex stage can't be resolved in a namespace that was already used to emit a fragment stage. Each stage is a separate GLSL shader, so it would leave out anything the fragment stage already emitted. Resolve each stage in its own namespace.]`,
      );
    });

    it('throws for stages of different dualGlOptions() pairs', () => {
      const names = tgpu['~unstable'].namespace();

      tgpu.resolveWithContext([vertex, fragment], { ...dualGlOptions().vertex, names });

      expect(() =>
        tgpu.resolveWithContext([vertex, fragment], { ...dualGlOptions().vertex, names }),
      ).toThrow(/already used to emit a vertex stage/);
    });

    it('can be retried with a namespace of its own', () => {
      const options = dualGlOptions();
      const names = tgpu['~unstable'].namespace();

      tgpu.resolveWithContext([vertex, fragment], { ...options.vertex, names });
      expect(() =>
        tgpu.resolveWithContext([vertex, fragment], { ...options.fragment, names }),
      ).toThrow();

      const { declarations } = tgpu.resolveWithContext([vertex, fragment], {
        ...options.fragment,
        names: tgpu['~unstable'].namespace(),
      });

      expect(declarations.map((decl) => decl.name)).toEqual(['_fragColor', 'main']);
    });
  });
});
