/**
 * WebGL 2 fallback backend for TypeGPU.
 *
 * Provides a limited implementation of TgpuRoot that uses WebGL 2 instead of WebGPU.
 * Only render pipelines with vertex + fragment shaders are supported.
 * Compute operations, storage buffers, etc. throw WebGLFallbackUnsupportedError.
 */

import {
  tgpu,
  d,
  patchArrayBuffer,
  readFromArrayBuffer,
  writeToArrayBuffer,
  type BufferInitialData,
  type BufferWriteOptions,
  type TgpuBuffer,
  type TgpuFixedSampler,
  type TgpuRenderPipeline,
  type TgpuRoot,
  type TgpuTexture,
  type TgpuVertexFn,
  type TextureProps,
} from 'typegpu';
import { getName, makeDereferenceable, makeResolvable, setName, snip, wgsir } from 'typegpu/~internal';

import { WebGLFallbackUnsupportedError } from './errors.ts';
import { resolveGlsl } from './glOptions.ts';
import type { GlslManifest, StageIO } from './glsl/stages.ts';
import {
  blendState,
  CanvasStandIn,
  colorOf,
  compareFunction,
  isRenderContext,
  sameBlendState,
  ScratchFramebuffer,
  textureTarget,
  type BlendState,
  type WebGLColorAttachment,
  type WebGLDepthStencilAttachment,
  type WebGLRenderContext,
} from './renderTargets.ts';
import { declareResource, resourceOf } from './resources.ts';
import {
  WebGLSamplerImpl,
  WebGLTextureImpl,
  WebGLTextureRenderView,
  WebGLTextureView,
  asTgpuSampler,
  asTgpuTexture,
} from './webglTexture.ts';

// ----------
// Public API
// ----------

export type { WebGLRenderContext };

export interface TgpuWebGLRenderPipeline {
  /**
   * A single attachment for a single output, or a record of attachments, keyed like the outputs
   * of the fragment function, for several.
   */
  withColorAttachment(
    attachment: WebGLColorAttachment | Record<string, WebGLColorAttachment>,
  ): this;
  withDepthStencilAttachment(attachment: WebGLDepthStencilAttachment): this;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number): void;
}

interface WebGLUniform<TData extends d.AnyWgslData = d.AnyWgslData> {
  readonly resourceType: 'uniform';
  readonly dataType: TData;
  write(data: d.Infer<TData>): void;

  readonly $: d.InferGPU<TData>;

  /** @internal The latest ArrayBuffer representation of the written data */
  readonly buffer: ArrayBuffer;
}

// ----------
// Implementation
// ----------

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed:\n${log}\n\nSource:\n${source}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSource: string,
  fragSource: string,
): WebGLProgram {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSource);
  let frag: WebGLShader | undefined;

  try {
    frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSource);

    const program = gl.createProgram();
    if (!program) throw new Error('Failed to create WebGL program');

    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`Program linking failed: ${log}`);
    }

    return program;
  } finally {
    gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
  }
}

interface UniformBinding {
  uniform: WebGLUniformImpl<d.AnyWgslData>;
  location: WebGLUniformLocation;
  set: (gl: WebGL2RenderingContext, location: WebGLUniformLocation, data: ArrayBuffer) => void;
}

interface TextureBinding {
  view: WebGLTextureView;
  sampler: WebGLSamplerImpl | undefined;
  location: WebGLUniformLocation;
  flipLocation: WebGLUniformLocation | null;
}

type UniformSetter = UniformBinding['set'];

/**
 * Sets one scalar, vector or matrix of a uniform, read from `offset` in the uniform's data
 * (laid out by TypeGPU, like a WGSL buffer).
 */
function leafSetter(type: wgsir.TypeNode, offset: number): UniformSetter {
  const scalar = wgsir.getScalarBasis(type);
  if (scalar === wgsir.f16 || scalar === wgsir.bool || scalar === undefined) {
    throw new WebGLFallbackUnsupportedError(
      'uniforms holding f16 or bool values',
      'they are not host-shareable in WGSL either',
    );
  }

  if (wgsir.isMatrixType(type)) {
    const index = type[0] - wgsir.mat2x2Kind;
    const columns = Math.floor(index / 3) + 2;
    const rows = (index % 3) + 2;
    // Columns of 3 floats are padded to 16 bytes in WGSL, and packed in GLSL
    const columnStride = rows === 2 ? 8 : 16;
    const packed = new Float32Array(columns * rows);
    const upload = {
      '2x2': 'uniformMatrix2fv',
      '2x3': 'uniformMatrix2x3fv',
      '2x4': 'uniformMatrix2x4fv',
      '3x2': 'uniformMatrix3x2fv',
      '3x3': 'uniformMatrix3fv',
      '3x4': 'uniformMatrix3x4fv',
      '4x2': 'uniformMatrix4x2fv',
      '4x3': 'uniformMatrix4x3fv',
      '4x4': 'uniformMatrix4fv',
    } as const;
    const method = upload[`${columns}x${rows}` as keyof typeof upload];
    return (gl, location, data) => {
      for (let column = 0; column < columns; column++) {
        packed.set(new Float32Array(data, offset + column * columnStride, rows), column * rows);
      }
      gl[method](location, false, packed);
    };
  }

  const size = wgsir.isVectorType(type) ? ((type[0] - wgsir.vec2Kind + 2) as 2 | 3 | 4) : 1;
  const [View, suffix] =
    scalar === wgsir.f32
      ? [Float32Array, 'f' as const]
      : scalar === wgsir.i32
        ? [Int32Array, 'i' as const]
        : [Uint32Array, 'ui' as const];
  if (size === 1) {
    const method = `uniform1${suffix}` as const;
    return (gl, location, data) => gl[method](location, new View(data, offset, 1)[0] ?? 0);
  }
  const method = `uniform${size}${suffix}v` as const;
  return (gl, location, data) => gl[method](location, new View(data, offset, size));
}

interface ColorTarget {
  readonly location: number;
  /** The key of the output in a record of attachments, `undefined` for a single output */
  readonly key: string | undefined;
  readonly blend: BlendState | undefined;
  readonly writeMask: number;
}

export interface WebGLPipelineState {
  readonly topology: number;
  readonly cullFace: number | undefined;
  readonly frontFace: number;
  readonly depth:
    | { compare: number; write: boolean; bias: number; slopeScale: number }
    | undefined;
}

const topologies: Record<GPUPrimitiveTopology, keyof WebGL2RenderingContext> = {
  'point-list': 'POINTS',
  'line-list': 'LINES',
  'line-strip': 'LINE_STRIP',
  'triangle-list': 'TRIANGLES',
  'triangle-strip': 'TRIANGLE_STRIP',
};

function pipelineState(
  gl: WebGL2RenderingContext,
  descriptor: TgpuRenderPipeline.Descriptor,
): WebGLPipelineState {
  const { primitive, depthStencil } = descriptor;
  const stencilFaces = [depthStencil?.stencilFront, depthStencil?.stencilBack];
  if (
    stencilFaces.some(
      (face) =>
        face !== undefined &&
        ((face.compare ?? 'always') !== 'always' ||
          [face.failOp, face.depthFailOp, face.passOp].some((op) => (op ?? 'keep') !== 'keep')),
    )
  ) {
    throw new WebGLFallbackUnsupportedError('stencil operations');
  }
  const cullMode = primitive?.cullMode ?? 'none';
  return {
    topology: gl[topologies[primitive?.topology ?? 'triangle-list']] as number,
    cullFace: cullMode === 'none' ? undefined : cullMode === 'front' ? gl.FRONT : gl.BACK,
    frontFace: primitive?.frontFace === 'cw' ? gl.CW : gl.CCW,
    depth: depthStencil && {
      compare: compareFunction(gl, depthStencil.depthCompare),
      write: depthStencil.depthWriteEnabled ?? false,
      bias: depthStencil.depthBias ?? 0,
      slopeScale: depthStencil.depthBiasSlopeScale ?? 0,
    },
  };
}

function colorTargets(
  gl: WebGL2RenderingContext,
  outputs: readonly StageIO[],
  targets: TgpuRenderPipeline.Descriptor['targets'],
): ColorTarget[] {
  return outputs.map(({ location, key }) => {
    const state = (
      key === undefined ? targets : (targets as Record<string, GPUColorTargetState> | undefined)?.[key]
    ) as Partial<GPUColorTargetState> | undefined;
    return {
      location,
      key,
      blend: state?.blend && blendState(gl, state.blend),
      writeMask: state?.writeMask ?? 0xf,
    };
  });
}

class TgpuWebGLRenderPipelineImpl implements TgpuWebGLRenderPipeline {
  #gl: WebGL2RenderingContext;
  #program: WebGLProgram;
  #uniformBindings: UniformBinding[];
  #textureBindings: TextureBinding[];
  #colorTargets: ColorTarget[];
  #state: WebGLPipelineState;
  #colorAttachment: WebGLColorAttachment | Record<string, WebGLColorAttachment> | null = null;
  #depthStencilAttachment: WebGLDepthStencilAttachment | null = null;
  #targets: RootTargets;
  #vao: WebGLVertexArrayObject;
  /** The height of the target, for the fragment stage's `position` builtin */
  #targetHeightLocation: WebGLUniformLocation | null;

  constructor(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    manifest: GlslManifest,
    descriptor: TgpuRenderPipeline.Descriptor,
    targets: RootTargets,
    vao: WebGLVertexArrayObject,
  ) {
    this.#gl = gl;
    this.#program = program;
    this.#targets = targets;
    this.#vao = vao;
    this.#colorTargets = colorTargets(gl, manifest.fragmentOutputs, descriptor.targets);
    this.#state = pipelineState(gl, descriptor);
    this.#targetHeightLocation = manifest.targetHeightName
      ? gl.getUniformLocation(program, manifest.targetHeightName)
      : null;

    const blends = this.#colorTargets.map((target) => target.blend);
    if (blends.some((blend) => !sameBlendState(blend, blends[0]))) {
      throw new WebGLFallbackUnsupportedError(
        'different blend states for different color targets',
        'WebGL 2 blends every draw buffer the same way',
      );
    }
    const masks = this.#colorTargets.map((target) => target.writeMask);
    if (masks.some((mask) => mask !== masks[0])) {
      throw new WebGLFallbackUnsupportedError(
        'different write masks for different color targets',
        'WebGL 2 masks every draw buffer the same way',
      );
    }

    // Only what the compiled program actually uses is kept, so that uniforms the GLSL compiler
    // optimized out can be garbage collected.
    this.#uniformBindings = [];
    for (const info of manifest.uniforms) {
      const uniform = resourceOf(info.node);
      // Uniforms declared through bind group layouts have nothing bound to them in WebGL
      if (!(uniform instanceof WebGLUniformImpl)) continue;
      for (const leaf of info.leaves) {
        const location = gl.getUniformLocation(program, leaf.path);
        if (location === null) continue;
        this.#uniformBindings.push({ uniform, location, set: leafSetter(leaf.type, leaf.offset) });
      }
    }

    this.#textureBindings = [];
    for (const info of manifest.textures) {
      const view = resourceOf(info.node);
      if (!(view instanceof WebGLTextureView)) continue;
      const location = gl.getUniformLocation(program, info.name);
      if (location === null) continue;
      const sampler = info.sampler && resourceOf(info.sampler);
      this.#textureBindings.push({
        view,
        sampler: sampler instanceof WebGLSamplerImpl ? sampler : undefined,
        location,
        flipLocation: info.flipName ? gl.getUniformLocation(program, info.flipName) : null,
      });
    }
  }

  withColorAttachment(
    attachment: WebGLColorAttachment | Record<string, WebGLColorAttachment>,
  ): this {
    this.#colorAttachment = attachment;
    return this;
  }

  withDepthStencilAttachment(attachment: WebGLDepthStencilAttachment): this {
    this.#depthStencilAttachment = attachment;
    return this;
  }

  /** The attachment of each color target, by location */
  #colorAttachments(): (WebGLColorAttachment | undefined)[] {
    const attachment = this.#colorAttachment;
    const result: (WebGLColorAttachment | undefined)[] = [];
    for (const { location, key } of this.#colorTargets) {
      if (attachment === null) {
        // Without attachments, a single output goes to the root's own canvas, like before
        if (key === undefined) continue;
        throw new Error(`A color attachment by the name of '${key}' was not provided to the shader.`);
      }
      const isSingle = 'view' in attachment && !(key !== undefined && key in attachment);
      const matching = isSingle
        ? (attachment as WebGLColorAttachment)
        : (attachment as Record<string, WebGLColorAttachment>)[key ?? ''];
      if (matching === undefined) {
        throw new Error(`A color attachment by the name of '${key}' was not provided to the shader.`);
      }
      result[location] = matching;
    }
    // Without holes, which array methods skip
    return Array.from(result);
  }

  draw(vertexCount: number, instanceCount = 1, firstVertex = 0): void {
    const gl = this.#gl;
    const targets = this.#targets;
    const attachments = this.#colorAttachments();
    const depthAttachment = this.#depthStencilAttachment ?? undefined;
    const depth = depthAttachment && textureTarget(depthAttachment.view);

    // At most one canvas can be drawn to, through the root's own canvas
    let canvas: { location: number; target: HTMLCanvasElement | OffscreenCanvas } | undefined;
    attachments.forEach((attachment, location) => {
      if (attachment === undefined || !isRenderContext(attachment.view)) return;
      if (canvas !== undefined) {
        throw new WebGLFallbackUnsupportedError('more than one canvas color attachment');
      }
      canvas = { location, target: attachment.view.canvas };
    });
    if (canvas !== undefined) {
      targets.offscreen.width = canvas.target.width;
      targets.offscreen.height = canvas.target.height;
    }

    // The canvas alone is the default framebuffer. A texture alone has a framebuffer of its own.
    // Anything else (several targets, a depth target) goes through the root's scratch framebuffer,
    // with a stand-in texture for the canvas.
    const only = attachments.length <= 1 && depth === undefined ? attachments[0] : undefined;
    let size: readonly [number, number];
    let viaStandIn = false;
    if (attachments.length === 0 || (only && isRenderContext(only.view))) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      size = [targets.offscreen.width, targets.offscreen.height];
    } else if (only && only.view instanceof WebGLTextureRenderView) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, only.view.framebuffer);
      size = only.view.size;
    } else {
      const colors = attachments.map((attachment) => {
        if (attachment === undefined) return undefined;
        if (isRenderContext(attachment.view)) {
          viaStandIn = true;
          return targets.canvasStandIn.target(targets.offscreen.width, targets.offscreen.height);
        }
        return textureTarget(attachment.view);
      });
      targets.scratch.bind(colors, depth);
      size = (colors.find((target) => target !== undefined) ?? depth)?.size ?? [1, 1];
    }

    for (const attachment of attachments) {
      if (attachment === undefined || isRenderContext(attachment.view)) continue;
      const texture = attachment.view instanceof WebGLTextureImpl ? attachment.view : attachment.view.texture;
      // WebGL stores rows bottom-up, so samples of what's rendered here are flipped
      texture.needsYFlipWhenSampling = true;
    }
    if (depth) {
      depth.texture.needsYFlipWhenSampling = true;
    }

    gl.viewport(0, 0, size[0], size[1]);

    // Clears ignore everything but the masks, which are reset here and set again below
    gl.colorMask(true, true, true, true);
    gl.disable(gl.SCISSOR_TEST);
    if (attachments.length === 0) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    attachments.forEach((attachment, location) => {
      if (attachment === undefined || attachment.loadOp === 'load') return;
      // A canvas is drawn to through the default framebuffer, whose only draw buffer is 0
      const drawBuffer = only !== undefined && isRenderContext(only.view) ? 0 : location;
      gl.clearBufferfv(gl.COLOR, drawBuffer, colorOf(attachment.clearValue));
    });
    if (depthAttachment && depthAttachment.depthLoadOp !== 'load' && !depthAttachment.depthReadOnly) {
      gl.depthMask(true);
      gl.clearBufferfv(gl.DEPTH, 0, [depthAttachment.depthClearValue ?? 1]);
    }

    this.#applyState(depth !== undefined, depthAttachment?.depthReadOnly ?? false);

    gl.useProgram(this.#program);
    gl.bindVertexArray(this.#vao);

    // Upload current uniform values
    for (const b of this.#uniformBindings) {
      b.set(gl, b.location, b.uniform.buffer);
    }
    if (this.#targetHeightLocation !== null) {
      gl.uniform1f(this.#targetHeightLocation, size[1]);
    }

    for (let unit = 0; unit < this.#textureBindings.length; unit++) {
      const binding = this.#textureBindings[unit] as TextureBinding;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, binding.view.texture.raw);
      gl.bindSampler(unit, binding.sampler?.raw ?? null);
      gl.uniform1i(binding.location, unit);
      if (binding.flipLocation !== null) {
        gl.uniform1i(binding.flipLocation, binding.view.texture.needsYFlipWhenSampling ? 1 : 0);
      }
    }

    if (instanceCount === 1) {
      gl.drawArrays(this.#state.topology, firstVertex, vertexCount);
    } else {
      gl.drawArraysInstanced(this.#state.topology, firstVertex, vertexCount, instanceCount);
    }

    gl.bindVertexArray(null);

    if (viaStandIn && canvas !== undefined) {
      targets.canvasStandIn.present(canvas.location);
    }

    if (canvas !== undefined) {
      const bitmapCtx = (canvas.target as HTMLCanvasElement).getContext('bitmaprenderer');
      if (bitmapCtx) {
        const bitmap = targets.offscreen.transferToImageBitmap();
        bitmapCtx.transferFromImageBitmap(bitmap);
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  #applyState(hasDepth: boolean, depthReadOnly: boolean) {
    const gl = this.#gl;
    const state = this.#state;

    if (state.cullFace === undefined) {
      gl.disable(gl.CULL_FACE);
    } else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(state.cullFace);
    }
    gl.frontFace(state.frontFace);

    const depth = hasDepth ? state.depth : undefined;
    if (depth === undefined) {
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    } else {
      // Depth writes only happen with the test enabled, 'always' passing is how to write only
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(depth.compare);
      gl.depthMask(depth.write && !depthReadOnly);
      if (depth.bias !== 0 || depth.slopeScale !== 0) {
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(depth.slopeScale, depth.bias);
      } else {
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
    }

    const first = this.#colorTargets[0];
    const blend = first?.blend;
    if (blend === undefined) {
      gl.disable(gl.BLEND);
    } else {
      gl.enable(gl.BLEND);
      gl.blendEquationSeparate(...blend.equation);
      gl.blendFuncSeparate(...blend.factors);
    }
    const mask = first?.writeMask ?? 0xf;
    gl.colorMask((mask & 1) !== 0, (mask & 2) !== 0, (mask & 4) !== 0, (mask & 8) !== 0);
  }
}

/** What every pipeline of a root draws through */
interface RootTargets {
  readonly offscreen: OffscreenCanvas;
  readonly scratch: ScratchFramebuffer;
  readonly canvasStandIn: CanvasStandIn;
}

class WebGLUniformImpl<TData extends d.AnyWgslData> implements WebGLUniform<TData> {
  readonly resourceType = 'uniform' as const;

  readonly #initial: BufferInitialData<TData> | undefined;

  readonly dataType: TData;
  readonly buffer: ArrayBuffer;

  declare readonly $: d.InferGPU<TData>;

  static {
    makeDereferenceable(
      makeResolvable(WebGLUniformImpl.prototype, {
        resolve(ctx) {
          return declareResource(ctx, this, {
            nameHint: getName(this),
            dataType: this.dataType,
            scope: 'uniform',
            init: undefined,
          });
        },
        asString() {
          return `uniform:${getName(this) ?? '<unnamed>'}`;
        },
      }),
      {
        normalMode: {
          get() {
            throw new Error(
              'Cannot read WebGL uniform outside of shader code. Use `.write()` to update it.',
            );
          },
        },
        codegenMode: {
          getBaseSnippet(trackingProxy) {
            return snip(trackingProxy, this.dataType, 'uniform', /* possibleSideEffects */ false);
          },
        },
      },
    );
  }

  constructor(dataType: TData, initial?: BufferInitialData<TData>) {
    this.dataType = dataType;
    this.#initial = initial;
    this.buffer = new ArrayBuffer(d.sizeOf(dataType));

    if (this.#initial !== undefined) {
      const initialData =
        typeof this.#initial === 'function'
          ? (this.#initial as (buffer: this) => d.InferInput<TData>)(this)
          : (this.#initial as d.InferInput<TData>);
      writeToArrayBuffer(this.buffer, this.dataType, initialData);
    }
  }

  $name(label: string) {
    setName(this, label);
    return this;
  }

  write(data: d.InferInput<TData>, options?: BufferWriteOptions): void {
    writeToArrayBuffer(this.buffer, this.dataType, data, options);
  }

  public patch(data: d.InferPatch<TData>): void {
    patchArrayBuffer(this.buffer, this.dataType, data);
  }

  public clear(): void {
    new Uint8Array(this.buffer).fill(0);
  }

  copyFrom(_srcBuffer: TgpuBuffer<d.MemIdentity<TData>>): void {
    throw new WebGLFallbackUnsupportedError('.copyFrom()');
  }

  read(): Promise<d.Infer<TData>> {
    return Promise.resolve(readFromArrayBuffer(this.buffer, this.dataType));
  }

  destroy() {
    // No-op
  }
}

export class TgpuRootWebGL {
  #gl: WebGL2RenderingContext;
  #offscreen: OffscreenCanvas;
  readonly #targets: RootTargets;
  #buffers: WebGLBuffer[] = [];
  readonly #textures = new Set<WebGLTextureImpl>();
  // Native handles only, so the root doesn't keep sampler wrappers alive.
  readonly #rawSamplers = new Set<WebGLSampler>();
  // Without FinalizationRegistry (e.g. some JS engines), handles are only released on destroy().
  readonly #samplerRegistry =
    typeof FinalizationRegistry === 'undefined'
      ? undefined
      : new FinalizationRegistry<WebGLSampler>((raw) => {
          if (this.#rawSamplers.delete(raw)) {
            this.#gl.deleteSampler(raw);
          }
        });
  #programCache = new Map<string, WebGLProgram>();
  #vao: WebGLVertexArrayObject | undefined;

  #hasFirstProvokingVertex: boolean;
  #warnedAboutProvokingVertex = false;

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#offscreen = gl.canvas as OffscreenCanvas;
    this.#targets = {
      offscreen: this.#offscreen,
      scratch: new ScratchFramebuffer(gl),
      canvasStandIn: new CanvasStandIn(gl),
    };
    // Pipelines use vertex/instance builtins only; no API configures vertex attributes.
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create VAO');
    this.#vao = vao;

    // WGSL's 'flat' interpolation takes the value from the first vertex of a primitive,
    // while GL defaults to the last one. When the extension is missing, integer and
    // explicitly flat varyings read the last vertex's value instead.
    // NOTE: This changes the state of the context, which might have been provided by the user.
    const provokingVertex = gl.getExtension('WEBGL_provoking_vertex');

    // Float textures (rgba16float, rgba32float) can only be rendered to with these
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('EXT_color_buffer_half_float');
    provokingVertex?.provokingVertexWEBGL(provokingVertex.FIRST_VERTEX_CONVENTION_WEBGL);
    this.#hasFirstProvokingVertex = !!provokingVertex;
  }

  createBuffer(_typeSchema: d.AnyWgslData, _initial?: unknown): never {
    throw new WebGLFallbackUnsupportedError('createBuffer');
  }

  createUniform<TData extends d.AnyWgslData>(
    typeSchema: TData,
    initial?: BufferInitialData<TData>,
  ): WebGLUniform<TData> {
    return new WebGLUniformImpl(typeSchema, initial);
  }

  createMutable(): never {
    throw new WebGLFallbackUnsupportedError('createMutable');
  }

  createReadonly(): never {
    throw new WebGLFallbackUnsupportedError('createReadonly');
  }

  createQuerySet(): never {
    throw new WebGLFallbackUnsupportedError('createQuerySet');
  }

  createBindGroup(): never {
    throw new WebGLFallbackUnsupportedError('createBindGroup');
  }

  createComputePipeline(): never {
    throw new WebGLFallbackUnsupportedError('createComputePipeline');
  }

  createGuardedComputePipeline(): never {
    throw new WebGLFallbackUnsupportedError('createGuardedComputePipeline');
  }

  createCommandEncoder(): never {
    throw new WebGLFallbackUnsupportedError('createCommandEncoder');
  }

  createRenderBundleEncoder(): never {
    throw new WebGLFallbackUnsupportedError('createRenderBundleEncoder');
  }

  createTexture<TProps extends TextureProps>(props: TProps): TgpuTexture<TProps> {
    // A surviving texture must not keep the registry and its other textures alive.
    const textures = new WeakRef(this.#textures);
    const texture = new WebGLTextureImpl(this.#gl, props, (destroyed) => {
      textures.deref()?.delete(destroyed);
    });
    this.#textures.add(texture);
    return asTgpuTexture<TProps>(texture);
  }

  createSampler(props: Parameters<TgpuRoot['createSampler']>[0]): TgpuFixedSampler {
    const sampler = new WebGLSamplerImpl(this.#gl, props);
    this.#rawSamplers.add(sampler.raw);
    this.#samplerRegistry?.register(sampler, sampler.raw, sampler.raw);
    return asTgpuSampler(sampler);
  }

  createComparisonSampler(): never {
    throw new WebGLFallbackUnsupportedError('createComparisonSampler');
  }

  unwrap(): never {
    throw new WebGLFallbackUnsupportedError('unwrap');
  }

  get device(): never {
    throw new WebGLFallbackUnsupportedError('device');
  }

  get enabledFeatures(): ReadonlySet<never> {
    return new Set();
  }

  configureContext(options: {
    canvas: HTMLCanvasElement | OffscreenCanvas;
    alphaMode?: string;
  }): WebGLRenderContext {
    return {
      canvas: options.canvas,
      alphaMode: options.alphaMode,
    };
  }

  createRenderPipeline(descriptor: TgpuRenderPipeline.Descriptor): TgpuWebGLRenderPipeline {
    if (!this.#vao) throw new Error('Cannot create a pipeline on a destroyed WebGL root');
    const fakeRoot = tgpu.initFromDevice({ device: {} as GPUDevice });
    // oxlint-disable-next-line typescript/no-explicit-any
    const fakePipeline = fakeRoot.createRenderPipeline(descriptor as any);

    const { vertex, fragment, manifest } = resolveGlsl([fakePipeline]);
    if (vertex === undefined || fragment === undefined) {
      throw new Error('Internal error, a render pipeline without a vertex or a fragment stage.');
    }

    if (!this.#hasFirstProvokingVertex && !this.#warnedAboutProvokingVertex && manifest.hasFlatVaryings) {
      this.#warnedAboutProvokingVertex = true;
      console.warn(
        "WebGL fallback: WEBGL_provoking_vertex isn't available, so 'flat' varyings (including integer ones) take their value from the last vertex of a primitive instead of the first.",
      );
    }

    const vertexGlsl = vertex;
    const fragmentGlsl = fragment;

    const key = vertexGlsl + '\0' + fragmentGlsl;
    let program = this.#programCache.get(key);
    if (!program) {
      program = linkProgram(this.#gl, vertexGlsl, fragmentGlsl);
      this.#programCache.set(key, program);
    }

    return new TgpuWebGLRenderPipelineImpl(
      this.#gl,
      program,
      manifest,
      descriptor,
      this.#targets,
      this.#vao,
    );
  }

  with(_slot: unknown, _value: unknown): this {
    // TODO(#2818): Implement this
    return this;
  }

  withVertex(_entryFn: TgpuVertexFn): never {
    throw new WebGLFallbackUnsupportedError('withVertex is deprecated (use createRenderPipeline)');
  }

  withCompute(): never {
    throw new WebGLFallbackUnsupportedError(
      'withCompute is deprecated (use createComputePipeline)',
    );
  }

  pipe(): this {
    // TODO(#2818): Implement this
    return this;
  }

  destroy(): void {
    if (this.#vao) {
      this.#gl.deleteVertexArray(this.#vao);
      this.#vao = undefined;
    }
    for (const program of this.#programCache.values()) {
      this.#gl.deleteProgram(program);
    }
    this.#programCache.clear();
    for (const buf of this.#buffers) {
      this.#gl.deleteBuffer(buf);
    }
    this.#buffers = [];
    for (const texture of this.#textures) {
      texture.destroy();
    }
    this.#textures.clear();
    for (const raw of this.#rawSamplers) {
      this.#samplerRegistry?.unregister(raw);
      this.#gl.deleteSampler(raw);
    }
    this.#rawSamplers.clear();
    this.#targets.scratch.destroy();
    this.#targets.canvasStandIn.destroy();
  }
}

export function isGLRoot(value: unknown): value is TgpuRootWebGL {
  return value instanceof TgpuRootWebGL;
}
