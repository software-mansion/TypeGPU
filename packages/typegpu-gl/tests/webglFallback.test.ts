import { describe, expect, vi } from 'vitest';
import { tgpu, d, std } from 'typegpu';
import { glOptions, initWithGL } from '@typegpu/gl';
import { isTestingBuiltTypegpu } from 'typegpu-testing-utility/config';
import * as env from '../src/env.ts';
import type { WebGLBufferImpl } from '../src/webglBuffer.ts';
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
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'texture format bgra8unorm' (supported formats: r8unorm, rg8unorm, rgba8unorm, rgba8unorm-srgb, rgba16float, rgba32float, depth16unorm, depth24plus, depth24plus-stencil8, depth32float, depth32float-stencil8). Use WebGPU for full TypeGPU functionality.]`,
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
  it('returns a WebGLRenderContext with the provided canvas', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });

    const targetCanvas = createHTMLCanvas({ width: 800, height: 600 });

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
    expect(gl.drawArraysInstanced).toHaveBeenCalledWith(gl.TRIANGLES, 0, 3, 1);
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

    expect(gl.drawArraysInstanced).toHaveBeenCalledWith(gl.TRIANGLES, 3, 6, 1);
  });
});

describe('TgpuRootWebGL - pipeline builders', () => {
  it('returns new pipelines that do not affect each other', ({ gl }) => {
    const root = initWithGL({ gl });
    const createTarget = () =>
      root
        .createTexture({ size: [4, 4], format: 'rgba8unorm' })
        .$usage('render')
        .createView('render');
    const targetA = createTarget();
    const targetB = createTarget();
    const [framebufferA, framebufferB] = vi
      .mocked(gl.createFramebuffer)
      .mock.results.map((result) => result.value);

    const base = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 1);
      },
    });
    const pipelineA = base.withColorAttachment({ view: targetA, clearValue: [1, 0, 0, 1] });
    const pipelineB = base.withColorAttachment({ view: targetB, loadOp: 'load' });

    expect(pipelineA).not.toBe(base);
    expect(pipelineB).not.toBe(pipelineA);

    pipelineB.draw(3);
    expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, framebufferB);
    expect(gl.clear).not.toHaveBeenCalled();

    pipelineA.draw(3);
    expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, framebufferA);
    expect(gl.clearColor).toHaveBeenLastCalledWith(1, 0, 0, 1);

    // The base pipeline has no attachment, so it draws into the canvas of the context
    vi.mocked(gl.bindFramebuffer).mockClear();
    base.draw(3);
    const [[, canvasFramebuffer]] = vi.mocked(gl.bindFramebuffer).mock.calls as [
      [number, WebGLFramebuffer],
    ];
    expect(canvasFramebuffer).not.toBe(framebufferA);
    expect(canvasFramebuffer).not.toBe(framebufferB);
    expect(canvasFramebuffer).not.toBeNull();
    // Creating derived pipelines doesn't recompile anything
    expect(gl.linkProgram).toHaveBeenCalledTimes(1);
  });
});

describe('TgpuRootWebGL - presenting to a canvas', () => {
  function createPipeline(root: ReturnType<typeof initWithGL>) {
    return root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 1);
      },
    });
  }

  function bitmapRendererOf(canvas: HTMLCanvasElement) {
    return canvas.getContext('bitmaprenderer') as unknown as {
      transferFromImageBitmap: ReturnType<typeof vi.fn>;
    };
  }

  it('presents every draw of the same task as one image', async ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    const context = root.configureContext({ canvas });
    const pipeline = createPipeline(root);
    const offscreen = gl.canvas as OffscreenCanvas;

    pipeline.withColorAttachment({ view: context }).draw(3);
    pipeline.withColorAttachment({ view: context, loadOp: 'load' }).draw(3);

    // Transferring resets the drawing buffer, so it cannot happen between the draws
    expect(offscreen.transferToImageBitmap).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(offscreen.transferToImageBitmap).toHaveBeenCalledTimes(1);
    expect(bitmapRendererOf(canvas).transferFromImageBitmap).toHaveBeenCalledTimes(1);
  });

  it('flips the image back when presenting', async ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    createPipeline(root)
      .withColorAttachment({ view: root.configureContext({ canvas }) })
      .draw(3);
    await Promise.resolve();

    // Rendered textures store the top row first, while GL's window Y points up
    const sources = vi.mocked(gl.shaderSource).mock.calls.map((call) => call[1]);
    const copyFragment = sources.find((source) => source.includes('sampler2D source'));
    expect(copyFragment).toContain(
      'texelFetch(source, ivec2(texel.x, textureSize(source, 0).y - 1 - texel.y), 0)',
    );
  });

  it('keeps the images of canvases drawn into in turns apart', async ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const first = createHTMLCanvas({ width: 100, height: 100 });
    const second = createHTMLCanvas({ width: 200, height: 100 });
    const firstContext = root.configureContext({ canvas: first });
    const pipeline = createPipeline(root);

    pipeline.withColorAttachment({ view: firstContext }).draw(3);
    pipeline.withColorAttachment({ view: root.configureContext({ canvas: second }) }).draw(3);
    // Each canvas has its own hidden texture, so nothing is lost by going back to the first one
    pipeline.withColorAttachment({ view: firstContext, loadOp: 'load' }).draw(3);
    expect(bitmapRendererOf(first).transferFromImageBitmap).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(bitmapRendererOf(first).transferFromImageBitmap).toHaveBeenCalledTimes(1);
    expect(bitmapRendererOf(second).transferFromImageBitmap).toHaveBeenCalledTimes(1);
    expect((gl.canvas as OffscreenCanvas).width).toBe(200);
  });

  it('keeps the pending image through an attachment-free draw', async ({
    gl,
    createHTMLCanvas,
  }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    const pipeline = createPipeline(root);
    const offscreen = gl.canvas as OffscreenCanvas;

    pipeline.withColorAttachment({ view: root.configureContext({ canvas }) }).draw(3);
    // Draws into the hidden texture of the context's own canvas, not the pending image
    createPipeline(root).draw(3);
    expect(offscreen.transferToImageBitmap).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(offscreen.transferToImageBitmap).toHaveBeenCalledTimes(1);
  });

  it('presents the canvases of every root created with the same context', async ({
    gl,
    createHTMLCanvas,
  }) => {
    const firstRoot = initWithGL({ gl });
    const secondRoot = initWithGL({ gl });
    const first = createHTMLCanvas({});
    const second = createHTMLCanvas({});

    createPipeline(firstRoot)
      .withColorAttachment({ view: firstRoot.configureContext({ canvas: first }) })
      .draw(3);
    createPipeline(secondRoot)
      .withColorAttachment({ view: secondRoot.configureContext({ canvas: second }) })
      .draw(3);
    expect(bitmapRendererOf(first).transferFromImageBitmap).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(bitmapRendererOf(first).transferFromImageBitmap).toHaveBeenCalledTimes(1);
    expect(bitmapRendererOf(second).transferFromImageBitmap).toHaveBeenCalledTimes(1);
  });

  it('skips presenting an empty drawing buffer', async ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({ width: 0, height: 100 });
    const pipeline = createPipeline(root);

    pipeline.withColorAttachment({ view: root.configureContext({ canvas }) }).draw(3);
    await Promise.resolve();

    expect((gl.canvas as OffscreenCanvas).transferToImageBitmap).not.toHaveBeenCalled();
    expect(bitmapRendererOf(canvas).transferFromImageBitmap).not.toHaveBeenCalled();
  });

  it('skips presenting when the context is lost', async ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    const pipeline = createPipeline(root);

    pipeline.withColorAttachment({ view: root.configureContext({ canvas }) }).draw(3);
    vi.mocked(gl.isContextLost).mockReturnValue(true);
    await Promise.resolve();

    expect((gl.canvas as OffscreenCanvas).transferToImageBitmap).not.toHaveBeenCalled();
    expect(bitmapRendererOf(canvas).transferFromImageBitmap).not.toHaveBeenCalled();
  });

  it("renders straight into the canvas of the root's context", async ({ createHTMLCanvas }) => {
    const canvas = createHTMLCanvas({ width: 300, height: 150 });
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
    const root = initWithGL({ gl });
    const setWidth = vi.fn();
    Object.defineProperty(canvas, 'width', { get: () => 300, set: setWidth });

    createPipeline(root)
      .withColorAttachment({ view: root.configureContext({ canvas }) })
      .draw(3);
    await Promise.resolve();

    // The browser presents it, nothing is transferred or resized
    expect(bitmapRendererOf(canvas).transferFromImageBitmap).not.toHaveBeenCalled();
    expect(setWidth).not.toHaveBeenCalled();
    expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, null);
    expect(gl.viewport).toHaveBeenCalledWith(0, 0, 300, 150);
    // Other canvases can't be rendered into from this context
    expect(() => root.configureContext({ canvas: createHTMLCanvas({}) })).toThrow(
      "WebGL fallback does not support 'rendering into a canvas other than the one of the WebGL context'",
    );
  });

  it("can't render into its own OffscreenCanvas and other canvases", ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    root.configureContext({ canvas: gl.canvas as OffscreenCanvas });

    // Presenting onto the other canvas would take the drawing buffer of its own away
    expect(() => root.configureContext({ canvas: createHTMLCanvas({}) })).toThrow(
      "WebGL fallback does not support 'rendering into both the canvas of the WebGL context and other canvases'",
    );
  });

  it('keeps rendering into other canvases after refusing its own', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    root.configureContext({ canvas: createHTMLCanvas({}) });

    expect(() => root.configureContext({ canvas: gl.canvas as OffscreenCanvas })).toThrow(
      "WebGL fallback does not support 'rendering into both the canvas of the WebGL context and other canvases'",
    );
    expect(() => root.configureContext({ canvas: createHTMLCanvas({}) })).not.toThrow();
  });

  it('presents the pending image when the root is destroyed', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    const pipeline = createPipeline(root);

    pipeline.withColorAttachment({ view: root.configureContext({ canvas }) }).draw(3);
    root.destroy();

    expect(bitmapRendererOf(canvas).transferFromImageBitmap).toHaveBeenCalledTimes(1);
  });

  it('presents only once when the root is destroyed before the microtask runs', async ({
    gl,
    createHTMLCanvas,
  }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    const pipeline = createPipeline(root);

    pipeline.withColorAttachment({ view: root.configureContext({ canvas }) }).draw(3);
    root.destroy();
    await Promise.resolve();

    expect(bitmapRendererOf(canvas).transferFromImageBitmap).toHaveBeenCalledTimes(1);
  });

  it('throws when configuring a canvas that cannot be presented onto', ({
    gl,
    createHTMLCanvas,
  }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({});
    vi.mocked(canvas.getContext).mockImplementation(() => null);

    expect(() => root.configureContext({ canvas })).toThrow(/'bitmaprenderer' context/);
  });

  it('resizes the drawing buffer only when the size changes', async ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({ width: 320, height: 240 });
    const context = root.configureContext({ canvas });
    const pipeline = createPipeline(root);

    const offscreen = gl.canvas as OffscreenCanvas;
    let width = offscreen.width;
    const setWidth = vi.fn((value: number) => {
      width = value;
    });
    Object.defineProperty(offscreen, 'width', { get: () => width, set: setWidth });

    for (let frame = 0; frame < 2; frame++) {
      pipeline.withColorAttachment({ view: context }).draw(3);
      await Promise.resolve();
    }

    expect(setWidth).toHaveBeenCalledTimes(1);
    expect(offscreen.width).toBe(320);
    expect(offscreen.height).toBe(240);
  });

  it('copies the hidden texture of a canvas into the drawing buffer when presenting', async ({
    gl,
    createHTMLCanvas,
  }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({ width: 64, height: 32 });
    createPipeline(root)
      .withColorAttachment({ view: root.configureContext({ canvas }) })
      .draw(3);
    const [hiddenTexture] = vi.mocked(gl.createTexture).mock.results.map((r) => r.value);
    // The pass renders into the hidden texture
    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      hiddenTexture,
      0,
    );
    vi.mocked(gl.bindFramebuffer).mockClear();

    await Promise.resolve();
    expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, null);
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 64, 32);
    expect(gl.bindTexture).toHaveBeenLastCalledWith(gl.TEXTURE_2D, hiddenTexture);
    expect(gl.drawArrays).toHaveBeenLastCalledWith(gl.TRIANGLES, 0, 3);
    expect(gl.disable).toHaveBeenCalledWith(gl.BLEND);
  });

  it('recreates the hidden texture when the canvas is resized', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const canvas = createHTMLCanvas({ width: 64, height: 32 });
    const pipeline = createPipeline(root).withColorAttachment({
      view: root.configureContext({ canvas }),
    });

    pipeline.draw(3);
    pipeline.draw(3);
    expect(gl.texStorage2D).toHaveBeenCalledTimes(1);

    canvas.width = 128;
    pipeline.draw(3);
    expect(gl.texStorage2D).toHaveBeenCalledTimes(2);
    expect(gl.texStorage2D).toHaveBeenLastCalledWith(gl.TEXTURE_2D, 1, gl.RGBA8, 128, 32);
    const [oldTexture] = vi.mocked(gl.createTexture).mock.results.map((r) => r.value);
    expect(gl.deleteTexture).toHaveBeenCalledWith(oldTexture);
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

  it('accepts a texture as a color attachment', ({ gl }) => {
    const root = initWithGL({ gl });
    const target = root.createTexture({ size: [8, 8], format: 'rgba8unorm' }).$usage('render');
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

    pipeline.withColorAttachment({ view: target }).draw(3);
    pipeline.withColorAttachment({ view: target, loadOp: 'load' }).draw(3);

    // The texture's default render view is reused
    expect(gl.createFramebuffer).toHaveBeenCalledOnce();
    expect(gl.bindFramebuffer).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      vi.mocked(gl.createFramebuffer).mock.results[0]?.value,
    );
    expect(gl.viewport).toHaveBeenCalledWith(0, 0, 8, 8);
    expect(() => pipeline.withColorAttachment({ view: target, resolveTarget: target })).toThrow(
      "WebGL fallback does not support 'resolveTarget'",
    );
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

  it('stores rendered textures top row first, like CPU uploads', ({ gl }) => {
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

    const view = texture.createView().$name('view');
    const sampler = root.createSampler({});
    const samplePipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1), uv: d.vec2f(0.25, 0.75) };
      },
      fragment: ({ uv }) => {
        'use gpu';
        return std.textureSample(view.$, sampler.$, uv) + std.textureLoad(view.$, d.vec2i(0), 0);
      },
    });
    samplePipeline.draw(3);

    const [renderVertex, , , sampleFragment] = vi
      .mocked(gl.shaderSource)
      .mock.calls.map((call) => call[1]);
    // Flipping clip space Y makes GL's window Y point down, like in WebGPU
    expect(renderVertex).toContain(`\
    gl_Position = vec4(0, 0, 0, 1);
    gl_Position.y = -gl_Position.y;
    gl_Position.z = 2.0 * gl_Position.z - gl_Position.w;`);
    // So textures are sampled the same way whether they were rendered into or not
    expect(sampleFragment).toContain('(texture(view, _arg_0.uv) + texelFetch(view, ivec2(0), 0))');
    expect(sampleFragment).not.toContain('flip');
  });
});

describe('TgpuRootWebGL - destroy', () => {
  it('destroys buffers on destroy()', ({ gl }) => {
    const root = initWithGL({ gl });
    const vertices = root.createBuffer(d.arrayOf(d.vec2f, 3)).$usage('vertex');
    const indices = root.createBuffer(d.arrayOf(d.u16, 3)).$usage('index');
    root.createBuffer(d.f32); // Never used, so it has no GL buffer
    for (const buffer of [vertices, indices]) {
      (buffer as unknown as WebGLBufferImpl<d.AnyData>).sync();
    }

    root.destroy();

    const glBuffers = vi.mocked(gl.createBuffer).mock.results.map((result) => result.value);
    expect(glBuffers).toHaveLength(2);
    for (const glBuffer of glBuffers) {
      expect(gl.deleteBuffer).toHaveBeenCalledWith(glBuffer);
    }
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(2);
  });
});
