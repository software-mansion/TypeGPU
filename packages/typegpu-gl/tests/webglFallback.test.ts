import { describe, expect, vi } from 'vitest';
import { tgpu, d, std } from 'typegpu';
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
  it('creates mutable storage buffers, which map-style compute pipelines write', async ({ gl }) => {
    const root = initWithGL({ gl });

    const mutable = root.createMutable(d.f32, 2);
    expect(await mutable.read()).toBe(2);
  });

  it('creates read-only storage buffers, which shaders read through textures', async ({ gl }) => {
    const root = initWithGL({ gl });

    const readonly = root.createReadonly(d.f32, 1);
    expect(await readonly.read()).toBe(1);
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
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'texture format bgra8unorm' (supported formats: r8unorm, rg8unorm, rgba8unorm, rgba8unorm-srgb, rgba16float, rgba32float, depth16unorm, depth24plus, depth24plus-stencil8, depth32float). Use WebGPU for full TypeGPU functionality.]`,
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
    expect(sources.some((source) => source.includes('uniform highp sampler2D'))).toBe(true);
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

describe('TgpuRootWebGL - render targets', () => {
  const vertex = () => {
    'use gpu';
    return { $position: d.vec4f(0, 0, 0, 1) };
  };
  const gBuffer = tgpu.fragmentFn({
    out: { albedo: d.vec4f, normal: d.location(2, d.vec4f), depth: d.builtin.fragDepth },
  })(() => {
    'use gpu';
    return { albedo: d.vec4f(1), normal: d.vec4f(0, 0, 1, 0), depth: 0.5 };
  });

  function targets(root: ReturnType<typeof initWithGL>) {
    const color = () => root.createTexture({ size: [8, 4], format: 'rgba8unorm' }).$usage('render');
    return {
      albedo: color(),
      normal: color(),
      depth: root.createTexture({ size: [8, 4], format: 'depth24plus' }).$usage('render'),
    };
  }

  it('attaches each color target at the location of its output', ({ gl }) => {
    const root = initWithGL({ gl });
    const { albedo, normal } = targets(root);
    const pipeline = root.createRenderPipeline({ vertex, fragment: gBuffer });

    pipeline
      .withColorAttachment({
        albedo: { view: albedo, clearValue: [1, 0, 0, 1] },
        normal: { view: normal.createView('render'), loadOp: 'load' },
      })
      .draw(3);

    const [rawAlbedo, rawNormal] = vi.mocked(gl.createTexture).mock.results.map((r) => r.value);
    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      rawAlbedo,
      0,
    );
    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0 + 2,
      gl.TEXTURE_2D,
      rawNormal,
      0,
    );
    expect(gl.drawBuffers).toHaveBeenCalledWith([
      gl.COLOR_ATTACHMENT0,
      gl.NONE,
      gl.COLOR_ATTACHMENT0 + 2,
    ]);
    // Only the target that isn't loaded is cleared, through its draw buffer
    expect(gl.clearBufferfv).toHaveBeenCalledTimes(1);
    expect(gl.clearBufferfv).toHaveBeenCalledWith(gl.COLOR, 0, [1, 0, 0, 1]);
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 8, 4);
  });

  it('only changes attachments when the targets change', ({ gl }) => {
    const root = initWithGL({ gl });
    const { albedo, normal } = targets(root);
    const pipeline = root.createRenderPipeline({ vertex, fragment: gBuffer });
    const attachments = { albedo: { view: albedo }, normal: { view: normal } };

    pipeline.withColorAttachment(attachments).draw(3);
    const attached = vi.mocked(gl.framebufferTexture2D).mock.calls.length;
    pipeline.withColorAttachment(attachments).draw(3);
    expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(attached);
    expect(gl.checkFramebufferStatus).toHaveBeenCalledTimes(1);

    pipeline.withColorAttachment({ albedo: { view: normal }, normal: { view: albedo } }).draw(3);
    expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(attached + 2);
  });

  it('tests and writes depth with a depth attachment', ({ gl }) => {
    const root = initWithGL({ gl });
    const { albedo, normal, depth } = targets(root);
    const pipeline = root.createRenderPipeline({
      vertex,
      fragment: gBuffer,
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    pipeline
      .withColorAttachment({ albedo: { view: albedo }, normal: { view: normal } })
      .withDepthStencilAttachment({
        view: depth,
        depthClearValue: 0.75,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
      .draw(3);

    const rawDepth = vi.mocked(gl.createTexture).mock.results[2]?.value;
    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      rawDepth,
      0,
    );
    expect(gl.clearBufferfv).toHaveBeenCalledWith(gl.DEPTH, 0, [0.75]);
    expect(gl.enable).toHaveBeenCalledWith(gl.DEPTH_TEST);
    expect(gl.depthFunc).toHaveBeenCalledWith(gl.LESS);
    expect(gl.depthMask).toHaveBeenLastCalledWith(true);

    // The fragment stage writes the depth too
    const sources = vi.mocked(gl.shaderSource).mock.calls.map((call) => call[1]);
    expect(sources.some((source) => source.includes('gl_FragDepth = '))).toBe(true);
  });

  it("doesn't test depth without a depth attachment", ({ gl }) => {
    const root = initWithGL({ gl });
    const pipeline = root.createRenderPipeline({
      vertex,
      fragment: () => {
        'use gpu';
        return d.vec4f(1);
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    pipeline.draw(3);
    expect(gl.disable).toHaveBeenCalledWith(gl.DEPTH_TEST);
    expect(gl.enable).not.toHaveBeenCalledWith(gl.DEPTH_TEST);
  });

  it('draws to a canvas next to other targets through a stand-in texture', ({
    gl,
    createHTMLCanvas,
  }) => {
    const root = initWithGL({ gl });
    const { normal, depth } = targets(root);
    const canvas = createHTMLCanvas({ width: 8, height: 4 });
    const context = root.configureContext({ canvas });
    const pipeline = root.createRenderPipeline({
      vertex,
      fragment: gBuffer,
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    pipeline
      .withColorAttachment({ albedo: { view: context }, normal: { view: normal } })
      .withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear', depthStoreOp: 'store' })
      .draw(3);

    expect(gl.readBuffer).toHaveBeenCalledWith(gl.COLOR_ATTACHMENT0);
    expect(gl.blitFramebuffer).toHaveBeenCalledWith(
      0,
      0,
      8,
      4,
      0,
      0,
      8,
      4,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    );
    const bitmaprenderer = canvas.getContext('bitmaprenderer') as ImageBitmapRenderingContext;
    expect(bitmaprenderer.transferFromImageBitmap).toHaveBeenCalledOnce();
  });

  it('throws for a missing color attachment', ({ gl }) => {
    const root = initWithGL({ gl });
    const { albedo } = targets(root);
    const pipeline = root.createRenderPipeline({ vertex, fragment: gBuffer });
    expect(() =>
      // oxlint-disable-next-line typescript/no-explicit-any
      pipeline.withColorAttachment({ albedo: { view: albedo } } as any).draw(3),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: A color attachment by the name of 'normal' was not provided to the shader.]`,
    );
  });

  it('throws for blend states that differ between targets', ({ gl }) => {
    const root = initWithGL({ gl });
    const additive = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: {} } as const;
    expect(() =>
      root.createRenderPipeline({
        vertex,
        fragment: gBuffer,
        targets: { albedo: { blend: additive } },
      }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'different blend states for different color targets' (WebGL 2 blends every draw buffer the same way). Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('draws instances', ({ gl }) => {
    const root = initWithGL({ gl });
    const pipeline = root.createRenderPipeline({
      vertex,
      fragment: () => {
        'use gpu';
        return d.vec4f(1);
      },
      primitive: { topology: 'triangle-strip', cullMode: 'back' },
    });
    pipeline.draw(4, 10, 2);
    expect(gl.drawArraysInstanced).toHaveBeenCalledWith(gl.TRIANGLE_STRIP, 2, 4, 10);
    expect(gl.cullFace).toHaveBeenCalledWith(gl.BACK);
  });

  it('deletes its framebuffer and stand-in texture on destroy', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const { normal } = targets(root);
    const context = root.configureContext({ canvas: createHTMLCanvas({ width: 8, height: 4 }) });
    root
      .createRenderPipeline({ vertex, fragment: gBuffer })
      .withColorAttachment({ albedo: { view: context }, normal: { view: normal } })
      .draw(3);
    root.destroy();
    const framebuffers = vi.mocked(gl.createFramebuffer).mock.results.map((r) => r.value);
    const textures = vi.mocked(gl.createTexture).mock.results.map((r) => r.value);
    for (const framebuffer of framebuffers) {
      expect(gl.deleteFramebuffer).toHaveBeenCalledWith(framebuffer);
    }
    for (const texture of textures) {
      expect(gl.deleteTexture).toHaveBeenCalledWith(texture);
    }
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
