import { describe, expect, vi } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { glOptions, initWithGL, WebGLFallbackUnsupportedError } from '@typegpu/gl';
import { resolveGlsl } from './utils/glslCompiler.ts';
import { it } from './utils/extendedTest.ts';

// What the IR flattener handles beyond the old WgslGenerator subclass. Everything here is also
// compiled by a real WebGL 2 implementation (see utils/setup.ts).

/** Things that only exist in WGSL, and would fail to compile as GLSL */
const wgslOnly = /\b(vec[234][fiuh]|mat[234]x[234]f|f32|i32|u32|fn|let|var|ptr)\b|@|<\w+>|->/;

describe('builtins', () => {
  it('lowers every numeric builtin without leaking WGSL', () => {
    const numeric = tgpu.fn(
      [d.vec3f, d.vec3f, d.f32, d.vec2u, d.i32],
      d.vec4f,
    )((a, b, t, bits, n) => {
      'use gpu';
      const angle = std.atan2(a.y, a.x) + std.inverseSqrt(t) + std.round(t) + std.saturate(t);
      const blended = std.mix(a, b, t) + std.faceForward(a, b, a) + std.fma(a, b, a);
      const derivatives = std.dpdx(t) + std.dpdyFine(t) + std.fwidthCoarse(t);
      const counted =
        std.countOneBits(bits.x) + std.reverseBits(bits.y) + std.countLeadingZeros(bits.x);
      const extracted =
        std.extractBits(n, 2, 3) + std.insertBits(n, 1, 0, 4) + std.firstLeadingBit(n);
      const packed = std.pack4x8unorm(d.vec4f(t)) + std.pack2x16float(d.vec2f(t));
      const quantized = std.quantizeToF16(t) + std.ldexp(t, n) + std.sign(d.f32(n));
      return d.vec4f(
        blended,
        angle + derivatives + d.f32(counted + packed) + d.f32(extracted) + quantized,
      );
    });

    const glsl = tgpu.resolve([numeric], glOptions());
    expect(glsl).not.toMatch(wgslOnly);
    expect(glsl).toContain('atan(a.y, a.x)');
    expect(glsl).toContain('inversesqrt(t)');
    expect(glsl).toContain('roundEven(t)');
    expect(glsl).toContain('clamp(t, 0.0, 1.0)');
    expect(glsl).toContain('faceforward(a, b, a)');
    expect(glsl).toContain('dFdx(t)');
    expect(glsl).toContain('packHalf2x16');
  });

  it('emits polyfills once, and only when they are used', () => {
    const bits = tgpu.fn(
      [d.u32, d.u32],
      d.u32,
    )((a, b) => {
      'use gpu';
      return std.countOneBits(a) + std.countOneBits(b) + std.pack4xU8(d.vec4u(a));
    });

    const glsl = tgpu.resolve([bits], glOptions());
    // WGSL builtin names are kept clear of, so the helpers get a suffix
    expect(glsl.match(/uint countOneBits_1\(uint x\)/g)).toHaveLength(1);
    expect(glsl).toContain('uint pack4xU8_1(uvec4 value)');
    expect(glsl).not.toContain('reverseBits');
  });

  it('lowers modf and frexp to helpers returning the WGSL result struct', () => {
    const split = tgpu.fn(
      [d.vec2f],
      d.vec2f,
    )((v) => {
      'use gpu';
      const parts = std.modf(v);
      const exp = std.frexp(v.x);
      return parts.fract + parts.whole + exp.fract;
    });

    const glsl = tgpu.resolve([split], glOptions());
    expect(glsl).not.toMatch(wgslOnly);
    expect(glsl).toContain('struct modf_result_vec2_f32 {');
    expect(glsl).toContain('struct frexp_result_f32 {');
  });

  it('throws naming the builtin for those GLSL ES 3.00 has no counterpart for', () => {
    const counter = tgpu.workgroupVar(d.atomic(d.u32));
    const bump = () => {
      'use gpu';
      std.atomicAdd(counter.$, 1);
    };

    expect(() => tgpu.resolve([bump], glOptions())).toThrow(/WebGL fallback does not support/);
  });
});

describe('pointers', () => {
  it('turns a d.ref argument into an inout parameter', () => {
    const increment = tgpu.fn([d.ptrFn(d.u32)])((counter) => {
      'use gpu';
      counter.$ += 1;
    });

    const main = () => {
      'use gpu';
      const count = d.ref(d.u32(0));
      increment(count);
      increment(count);
      return count.$;
    };

    expect(tgpu.resolve([main], glOptions())).toMatchInlineSnapshot(`
      "void increment(inout uint counter) {
        counter += 1u;
      }

      uint main() {
        uint count = 0u;
        increment(count);
        increment(count);
        return count;
      }"
    `);
  });
});

describe('arrays', () => {
  it('passes and returns sized arrays, and builds their zero value', () => {
    const Weights = d.arrayOf(d.f32, 4);

    const normalize = tgpu.fn(
      [Weights],
      Weights,
    )((weights) => {
      'use gpu';
      const result = Weights();
      let sum = d.f32(0);
      for (const w of weights) {
        sum += w;
      }
      for (let i = 0; i < 4; i++) {
        result[i] = weights[i]! / sum;
      }
      return result;
    });

    expect(tgpu.resolve([normalize], glOptions())).toMatchInlineSnapshot(`
      "float[4] normalize_1(float weights[4]) {
        float result[4] = float[4](0.0, 0.0, 0.0, 0.0);
        float sum = 0.0;
        for (uint i = 0u; i < 4u; i += 1u) {
          float w = weights[i];
          sum += w;
        }
        for (int i = 0; (i < 4); i++) {
          result[i] = (weights[i] / sum);
        }
        return result;
      }"
    `);
  });
});

describe('boolean vectors', () => {
  it('uses not() and the comparison functions on vectors', () => {
    const outside = tgpu.fn(
      [d.vec2i, d.vec2i],
      d.vec2i,
    )((a, b) => {
      'use gpu';
      const notLess = std.not(std.lt(a, b));
      return std.select(a, b, notLess);
    });

    const glsl = tgpu.resolve([outside], glOptions());
    expect(glsl).toContain('not(lessThan(a, b))');
    expect(glsl).not.toMatch(/mix\(a, b/);
    expect(glsl).toMatchInlineSnapshot(`
      "ivec2 select_1(ivec2 f, ivec2 t, bvec2 c) {
        return ivec2((c.x ? t.x : f.x), (c.y ? t.y : f.y));
      }

      ivec2 outside(ivec2 a, ivec2 b) {
        bvec2 notLess = not(lessThan(a, b));
        return select_1(a, b, notLess);
      }"
    `);
  });
});

describe('fragment outputs', () => {
  it('writes several color attachments and the depth', () => {
    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(0, 0, 0, 1) };
    });
    const fragment = tgpu.fragmentFn({
      out: { color: d.vec4f, normal: d.location(1, d.vec4f), depth: d.builtin.fragDepth },
    })(() => {
      'use gpu';
      return { color: d.vec4f(1), normal: d.vec4f(0, 0, 1, 0), depth: 0.5 };
    });

    const { fragment: glsl, manifest } = resolveGlsl([vertex, fragment]);
    expect(manifest.fragmentOutputs.map((o) => o.location)).toEqual([0, 1]);
    expect(glsl).toMatchInlineSnapshot(`
      "#version 300 es
      precision highp float;
      precision highp int;

      struct fragment_Output {
        vec4 color;
        vec4 normal;
        float depth;
      };

      fragment_Output fragment() {
        return fragment_Output(vec4(1), vec4(0, 0, 1, 0), 0.5);
      }

      layout(location=0) out vec4 _fragColor;

      layout(location=1) out vec4 _fragColor_1;

      void main() {
        fragment_Output result = fragment();
        _fragColor = result.color;
        _fragColor_1 = result.normal;
        gl_FragDepth = result.depth;
      }"
    `);
  });
});

describe('per-stage tree shaking', () => {
  it('leaves out of each stage what only the other stage uses', ({ gl }) => {
    const root = initWithGL({ gl });
    const tint = root.createUniform(d.vec4f);
    const scale = root.createUniform(d.f32);

    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(scale.$, 0, 0, 1) };
    });
    const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
      'use gpu';
      return tint.$;
    });

    const { vertex: vertexGlsl, fragment: fragmentGlsl } = resolveGlsl([vertex, fragment]);
    expect(vertexGlsl).toContain('uniform float scale;');
    expect(vertexGlsl).not.toContain('tint');
    expect(fragmentGlsl).toContain('uniform vec4 tint;');
    expect(fragmentGlsl).not.toContain('scale');
  });
});

describe('identifier hygiene', () => {
  it('renames what GLSL reserves', () => {
    const Hit = d.struct({ input: d.f32, sample: d.f32, output: d.f32 });
    const texture = tgpu.fn(
      [d.f32],
      Hit,
    )((my__value) => {
      'use gpu';
      const gl_hit = Hit({ input: my__value, sample: 1, output: 2 });
      return gl_hit;
    });

    expect(tgpu.resolve([texture], glOptions())).toMatchInlineSnapshot(`
      "struct Hit {
        float input_1;
        float sample_1;
        float output_1;
      };

      Hit texture_1(float my_value) {
        Hit _gl_hit = Hit(my_value, 1.0, 2.0);
        return _gl_hit;
      }"
    `);
  });
});

describe('functions written in WGSL', () => {
  it('flattens them to GLSL', () => {
    const twiceFract = tgpu.fn([d.f32], d.f32)`(x: f32) -> f32 { return fract(x) * 2.0; }`;
    const main = () => {
      'use gpu';
      return twiceFract(1.5);
    };

    const glsl = tgpu.resolve([main], glOptions());
    expect(glsl).not.toMatch(wgslOnly);
    expect(glsl).toMatchInlineSnapshot(`
      "float twiceFract(float x) {
        return (fract(x) * 2.0);
      }

      float main() {
        return twiceFract(1.5);
      }"
    `);
  });
});

describe('uniforms', () => {
  it('uploads uniforms of any host-shareable type leaf by leaf', ({ gl }) => {
    const root = initWithGL({ gl });
    const Light = d.struct({
      direction: d.vec3f,
      cell: d.vec3i,
      basis: d.mat3x3f,
      weights: d.arrayOf(d.f32, 2),
    });
    const light = root.createUniform(Light);

    const pipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(light.$.direction, light.$.weights[1]!) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(light.$.basis * d.vec3f(light.$.cell), 1);
      },
    });

    light.write({
      direction: d.vec3f(1, 2, 3),
      cell: d.vec3i(4, 5, 6),
      basis: d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9),
      weights: [0.25, 0.75],
    });
    pipeline.draw(3);

    expect(gl.uniform3fv).toHaveBeenCalledWith(expect.anything(), new Float32Array([1, 2, 3]));
    expect(gl.uniform3iv).toHaveBeenCalledWith(expect.anything(), new Int32Array([4, 5, 6]));
    // The padding WGSL puts after each column is left out
    expect(gl.uniformMatrix3fv).toHaveBeenCalledWith(
      expect.anything(),
      false,
      new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
    );
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.anything(), 0.25);
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.anything(), 0.75);
    const names = vi.mocked(gl.getUniformLocation).mock.calls.map((call) => call[1]);
    expect(names).toEqual(
      expect.arrayContaining(['light.direction', 'light.cell', 'light.basis', 'light.weights[0]']),
    );
  });
});

describe('namespaces', () => {
  it('emits both constants in the nested resolve, which completes first', () => {
    const options = { ...glOptions(), names: tgpu['~unstable'].namespace() };
    const first = tgpu.const(d.bool, true).$name('flag');
    const second = tgpu.const(d.bool, false).$name('flag');
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve({
        ...options,
        template: '\n#define BOTH (first && second)',
        externals: { first, second },
      });
    });
    const main = () => {
      'use gpu';
      const flag = true;
      const value = first.$ && flag;
      nest();
      return value;
    };

    const result = tgpu.resolveWithContext([main], options);
    expect(nested).toBe(
      'const bool flag = true;\n\nconst bool flag_1 = false;\n#define BOTH (flag && flag_1)',
    );
    expect(result.declarations.map((d) => d.name)).toEqual(['main']);
    expect(result.code).toContain('flag && flag_2');
  });

  it('emits a shared function and its uniform in the nested resolve', () => {
    const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
    const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
    const readA = tgpu.fn([], d.u32)`() { return A.$.a; }`.$uses({ A });
    const options = { ...glOptions(), names: tgpu['~unstable'].namespace() };
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readA], options);
    });
    const main = () => {
      'use gpu';
      const bValue = B.$.b + 1;
      const aValue = readA();
      nest();
      return bValue + aValue;
    };

    const result = tgpu.resolveWithContext([main], options);
    // GLSL has no group numbers, so joining the nested output before the outer one is valid
    expect(nested).toBe('uniform uint a;\n\nuint readA() {\n  return a;\n}');
    expect(result.usedBindGroupLayouts).toStrictEqual([B, A]);
    expect(result.declarations.map((d) => d.name)).toEqual(['b', 'main']);
    expect(tgpu.resolve([readA], options)).toBe('');
  });

  it('emits the WebGL uniform the nested resolve reaches in the nested resolve', ({ gl }) => {
    const root = initWithGL({ gl });
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.u32);
    const readSecond = () => {
      'use gpu';
      return second.$;
    };
    const options = { ...glOptions(), names: tgpu['~unstable'].namespace() };
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readSecond], options);
    });
    const main = () => {
      'use gpu';
      const x = first.$ + 1;
      const y = readSecond();
      nest();
      return x + y;
    };

    const result = tgpu.resolveWithContext([main], options);
    expect(nested).toBe('uniform uint second;\n\nuint readSecond() {\n  return second;\n}');
    expect(result.declarations.map((d) => d.name)).toEqual(['first', 'main']);
    expect(result.code).toContain('uniform uint first;');
  });

  it('emits a folded call in the nested resolve that names it', () => {
    const options = { ...glOptions(), names: tgpu['~unstable'].namespace() };
    const Pair = d.arrayOf(d.f32, 2);
    const pair = tgpu.fn([], Pair)(() => Pair([2, 1]));
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve({
        ...options,
        template: '\n#define GET_PAIR pair',
        externals: { pair },
      });
      return 0;
    });
    const main = () => {
      'use gpu';
      const n = pair().length;
      return n + nest();
    };

    const result = tgpu.resolveWithContext([main], options);
    expect(nested).toBe(
      'float[2] pair() {\n  return float[2](2.0, 1.0);\n}\n#define GET_PAIR pair',
    );
    expect(result.declarations.map((d) => d.name)).toEqual(['main']);
  });

  it('forgets the names of a resolution that failed half-way', () => {
    const Boid = d.struct({ pos: d.vec3f });
    const scale = tgpu.const(d.f32, 2);
    const makeBoid = tgpu.fn(
      [],
      Boid,
    )(() => {
      'use gpu';
      return Boid({ pos: d.vec3f(scale.$) });
    });
    const counter = tgpu.workgroupVar(d.atomic(d.u32));
    const bump = tgpu.fn(
      [],
      Boid,
    )(() => {
      'use gpu';
      // Everything `makeBoid` needs is named and flattened before the atomic throws
      const boid = makeBoid();
      std.atomicAdd(counter.$, 1);
      return boid;
    });
    const names = tgpu['~unstable'].namespace();

    expect(() => tgpu.resolve([bump], { ...glOptions(), names })).toThrow(
      WebGLFallbackUnsupportedError,
    );
    // None of it was emitted, so all of it is declared, under its own names
    expect(tgpu.resolve([makeBoid], { ...glOptions(), names })).toMatchInlineSnapshot(`
      "const float scale = 2.0;

      struct Boid {
        vec3 pos;
      };

      Boid makeBoid() {
        return Boid(vec3(scale));
      }"
    `);
  });
});
