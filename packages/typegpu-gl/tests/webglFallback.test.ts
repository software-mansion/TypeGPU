import { describe, expect, vi } from 'vitest';
import { tgpu, d, std, type Configurable } from 'typegpu';
import { glOptions, initWithGL } from '@typegpu/gl';
import { isTestingBuiltTypegpu } from 'typegpu-testing-utility/config';
import * as env from '../src/env.ts';
import { it } from './utils/extendedTest.ts';

// ----------
// Tests
// ----------

describe('TgpuRootWebGL - basic construction', () => {
  it('can be constructed with a WebGL2 context and offscreen canvas', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(root).toBeDefined();
  });
});

describe('TgpuRootWebGL - unsupported operations throw', () => {
  it('throws WebGLFallbackUnsupportedError for createMutable', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() => root.createMutable(d.f32)).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'createMutable'. Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('throws WebGLFallbackUnsupportedError for createReadonly', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() => root.createReadonly(d.f32)).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'createReadonly'. Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('throws WebGLFallbackUnsupportedError for createQuerySet', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() => root.createQuerySet('timestamp', 1)).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'createQuerySet'. Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('quotes texture features in error messages exactly once', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() =>
      root.createTexture({ size: [1, 1], format: 'bgra8unorm' }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'texture format bgra8unorm' (supported formats: r8unorm, rg8unorm, rgba8unorm, rgba8unorm-srgb, rgba16float, rgba32float). Use WebGPU for full TypeGPU functionality.]`,
    );
    expect(() =>
      root.createTexture({ size: [1, 1], format: 'rgba8unorm' }).$usage('storage'),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'storage texture usage'. Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('throws for device access', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() => root.device).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'device'. Use WebGPU for full TypeGPU functionality.]`,
    );
  });
});

describe('TgpuRootWebGL - configureContext', () => {
  it('returns a WebGLRenderContext with the provided canvas', ({ gl }) => {
    const root = initWithGL({ gl });

    const targetCanvas = {
      width: 800,
      height: 600,
      getContext: vi.fn(() => null),
    } as unknown as HTMLCanvasElement;

    const ctx = root.configureContext({
      canvas: targetCanvas,
      alphaMode: 'premultiplied',
    });
    expect(ctx).toBeDefined();
    expect(ctx.canvas).toBe(targetCanvas);
    // oxlint-disable-next-line typescript-eslint(no-explicit-any)
    expect((ctx as any).alphaMode).toBe('premultiplied');
  });
});

describe('TgpuRootWebGL - slot bindings', () => {
  it('specializes both stages without changing earlier bindings or the root', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = tgpu.slot(0.125);
    const blue = tgpu.slot(0.25);
    const descriptor = {
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, depth.$, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, blue.$, 1);
      },
    };

    const configure = vi.fn((cfg: Configurable) => cfg.pipe((c) => c.with(blue, 0.75)));
    const base = root.with(depth, 0.5).with(blue, 0.625);
    const piped = base.pipe(configure);
    const branch = piped.with(depth, tgpu.slot(0.875));
    expect(configure).toHaveBeenCalledOnce();

    branch.createRenderPipeline(descriptor);
    piped.createRenderPipeline(descriptor);
    base.createRenderPipeline(descriptor);
    root.createRenderPipeline(descriptor);
    piped.createRenderPipeline(descriptor);

    const sources = vi.mocked(gl.shaderSource).mock.calls.map(([, source]) => source);
    expect(sources).toEqual([
      expect.stringContaining('gl_Position = vec4(0, 0, 0.875, 1);'),
      expect.stringContaining('_fragColor = vec4(1, 0, 0.75, 1);'),
      expect.stringContaining('gl_Position = vec4(0, 0, 0.5, 1);'),
      expect.stringContaining('_fragColor = vec4(1, 0, 0.75, 1);'),
      expect.stringContaining('gl_Position = vec4(0, 0, 0.5, 1);'),
      expect.stringContaining('_fragColor = vec4(1, 0, 0.625, 1);'),
      expect.stringContaining('gl_Position = vec4(0, 0, 0.125, 1);'),
      expect.stringContaining('_fragColor = vec4(1, 0, 0.25, 1);'),
    ]);
    expect(configure).toHaveBeenCalledOnce();
    expect(gl.linkProgram).toHaveBeenCalledTimes(4);
    expect(gl.createVertexArray).toHaveBeenCalledOnce();

    root.destroy();
    expect(gl.deleteProgram).toHaveBeenCalledTimes(4);
    expect(() => branch.createRenderPipeline(descriptor)).toThrow(/destroyed/i);
  });

  it('shares programs but not uniform bindings across independently configured pipelines', ({
    gl,
  }) => {
    const root = initWithGL({ gl });
    const factor = tgpu.accessor(d.f32);
    const a = root.createUniform(d.f32, 0.25).$name('gain');
    const b = root.createUniform(d.f32, 0.5).$name('gain');
    const descriptor = {
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(factor.$, 0, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(factor.$);
      },
    };

    const first = root.with(factor, a).createRenderPipeline(descriptor);
    const second = root.pipe((cfg) => cfg.with(factor, b)).createRenderPipeline(descriptor);
    expect(() => root.createRenderPipeline(descriptor)).toThrow(/Missing value for/);
    expect(gl.linkProgram).toHaveBeenCalledOnce();
    const sources = vi.mocked(gl.shaderSource).mock.calls.map(([, source]) => source);
    expect(sources).toEqual([
      expect.stringContaining('uniform float gain;'),
      expect.stringContaining('uniform float gain;'),
    ]);

    first.draw(3);
    second.draw(3);
    a.write(0.75);
    first.draw(3);
    expect(vi.mocked(gl.uniform1f).mock.calls.map(([, value]) => value)).toEqual([0.25, 0.5, 0.75]);
    root.destroy();
  });
});

describe('TgpuRootWebGL - createRenderPipeline', () => {
  it('compiles GLSL shaders from TypeGPU vertex/fragment functions', ({ gl }) => {
    const root = initWithGL({ gl });

    const vertFn = tgpu.vertexFn({
      out: { pos: d.builtin.position },
    }) /* wgsl */ `{ return Out(vec4f(0.0, 0.0, 0.0, 1.0)); }`;

    const fragFn = tgpu.fragmentFn({
      out: d.vec4f,
    }) /* wgsl */ `{ return vec4f(1.0, 0.0, 0.0, 1.0); }`;

    const pipeline = root.createRenderPipeline({
      vertex: vertFn,
      fragment: fragFn,
    });
    expect(pipeline).toBeDefined();

    // Should have created and compiled shaders
    expect(gl.createShader).toHaveBeenCalledTimes(2);
    expect(gl.compileShader).toHaveBeenCalledTimes(2);
    expect(gl.createProgram).toHaveBeenCalledTimes(1);
    expect(gl.linkProgram).toHaveBeenCalledTimes(1);
  });

  it('works in environments without WebGPU globals', ({ gl }) => {
    vi.stubGlobal('GPUBufferUsage', undefined);
    vi.stubGlobal('GPUTextureUsage', undefined);
    vi.stubGlobal('GPUShaderStage', undefined);
    try {
      const root = initWithGL({ gl });
      const pipeline = root.createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f(1, 0, 0, 1);
        },
      });
      expect(pipeline).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('console.log in shaders', () => {
    const fragment = () => {
      'use gpu';
      console.log(d.u32(1));
      return d.vec4f();
    };

    it('becomes a no-op', () => {
      const glsl = tgpu.resolve([fragment], glOptions());
      expect(glsl).toContain('/* console.log() */');
      expect(glsl).not.toMatch(/console\.log\(\s*\d/);
    });

    it('is a no-op in render pipelines created by the WebGL root', ({ gl }) => {
      // The WebGL root stands in for a WebGPU root, so a WGSL log generator would try to
      // allocate log buffers through it, and fail in browsers without WebGPU.
      vi.stubGlobal('GPUBufferUsage', undefined);
      vi.stubGlobal('GPUTextureUsage', undefined);
      vi.stubGlobal('GPUShaderStage', undefined);
      try {
        const root = initWithGL({ gl });
        const pipeline = root.createRenderPipeline({
          vertex: () => {
            'use gpu';
            return { $position: d.vec4f(0, 0, 0, 1) };
          },
          fragment,
        });
        pipeline.draw(3);
      } finally {
        vi.unstubAllGlobals();
      }

      const sources = vi.mocked(gl.shaderSource).mock.calls.map((call) => call[1]);
      expect(sources.some((source) => source.includes('/* console.log() */'))).toBe(true);
    });

    // Built packages read their own copy of `DEV` (from `dist/`), which spying on the source
    // module doesn't reach.
    const skipInBuilt = isTestingBuiltTypegpu();

    it.skipIf(skipInBuilt)('warns once in development', () => {
      using warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      using _ = vi.spyOn(env, 'DEV', 'get').mockReturnValue(true);
      const twoLogs = () => {
        'use gpu';
        console.log(d.u32(1));
        console.log(d.u32(2));
        return d.vec4f();
      };
      tgpu.resolve([twoLogs], glOptions());
      tgpu.resolve([fragment], glOptions());
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'console.log' isn't supported"));
    });

    it.skipIf(skipInBuilt)("doesn't warn outside of development", () => {
      using warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      using _ = vi.spyOn(env, 'DEV', 'get').mockReturnValue(false);
      tgpu.resolve([fragment], glOptions());
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('supports withColorAttachment and draw', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });

    const vertFn = tgpu.vertexFn({
      out: { pos: d.builtin.position },
    }) /* wgsl */ `{ return Out(vec4f(0.0, 0.0, 0.0, 1.0)); }`;

    const fragFn = tgpu.fragmentFn({
      out: d.vec4f,
    }) /* wgsl */ `{ return vec4f(1.0, 0.0, 0.0, 1.0); }`;

    const canvas = createHTMLCanvas({});
    const ctx = root.configureContext({ canvas });
    const pipeline = root.createRenderPipeline({
      vertex: vertFn,
      fragment: fragFn,
    });

    pipeline.withColorAttachment({ view: ctx }).draw(3);

    expect(gl.useProgram).toHaveBeenCalled();
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 0, 3);
  });

  it('draw uses firstVertex parameter', ({ gl }) => {
    const root = initWithGL({ gl });

    const vertFn = tgpu.vertexFn({
      out: { pos: d.builtin.position },
    }) /* wgsl */ `{ return Out(vec4f(0.0, 0.0, 0.0, 1.0)); }`;

    const fragFn = tgpu.fragmentFn({
      out: d.vec4f,
    }) /* wgsl */ `{ return vec4f(1.0, 0.0, 0.0, 1.0); }`;

    const pipeline = root.createRenderPipeline({
      vertex: vertFn,
      fragment: fragFn,
    });
    pipeline.draw(6, 1, 3);

    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 3, 6);
  });
});

describe('TgpuRootWebGL - textures', () => {
  it('destroys remaining textures and their framebuffers exactly once', ({ gl }) => {
    const root = initWithGL({ gl });
    const textures = Array.from({ length: 3 }, () =>
      root.createTexture({ size: [1, 1], format: 'rgba8unorm' }).$usage('render'),
    );
    for (const texture of textures) {
      texture.createView('render');
    }

    textures[0]?.destroy();
    root.destroy();
    for (const texture of textures) {
      expect(texture.destroyed).toBe(true);
    }

    const nativeTextures = vi.mocked(gl.createTexture).mock.results.map((result) => result.value);
    const framebuffers = vi.mocked(gl.createFramebuffer).mock.results.map((result) => result.value);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(nativeTextures.length);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(framebuffers.length);
    for (const raw of nativeTextures) {
      expect(
        vi.mocked(gl.deleteTexture).mock.calls.filter(([deleted]) => deleted === raw),
      ).toHaveLength(1);
    }
    for (const framebuffer of framebuffers) {
      expect(
        vi.mocked(gl.deleteFramebuffer).mock.calls.filter(([deleted]) => deleted === framebuffer),
      ).toHaveLength(1);
    }

    root.destroy();
    for (const texture of textures) {
      texture.destroy();
    }
    expect(gl.deleteTexture).toHaveBeenCalledTimes(nativeTextures.length);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(framebuffers.length);
  });

  it('uploads CPU data to a 2D texture', ({ gl }) => {
    const root = initWithGL({ gl });
    const texture = root.createTexture({ size: [2, 2], format: 'rgba8unorm' });
    const pixels = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
    ]);

    texture.write(pixels);

    expect(gl.texStorage2D).toHaveBeenCalledWith(gl.TEXTURE_2D, 1, gl.RGBA8, 2, 2);
    expect(gl.texSubImage2D).toHaveBeenCalledWith(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      2,
      2,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels,
    );
  });

  it('renders to a texture attachment', ({ gl }) => {
    const root = initWithGL({ gl });
    const target = root.createTexture({ size: [32, 16], format: 'rgba8unorm' }).$usage('render');
    const renderView = target.createView('render');
    const pipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 1);
      },
    });

    pipeline.withColorAttachment({ view: renderView }).draw(3);

    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      expect.anything(),
      0,
    );
    expect(gl.viewport).toHaveBeenCalledWith(0, 0, 32, 16);
  });

  it('samples a texture in another render pipeline', ({ gl }) => {
    const root = initWithGL({ gl });
    const texture = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('sampled');
    const view = texture.createView();
    const sampler = root.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });
    const pipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1), uv: d.vec2f(0.5) };
      },
      fragment: ({ uv }) => {
        'use gpu';
        return std.textureSample(view.$, sampler.$, uv);
      },
    });

    pipeline.draw(3);

    expect(gl.bindSampler).toHaveBeenCalledWith(0, expect.anything());
    expect(gl.uniform1i).toHaveBeenCalledWith(expect.anything(), 0);
    const sources = vi.mocked(gl.shaderSource).mock.calls.map((call) => call[1]);
    expect(sources.some((source) => source.includes('uniform sampler2D'))).toBe(true);
    expect(sources.some((source) => source.includes('texture('))).toBe(true);
  });

  it('flips render-to-texture samples and preserves CPU upload orientation', ({ gl }) => {
    const root = initWithGL({ gl });
    const texture = root
      .createTexture({ size: [2, 2], format: 'rgba8unorm' })
      .$usage('render', 'sampled');
    const renderPipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 1);
      },
    });
    renderPipeline.withColorAttachment({ view: texture.createView('render') }).draw(3);

    const view = texture.createView();
    const sampler = root.createSampler({});
    const samplePipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1), uv: d.vec2f(0.25, 0.75) };
      },
      fragment: ({ uv }) => {
        'use gpu';
        return std.textureSample(view.$, sampler.$, uv);
      },
    });

    vi.mocked(gl.uniform1i).mockClear();
    samplePipeline.draw(3);
    const renderTargetFlipCalls = vi
      .mocked(gl.uniform1i)
      .mock.calls.filter(
        ([location]) => (location as unknown as { name?: string }).name?.includes('flipY') === true,
      );
    expect(renderTargetFlipCalls).toEqual([[expect.anything(), 1]]);

    texture.write(new Uint8Array(2 * 2 * 4));
    vi.mocked(gl.uniform1i).mockClear();
    samplePipeline.draw(3);
    const cpuUploadFlipCalls = vi
      .mocked(gl.uniform1i)
      .mock.calls.filter(
        ([location]) => (location as unknown as { name?: string }).name?.includes('flipY') === true,
      );
    expect(cpuUploadFlipCalls).toEqual([[expect.anything(), 0]]);

    const sources = vi.mocked(gl.shaderSource).mock.calls.map((call) => call[1]);
    expect(sources.some((source) => source.includes('1.0 -'))).toBe(true);
  });
});

// TODO: Track destroying buffers once buffers can be created
// describe('TgpuRootWebGL - destroy', () => {
//   it('destroys buffers on destroy()', ({ gl }) => {
//     const root = initWithGL({ gl });

//     root.destroy();

//     expect(gl.deleteBuffer).toHaveBeenCalledTimes(2);
//   });
// });
