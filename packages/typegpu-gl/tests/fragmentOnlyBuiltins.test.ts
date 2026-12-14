import { describe, expect } from 'vitest';
import { tgpu, d, std } from 'typegpu';
import { dualGlOptions, glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

describe('fragment-only built-ins', () => {
  it('rejects derivatives used by the vertex stage, naming the call chain', () => {
    const edge = (x: number) => {
      'use gpu';
      return std.fwidth(x);
    };

    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(edge(d.f32(1))) };
    });

    expect(() => tgpu.resolve([vertex], dualGlOptions().vertex))
      .toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - vertexFn:vertex
        - fn*:edge(f32)
        - fn:fwidth: 'fwidth' is only available in fragment shaders, but was used in code generated for the vertex stage]
      `);
  });

  it('rejects implicit-derivative texture sampling in the vertex stage', () => {
    const layout = tgpu.bindGroupLayout({
      tex: { texture: d.texture2d(d.f32) },
      samp: { sampler: 'filtering' },
    });

    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: std.textureSample(layout.$.tex, layout.$.samp, d.vec2f()) };
    });

    expect(() => tgpu.resolve([vertex], dualGlOptions().vertex)).toThrow(
      "'textureSample' is only available in fragment shaders",
    );
  });

  it("doesn't emit the fragment entry's dependencies into the vertex stage", () => {
    const edge = (x: number) => {
      'use gpu';
      return std.fwidth(x);
    };

    const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position, uv: d.vec2f } })(() => {
      'use gpu';
      return { pos: d.vec4f(), uv: d.vec2f() };
    });

    const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })((input) => {
      'use gpu';
      return d.vec4f(edge(input.uv.x));
    });

    const options = dualGlOptions();
    const vertexGlsl = tgpu.resolve([vertex, fragment], options.vertex);
    const fragmentGlsl = tgpu.resolve([vertex, fragment], options.fragment);

    expect(vertexGlsl).not.toContain('fwidth');
    expect(fragmentGlsl).toMatchInlineSnapshot(`
      "

      float edge(float x) {
        return fwidth(x);
      }

      layout(location=0) out vec4 _fragColor;

      struct fragment_Input {
        vec2 uv;
      };

      in vec2 vary_uv;

      void main() {
        fragment_Input _arg_0 = fragment_Input(vary_uv);
        _fragColor = vec4(edge(_arg_0.uv.x));
      }"
    `);
  });

  it('checks plain helpers when a stage is passed to glOptions', () => {
    const edge = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return std.dpdx(x);
    });

    expect(() => tgpu.resolve([edge], glOptions({ stage: 'vertex' }))).toThrow(
      "'dpdx' is only available in fragment shaders",
    );
    expect(tgpu.resolve([edge], glOptions({ stage: 'fragment' }))).toContain('dFdx(x)');
    // Stage-neutral by default
    expect(tgpu.resolve([edge], glOptions())).toContain('dFdx(x)');
  });

  it('maps coarse and fine derivatives to their GLSL counterparts', () => {
    const derivatives = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return (
        std.dpdxCoarse(x) +
        std.dpdxFine(x) +
        std.dpdyCoarse(x) +
        std.dpdyFine(x) +
        std.fwidthCoarse(x) +
        std.fwidthFine(x)
      );
    });

    expect(tgpu.resolve([derivatives], glOptions())).toMatchInlineSnapshot(`
      "float derivatives(float x) {
        return (((((dFdx(x) + dFdx(x)) + dFdy(x)) + dFdy(x)) + fwidth(x)) + fwidth(x));
      }"
    `);
  });
});
