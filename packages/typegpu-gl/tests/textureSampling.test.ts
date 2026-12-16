import { describe, expect } from 'vitest';
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { resolveGlsl } from './utils/glslCompiler.ts';
import { it } from 'typegpu-testing-utility';

describe('bind group layouts', () => {
  const Params = d.struct({ tint: d.vec4f });

  const layout = tgpu.bindGroupLayout({
    params: { uniform: Params },
    uTexture: { texture: d.texture2d(d.f32) },
    uSampler: { sampler: 'filtering' },
  });

  function createPipeline(root: TgpuRoot) {
    return root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1), uv: d.vec2f(0.5) };
      },
      fragment: ({ uv }) => {
        'use gpu';
        const color = std.textureSample(layout.$.uTexture, layout.$.uSampler, uv);
        return color * layout.$.params.tint;
      },
    });
  }

  it('resolves a laid-out texture and sampler to GLSL', ({ root }) => {
    const pipeline = createPipeline(root);

    expect(resolveGlsl([pipeline]).vertex).toMatchInlineSnapshot(`
      "#version 300 es
      precision highp float;
      precision highp int;

      struct VertexOut {
        vec4 position;
        vec2 uv;
      };

      VertexOut vertex() {
        return VertexOut(vec4(0, 0, 0, 1), vec2(0.5));
      }

      out vec2 vary_uv;

      void main() {
        VertexOut result = vertex();
        gl_Position = result.position;
        vary_uv = result.uv;
        gl_Position.z = ((2.0 * gl_Position.z) - gl_Position.w);
      }"
    `);
    expect(resolveGlsl([pipeline]).fragment).toMatchInlineSnapshot(`
      "#version 300 es
      precision highp float;
      precision highp int;

      uniform highp sampler2D uTexture;

      uniform bool uTexture_flipY;

      vec2 flipYConditionally(vec2 coords, bool flip) {
        return mix(coords, vec2(coords.x, (1.0 - coords.y)), bvec2(flip));
      }

      struct Params {
        vec4 tint;
      };

      uniform Params params;

      struct FragmentIn {
        vec2 uv;
      };

      vec4 fragment(FragmentIn _arg_0) {
        vec4 color = texture(uTexture, flipYConditionally(_arg_0.uv, uTexture_flipY));
        return (color * params.tint);
      }

      in vec2 vary_uv;

      layout(location=0) out vec4 _fragColor;

      void main() {
        _fragColor = fragment(FragmentIn(vary_uv));
      }"
    `);
  });

  it('resolves a laid-out texture and sampler to WGSL', ({ root }) => {
    const pipeline = createPipeline(root);

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn vertex() -> VertexOut {
        return VertexOut(vec4f(0, 0, 0, 1), vec2f(0.5));
      }

      @group(0) @binding(1) var uTexture: texture_2d<f32>;

      @group(0) @binding(2) var uSampler: sampler;

      struct Params {
        tint: vec4f,
      }

      @group(0) @binding(0) var<uniform> params: Params;

      struct FragmentIn {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: FragmentIn) -> @location(0) vec4f {
        let color = textureSample(uTexture, uSampler, _arg_0.uv);
        return (color * params.tint);
      }"
    `);
  });
});

describe('fixed resources', () => {
  function createPipeline(root: TgpuRoot) {
    const texture = root
      .createTexture({ size: [2, 2], format: 'rgba8unorm' })
      .$usage('sampled')
      .$name('fixedTexture');
    const view = texture.createView();
    const sampler = root
      .createSampler({ magFilter: 'linear', minFilter: 'linear' })
      .$name('fixedSampler');

    return root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1), uv: d.vec2f(0.5) };
      },
      fragment: ({ uv }) => {
        'use gpu';
        return std.textureSample(view.$, sampler.$, uv);
      },
    });
  }

  it('resolves a fixed texture and sampler to GLSL', ({ root }) => {
    const pipeline = createPipeline(root);

    expect(resolveGlsl([pipeline]).vertex).toMatchInlineSnapshot(`
      "#version 300 es
      precision highp float;
      precision highp int;

      struct VertexOut {
        vec4 position;
        vec2 uv;
      };

      VertexOut vertex() {
        return VertexOut(vec4(0, 0, 0, 1), vec2(0.5));
      }

      out vec2 vary_uv;

      void main() {
        VertexOut result = vertex();
        gl_Position = result.position;
        vary_uv = result.uv;
        gl_Position.z = ((2.0 * gl_Position.z) - gl_Position.w);
      }"
    `);
    expect(resolveGlsl([pipeline]).fragment).toMatchInlineSnapshot(`
      "#version 300 es
      precision highp float;
      precision highp int;

      uniform highp sampler2D view;

      uniform bool view_flipY;

      vec2 flipYConditionally(vec2 coords, bool flip) {
        return mix(coords, vec2(coords.x, (1.0 - coords.y)), bvec2(flip));
      }

      struct FragmentIn {
        vec2 uv;
      };

      vec4 fragment(FragmentIn _arg_0) {
        return texture(view, flipYConditionally(_arg_0.uv, view_flipY));
      }

      in vec2 vary_uv;

      layout(location=0) out vec4 _fragColor;

      void main() {
        _fragColor = fragment(FragmentIn(vary_uv));
      }"
    `);
  });

  it('resolves a fixed texture and sampler to WGSL', ({ root }) => {
    const pipeline = createPipeline(root);

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn vertex() -> VertexOut {
        return VertexOut(vec4f(0, 0, 0, 1), vec2f(0.5));
      }

      @group(0) @binding(0) var view: texture_2d<f32>;

      @group(0) @binding(1) var fixedSampler: sampler;

      struct FragmentIn {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: FragmentIn) -> @location(0) vec4f {
        return textureSample(view, fixedSampler, _arg_0.uv);
      }"
    `);
  });
});
