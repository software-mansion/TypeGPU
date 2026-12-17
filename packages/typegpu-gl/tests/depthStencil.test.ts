import { describe, expect, vi } from 'vitest';
import { d, tgpu, type DepthStencilAttachment, type TgpuRoot } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import type { WebGLTextureImpl } from '../src/webglTexture.ts';
import { it } from './utils/extendedTest.ts';

const depthStencil = {
  format: 'depth24plus',
  depthWriteEnabled: true,
  depthCompare: 'less',
} as const;

function createPipeline(root: TgpuRoot, state: GPUDepthStencilState | null = depthStencil) {
  return root.createRenderPipeline({
    vertex: () => {
      'use gpu';
      return { $position: d.vec4f(0, 0, 0, 1) };
    },
    fragment: () => {
      'use gpu';
      return d.vec4f(1, 0, 0, 1);
    },
    targets: { format: 'rgba8unorm' },
    depthStencil: state ?? undefined,
  });
}

function createColorTarget(root: TgpuRoot) {
  return root.createTexture({ size: [64, 32], format: 'rgba8unorm' }).$usage('render');
}

/** What an app can pass when it has no depth texture on the WebGL root */
const placeholderView = {} as DepthStencilAttachment['view'];

/**
 * Emulates what GL does with a vertex's position: runs the statements the generated vertex
 * shader applies to `gl_Position.z` after writing it, then the viewport transform with the
 * default depth range of [0, 1] (the WebGL root never changes it).
 */
function glWindowDepth(vertexGlsl: string, [x, y, z, w]: readonly number[]): number {
  const position = { x, y, z: z ?? 0, w: w ?? 1 };
  const statements = [...vertexGlsl.matchAll(/gl_Position\.z = ([^;]+);/g)];
  for (const [, rhs] of statements) {
    // oxlint-disable-next-line typescript/no-implied-eval
    position.z = new Function('gl_Position', `return ${rhs};`)(position) as number;
  }
  const ndcZ = position.z / position.w;
  return (ndcZ + 1) / 2;
}

function vertexSources(gl: WebGL2RenderingContext): string[] {
  return vi
    .mocked(gl.shaderSource)
    .mock.calls.map(([, source]) => source)
    .filter((source) => source.includes('gl_Position'));
}

describe('TgpuRootWebGL - depth testing', () => {
  it('clears and tests against the depth buffer of the canvas', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({}) });

    createPipeline(root)
      .withColorAttachment({ view: context })
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0.5,
      })
      .draw(3);

    expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, null);
    expect(gl.clearDepth).toHaveBeenCalledWith(0.5);
    expect(gl.clear).toHaveBeenCalledWith(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // Depth writes are enabled for the clear, which is affected by the depth mask in GL
    expect(vi.mocked(gl.depthMask).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(gl.clear).mock.invocationCallOrder[0] ?? Number.NaN,
    );
    expect(gl.enable).toHaveBeenCalledWith(gl.DEPTH_TEST);
    expect(gl.depthFunc).toHaveBeenCalledWith(gl.LESS);
    expect(gl.depthMask).toHaveBeenLastCalledWith(true);
  });

  it('keeps the depth buffer and respects depthReadOnly', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({}) });

    createPipeline(root)
      .withColorAttachment({ view: context, loadOp: 'load' })
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
        depthReadOnly: true,
      })
      .draw(3);

    expect(gl.clear).not.toHaveBeenCalled();
    expect(gl.enable).toHaveBeenCalledWith(gl.DEPTH_TEST);
    expect(gl.depthMask).toHaveBeenLastCalledWith(false);
  });

  it('attaches depth textures created by the root', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);
    const depth = root.createTexture({ size: [64, 32], format: 'depth24plus' }).$usage('render');
    const depthRaw = vi.mocked(gl.createTexture).mock.results[1]?.value;
    const pipeline = createPipeline(root).withColorAttachment({
      view: color.createView('render'),
    });

    expect(gl.texStorage2D).toHaveBeenCalledWith(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 64, 32);

    const createdFramebuffers = vi.mocked(gl.createFramebuffer).mock.calls.length;
    for (const depthLoadOp of ['clear', 'load'] as const) {
      pipeline
        .withDepthStencilAttachment({ view: depth, depthLoadOp, depthStoreOp: 'store' })
        .draw(3);
    }

    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      depthRaw,
      0,
    );
    // One framebuffer for both draws
    expect(gl.createFramebuffer).toHaveBeenCalledTimes(createdFramebuffers + 1);
    expect(gl.renderbufferStorage).not.toHaveBeenCalled();
  });

  it('attaches depth-stencil textures to the depth-stencil attachment point', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);
    const depth = root
      .createTexture({ size: [64, 32], format: 'depth24plus-stencil8' })
      .$usage('render');

    createPipeline(root, { ...depthStencil, format: 'depth24plus-stencil8' })
      .withColorAttachment({ view: color.createView('render') })
      .withDepthStencilAttachment({
        view: depth.createView('render'),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
      .draw(3);

    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_STENCIL_ATTACHMENT,
      gl.TEXTURE_2D,
      expect.anything(),
      0,
    );
  });

  it('gives texture targets an implicit depth buffer when no depth texture is passed', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);
    const pipeline = createPipeline(root).withColorAttachment({ view: color });

    pipeline
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
      .draw(3);
    pipeline
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      })
      .draw(3);

    // Created once, and shared by both passes
    expect(gl.renderbufferStorage).toHaveBeenCalledOnce();
    expect(gl.renderbufferStorage).toHaveBeenCalledWith(
      gl.RENDERBUFFER,
      gl.DEPTH24_STENCIL8,
      64,
      32,
    );
    expect(gl.framebufferRenderbuffer).toHaveBeenCalledOnce();
    expect(gl.framebufferRenderbuffer).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_STENCIL_ATTACHMENT,
      gl.RENDERBUFFER,
      vi.mocked(gl.createRenderbuffer).mock.results[0]?.value,
    );
  });

  it('does not attach a depth buffer to passes that have none', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root).createView('render');
    const colorOnlyFramebuffer = vi.mocked(gl.createFramebuffer).mock.results[0]?.value;

    createPipeline(root)
      .withColorAttachment({ view: color })
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
      .draw(3);
    vi.mocked(gl.bindFramebuffer).mockClear();
    createPipeline(root, null).withColorAttachment({ view: color, loadOp: 'load' }).draw(3);

    expect(gl.bindFramebuffer).toHaveBeenNthCalledWith(1, gl.FRAMEBUFFER, colorOnlyFramebuffer);
    expect(gl.disable).toHaveBeenCalledWith(gl.DEPTH_TEST);
  });

  it('releases cached framebuffers and depth buffers with the target texture', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);

    createPipeline(root)
      .withColorAttachment({ view: color })
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
      .draw(3);
    color.destroy();

    const framebuffers = vi.mocked(gl.createFramebuffer).mock.results.map((r) => r.value);
    for (const framebuffer of framebuffers) {
      expect(gl.deleteFramebuffer).toHaveBeenCalledWith(framebuffer);
    }
    expect(gl.deleteRenderbuffer).toHaveBeenCalledWith(
      vi.mocked(gl.createRenderbuffer).mock.results[0]?.value,
    );
  });

  it('applies depth bias', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({}) });

    createPipeline(root, { ...depthStencil, depthBias: 2, depthBiasSlopeScale: 1.5 })
      .withColorAttachment({ view: context })
      .withDepthStencilAttachment({ view: placeholderView, depthLoadOp: 'load' })
      .draw(3);

    expect(gl.enable).toHaveBeenCalledWith(gl.POLYGON_OFFSET_FILL);
    expect(gl.polygonOffset).toHaveBeenCalledWith(1.5, 2);
  });

  it('renders depth-only passes into depth textures', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [32, 32], format: 'depth32float' }).$usage('render');

    root
      .createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0.5, 1) };
        },
        depthStencil: { ...depthStencil, format: 'depth32float' },
      })
      .withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear', depthStoreOp: 'store' })
      .draw(3);

    const fragmentSource = vi.mocked(gl.shaderSource).mock.calls[1]?.[1];
    expect(fragmentSource).toContain('void main() {}');
    // A framebuffer with only the depth texture attached
    expect(gl.drawBuffers).toHaveBeenCalledWith([gl.NONE]);
    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      expect.anything(),
      0,
    );
    expect(gl.viewport).toHaveBeenCalledWith(0, 0, 32, 32);
    expect(gl.clear).toHaveBeenCalledWith(gl.DEPTH_BUFFER_BIT);
  });

  it("doesn't write any color without a fragment shader", ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [16, 8], format: 'depth24plus' }).$usage('render');

    root
      .createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0.5, 1) };
        },
        depthStencil,
      })
      .withDepthStencilAttachment({ view: depth })
      .draw(3);

    // The empty fragment shader leaves the color undefined, so it can't be written
    expect(gl.colorMask).toHaveBeenLastCalledWith(false, false, false, false);
    expect(gl.disable).toHaveBeenCalledWith(gl.BLEND);
  });

  it('throws when a pipeline with depth state has no depth attachment', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() => createPipeline(root).draw(3)).toThrow(/requires a depth-stencil attachment/);
  });

  it("gives canvases their own depth buffer, whatever the context's attributes", ({
    gl,
    createHTMLCanvas,
  }) => {
    vi.mocked(gl.getContextAttributes).mockReturnValue({ depth: false, stencil: false });
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({ width: 64, height: 32 }) });

    createPipeline(root, {
      format: 'depth24plus-stencil8',
      depthWriteEnabled: true,
      depthCompare: 'less',
      stencilFront: { compare: 'equal' },
    })
      .withColorAttachment({ view: context })
      .withDepthStencilAttachment({ view: placeholderView, depthLoadOp: 'clear' })
      .draw(3);

    expect(gl.renderbufferStorage).toHaveBeenCalledWith(
      gl.RENDERBUFFER,
      gl.DEPTH24_STENCIL8,
      64,
      32,
    );
    expect(gl.enable).toHaveBeenCalledWith(gl.STENCIL_TEST);
  });

  it('cannot write to depth textures from the CPU', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [2, 2], format: 'depth32float' }).$usage('render');

    expect(() => depth.write(new Float32Array(4))).toThrow(
      "WebGL fallback does not support 'writing to depth textures'",
    );
  });
});

describe('TgpuRootWebGL - depth range', () => {
  it('maps WebGPU depth onto the depth buffer as is', ({ gl }) => {
    const root = initWithGL({ gl });
    // A fragment at z/w = 0.25, with perspective
    const clipPosition = [0, 0, 0.5, 2] as const;
    const pipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0.5, 2) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 1);
      },
      targets: { format: 'rgba8unorm' },
      depthStencil,
    });

    pipeline
      .withColorAttachment({ view: createColorTarget(root) })
      .withDepthStencilAttachment({
        view: placeholderView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0.5,
      })
      .draw(3);

    expect(gl.clearDepth).toHaveBeenCalledWith(0.5);
    expect(gl.depthFunc).toHaveBeenCalledWith(gl.LESS);

    const [vertexGlsl = ''] = vertexSources(gl);
    // The fragment has to pass a 'less' test against the cleared 0.5, like in WebGPU.
    // Without remapping the depth range, GL would put it at (0.25 + 1) / 2 = 0.625.
    const depth = glWindowDepth(vertexGlsl, clipPosition);
    expect(depth).toBe(0.25);
    expect(depth).toBeLessThan(0.5);
    // The whole WebGPU range maps onto the whole depth buffer
    expect(glWindowDepth(vertexGlsl, [0, 0, 0, 1])).toBe(0);
    expect(glWindowDepth(vertexGlsl, [0, 0, 1, 1])).toBe(1);
  });

  it('remaps the depth on every return path', ({ gl }) => {
    const root = initWithGL({ gl });
    root.createRenderPipeline({
      vertex: ({ $vertexIndex: i }) => {
        'use gpu';
        if (i === 0) {
          return { $position: d.vec4f(0, 0, 0.5, 2) };
        }
        return { $position: d.vec4f(1, 1, 0.5, 2) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1);
      },
      targets: { format: 'rgba8unorm' },
    });

    const [vertexGlsl = ''] = vertexSources(gl);
    const returns = vertexGlsl.split('return;').slice(0, -1);
    expect(returns).toHaveLength(2);
    for (const beforeReturn of returns) {
      const lastWrite = beforeReturn.lastIndexOf('gl_Position = ');
      expect(lastWrite).not.toBe(-1);
      expect(beforeReturn.slice(lastWrite)).toContain(
        'gl_Position.z = 2.0 * gl_Position.z - gl_Position.w;',
      );
    }
  });
});

describe('TgpuRootWebGL - depth-only passes', () => {
  it('renders into the depth texture when there is no color attachment', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [16, 8], format: 'depth24plus' }).$usage('render');
    const depthRaw = vi.mocked(gl.createTexture).mock.results[0]?.value;

    createPipeline(root)
      .withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear', depthStoreOp: 'store' })
      .draw(3);

    const depthOnlyFramebuffer = vi.mocked(gl.createFramebuffer).mock.results[0]?.value;
    expect(gl.createFramebuffer).toHaveBeenCalledOnce();
    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      depthRaw,
      0,
    );
    // The fragment output is written into no draw buffer
    expect(gl.drawBuffers).toHaveBeenCalledWith([gl.NONE]);
    // The framebuffer bound when drawing (the default one gets bound back after the pass)
    const drawOrder = vi.mocked(gl.drawArraysInstanced).mock.invocationCallOrder[0] ?? Number.NaN;
    const bindsBeforeDraw = vi
      .mocked(gl.bindFramebuffer)
      .mock.calls.filter(
        (_, i) => (vi.mocked(gl.bindFramebuffer).mock.invocationCallOrder[i] ?? 0) < drawOrder,
      );
    expect(bindsBeforeDraw.at(-1)).toEqual([gl.FRAMEBUFFER, depthOnlyFramebuffer]);
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 16, 8);
    // No color buffer to clear
    expect(gl.clear).toHaveBeenCalledWith(gl.DEPTH_BUFFER_BIT);
    expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  });

  it('throws for a placeholder view when there is nothing to render into', ({ gl }) => {
    const root = initWithGL({ gl });
    const pipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f(0, 0, 0, 1) };
      },
      depthStencil,
    });

    expect(() =>
      pipeline.withDepthStencilAttachment({ view: placeholderView, depthLoadOp: 'clear' }).draw(3),
    ).toThrow('A render pass without a color attachment needs a depth texture');
    expect(gl.drawArraysInstanced).not.toHaveBeenCalled();
  });

  it("gives the context's canvas its own depth buffer for a placeholder view", ({ gl }) => {
    const root = initWithGL({ gl });

    // Without a color attachment, the output goes to the canvas of the context
    createPipeline(root)
      .withDepthStencilAttachment({ view: placeholderView, depthLoadOp: 'clear' })
      .draw(3);

    expect(gl.renderbufferStorage).toHaveBeenCalledWith(
      gl.RENDERBUFFER,
      gl.DEPTH24_STENCIL8,
      gl.canvas.width,
      gl.canvas.height,
    );
    expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  });
});

describe('TgpuRootWebGL - depth attachment views', () => {
  /**
   * A sampled view of a depth texture as the WebGL root creates it when no schema is given.
   * The types only allow depth-typed views as attachments, but JS code (or a cast) can pass
   * this one, which used to fall back to the implicit depth buffer without an error.
   */
  function untypedView(texture: { createView(): unknown }): DepthStencilAttachment['view'] {
    return texture.createView() as DepthStencilAttachment['view'];
  }

  it('attaches the texture of a sampled depth view', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root
      .createTexture({ size: [64, 32], format: 'depth24plus' })
      .$usage('sampled', 'render');
    const depthRaw = vi.mocked(gl.createTexture).mock.results[0]?.value;

    createPipeline(root)
      .withColorAttachment({ view: createColorTarget(root) })
      .withDepthStencilAttachment({ view: untypedView(depth), depthLoadOp: 'clear' })
      .draw(3);

    expect(gl.framebufferTexture2D).toHaveBeenCalledWith(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      depthRaw,
      0,
    );
    expect(gl.renderbufferStorage).not.toHaveBeenCalled();
  });

  it('throws for a sampled depth view of a texture without the render usage', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [64, 32], format: 'depth24plus' }).$usage('sampled');

    expect(() =>
      createPipeline(root)
        .withColorAttachment({ view: createColorTarget(root) })
        .withDepthStencilAttachment({ view: untypedView(depth), depthLoadOp: 'clear' })
        .draw(3),
    ).toThrow("Add .$usage('render')");
  });

  it('throws for a sampled view of a color texture', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = root
      .createTexture({ size: [64, 32], format: 'rgba8unorm' })
      .$usage('sampled', 'render');

    expect(() =>
      createPipeline(root)
        .withColorAttachment({ view: createColorTarget(root) })
        .withDepthStencilAttachment({ view: untypedView(color), depthLoadOp: 'clear' })
        .draw(3),
    ).toThrow("format 'rgba8unorm' cannot be used as a depth-stencil attachment");
  });

  it('rejects depth-typed sampled views when they are created', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root
      .createTexture({ size: [64, 32], format: 'depth24plus' })
      .$usage('sampled', 'render');

    // Sampling depth textures isn't supported yet, so this never reaches the render pass
    expect(() => depth.createView(d.textureDepth2d())).toThrow(
      "WebGL fallback does not support 'texture_depth_2d texture views'",
    );
  });
});

describe('TgpuRootWebGL - attachment sizes', () => {
  it('throws when the attachments differ in size, like WebGPU', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [32, 32], format: 'depth24plus' }).$usage('render');
    const framebuffersBefore = vi.mocked(gl.createFramebuffer).mock.calls.length;

    expect(() =>
      createPipeline(root)
        .withColorAttachment({ view: createColorTarget(root) })
        .withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear' })
        .draw(3),
    ).toThrow(
      "The attachments of a render pass must all have the same size, got 'rgba8unorm' 64x32, 'depth24plus' 32x32.",
    );
    // Only the color target's own framebuffer, nothing for the rejected pass
    expect(gl.createFramebuffer).toHaveBeenCalledTimes(framebuffersBefore + 1);
  });

  it('compares the sizes of the attached mip levels', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = root
      .createTexture({ size: [64, 32], format: 'rgba8unorm', mipLevelCount: 2 })
      .$usage('render');
    const depth = root.createTexture({ size: [32, 16], format: 'depth24plus' }).$usage('render');

    expect(() =>
      createPipeline(root)
        .withColorAttachment({ view: color.createView('render', { baseMipLevel: 1 }) })
        .withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear' })
        .draw(3),
    ).not.toThrow();
  });
});

describe('TgpuRootWebGL - framebuffer release callbacks', () => {
  it('does not accumulate callbacks on a color target paired with recreated depth textures', ({
    gl,
  }) => {
    const root = initWithGL({ gl });
    const colorTarget = createColorTarget(root);
    // The WebGL root's textures, which is where release callbacks get registered
    const color = colorTarget as unknown as WebGLTextureImpl;
    const pipeline = createPipeline(root).withColorAttachment({ view: colorTarget });

    // Tracks which of the callbacks registered on the color target are still registered
    const registered = new Set<() => void>();
    const onDestroy = color.onDestroy.bind(color);
    vi.spyOn(color, 'onDestroy').mockImplementation((callback) => {
      registered.add(callback);
      const unsubscribe = onDestroy(callback);
      return () => {
        registered.delete(callback);
        unsubscribe();
      };
    });

    // e.g. the depth texture being recreated on every resize
    for (let i = 0; i < 5; i++) {
      const depth = root.createTexture({ size: [64, 32], format: 'depth24plus' }).$usage('render');
      pipeline.withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear' }).draw(3);
      depth.destroy();
    }

    expect(color.onDestroy).toHaveBeenCalledTimes(5);
    expect(registered.size).toBe(0);
    // Every framebuffer of a destroyed depth texture got deleted
    const passFramebuffers = vi.mocked(gl.createFramebuffer).mock.results.slice(1);
    expect(passFramebuffers).toHaveLength(5);
    for (const { value } of passFramebuffers) {
      expect(gl.deleteFramebuffer).toHaveBeenCalledWith(value);
    }
  });
});

describe('TgpuRootWebGL - stencil', () => {
  it('applies the stencil state and reference', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);

    createPipeline(root, {
      format: 'depth24plus-stencil8',
      depthWriteEnabled: false,
      depthCompare: 'always',
      stencilFront: { compare: 'equal', passOp: 'replace' },
      stencilReadMask: 0x0f,
    })
      .withColorAttachment({ view: color })
      .withDepthStencilAttachment({
        view: placeholderView,
        stencilLoadOp: 'clear',
        stencilStoreOp: 'store',
        stencilClearValue: 1,
      })
      .withStencilReference(3)
      .draw(3);

    expect(gl.clearStencil).toHaveBeenCalledWith(1);
    // Depth isn't read-only, so it gets cleared too, like in WebGPU
    expect(gl.clear).toHaveBeenCalledWith(
      gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT,
    );
    expect(gl.enable).toHaveBeenCalledWith(gl.STENCIL_TEST);
    expect(gl.stencilFuncSeparate).toHaveBeenCalledWith(gl.FRONT, gl.EQUAL, 3, 0x0f);
    expect(gl.stencilOpSeparate).toHaveBeenCalledWith(gl.FRONT, gl.KEEP, gl.KEEP, gl.REPLACE);
    expect(gl.stencilFuncSeparate).toHaveBeenCalledWith(gl.BACK, gl.ALWAYS, 3, 0x0f);
    expect(gl.stencilMaskSeparate).toHaveBeenLastCalledWith(gl.BACK, 0xffffffff);
  });

  it('truncates the stencil reference to 8 bits, like WebGPU', ({ gl }) => {
    const root = initWithGL({ gl });
    const pipeline = createPipeline(root, {
      format: 'depth24plus-stencil8',
      depthWriteEnabled: false,
      depthCompare: 'always',
      stencilFront: { compare: 'equal' },
    })
      .withColorAttachment({ view: createColorTarget(root) })
      .withDepthStencilAttachment({ view: placeholderView });

    for (const [reference, expected] of [
      [256, 0],
      [257, 1],
      [0x1ff, 0xff],
    ] as const) {
      pipeline.withStencilReference(reference).draw(3);
      // GL would clamp these to 255 instead
      expect(gl.stencilFuncSeparate).toHaveBeenLastCalledWith(
        gl.BACK,
        gl.ALWAYS,
        expected,
        0xffffffff,
      );
    }
  });

  it('leaves the stencil test off for the default stencil state', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({}) });

    createPipeline(root)
      .withColorAttachment({ view: context })
      .withDepthStencilAttachment({ view: placeholderView, depthLoadOp: 'clear' })
      .draw(3);

    expect(gl.disable).toHaveBeenCalledWith(gl.STENCIL_TEST);
    expect(gl.enable).not.toHaveBeenCalledWith(gl.STENCIL_TEST);
  });
});

describe('TgpuRootWebGL - depth-stencil validation', () => {
  it('clears aspects that are not read-only by default, like WebGPU', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);
    const stencilPipeline = createPipeline(root, {
      ...depthStencil,
      format: 'depth24plus-stencil8',
    }).withColorAttachment({ view: color });

    stencilPipeline.withDepthStencilAttachment({ view: placeholderView }).draw(3);
    expect(gl.clear).toHaveBeenLastCalledWith(
      gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT,
    );

    stencilPipeline
      .withDepthStencilAttachment({
        view: placeholderView,
        depthReadOnly: true,
        stencilReadOnly: true,
      })
      .draw(3);
    expect(gl.clear).toHaveBeenLastCalledWith(gl.COLOR_BUFFER_BIT);
  });

  it('throws when the attachment format differs from the pipeline', ({ gl }) => {
    const root = initWithGL({ gl });
    const depth = root.createTexture({ size: [64, 32], format: 'depth32float' }).$usage('render');

    expect(() =>
      createPipeline(root)
        .withColorAttachment({ view: createColorTarget(root) })
        .withDepthStencilAttachment({ view: depth })
        .draw(3),
    ).toThrow("has format 'depth32float', but the pipeline was created for 'depth24plus'");
  });

  it('throws for a depth-stencil attachment on a pipeline without depthStencil', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() =>
      createPipeline(root, null)
        .withColorAttachment({ view: createColorTarget(root) })
        .withDepthStencilAttachment({ view: placeholderView })
        .draw(3),
    ).toThrow('created without depthStencil state');
  });

  it('throws for stencil state with a depth-only format', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() =>
      createPipeline(root, { ...depthStencil, stencilFront: { compare: 'equal' } }),
    ).toThrow("format 'depth24plus' has no stencil aspect");
  });

  it('renders into a canvas with a depth texture, after a depth pre-pass', ({
    gl,
    createHTMLCanvas,
  }) => {
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({ width: 64, height: 32 }) });
    const depth = root.createTexture({ size: [64, 32], format: 'depth24plus' }).$usage('render');
    const depthRaw = vi.mocked(gl.createTexture).mock.results[0]?.value;

    root
      .createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0, 1) };
        },
        depthStencil,
      })
      .withDepthStencilAttachment({ view: depth, depthLoadOp: 'clear' })
      .draw(3);
    vi.mocked(gl.clear).mockClear();
    createPipeline(root, { ...depthStencil, depthWriteEnabled: false, depthCompare: 'equal' })
      .withColorAttachment({ view: context })
      .withDepthStencilAttachment({ view: depth, depthLoadOp: 'load', depthReadOnly: true })
      .draw(3);

    // Both passes test against the same texture, and the second one keeps its contents
    const depthAttachments = vi
      .mocked(gl.framebufferTexture2D)
      .mock.calls.filter(([, attachment]) => attachment === gl.DEPTH_ATTACHMENT);
    expect(depthAttachments).toHaveLength(2);
    for (const [, , , texture] of depthAttachments) {
      expect(texture).toBe(depthRaw);
    }
    expect(gl.clear).toHaveBeenCalledWith(gl.COLOR_BUFFER_BIT);
  });

  it('throws for a view that is not an object', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() =>
      createPipeline(root)
        .withColorAttachment({ view: createColorTarget(root) })
        .withDepthStencilAttachment({
          view: undefined as unknown as DepthStencilAttachment['view'],
        })
        .draw(3),
    ).toThrow("got 'undefined'");
  });

  it('reuses the framebuffer and depth buffer of views created every frame', ({ gl }) => {
    const root = initWithGL({ gl });
    const color = createColorTarget(root);
    const pipeline = createPipeline(root);

    for (let frame = 0; frame < 3; frame++) {
      pipeline
        .withColorAttachment({ view: color.createView('render') })
        .withDepthStencilAttachment({ view: placeholderView })
        .draw(3);
    }

    // One for the view on its own, one with the implicit depth buffer
    expect(gl.createFramebuffer).toHaveBeenCalledTimes(2);
    expect(gl.createRenderbuffer).toHaveBeenCalledTimes(1);
  });
});

describe('TgpuRootWebGL - fragment depth', () => {
  function fragmentSource(gl: WebGL2RenderingContext): string | undefined {
    return vi
      .mocked(gl.shaderSource)
      .mock.calls.map(([, source]) => source)
      .find((source) => source.includes('gl_FragDepth'));
  }

  it('writes $fragDepth into gl_FragDepth', ({ gl, createHTMLCanvas }) => {
    const root = initWithGL({ gl });
    const context = root.configureContext({ canvas: createHTMLCanvas({}) });

    root
      .createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return { $fragDepth: 0.25, color: d.vec4f(1) };
        },
        targets: { color: { format: 'rgba8unorm' } },
        depthStencil,
      })
      .withColorAttachment({ color: { view: context } })
      .withDepthStencilAttachment({ view: placeholderView })
      .draw(3);

    const source = fragmentSource(gl);
    expect(source).toContain('gl_FragDepth = 0.25;');
    expect(source?.match(/ out /g)).toHaveLength(1);
    expect(source).toContain('layout(location=0) out vec4 vary_color;');
  });

  it('writes declared fragDepth outputs into gl_FragDepth', ({ gl }) => {
    const root = initWithGL({ gl });
    const fragment = tgpu.fragmentFn({
      out: { color: d.vec4f, depth: d.builtin.fragDepth, normal: d.vec4f },
    })(() => {
      'use gpu';
      return { color: d.vec4f(1), depth: 0.75, normal: d.vec4f(0, 0, 1, 1) };
    });
    const createTarget = () =>
      root.createTexture({ size: [16, 16], format: 'rgba8unorm' }).$usage('render');

    root
      .createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0, 1) };
        },
        fragment,
        targets: { color: { format: 'rgba8unorm' }, normal: { format: 'rgba8unorm' } },
        depthStencil,
      })
      .withColorAttachment({
        color: { view: createTarget() },
        normal: { view: createTarget() },
      })
      .withDepthStencilAttachment({ view: placeholderView })
      .draw(3);

    const source = fragmentSource(gl);
    expect(source).toContain('gl_FragDepth = 0.75;');
    expect(source).toContain('layout(location=0) out vec4 vary_color;');
    expect(source).toContain('layout(location=1) out vec4 vary_normal;');
    expect(gl.drawBuffers).toHaveBeenCalledWith([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  });

  it('throws for output builtins GLSL ES 3.00 does not have', ({ gl }) => {
    const root = initWithGL({ gl });

    expect(() =>
      root.createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return { $sampleMask: d.u32(1), color: d.vec4f(1) };
        },
        targets: { color: { format: 'rgba8unorm' } },
      }),
    ).toThrow("WebGL fallback does not support 'the 'sample_mask' output builtin'");
  });
});
