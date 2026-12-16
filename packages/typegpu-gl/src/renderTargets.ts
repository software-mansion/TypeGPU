import { WebGLFallbackUnsupportedError } from './errors.ts';
import {
  attachmentPoint,
  WebGLTextureImpl,
  type WebGLTextureRenderView,
  type WebGLTextureView,
} from './webglTexture.ts';

type GL = WebGL2RenderingContext;

export interface WebGLRenderContext {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly alphaMode?: string | undefined;
}

/** What can be rendered to: a canvas, a texture (its first mip level), or a view of a texture */
export type WebGLAttachmentView =
  | WebGLRenderContext
  | WebGLTextureRenderView
  | WebGLTextureView
  | WebGLTextureImpl;

export interface WebGLColorAttachment {
  view: WebGLAttachmentView;
  loadOp?: GPULoadOp | undefined;
  storeOp?: GPUStoreOp | undefined;
  clearValue?: GPUColor | undefined;
}

export interface WebGLDepthStencilAttachment {
  view: Exclude<WebGLAttachmentView, WebGLRenderContext>;
  depthClearValue?: number | undefined;
  depthLoadOp?: GPULoadOp | undefined;
  depthStoreOp?: GPUStoreOp | undefined;
  depthReadOnly?: boolean | undefined;
  stencilClearValue?: GPUStencilValue | undefined;
  stencilLoadOp?: GPULoadOp | undefined;
  stencilStoreOp?: GPUStoreOp | undefined;
  stencilReadOnly?: boolean | undefined;
}

/** One mip level of a texture, as attached to a framebuffer */
export interface TextureTarget {
  readonly texture: WebGLTextureImpl;
  readonly level: number;
  readonly size: readonly [number, number];
}

export function textureTarget(
  view: Exclude<WebGLAttachmentView, WebGLRenderContext>,
): TextureTarget {
  const texture = view instanceof WebGLTextureImpl ? view : view.texture;
  if (view instanceof WebGLTextureImpl && !texture.usableAsRender) {
    throw new Error("Texture is not usable as a render target. Add .$usage('render').");
  }
  const level = view instanceof WebGLTextureImpl ? 0 : (view.descriptor.baseMipLevel ?? 0);
  return {
    texture,
    level,
    size: [Math.max(1, texture.width >> level), Math.max(1, texture.height >> level)],
  };
}

export function isRenderContext(view: WebGLAttachmentView): view is WebGLRenderContext {
  return 'canvas' in view;
}

export function colorOf(clear: GPUColor | undefined): [number, number, number, number] {
  if (clear === undefined) {
    return [0, 0, 0, 0];
  }
  if (Symbol.iterator in Object(clear)) {
    const [r = 0, g = 0, b = 0, a = 0] = clear as Iterable<number>;
    return [r, g, b, a];
  }
  const { r, g, b, a } = clear as GPUColorDict;
  return [r, g, b, a];
}

/**
 * A framebuffer the root owns, for passes that a texture's own framebuffer can't do: several
 * color targets, or a depth target. Attachments are only changed when they differ from the
 * previous pass, so a pipeline drawn every frame into the same targets doesn't touch them.
 */
export class ScratchFramebuffer {
  readonly #gl: GL;
  #framebuffer: WebGLFramebuffer | undefined;
  #colors: (TextureTarget | undefined)[] = [];
  #depth: TextureTarget | undefined;

  constructor(gl: GL) {
    this.#gl = gl;
  }

  bind(colors: readonly (TextureTarget | undefined)[], depth: TextureTarget | undefined): void {
    const gl = this.#gl;
    if (this.#framebuffer === undefined) {
      const framebuffer = gl.createFramebuffer();
      if (!framebuffer) throw new Error('Failed to create WebGL framebuffer');
      this.#framebuffer = framebuffer;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);

    let changed = false;
    const count = Math.max(colors.length, this.#colors.length);
    for (let location = 0; location < count; location++) {
      const target = colors[location];
      if (!sameTarget(target, this.#colors[location])) {
        changed = true;
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0 + location,
          gl.TEXTURE_2D,
          target?.texture.raw ?? null,
          target?.level ?? 0,
        );
      }
    }

    if (!sameTarget(depth, this.#depth)) {
      changed = true;
      if (this.#depth !== undefined) {
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          attachmentPoint(gl, this.#depth.texture.format),
          gl.TEXTURE_2D,
          null,
          0,
        );
      }
      if (depth !== undefined) {
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          attachmentPoint(gl, depth.texture.format),
          gl.TEXTURE_2D,
          depth.texture.raw,
          depth.level,
        );
      }
    }

    if (changed || colors.length !== this.#colors.length) {
      // Fragment outputs go to the attachment of the same location, the gaps go nowhere
      gl.drawBuffers(colors.map((target, i) => (target ? gl.COLOR_ATTACHMENT0 + i : gl.NONE)));
    }
    this.#colors = [...colors];
    this.#depth = depth;

    if (changed) {
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(
          `The render targets can't be rendered to together by this WebGL 2 implementation (framebuffer status ${status}). They must all have the same size, and renderable formats.`,
        );
      }
    }
  }

  destroy(): void {
    if (this.#framebuffer !== undefined) {
      this.#gl.deleteFramebuffer(this.#framebuffer);
      this.#framebuffer = undefined;
    }
    this.#colors = [];
    this.#depth = undefined;
  }
}

function sameTarget(a: TextureTarget | undefined, b: TextureTarget | undefined): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return a.texture.raw === b.texture.raw && a.level === b.level && !a.texture.destroyed;
}

/**
 * A texture with the size of a canvas, standing in for it in passes that use the scratch
 * framebuffer. The default framebuffer can't be combined with textures, so what's rendered here
 * is copied to it afterwards.
 */
export class CanvasStandIn {
  readonly #gl: GL;
  #target: TextureTarget | undefined;

  constructor(gl: GL) {
    this.#gl = gl;
  }

  target(width: number, height: number): TextureTarget {
    const current = this.#target;
    if (current !== undefined && current.size[0] === width && current.size[1] === height) {
      return current;
    }
    current?.texture.destroy();
    const texture = new WebGLTextureImpl(this.#gl, { size: [width, height], format: 'rgba8unorm' });
    texture.usableAsRender = true;
    this.#target = { texture, level: 0, size: [width, height] };
    return this.#target;
  }

  /** Copies the stand-in, attached at `location` of the bound framebuffer, to the canvas */
  present(location: number): void {
    const gl = this.#gl;
    const target = this.#target;
    if (target === undefined) return;
    const [width, height] = target.size;
    gl.readBuffer(gl.COLOR_ATTACHMENT0 + location);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  destroy(): void {
    this.#target?.texture.destroy();
    this.#target = undefined;
  }
}

const compareFunctions: Record<GPUCompareFunction, keyof GL> = {
  never: 'NEVER',
  less: 'LESS',
  equal: 'EQUAL',
  'less-equal': 'LEQUAL',
  greater: 'GREATER',
  'not-equal': 'NOTEQUAL',
  'greater-equal': 'GEQUAL',
  always: 'ALWAYS',
};

export function compareFunction(gl: GL, compare: GPUCompareFunction | undefined): number {
  return gl[compareFunctions[compare ?? 'always']] as number;
}

const blendFactors: Record<string, keyof GL> = {
  zero: 'ZERO',
  one: 'ONE',
  src: 'SRC_COLOR',
  'one-minus-src': 'ONE_MINUS_SRC_COLOR',
  'src-alpha': 'SRC_ALPHA',
  'one-minus-src-alpha': 'ONE_MINUS_SRC_ALPHA',
  dst: 'DST_COLOR',
  'one-minus-dst': 'ONE_MINUS_DST_COLOR',
  'dst-alpha': 'DST_ALPHA',
  'one-minus-dst-alpha': 'ONE_MINUS_DST_ALPHA',
  'src-alpha-saturated': 'SRC_ALPHA_SATURATE',
  constant: 'CONSTANT_COLOR',
  'one-minus-constant': 'ONE_MINUS_CONSTANT_COLOR',
};

const blendOperations: Record<GPUBlendOperation, keyof GL> = {
  add: 'FUNC_ADD',
  subtract: 'FUNC_SUBTRACT',
  'reverse-subtract': 'FUNC_REVERSE_SUBTRACT',
  min: 'MIN',
  max: 'MAX',
};

function blendFactor(gl: GL, factor: GPUBlendFactor | undefined, fallback: GPUBlendFactor): number {
  const name = blendFactors[factor ?? fallback];
  if (name === undefined) {
    throw new WebGLFallbackUnsupportedError(`the '${factor}' blend factor`);
  }
  return gl[name] as number;
}

export interface BlendState {
  readonly equation: readonly [rgb: number, alpha: number];
  readonly factors: readonly [srcRgb: number, dstRgb: number, srcAlpha: number, dstAlpha: number];
}

export function blendState(gl: GL, blend: GPUBlendState): BlendState {
  const { color, alpha } = blend;
  return {
    equation: [
      gl[blendOperations[color.operation ?? 'add']] as number,
      gl[blendOperations[alpha.operation ?? 'add']] as number,
    ],
    factors: [
      blendFactor(gl, color.srcFactor, 'one'),
      blendFactor(gl, color.dstFactor, 'zero'),
      blendFactor(gl, alpha.srcFactor, 'one'),
      blendFactor(gl, alpha.dstFactor, 'zero'),
    ],
  };
}

export function sameBlendState(a: BlendState | undefined, b: BlendState | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.equation.every((v, i) => v === b.equation[i]) &&
      a.factors.every((v, i) => v === b.factors[i]))
  );
}
