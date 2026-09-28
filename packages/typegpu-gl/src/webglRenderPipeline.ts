import { d, tgpu, type TgpuRenderPipeline, type TgpuVertexLayout } from 'typegpu';
import { getName } from 'typegpu/~internal';

import { WebGLFallbackUnsupportedError } from './errors.ts';
import {
  applyDepthStencilState,
  applyPrimitiveAndTargetState,
  glColorTargetState,
  glDepthStencilState,
  glPrimitiveState,
  type ColorTargetState,
  type GLColorTargetState,
  type GLDepthStencilState,
  type GLPrimitiveState,
} from './glState.ts';
import { CrossShaderStageState, GlslGenerator } from './glslGenerator.ts';
import type { CanvasPresenter } from './presenter.ts';
import type { DepthTarget, RenderTargets } from './renderTargets.ts';
import { createStandInRoot } from './standInRoot.ts';
import type { VertexArrays, VertexAttribute } from './vertexArrays.ts';
import { vertexFormatInfo, type VertexFormat } from './vertexFormats.ts';
import { WebGLBufferImpl } from './webglBuffer.ts';
import {
  WebGLSamplerImpl,
  WebGLTextureImpl,
  WebGLTextureRenderView,
  WebGLTextureView,
} from './webglTexture.ts';
import { planUniformUploads, WebGLUniformImpl, type UniformUpload } from './webglUniform.ts';

// ----------
// Public API
// ----------

export interface WebGLRenderContext {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly alphaMode?: string | undefined;
}

export interface WebGLColorAttachment {
  view: WebGLRenderContext | WebGLTextureRenderView | WebGLTextureImpl;
  resolveTarget?: unknown;
  loadOp?: GPULoadOp;
  storeOp?: GPUStoreOp;
  clearValue?: GPUColor;
}

/**
 * Like in WebGPU, the load operations default to `'clear'` for every aspect of the
 * attachment that isn't read-only.
 *
 * NOTE: The depth and stencil buffers of a canvas are reset every time the canvas is
 * presented (see CanvasPresenter), so `'load'` only works between passes of one frame.
 */
export interface WebGLDepthStencilAttachment {
  /**
   * A depth texture (or its render view) created by the WebGL root, when rendering into a
   * texture. Any other object makes the fallback use an implicit depth buffer that belongs
   * to the color target: the canvas' own depth buffer, or a renderbuffer created for the
   * target texture.
   */
  view: WebGLTextureImpl | WebGLTextureRenderView | object;
  depthClearValue?: number;
  depthLoadOp?: GPULoadOp;
  depthStoreOp?: GPUStoreOp;
  depthReadOnly?: boolean;
  stencilClearValue?: GPUStencilValue;
  stencilLoadOp?: GPULoadOp;
  stencilStoreOp?: GPUStoreOp;
  stencilReadOnly?: boolean;
}

/**
 * Like the WebGPU render pipeline, every `with*` method returns a new pipeline, leaving
 * the original untouched. Derived pipelines share the compiled program and bindings.
 */
export interface TgpuWebGLRenderPipeline {
  withColorAttachment(
    attachment: WebGLColorAttachment | Record<string, WebGLColorAttachment>,
  ): this;
  withDepthStencilAttachment(attachment: WebGLDepthStencilAttachment): this;
  withStencilReference(reference: GPUStencilValue): this;
  /**
   * Binds a vertex buffer for a vertex layout used by the pipeline's attributes. Unlike in
   * the WebGPU root, the buffer's 'vertex' usage is only checked at runtime, and the other
   * overloads of `with` (bind groups, immediates, passes, encoders) are not supported.
   */
  with<TData extends d.WgslArray | d.Disarray>(
    vertexLayout: TgpuVertexLayout<TData>,
    buffer: WebGLBufferImpl<TData>,
  ): this;
  /**
   * Like in the WebGPU root, a buffer with an array of `u16` or `u32` elements, with the
   * offset and size in elements, or any index buffer together with its index format,
   * with the offset and size in bytes.
   *
   * NOTE: WebGL 2 always has primitive restart enabled, even for list topologies (unlike
   * WebGPU), so the maximum index value (0xFFFF or 0xFFFFFFFF) never refers to a vertex.
   */
  withIndexBuffer(buffer: unknown, offsetElements?: number, sizeElements?: number): this;
  withIndexBuffer(
    buffer: unknown,
    indexFormat: GPUIndexFormat,
    offsetBytes?: number,
    sizeBytes?: number,
  ): this;
  readonly hasIndexBuffer: boolean;
  pipe<T>(transform: (pipeline: this) => T): T;
  draw(
    vertexCount: number,
    instanceCount?: number,
    firstVertex?: number,
    firstInstance?: number,
  ): void;
  drawIndexed(
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number,
  ): void;
  drawIndirect(): never;
  drawIndexedIndirect(): never;
}

// ----------
// Implementation
// ----------

const GLSL_HEADER = `#version 300 es
precision highp float;
precision highp int;

`;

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

export function linkProgram(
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
  readonly uniform: WebGLUniformImpl<d.AnyWgslData>;
  /** The uniform's identifier in the program */
  readonly name: string;
  readonly uploads: readonly UniformUpload[];
}

interface UploadedUniform {
  readonly bufferId: number;
  readonly version: number;
}

/**
 * What was last uploaded into each uniform of a program, keyed by the uniform's name.
 * Programs keep their uniform values, so uniforms are only uploaded again when they
 * change. Pipelines with the same shaders share a program (while binding different
 * buffers), so this is tracked per program instead of per pipeline. Buffers are only
 * referred to by id, so that uploads don't keep them alive.
 */
const uploadedUniforms = new WeakMap<WebGLProgram, Map<string, UploadedUniform>>();

interface TextureBinding {
  view: WebGLTextureView;
  sampler: WebGLSamplerImpl | undefined;
  location: WebGLUniformLocation;
  flipLocation: WebGLUniformLocation | null;
}

/**
 * Everything derived from the pipeline descriptor. Shared by all pipelines derived
 * with `with*` methods, and never mutated.
 */
interface PipelineCore {
  readonly gl: WebGL2RenderingContext;
  readonly program: WebGLProgram;
  /** Identifies the pipeline's attribute setup in the VAO cache */
  readonly id: number;
  readonly attributes: readonly VertexAttribute[];
  readonly vertexArrays: VertexArrays;
  /** The canvas of the WebGL context */
  readonly glCanvas: HTMLCanvasElement | OffscreenCanvas;
  readonly presenter: CanvasPresenter;
  readonly uniformBindings: readonly UniformBinding[];
  readonly textureBindings: readonly TextureBinding[];
  readonly renderTargets: RenderTargets;
  readonly primitive: GLPrimitiveState;
  /** Ordered by location. Empty when there's no fragment shader. */
  readonly colorOutputs: readonly ColorOutput[];
  /** Set when the color outputs differ in blend state or write mask */
  readonly drawBuffersIndexed: OES_draw_buffers_indexed | undefined;
  readonly depthStencil: GLDepthStencilState | undefined;
  readonly depthStencilFormat: GPUTextureFormat | undefined;
  /** Where `firstInstance` goes, `null` when the shader doesn't read `instance_index` */
  readonly baseInstanceLocation: WebGLUniformLocation | null;
}

interface ColorOutput {
  /** The name of the fragment output, `undefined` when it returns a single value */
  readonly name: string | undefined;
  /** The fragment output's location, which is also its draw buffer's index */
  readonly location: number;
  readonly target: GLColorTargetState;
}

interface IndexBufferBinding {
  readonly buffer: WebGLBufferImpl<d.AnyData>;
  readonly format: GPUIndexFormat;
  readonly offsetBytes: number;
  /** `undefined` means up to the end of the buffer */
  readonly sizeBytes: number | undefined;
}

/**
 * What the `with*` methods set. Every derived pipeline has its own.
 */
interface PipelineState {
  readonly vertexBuffers: ReadonlyMap<TgpuVertexLayout, WebGLBufferImpl<d.AnyData>>;
  readonly indexBuffer: IndexBufferBinding | undefined;
  readonly colorAttachment: WebGLColorAttachment | Record<string, WebGLColorAttachment> | undefined;
  readonly depthStencilAttachment: WebGLDepthStencilAttachment | undefined;
  readonly stencilReference: number;
}

export interface WebGLRenderPipelineOptions {
  readonly gl: WebGL2RenderingContext;
  /** The canvas of the WebGL context */
  readonly glCanvas: HTMLCanvasElement | OffscreenCanvas;
  readonly presenter: CanvasPresenter;
  readonly renderTargets: RenderTargets;
  readonly vertexArrays: VertexArrays;
  readonly descriptor: TgpuRenderPipeline.Descriptor;
  /** Called when the pipeline has 'flat' varyings (including integer ones) */
  readonly onFlatVaryings?: (() => void) | undefined;
  /** Returns a linked program for the given shaders, possibly a cached one */
  readonly getProgram: (vertexGlsl: string, fragmentGlsl: string) => WebGLProgram;
}

function getColorOutputs(
  gl: WebGL2RenderingContext,
  descriptor: TgpuRenderPipeline.Descriptor,
  fragmentOutputs: ReadonlyMap<string, number>,
): ColorOutput[] {
  if (!descriptor.fragment) {
    return [];
  }
  if (fragmentOutputs.size === 0) {
    const target = descriptor.targets as ColorTargetState;
    return [{ name: undefined, location: 0, target: glColorTargetState(gl, target) }];
  }
  // Like in WebGPU, the targets of struct outputs are matched by name
  const targets = (descriptor.targets ?? {}) as Record<string, ColorTargetState>;
  return [...fragmentOutputs]
    .map(([name, location]) => ({ name, location, target: glColorTargetState(gl, targets[name]) }))
    .toSorted((a, b) => a.location - b.location);
}

function haveSameState(a: GLColorTargetState, b: GLColorTargetState): boolean {
  return (
    a.colorMask.every((value, i) => value === b.colorMask[i]) &&
    (a.blend === b.blend ||
      (a.blend !== undefined &&
        b.blend !== undefined &&
        (Object.keys(a.blend) as (keyof typeof a.blend)[]).every(
          (key) => a.blend?.[key] === b.blend?.[key],
        )))
  );
}

/** A vertex attribute, as it's found in `layout.attrib` */
interface TgpuVertexAttribute {
  readonly format: VertexFormat;
  readonly offset: number;
  readonly _layout: TgpuVertexLayout;
}

function isVertexAttribute(value: unknown): value is TgpuVertexAttribute {
  return typeof (value as TgpuVertexAttribute | undefined)?.format === 'string';
}

/**
 * Entries of the pipeline's `attribs`. A single attribute applies to the only
 * vertex input, which is marked with `'*'`.
 */
function attribEntries(
  attribs: TgpuVertexAttribute | Record<string, TgpuVertexAttribute> | undefined,
): [string, TgpuVertexAttribute][] {
  if (!attribs) return [];
  return isVertexAttribute(attribs) ? [['*', attribs]] : Object.entries(attribs);
}

// WebGL 2 limits strides to 255 bytes, while WebGPU allows up to 2048
const MAX_VERTEX_STRIDE = 255;

/**
 * Like in the WebGPU root, a single attribute (instead of a record of them) is only
 * accepted when the vertex function's input is a single value instead of a record.
 */
function hasSingleValueInput(descriptor: TgpuRenderPipeline.Descriptor): boolean {
  const input = (descriptor.vertex as { shell?: { in?: { type?: unknown } } }).shell?.in;
  return typeof input?.type === 'string';
}

function collectAttributes(
  attribs: TgpuVertexAttribute | Record<string, TgpuVertexAttribute> | undefined,
  singleValueInput: boolean,
  crossShaderStageState: CrossShaderStageState,
): VertexAttribute[] {
  const attributes: VertexAttribute[] = [];
  for (const [prop, input] of crossShaderStageState.vertexInputs) {
    const attrib = isVertexAttribute(attribs)
      ? singleValueInput
        ? attribs
        : undefined
      : attribs?.[prop];
    if (!attrib) {
      throw new Error(`An attribute by the name of '${prop}' was not provided to the shader.`);
    }

    const format = vertexFormatInfo[attrib.format];
    // WebGL 2 draws nothing when the base type (float, int or uint) differs from the shader's
    const inputPrimitive =
      (input.dataType as { primitive?: d.BaseData }).primitive?.type ?? input.dataType.type;
    const shaderBaseType =
      inputPrimitive === 'i32' ? 'sint' : inputPrimitive === 'u32' ? 'uint' : 'float';
    const formatBaseType = !format.integer
      ? 'float'
      : attrib.format.startsWith('sint')
        ? 'sint'
        : 'uint';
    if (formatBaseType !== shaderBaseType) {
      throw new Error(
        `Vertex attribute '${prop}' of format '${attrib.format}' cannot be read as '${input.dataType.type}'.`,
      );
    }

    const layout = attrib._layout;
    if (layout.stride > MAX_VERTEX_STRIDE) {
      throw new WebGLFallbackUnsupportedError(
        `vertex layouts with a stride of ${layout.stride} bytes`,
        `WebGL 2 allows at most ${MAX_VERTEX_STRIDE}`,
      );
    }

    attributes.push({ location: input.location, layout, offset: attrib.offset, format });
  }
  return attributes;
}

let nextPipelineId = 0;

export function createWebGLRenderPipeline(
  options: WebGLRenderPipelineOptions,
): TgpuWebGLRenderPipeline {
  const { gl, descriptor } = options;

  // Validating what we can of the descriptor before compiling anything
  const primitive = glPrimitiveState(gl, descriptor.primitive);
  const depthStencil = descriptor.depthStencil
    ? glDepthStencilState(gl, descriptor.depthStencil)
    : undefined;
  if ((descriptor.multisample?.count ?? 1) > 1) {
    throw new WebGLFallbackUnsupportedError(
      'multisampled pipelines',
      'multisampled textures are not supported, but the default framebuffer is antialiased by the browser',
    );
  }

  // Reusing the WebGPU pipeline's resolution logic (IO schemas, varying locations, ...),
  // only swapping out the shader generator.
  const fakeRoot = createStandInRoot();
  // oxlint-disable-next-line typescript/no-explicit-any
  const fakePipeline = fakeRoot.createRenderPipeline(descriptor as any);

  const crossShaderStageState = new CrossShaderStageState({
    // The size of points is undefined unless the vertex shader writes it, WebGPU's are 1px
    writesPointSize: primitive.mode === gl.POINTS,
  });

  const attribs = descriptor.attribs as
    | TgpuVertexAttribute
    | Record<string, TgpuVertexAttribute>
    | undefined;
  for (const [prop, attrib] of attribEntries(attribs)) {
    const swizzle = vertexFormatInfo[attrib.format].swizzle;
    if (swizzle) {
      crossShaderStageState.vertexInputSwizzles.set(prop, swizzle);
    }
  }

  const vertexCode = tgpu.resolve([fakePipeline], {
    unstable_shaderGenerator: new GlslGenerator('vertex', crossShaderStageState),
  });

  const fragmentCode = tgpu.resolve([fakePipeline], {
    unstable_shaderGenerator: new GlslGenerator('fragment', crossShaderStageState),
  });

  const maxVertexAttribs = gl.getParameter(gl.MAX_VERTEX_ATTRIBS) as number;
  for (const [key, { location }] of crossShaderStageState.vertexInputs) {
    if (location >= maxVertexAttribs) {
      throw new WebGLFallbackUnsupportedError(
        `vertex input locations above ${maxVertexAttribs - 1}`,
        `'${key}' is at location ${location}, the maximum on this device is ${maxVertexAttribs - 1}`,
      );
    }
  }

  const attributes = collectAttributes(
    attribs,
    hasSingleValueInput(descriptor),
    crossShaderStageState,
  );
  const colorOutputs = getColorOutputs(gl, descriptor, crossShaderStageState.fragmentOutputs);
  // WebGPU guarantees 8 color attachments, WebGL 2 only 4
  const maxColorTargets = Math.min(
    gl.getParameter(gl.MAX_DRAW_BUFFERS) as number,
    gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) as number,
  );
  for (const output of colorOutputs) {
    if (output.location >= maxColorTargets) {
      throw new WebGLFallbackUnsupportedError(
        `fragment output locations above ${maxColorTargets - 1}`,
        `'${output.name}' is at location ${output.location}, the maximum on this device is ${maxColorTargets - 1}`,
      );
    }
  }
  let drawBuffersIndexed: OES_draw_buffers_indexed | undefined;
  const [firstOutput, ...otherOutputs] = colorOutputs;
  if (
    firstOutput &&
    otherOutputs.some((output) => !haveSameState(firstOutput.target, output.target))
  ) {
    // Core WebGL 2 has one blend state and write mask shared by all draw buffers
    drawBuffersIndexed = gl.getExtension('OES_draw_buffers_indexed') ?? undefined;
    if (!drawBuffersIndexed) {
      throw new WebGLFallbackUnsupportedError(
        'color targets with different blend states or write masks',
        'requires the OES_draw_buffers_indexed extension, which this browser does not provide',
      );
    }
  }

  if ([...crossShaderStageState.varyingQualifiers.values()].includes('flat ')) {
    options.onFlatVaryings?.();
  }

  // WebGPU pipelines can go without a fragment shader (e.g. depth-only passes),
  // but GL programs can't, so they get one that does nothing.
  const program = options.getProgram(
    GLSL_HEADER + vertexCode,
    GLSL_HEADER + (descriptor.fragment ? fragmentCode : 'void main() {}\n'),
  );

  // Query uniform locations once, for every uniform the shaders use
  const uniformBindings: UniformBinding[] = [];
  for (const [uniform, name] of crossShaderStageState.globalIdentifierMap) {
    if (!(uniform instanceof WebGLUniformImpl)) {
      continue;
    }

    const uploads = planUniformUploads(gl, program, name, uniform.dataType);
    if (uploads.length > 0) {
      uniformBindings.push({ uniform, name, uploads });
    }
  }

  const resourcesByName = new Map(
    [...crossShaderStageState.globalIdentifierMap].map(([resource, name]) => [name, resource]),
  );
  const textureBindings: TextureBinding[] = [];
  for (const [resource, name] of crossShaderStageState.globalIdentifierMap) {
    if (!(resource instanceof WebGLTextureView)) continue;
    const location = gl.getUniformLocation(program, name);
    if (location === null) continue;
    const samplerName = crossShaderStageState.textureSamplerPairs.get(name);
    const pairedSampler = samplerName ? resourcesByName.get(samplerName) : undefined;
    // Textures that are only loaded from (with `texelFetch`) have no sampler
    const sampler = pairedSampler instanceof WebGLSamplerImpl ? pairedSampler : undefined;
    const flipName = crossShaderStageState.textureFlipIdentifiers.get(name);
    textureBindings.push({
      view: resource,
      sampler,
      location,
      flipLocation: flipName ? gl.getUniformLocation(program, flipName) : null,
    });
  }

  const core: PipelineCore = {
    gl,
    program,
    id: nextPipelineId++,
    attributes,
    vertexArrays: options.vertexArrays,
    glCanvas: options.glCanvas,
    presenter: options.presenter,
    uniformBindings,
    textureBindings,
    renderTargets: options.renderTargets,
    primitive,
    colorOutputs,
    drawBuffersIndexed,
    depthStencil,
    depthStencilFormat: descriptor.depthStencil?.format,
    baseInstanceLocation: crossShaderStageState.baseInstanceUniform
      ? gl.getUniformLocation(program, crossShaderStageState.baseInstanceUniform)
      : null,
  };

  return new TgpuWebGLRenderPipelineImpl(core, {
    vertexBuffers: new Map(),
    indexBuffer: undefined,
    colorAttachment: undefined,
    depthStencilAttachment: undefined,
    stencilReference: 0,
  });
}

/** WEBGL_draw_instanced_base_vertex_base_instance, which isn't in TypeScript's DOM types */
interface BaseVertexBaseInstanceExtension {
  drawArraysInstancedBaseInstanceWEBGL(
    mode: number,
    first: number,
    count: number,
    instanceCount: number,
    baseInstance: number,
  ): void;
  drawElementsInstancedBaseVertexBaseInstanceWEBGL(
    mode: number,
    count: number,
    type: number,
    offset: number,
    instanceCount: number,
    baseVertex: number,
    baseInstance: number,
  ): void;
}

const baseVertexBaseInstanceExtensions = new WeakMap<
  WebGL2RenderingContext,
  BaseVertexBaseInstanceExtension | null
>();

/**
 * Drawing with a non-zero `baseVertex` or `firstInstance` isn't possible in core
 * WebGL 2, only through this extension, which some browsers provide.
 */
function getBaseVertexBaseInstance(
  gl: WebGL2RenderingContext,
  operation: string,
): BaseVertexBaseInstanceExtension {
  let extension = baseVertexBaseInstanceExtensions.get(gl);
  if (extension === undefined) {
    extension = gl.getExtension(
      'WEBGL_draw_instanced_base_vertex_base_instance',
    ) as BaseVertexBaseInstanceExtension | null;
    baseVertexBaseInstanceExtensions.set(gl, extension);
  }
  if (!extension) {
    throw new WebGLFallbackUnsupportedError(
      operation,
      'requires the WEBGL_draw_instanced_base_vertex_base_instance extension, which this browser does not provide',
    );
  }
  return extension;
}

function toRGBA(color: GPUColor): [number, number, number, number] {
  const [r = 0, g = 0, b = 0, a = 0] =
    Symbol.iterator in Object(color)
      ? [...(color as Iterable<number>)]
      : [
          (color as GPUColorDict).r,
          (color as GPUColorDict).g,
          (color as GPUColorDict).b,
          (color as GPUColorDict).a,
        ];
  return [r, g, b, a];
}

function resolveColorView(
  view: WebGLColorAttachment['view'],
): WebGLTextureRenderView | WebGLRenderContext {
  return view instanceof WebGLTextureImpl ? view.renderView : view;
}

function isColorAttachment(value: unknown): value is WebGLColorAttachment {
  return !!(value as WebGLColorAttachment | undefined)?.view;
}

/**
 * Pairs the pipeline's color outputs with the provided attachments, the same way the
 * WebGPU root does (by name for struct outputs).
 */
function matchColorAttachments(
  outputs: readonly ColorOutput[],
  attachment: PipelineState['colorAttachment'],
): (WebGLColorAttachment | undefined)[] {
  if (attachment === undefined && outputs.every((output) => output.name === undefined)) {
    // Drawing into nothing, which the fallback does with the default framebuffer
    return outputs.map(() => undefined);
  }
  return outputs.map((output) => {
    if (output.name === undefined) {
      if (!isColorAttachment(attachment)) {
        throw new Error('Expected a single color attachment, not a record.');
      }
      return attachment;
    }
    const matching = (attachment as Record<string, WebGLColorAttachment> | undefined)?.[
      output.name
    ];
    if (!matching) {
      throw new Error(
        `A color attachment by the name of '${output.name}' was not provided to the shader.`,
      );
    }
    return matching;
  });
}

function resolveDepthTarget(view: WebGLDepthStencilAttachment['view']): DepthTarget {
  if (typeof view !== 'object' || view === null) {
    throw new Error(
      `Expected a depth texture, its view, or a placeholder object as the depth-stencil attachment view, got '${String(view)}'.`,
    );
  }
  const renderView =
    view instanceof WebGLTextureImpl
      ? view.renderView
      : view instanceof WebGLTextureRenderView
        ? view
        : view instanceof WebGLTextureView
          ? // e.g. depthTexture.createView(), valid as an attachment in WebGPU. Throws when
            // the texture lacks the 'render' usage, like WebGPU does.
            view.texture.createView('render', view.descriptor)
          : undefined;
  if (renderView?.texture.format.aspect === 'color') {
    throw new Error(
      `Texture of format '${renderView.texture.props.format}' cannot be used as a depth-stencil attachment.`,
    );
  }
  return renderView ?? 'implicit';
}

/**
 * The default framebuffer only has depth and stencil buffers if the context was created
 * with them, and nothing can be attached to it.
 */
function assertCanvasAspects(
  gl: WebGL2RenderingContext,
  needsDepth: boolean,
  needsStencil: boolean,
) {
  // Null when the context is lost, in which case nothing gets drawn anyway
  const attributes = gl.getContextAttributes();
  if (attributes === null) {
    return;
  }
  if (needsDepth && attributes.depth === false) {
    throw new Error(
      'Cannot use a depth attachment when rendering to a canvas, because the WebGL 2 context was created with { depth: false }.',
    );
  }
  if (needsStencil && !attributes.stencil) {
    throw new Error(
      'Cannot use stencil operations when rendering to a canvas, because the WebGL 2 context was created without { stencil: true }.',
    );
  }
}

class TgpuWebGLRenderPipelineImpl implements TgpuWebGLRenderPipeline {
  readonly #core: PipelineCore;
  readonly #state: PipelineState;

  constructor(core: PipelineCore, state: PipelineState) {
    this.#core = core;
    this.#state = state;
  }

  #with(patch: Partial<PipelineState>): this {
    return new TgpuWebGLRenderPipelineImpl(this.#core, { ...this.#state, ...patch }) as this;
  }

  withColorAttachment(
    attachment: WebGLColorAttachment | Record<string, WebGLColorAttachment>,
  ): this {
    const attachments = isColorAttachment(attachment) ? [attachment] : Object.values(attachment);
    if (attachments.some((a) => a.resolveTarget !== undefined)) {
      throw new WebGLFallbackUnsupportedError(
        'resolveTarget',
        'multisampled textures are not supported, but the canvas is antialiased by the browser',
      );
    }
    return this.#with({ colorAttachment: attachment });
  }

  withDepthStencilAttachment(attachment: WebGLDepthStencilAttachment): this {
    return this.#with({ depthStencilAttachment: attachment });
  }

  withStencilReference(reference: GPUStencilValue): this {
    return this.#with({ stencilReference: reference });
  }

  with(first: unknown, second?: unknown): this {
    const resourceType = (first as { resourceType?: string } | undefined)?.resourceType;
    if (resourceType !== 'vertex-layout') {
      throw new WebGLFallbackUnsupportedError(
        `pipeline.with(${resourceType ?? typeof first})`,
        'only vertex layouts can be bound with .with()',
      );
    }
    if (!(second instanceof WebGLBufferImpl)) {
      throw new Error('Expected a vertex buffer created by the WebGL root.');
    }
    const vertexBuffers = new Map(this.#state.vertexBuffers);
    vertexBuffers.set(first as TgpuVertexLayout, second);
    return this.#with({ vertexBuffers });
  }

  withIndexBuffer(
    buffer: unknown,
    indexFormatOrOffset?: GPUIndexFormat | number,
    offsetOrSize?: number,
    sizeBytes?: number,
  ): this {
    if (typeof GPUBuffer !== 'undefined' && buffer instanceof GPUBuffer) {
      throw new WebGLFallbackUnsupportedError('GPUBuffer index buffers');
    }
    if (!(buffer instanceof WebGLBufferImpl)) {
      throw new Error('Expected an index buffer created by the WebGL root.');
    }

    if (typeof indexFormatOrOffset === 'string') {
      const offsetBytes = offsetOrSize ?? 0;
      const bytesPerIndex = indexFormatOrOffset === 'uint16' ? 2 : 4;
      if (offsetBytes % bytesPerIndex !== 0) {
        throw new Error(
          `The offset of '${indexFormatOrOffset}' index data has to be a multiple of ${bytesPerIndex} bytes, got ${offsetBytes}.`,
        );
      }
      return this.#with({
        indexBuffer: {
          buffer,
          format: indexFormatOrOffset,
          offsetBytes: offsetOrSize ?? 0,
          sizeBytes,
        },
      });
    }

    const elementType = d.isWgslArray(buffer.dataType) ? buffer.dataType.elementType : undefined;
    if (elementType?.type !== 'u16' && elementType?.type !== 'u32') {
      throw new Error(
        'Index buffers must hold an array of u16 or u32 elements, or be passed with an index format.',
      );
    }
    const bytesPerIndex = elementType.type === 'u16' ? 2 : 4;
    return this.#with({
      indexBuffer: {
        buffer,
        format: elementType.type === 'u16' ? 'uint16' : 'uint32',
        offsetBytes: (indexFormatOrOffset ?? 0) * bytesPerIndex,
        sizeBytes: offsetOrSize === undefined ? undefined : offsetOrSize * bytesPerIndex,
      },
    });
  }

  get hasIndexBuffer(): boolean {
    return this.#state.indexBuffer !== undefined;
  }

  pipe<T>(transform: (pipeline: this) => T): T {
    return transform(this);
  }

  /**
   * Uploads the data of the bound buffers, and returns the VAO to draw with.
   */
  #prepareVertexArray(): WebGLVertexArrayObject {
    const { gl, attributes, vertexArrays, id } = this.#core;
    const { vertexBuffers, indexBuffer } = this.#state;

    // Uploading index data binds to the VAO, so it's done without one bound
    gl.bindVertexArray(null);
    for (const { layout } of attributes) {
      const buffer = vertexBuffers.get(layout);
      if (!buffer) {
        throw new Error(
          `Missing vertex buffer for layout '${getName(layout) ?? '<unnamed>'}'. Bind one with pipeline.with(layout, buffer).`,
        );
      }
      if (!buffer.usableAsVertex) {
        throw new Error("Buffer is not usable as a vertex buffer. Add .$usage('vertex').");
      }
      buffer.sync();
    }
    if (indexBuffer) {
      if (!indexBuffer.buffer.usableAsIndex) {
        throw new Error("Buffer is not usable as an index buffer. Add .$usage('index').");
      }
      indexBuffer.buffer.sync();
    }

    return vertexArrays.vertexArrayFor(
      id,
      attributes,
      vertexBuffers as ReadonlyMap<TgpuVertexLayout, WebGLBufferImpl<never>>,
      indexBuffer?.buffer as WebGLBufferImpl<never> | undefined,
    );
  }

  draw(vertexCount: number, instanceCount = 1, firstVertex = 0, firstInstance = 0): void {
    const { gl, primitive } = this.#core;
    const extension =
      firstInstance !== 0 ? getBaseVertexBaseInstance(gl, 'draw() with firstInstance') : undefined;

    const endPass = this.#beginPass(firstInstance);
    if (extension) {
      extension.drawArraysInstancedBaseInstanceWEBGL(
        primitive.mode,
        firstVertex,
        vertexCount,
        instanceCount,
        firstInstance,
      );
    } else {
      gl.drawArraysInstanced(primitive.mode, firstVertex, vertexCount, instanceCount);
    }
    endPass();
  }

  drawIndexed(
    indexCount: number,
    instanceCount = 1,
    firstIndex = 0,
    baseVertex = 0,
    firstInstance = 0,
  ): void {
    const { gl, primitive } = this.#core;
    const indexBuffer = this.#state.indexBuffer;
    if (!indexBuffer) {
      throw new Error(
        'No index buffer is set. Call pipeline.withIndexBuffer before drawing indexed geometry.',
      );
    }
    const extension =
      baseVertex !== 0 || firstInstance !== 0
        ? getBaseVertexBaseInstance(gl, 'drawIndexed() with baseVertex or firstInstance')
        : undefined;

    const bytesPerIndex = indexBuffer.format === 'uint16' ? 2 : 4;
    const bytesAfterOffset = indexBuffer.buffer.arrayBuffer.byteLength - indexBuffer.offsetBytes;
    const availableBytes = Math.min(indexBuffer.sizeBytes ?? bytesAfterOffset, bytesAfterOffset);
    if ((firstIndex + indexCount) * bytesPerIndex > availableBytes) {
      throw new Error(
        `Drawing indices ${firstIndex}..${firstIndex + indexCount} is out of bounds of the index buffer.`,
      );
    }

    const type = indexBuffer.format === 'uint16' ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    const offset = indexBuffer.offsetBytes + firstIndex * bytesPerIndex;

    const endPass = this.#beginPass(firstInstance);
    if (extension) {
      extension.drawElementsInstancedBaseVertexBaseInstanceWEBGL(
        primitive.mode,
        indexCount,
        type,
        offset,
        instanceCount,
        baseVertex,
        firstInstance,
      );
    } else {
      gl.drawElementsInstanced(primitive.mode, indexCount, type, offset, instanceCount);
    }
    endPass();
  }

  drawIndirect(): never {
    throw new WebGLFallbackUnsupportedError('drawIndirect', 'WebGL 2 has no indirect draws');
  }

  drawIndexedIndirect(): never {
    throw new WebGLFallbackUnsupportedError('drawIndexedIndirect', 'WebGL 2 has no indirect draws');
  }

  /**
   * Binds the attachments, performs their load operations, and sets up all the state
   * needed to draw with this pipeline.
   *
   * @returns A function to call after drawing.
   */
  #beginPass(firstInstance: number): () => void {
    const { gl, presenter, glCanvas, primitive, depthStencil, colorOutputs } = this.#core;
    const { depthStencilAttachment } = this.#state;

    const attachments = matchColorAttachments(colorOutputs, this.#state.colorAttachment);
    const views = attachments.map((attachment) =>
      attachment ? resolveColorView(attachment.view) : undefined,
    );
    const depthTarget = depthStencilAttachment
      ? resolveDepthTarget(depthStencilAttachment.view)
      : undefined;
    // Validates the vertex and index buffers, before anything gets cleared
    const vertexArray = this.#prepareVertexArray();

    if (depthStencil && !depthStencilAttachment) {
      throw new Error(
        'The pipeline was created with depthStencil state, so it requires a depth-stencil attachment. See withDepthStencilAttachment().',
      );
    }
    if (depthStencilAttachment && !depthStencil) {
      throw new Error(
        'The pipeline was created without depthStencil state, so it cannot be used with a depth-stencil attachment.',
      );
    }
    if (
      depthTarget instanceof WebGLTextureRenderView &&
      depthTarget.texture.props.format !== this.#core.depthStencilFormat
    ) {
      throw new Error(
        `The depth-stencil attachment has format '${depthTarget.texture.props.format}', but the pipeline was created for '${this.#core.depthStencilFormat}'.`,
      );
    }

    // Like in WebGPU, aspects that aren't read-only are cleared unless told otherwise
    const hasStencil = this.#core.depthStencilFormat?.includes('stencil') ?? false;
    const att = depthStencilAttachment;
    const clearDepth =
      att !== undefined &&
      (att.depthLoadOp === 'clear' || (att.depthLoadOp === undefined && !att.depthReadOnly));
    const clearStencil =
      att !== undefined &&
      (att.stencilLoadOp === 'clear' ||
        (hasStencil && att.stencilLoadOp === undefined && !att.stencilReadOnly));

    const canvasTarget = views.find(
      (view): view is WebGLRenderContext =>
        view !== undefined && !(view instanceof WebGLTextureRenderView),
    );
    const firstTextureView = views.find(
      (view): view is WebGLTextureRenderView => view instanceof WebGLTextureRenderView,
    );
    const depthTexture = depthTarget instanceof WebGLTextureRenderView ? depthTarget : undefined;
    // A pass with only a depth texture attachment (e.g. a shadow map pass)
    const depthOnly = !canvasTarget && !firstTextureView && depthTexture !== undefined;

    if (canvasTarget || (!firstTextureView && !depthTexture)) {
      // Rendering into a canvas, or into nothing at all, which the fallback has always
      // done with the default framebuffer as well.
      if (views.length > 1) {
        throw new WebGLFallbackUnsupportedError(
          'rendering into a canvas and other color attachments at once',
        );
      }
      if (canvasTarget && colorOutputs[0]?.location !== 0) {
        throw new WebGLFallbackUnsupportedError(
          `rendering into a canvas from a fragment output at location ${colorOutputs[0]?.location}`,
        );
      }
      if (canvasTarget) {
        presenter.beginDraw(canvasTarget.canvas);
      } else if (depthTarget === 'implicit') {
        throw new Error(
          'A render pass without a color attachment needs a depth texture created by the root as its depth-stencil attachment view, a placeholder has nothing to render into.',
        );
      } else {
        // Drawing without an attachment still goes into the shared drawing buffer, which
        // would overwrite an image that is yet to be presented.
        presenter.flush();
      }
      // Nothing can be attached to the canvas, so its own depth buffer is used instead
      if (depthTarget instanceof WebGLTextureRenderView) {
        throw new WebGLFallbackUnsupportedError(
          'depth textures as attachments when rendering into a canvas',
          "the canvas' own depth buffer is used, pass a placeholder object as the view instead",
        );
      }
      // Only the stencil test needs a stencil buffer, clearing a missing one does nothing
      assertCanvasAspects(
        gl,
        depthStencilAttachment !== undefined,
        depthStencilAttachment !== undefined && depthStencil?.stencil !== undefined,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    } else {
      // Indexed by location, which is also the index of the draw buffer
      const colorsByLocation: (WebGLTextureRenderView | null)[] = [];
      colorOutputs.forEach((output, i) => {
        const view = views[i] as WebGLTextureRenderView | undefined;
        colorsByLocation[output.location] = view ?? null;
        if (view) view.texture.needsYFlipWhenSampling = true;
      });
      for (let i = 0; i < colorsByLocation.length; i++) {
        colorsByLocation[i] ??= null;
      }
      if (depthTexture) {
        depthTexture.texture.needsYFlipWhenSampling = true;
      }
      gl.bindFramebuffer(
        gl.FRAMEBUFFER,
        this.#core.renderTargets.framebufferFor(colorsByLocation, depthTarget),
      );
      const [width, height] = (firstTextureView ?? (depthTexture as WebGLTextureRenderView)).size;
      gl.viewport(0, 0, width, height);
    }

    // Unlike WebGPU's clears, GL's are affected by write masks and the scissor test
    gl.disable(gl.SCISSOR_TEST);
    // GL dithers clears too (it's on by default), WebGPU's clears are exact
    gl.disable(gl.DITHER);
    gl.colorMask(true, true, true, true);
    let clearMask = 0;
    if (colorOutputs.length === 1) {
      const attachment = attachments[0];
      // Without any color attachment, the default framebuffer is drawn into (and cleared),
      // unless it's a depth-only pass, which has no color buffer to clear
      if (attachment ? attachment.loadOp !== 'load' : !depthOnly) {
        gl.clearColor(...toRGBA(attachment?.clearValue ?? [0, 0, 0, 0]));
        clearMask |= gl.COLOR_BUFFER_BIT;
      }
    } else {
      colorOutputs.forEach((output, i) => {
        const attachment = attachments[i];
        if (attachment && attachment.loadOp !== 'load') {
          // Every color format the fallback supports is normalized or floating point.
          // Integer formats would need clearBufferiv/clearBufferuiv instead.
          gl.clearBufferfv(
            gl.COLOR,
            output.location,
            toRGBA(attachment.clearValue ?? [0, 0, 0, 0]),
          );
        }
      });
    }
    if (clearDepth) {
      gl.depthMask(true);
      gl.clearDepth(depthStencilAttachment?.depthClearValue ?? 1);
      clearMask |= gl.DEPTH_BUFFER_BIT;
    }
    if (clearStencil) {
      gl.stencilMaskSeparate(gl.FRONT_AND_BACK, 0xffffffff);
      gl.clearStencil(depthStencilAttachment?.stencilClearValue ?? 0);
      clearMask |= gl.STENCIL_BUFFER_BIT;
    }
    if (clearMask !== 0) {
      gl.clear(clearMask);
    }

    applyPrimitiveAndTargetState(gl, primitive, colorOutputs, this.#core.drawBuffersIndexed);
    applyDepthStencilState(gl, depthStencilAttachment ? depthStencil : undefined, {
      depthReadOnly: depthStencilAttachment?.depthReadOnly ?? false,
      stencilReadOnly: depthStencilAttachment?.stencilReadOnly ?? false,
      stencilReference: this.#state.stencilReference,
    });

    gl.useProgram(this.#core.program);
    gl.bindVertexArray(vertexArray);

    if (this.#core.baseInstanceLocation !== null) {
      gl.uniform1ui(this.#core.baseInstanceLocation, firstInstance);
    }

    // Upload the uniform values that changed since the last draw with this program
    let uploaded = uploadedUniforms.get(this.#core.program);
    if (!uploaded) {
      uploaded = new Map();
      uploadedUniforms.set(this.#core.program, uploaded);
    }
    for (const binding of this.#core.uniformBindings) {
      const buffer = binding.uniform.buffer;
      const last = uploaded.get(binding.name);
      if (last?.bufferId !== buffer.id || last.version !== buffer.version) {
        uploaded.set(binding.name, { bufferId: buffer.id, version: buffer.version });
        for (const upload of binding.uploads) {
          upload(gl, buffer.arrayBuffer);
        }
      }
    }

    for (let unit = 0; unit < this.#core.textureBindings.length; unit++) {
      const binding = this.#core.textureBindings[unit] as TextureBinding;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, binding.view.texture.raw);
      gl.bindSampler(unit, binding.sampler?.raw ?? null);
      gl.uniform1i(binding.location, unit);
      if (binding.flipLocation !== null) {
        gl.uniform1i(binding.flipLocation, binding.view.texture.needsYFlipWhenSampling ? 1 : 0);
      }
    }

    return () => {
      gl.bindVertexArray(null);
      if (canvasTarget) {
        presenter.endDraw(canvasTarget.canvas);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    };
  }
}
