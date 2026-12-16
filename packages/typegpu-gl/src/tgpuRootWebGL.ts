/**
 * WebGL 2 fallback backend for TypeGPU.
 *
 * Provides a limited implementation of TgpuRoot that uses WebGL 2 instead of WebGPU: render
 * pipelines, vertex and index buffers, uniforms, storage buffers (read through data textures) and
 * map-style compute pipelines (run as fragment passes). Whatever has no WebGL 2 counterpart throws
 * WebGLFallbackUnsupportedError.
 */

import {
  tgpu,
  d,
  type BufferInitialData,
  type BufferWriteOptions,
  type TgpuBuffer,
  type TgpuComputeFn,
  type TgpuComputePipeline,
  type TgpuFixedSampler,
  type TgpuRenderPipeline,
  type TgpuRoot,
  type TgpuTexture,
  type TgpuVertexFn,
  type TextureProps,
} from 'typegpu';
import {
  connectAttributesToShader,
  createGuardedComputeMain,
  getName,
  makeDereferenceable,
  makeResolvable,
  setName,
  snip,
  wgsir,
} from 'typegpu/~internal';

import {
  checkVertexFormat,
  vertexFormatInfo,
  WebGLBufferImpl,
  type BufferHooks,
  type BufferView,
  type VertexFormatInfo,
} from './buffers.ts';
import { WebGLFallbackUnsupportedError } from './errors.ts';
import { resolveGlsl, resolveGlslMapKernel } from './glOptions.ts';
import type { GlslManifest, GlslMapKernel, StageIO } from './glsl/stages.ts';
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
  /** Binds a buffer to the attributes of a vertex layout */
  with(vertexLayout: VertexLayout, buffer: unknown): this;
  withIndexBuffer(buffer: unknown, offsetElements?: number, sizeElements?: number): this;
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
}

/**
 * A compute pipeline whose entry function only writes the element of one storage buffer at its
 * own `global_invocation_id.x` (see `glsl/mapKernel.ts`), run as a fragment pass.
 */
export interface TgpuWebGLComputePipeline {
  /** Only one-dimensional dispatches (and workgroups) have a fragment-pass counterpart */
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
}

export interface TgpuWebGLGuardedComputePipeline {
  dispatchThreads(x?: number): void;
}

/** The part of `TgpuVertexLayout` the WebGL root needs */
interface VertexLayout {
  readonly resourceType: 'vertex-layout';
  readonly stride: number;
  readonly stepMode: 'vertex' | 'instance';
}

interface VertexAttribute {
  readonly location: number;
  readonly layout: VertexLayout;
  readonly offset: number;
  readonly info: VertexFormatInfo;
}

/**
 * The attribute in `attribs` that feeds each vertex input. Functions made with `tgpu.vertexFn`
 * are matched the way WebGPU pipelines are (`connectAttributesToShader`, which gives each
 * attribute the location of its input). The parameters of their entry function are named after
 * the local bindings, not the attribute keys, and unused ones are left out, so the location is
 * what ties the two together. Inputs of plain 'use gpu' functions are members of a struct named
 * after the attribute keys.
 */
function vertexAttributes(
  inputs: readonly StageIO[],
  descriptor: TgpuRenderPipeline.Descriptor,
): VertexAttribute[] {
  const attribs = descriptor.attribs;
  const byLocation = new Map<
    number,
    { format: GPUVertexFormat; offset: number; layout: VertexLayout }
  >();
  const shellIn = (descriptor.vertex as { shell?: { in?: Record<string, unknown> } }).shell?.in;
  if (shellIn !== undefined && inputs.length > 0) {
    // oxlint-disable-next-line typescript/no-explicit-any -- the shell's input record
    const connected = connectAttributesToShader(shellIn as any, attribs ?? {});
    connected.bufferDefinitions.forEach((definition, i) => {
      const layout = connected.usedVertexLayouts[i] as unknown as VertexLayout;
      for (const attribute of definition.attributes) {
        byLocation.set(attribute.shaderLocation, {
          format: attribute.format,
          offset: attribute.offset,
          layout,
        });
      }
    });
  }

  return inputs.map(({ location, type, key }) => {
    let attrib = byLocation.get(location);
    if (attrib === undefined && shellIn === undefined) {
      const record = attribs as Record<string, unknown> | undefined;
      const found = (
        key === undefined || typeof record?.format === 'string' ? record : record?.[key]
      ) as { format: GPUVertexFormat; offset: number; _layout: VertexLayout } | undefined;
      if (found !== undefined && typeof found.format === 'string') {
        attrib = { format: found.format, offset: found.offset, layout: found._layout };
      }
    }
    if (attrib === undefined) {
      throw new Error(
        `An attribute by the name of '${key ?? '<unnamed>'}' was not provided to the shader.`,
      );
    }
    const { layout, format, offset } = attrib;
    if (layout.stride > 255) {
      throw new WebGLFallbackUnsupportedError(
        `a vertex layout with a stride of ${layout.stride} bytes`,
        'WebGL 2 strides are at most 255 bytes',
      );
    }
    const info = vertexFormatInfo(format);
    checkVertexFormat(format, info, type, key);
    return { location, layout, offset, info };
  });
}

function isVertexLayout(value: unknown): value is VertexLayout {
  return (value as VertexLayout | undefined)?.resourceType === 'vertex-layout';
}

interface IndexBuffer {
  readonly buffer: WebGLBufferImpl<d.AnyWgslData>;
  /** `UNSIGNED_SHORT` or `UNSIGNED_INT` */
  readonly type: number;
  readonly bytesPerIndex: 2 | 4;
  readonly offsetElements: number;
  readonly sizeElements: number | undefined;
}

interface WebGLUniform<TData extends d.AnyWgslData = d.AnyWgslData> {
  readonly resourceType: 'uniform';
  readonly dataType: TData;
  write(data: d.Infer<TData>): void;

  readonly $: d.InferGPU<TData>;

  /** @internal The buffer the uniform is a view of */
  readonly buffer: object;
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
  /** The latest data of the uniform, laid out like a WGSL uniform buffer */
  data: () => ArrayBuffer;
  location: WebGLUniformLocation;
  set: (gl: WebGL2RenderingContext, location: WebGLUniformLocation, data: ArrayBuffer) => void;
}

type TextureBinding =
  | {
      view: WebGLTextureView;
      sampler: WebGLSamplerImpl | undefined;
      location: WebGLUniformLocation;
      flipLocation: WebGLUniformLocation | null;
    }
  | {
      /** A read-only storage buffer, read through a data texture */
      buffer: WebGLBufferImpl<d.AnyWgslData>;
      location: WebGLUniformLocation;
    };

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

/** The buffer behind a storage variable of a shader (`buffer.as('readonly' | 'mutable')`) */
function storageBufferOf(node: object): WebGLBufferImpl<d.AnyWgslData> | undefined {
  const resource = resourceOf(node);
  return resource instanceof WebGLStorageImpl ? resource.buffer : undefined;
}

/**
 * What a program reads: uniforms (leaf by leaf), textures with their samplers, and the data
 * textures of storage buffers. Only what the compiled program actually uses is kept, so that
 * uniforms the GLSL compiler optimized out can be garbage collected.
 */
class ProgramBindings {
  readonly #uniforms: UniformBinding[] = [];
  readonly #textures: TextureBinding[] = [];

  constructor(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    manifest: GlslManifest,
    storageOf: (node: object) => WebGLBufferImpl<d.AnyWgslData> | undefined,
  ) {
    for (const info of manifest.uniforms) {
      const uniform = resourceOf(info.node);
      const length = manifest.arrayLengths.find((entry) => entry.uniform === info.node);
      let data: (() => ArrayBuffer) | undefined;
      if (uniform instanceof WebGLUniformImpl) {
        data = () => uniform.data;
      } else if (length !== undefined) {
        // The element count of a runtime-sized array, from the size of the buffer
        const buffer = storageOf(length.storage);
        if (buffer === undefined) continue;
        const count = new Uint32Array(1);
        data = () => {
          count[0] = Math.floor((buffer.arrayBuffer.byteLength - length.offset) / length.stride);
          return count.buffer;
        };
      } else {
        // Uniforms declared through bind group layouts have nothing bound to them in WebGL
        continue;
      }
      for (const leaf of info.leaves) {
        const location = gl.getUniformLocation(program, leaf.path);
        if (location === null) continue;
        this.#uniforms.push({ data, location, set: leafSetter(leaf.type, leaf.offset) });
      }
    }

    for (const info of manifest.textures) {
      const dataTexture = manifest.dataTextures.find((entry) => entry.texture === info.node);
      if (dataTexture !== undefined) {
        const buffer = storageOf(dataTexture.storage);
        const location = gl.getUniformLocation(program, info.name);
        if (buffer === undefined || location === null) continue;
        this.#textures.push({ buffer, location });
        continue;
      }
      const view = resourceOf(info.node);
      if (!(view instanceof WebGLTextureView)) continue;
      const location = gl.getUniformLocation(program, info.name);
      if (location === null) continue;
      const sampler = info.sampler && resourceOf(info.sampler);
      this.#textures.push({
        view,
        sampler: sampler instanceof WebGLSamplerImpl ? sampler : undefined,
        location,
        flipLocation: info.flipName ? gl.getUniformLocation(program, info.flipName) : null,
      });
    }
  }

  /** Uploads the current values, with the program in use */
  apply(gl: WebGL2RenderingContext): void {
    for (const b of this.#uniforms) {
      b.set(gl, b.location, b.data());
    }
    for (let unit = 0; unit < this.#textures.length; unit++) {
      const binding = this.#textures[unit] as TextureBinding;
      gl.activeTexture(gl.TEXTURE0 + unit);
      if ('buffer' in binding) {
        binding.buffer.bindDataTexture();
        gl.bindSampler(unit, null);
        gl.uniform1i(binding.location, unit);
        continue;
      }
      gl.bindTexture(gl.TEXTURE_2D, binding.view.texture.raw);
      gl.bindSampler(unit, binding.sampler?.raw ?? null);
      gl.uniform1i(binding.location, unit);
      if (binding.flipLocation !== null) {
        gl.uniform1i(binding.flipLocation, binding.view.texture.needsYFlipWhenSampling ? 1 : 0);
      }
    }
  }
}

/**
 * Runs a map kernel: one fragment per texel of the written buffer's data texture, rendered into a
 * texture laid out the same way, which then becomes the data texture (see
 * `WebGLBufferImpl.beginGpuWrite`). The data stays on the GPU until the CPU needs it.
 */
class TgpuWebGLComputePipelineImpl implements TgpuWebGLComputePipeline {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #vao: WebGLVertexArrayObject;
  readonly #bindings: ProgramBindings;
  readonly #output: WebGLBufferImpl<d.AnyWgslData>;
  readonly #workgroupSize: number;
  readonly #invocationCountLocation: WebGLUniformLocation | null;

  constructor(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    kernel: GlslMapKernel,
    vao: WebGLVertexArrayObject,
  ) {
    this.#gl = gl;
    this.#program = program;
    this.#vao = vao;
    const entry = kernel.kernel.entry[2] ?? '<unnamed>';
    const output = storageBufferOf(kernel.kernel.output);
    if (output === undefined) {
      throw new WebGLFallbackUnsupportedError(
        `running compute entry '${entry}' as a map`,
        'the buffer it writes has to be created by the WebGL root, bind group layouts have nothing bound to them',
      );
    }
    const [x, y, z] = kernel.kernel.workgroupSize;
    if (y !== 1 || z !== 1) {
      throw new WebGLFallbackUnsupportedError(
        `running compute entry '${entry}' as a map`,
        `its workgroup size is (${x}, ${y}, ${z}), only one-dimensional workgroups can be run as a fragment pass`,
      );
    }
    this.#output = output;
    this.#workgroupSize = x;
    this.#invocationCountLocation = kernel.invocationCountName
      ? gl.getUniformLocation(program, kernel.invocationCountName)
      : null;
    // The stand-in for the buffer's previous contents is the buffer's own data texture
    this.#bindings = new ProgramBindings(gl, program, kernel.manifest, (node) =>
      node === kernel.previous ? output : storageBufferOf(node),
    );
  }

  dispatchWorkgroups(x: number, y = 1, z = 1): void {
    if (y !== 1 || z !== 1) {
      throw new WebGLFallbackUnsupportedError(
        'dispatching workgroups in more than one dimension',
        'a map-style compute pipeline runs one invocation per element of a buffer',
      );
    }
    this.dispatchInvocations(x * this.#workgroupSize);
  }

  /** @internal */
  dispatchInvocations(count: number): void {
    const gl = this.#gl;
    const output = this.#output;
    gl.useProgram(this.#program);
    // The program reads the elements it doesn't write from the current data texture, unless the
    // GLSL compiler noticed it doesn't need to. It has to exist either way, to be swapped.
    output.bindDataTexture();
    // Before the textures are bound: making the target binds it to the active texture unit, which
    // would be a feedback loop if the program samples that unit
    const [width, height] = output.beginGpuWrite();
    this.#bindings.apply(gl);
    if (this.#invocationCountLocation !== null) {
      gl.uniform1ui(this.#invocationCountLocation, count);
    }
    gl.viewport(0, 0, width, height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(this.#vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    output.finishGpuWrite();
  }
}

class TgpuWebGLGuardedComputePipelineImpl implements TgpuWebGLGuardedComputePipeline {
  readonly #pipeline: TgpuWebGLComputePipelineImpl;
  readonly #size: WebGLUniformImpl<d.Vec3u>;

  constructor(pipeline: TgpuWebGLComputePipelineImpl, size: WebGLUniformImpl<d.Vec3u>) {
    this.#pipeline = pipeline;
    this.#size = size;
  }

  dispatchThreads(x = 1): void {
    this.#size.write(d.vec3u(x, 1, 1));
    this.#pipeline.dispatchInvocations(x);
  }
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
  readonly depth: { compare: number; write: boolean; bias: number; slopeScale: number } | undefined;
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
      key === undefined
        ? targets
        : (targets as Record<string, GPUColorTargetState> | undefined)?.[key]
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
  #bindings: ProgramBindings;
  #colorTargets: ColorTarget[];
  #state: WebGLPipelineState;
  #colorAttachment: WebGLColorAttachment | Record<string, WebGLColorAttachment> | null = null;
  #depthStencilAttachment: WebGLDepthStencilAttachment | null = null;
  #targets: RootTargets;
  #vao: WebGLVertexArrayObject;
  /** The height of the target, for the fragment stage's `position` builtin */
  #targetHeightLocation: WebGLUniformLocation | null;
  #instanceBaseLocation: WebGLUniformLocation | null;
  #vertexBaseLocation: WebGLUniformLocation | null;
  #attributes: VertexAttribute[];
  readonly #vertexBuffers = new Map<VertexLayout, WebGLBufferImpl<d.AnyWgslData>>();
  #indexBuffer: IndexBuffer | undefined;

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
    this.#instanceBaseLocation = manifest.instanceBaseName
      ? gl.getUniformLocation(program, manifest.instanceBaseName)
      : null;
    this.#vertexBaseLocation = manifest.vertexBaseName
      ? gl.getUniformLocation(program, manifest.vertexBaseName)
      : null;
    this.#attributes = vertexAttributes(manifest.vertexInputs, descriptor);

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

    this.#bindings = new ProgramBindings(gl, program, manifest, storageBufferOf);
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

  with(vertexLayout: unknown, buffer?: unknown): this {
    if (!isVertexLayout(vertexLayout)) {
      throw new WebGLFallbackUnsupportedError(
        'pipeline.with() for anything but vertex layouts',
        'resources are bound to WebGL pipelines by the shader that uses them',
      );
    }
    if (!(buffer instanceof WebGLBufferImpl)) {
      throw new WebGLFallbackUnsupportedError(
        'vertex buffers that were not created by the WebGL root',
      );
    }
    this.#vertexBuffers.set(vertexLayout, buffer);
    return this;
  }

  withIndexBuffer(buffer: unknown, offsetElements = 0, sizeElements?: number): this {
    if (!(buffer instanceof WebGLBufferImpl)) {
      throw new WebGLFallbackUnsupportedError(
        'index buffers that were not created by the WebGL root',
      );
    }
    const element = (buffer.dataType as { elementType?: { type?: string } }).elementType?.type;
    if (element !== 'u16' && element !== 'u32') {
      throw new Error('Index buffers must hold an array of u16 or u32.');
    }
    const gl = this.#gl;
    this.#indexBuffer = {
      buffer,
      type: element === 'u16' ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
      bytesPerIndex: element === 'u16' ? 2 : 4,
      offsetElements,
      sizeElements,
    };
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
        throw new Error(
          `A color attachment by the name of '${key}' was not provided to the shader.`,
        );
      }
      const isSingle = 'view' in attachment && !(key !== undefined && key in attachment);
      const matching = isSingle
        ? (attachment as WebGLColorAttachment)
        : (attachment as Record<string, WebGLColorAttachment>)[key ?? ''];
      if (matching === undefined) {
        throw new Error(
          `A color attachment by the name of '${key}' was not provided to the shader.`,
        );
      }
      result[location] = matching;
    }
    // Without holes, which array methods skip
    return Array.from(result);
  }

  draw(vertexCount: number, instanceCount = 1, firstVertex = 0, firstInstance = 0): void {
    const gl = this.#gl;
    this.#execute(0, firstInstance, () => {
      if (instanceCount === 1) {
        gl.drawArrays(this.#state.topology, firstVertex, vertexCount);
      } else {
        gl.drawArraysInstanced(this.#state.topology, firstVertex, vertexCount, instanceCount);
      }
    });
  }

  drawIndexed(
    indexCount: number,
    instanceCount = 1,
    firstIndex = 0,
    baseVertex = 0,
    firstInstance = 0,
  ): void {
    const gl = this.#gl;
    const index = this.#indexBuffer;
    if (index === undefined) {
      throw new Error('No index buffer was set for this draw call. Call .withIndexBuffer() first.');
    }
    if (index.sizeElements !== undefined && firstIndex + indexCount > index.sizeElements) {
      throw new Error(
        `The draw reads indices up to ${firstIndex + indexCount}, past the ${index.sizeElements} given to .withIndexBuffer().`,
      );
    }
    this.#execute(baseVertex, firstInstance, () => {
      // The element array buffer is part of the vertex array, which is bound by now
      index.buffer.bindAs('index');
      const offset = (index.offsetElements + firstIndex) * index.bytesPerIndex;
      if (instanceCount === 1) {
        gl.drawElements(this.#state.topology, indexCount, index.type, offset);
      } else {
        gl.drawElementsInstanced(
          this.#state.topology,
          indexCount,
          index.type,
          offset,
          instanceCount,
        );
      }
    });
  }

  /**
   * Points the attributes at their buffers. WebGL 2 has neither a base vertex for indexed draws
   * nor a first instance, so the attributes start that many elements later instead, and the
   * shader adds them to `vertex_index` and `instance_index` through uniforms.
   */
  #bindAttributes(baseVertex: number, firstInstance: number): void {
    const gl = this.#gl;
    for (const { location, layout, offset, info } of this.#attributes) {
      const buffer = this.#vertexBuffers.get(layout);
      if (buffer === undefined) {
        throw new Error(
          `Missing vertex buffer for layout '${getName(layout) ?? '<unnamed>'}'. Please provide it using pipeline.with(layout, buffer).`,
        );
      }
      buffer.bindAs('vertex');
      const instanced = layout.stepMode === 'instance';
      const start = offset + (instanced ? firstInstance : baseVertex) * layout.stride;
      if (start < 0) {
        throw new WebGLFallbackUnsupportedError(
          'a negative base vertex that reaches before the start of a vertex buffer',
        );
      }
      const type = gl[info.type] as number;
      gl.enableVertexAttribArray(location);
      if (info.integer) {
        gl.vertexAttribIPointer(location, info.size, type, layout.stride, start);
      } else {
        gl.vertexAttribPointer(location, info.size, type, info.normalized, layout.stride, start);
      }
      gl.vertexAttribDivisor(location, instanced ? 1 : 0);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  #execute(baseVertex: number, firstInstance: number, emit: () => void): void {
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
      const texture =
        attachment.view instanceof WebGLTextureImpl ? attachment.view : attachment.view.texture;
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
    if (
      depthAttachment &&
      depthAttachment.depthLoadOp !== 'load' &&
      !depthAttachment.depthReadOnly
    ) {
      gl.depthMask(true);
      gl.clearBufferfv(gl.DEPTH, 0, [depthAttachment.depthClearValue ?? 1]);
    }

    this.#applyState(depth !== undefined, depthAttachment?.depthReadOnly ?? false);

    gl.useProgram(this.#program);
    gl.bindVertexArray(this.#vao);
    this.#bindAttributes(baseVertex, firstInstance);
    if (this.#instanceBaseLocation !== null) {
      gl.uniform1ui(this.#instanceBaseLocation, firstInstance);
    }
    if (this.#vertexBaseLocation !== null) {
      gl.uniform1i(this.#vertexBaseLocation, baseVertex);
    }

    // Upload current uniform values
    this.#bindings.apply(gl);
    if (this.#targetHeightLocation !== null) {
      gl.uniform1f(this.#targetHeightLocation, size[1]);
    }

    emit();

    // The vertex array is shared by every pipeline of the root
    for (const { location } of this.#attributes) {
      gl.disableVertexAttribArray(location);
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

class WebGLUniformImpl<TData extends d.AnyWgslData> implements WebGLUniform<TData>, BufferView {
  readonly resourceType = 'uniform' as const;
  readonly buffer: WebGLBufferImpl<TData>;

  declare readonly $: d.InferGPU<TData>;

  static {
    makeDereferenceable(
      makeResolvable(WebGLUniformImpl.prototype, {
        resolve(ctx) {
          return declareResource(ctx, this, {
            nameHint: getName(this) ?? getName(this.buffer),
            dataType: this.dataType,
            scope: 'uniform',
            init: undefined,
          });
        },
        asString() {
          return `uniform:${getName(this) ?? getName(this.buffer) ?? '<unnamed>'}`;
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

  constructor(buffer: WebGLBufferImpl<TData>) {
    this.buffer = buffer;
  }

  get dataType(): TData {
    return this.buffer.dataType;
  }

  /** @internal The latest data, laid out like a WGSL uniform buffer */
  get data(): ArrayBuffer {
    return this.buffer.arrayBuffer;
  }

  $name(label: string) {
    setName(this, label);
    return this;
  }

  write(data: d.InferInput<TData>, options?: BufferWriteOptions): void {
    this.buffer.write(data, options);
  }

  public patch(data: d.InferPatch<TData>): void {
    this.buffer.patch(data);
  }

  public clear(): void {
    this.buffer.clear();
  }

  copyFrom(_srcBuffer: TgpuBuffer<d.MemIdentity<TData>>): void {
    throw new WebGLFallbackUnsupportedError('.copyFrom()');
  }

  read(): Promise<d.Infer<TData>> {
    return this.buffer.read();
  }

  destroy() {
    // No-op
  }
}

/**
 * `buffer.as('readonly')` and `buffer.as('mutable')`. Shaders declare a storage variable for it,
 * which the GLSL target reads through a data texture (see `glsl/storageTextures.ts`), and which
 * map-style compute pipelines write to (see `glsl/mapKernel.ts`).
 */
class WebGLStorageImpl<TData extends d.AnyWgslData> implements BufferView {
  readonly resourceType: 'readonly' | 'mutable';
  readonly buffer: WebGLBufferImpl<TData>;

  declare readonly $: d.InferGPU<TData>;

  static {
    makeDereferenceable(
      makeResolvable(WebGLStorageImpl.prototype, {
        resolve(ctx) {
          return declareResource(ctx, this, {
            nameHint: getName(this) ?? getName(this.buffer),
            dataType: this.buffer.dataType,
            scope: this.resourceType,
            init: undefined,
          });
        },
        asString() {
          return `${this.resourceType}:${getName(this) ?? getName(this.buffer) ?? '<unnamed>'}`;
        },
      }),
      {
        normalMode: {
          get() {
            throw new Error('.$ is inaccessible during normal JS execution. Try `.read()`');
          },
        },
        codegenMode: {
          getBaseSnippet(trackingProxy) {
            return snip(
              trackingProxy,
              this.buffer.dataType,
              this.resourceType,
              /* possibleSideEffects */ false,
            );
          },
        },
      },
    );
  }

  constructor(buffer: WebGLBufferImpl<TData>, access: 'readonly' | 'mutable') {
    this.buffer = buffer;
    this.resourceType = access;
  }

  get dataType(): TData {
    return this.buffer.dataType;
  }

  $name(label: string) {
    setName(this, label);
    return this;
  }

  write(data: d.InferInput<TData>, options?: BufferWriteOptions): void {
    this.buffer.write(data, options);
  }

  patch(data: d.InferPatch<TData>): void {
    this.buffer.patch(data);
  }

  read(): Promise<d.Infer<TData>> {
    return this.buffer.read();
  }
}

export class TgpuRootWebGL {
  #gl: WebGL2RenderingContext;
  #offscreen: OffscreenCanvas;
  readonly #targets: RootTargets;
  readonly #buffers = new Set<WebGLBufferImpl<d.AnyWgslData>>();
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

  createBuffer<TData extends d.AnyWgslData>(
    typeSchema: TData,
    initial?: BufferInitialData<TData>,
  ): WebGLBufferImpl<TData> {
    return new WebGLBufferImpl(this.#gl, typeSchema, initial, this.#bufferHooks);
  }

  readonly #bufferHooks: BufferHooks = {
    createView: (buffer, usage) => {
      if (usage === 'uniform') {
        return new WebGLUniformImpl(buffer);
      }
      return new WebGLStorageImpl(buffer, usage);
    },
    // Only buffers that own GL objects are kept by the root, to be deleted with it
    track: (buffer, owns) => {
      if (owns) this.#buffers.add(buffer);
      else this.#buffers.delete(buffer);
    },
  };

  createUniform<TData extends d.AnyWgslData>(
    typeSchema: TData,
    initial?: BufferInitialData<TData>,
  ): WebGLUniform<TData> {
    // Not tracked by the root: there's nothing to delete, its data only lives on the CPU
    return new WebGLBufferImpl(this.#gl, typeSchema, initial, this.#bufferHooks)
      .$usage('uniform')
      .as('uniform') as WebGLUniformImpl<TData>;
  }

  createMutable<TData extends d.AnyWgslData>(
    typeSchema: TData,
    initial?: BufferInitialData<TData>,
  ): WebGLStorageImpl<TData> {
    return new WebGLBufferImpl(this.#gl, typeSchema, initial, this.#bufferHooks)
      .$usage('storage')
      .as('mutable') as WebGLStorageImpl<TData>;
  }

  createReadonly<TData extends d.AnyWgslData>(
    typeSchema: TData,
    initial?: BufferInitialData<TData>,
  ): WebGLStorageImpl<TData> {
    return new WebGLBufferImpl(this.#gl, typeSchema, initial, this.#bufferHooks)
      .$usage('storage')
      .as('readonly') as WebGLStorageImpl<TData>;
  }

  createQuerySet(): never {
    throw new WebGLFallbackUnsupportedError('createQuerySet');
  }

  createBindGroup(): never {
    throw new WebGLFallbackUnsupportedError('createBindGroup');
  }

  /**
   * Compute pipelines whose entry function only writes the element of a storage buffer at its
   * own `global_invocation_id.x` run as fragment passes (see `glsl/mapKernel.ts`), others throw.
   */
  createComputePipeline(descriptor: TgpuComputePipeline.Descriptor): TgpuWebGLComputePipeline {
    return this.#computePipeline(descriptor.compute);
  }

  /** One-dimensional guarded pipelines, `(x) => { buffer.$[x] = ... }` */
  createGuardedComputePipeline(callback: (x: number) => void): TgpuWebGLGuardedComputePipeline {
    if (callback.length > 1) {
      throw new WebGLFallbackUnsupportedError(
        'guarded compute pipelines with more than one dimension',
        'a map-style compute pipeline runs one invocation per element of a buffer',
      );
    }
    const wrappedCallback = tgpu.fn([d.u32, d.u32, d.u32])(callback as (...args: number[]) => void);
    if (getName(wrappedCallback) === undefined) {
      wrappedCallback.$name('wrappedCallback');
    }
    const size = this.createUniform(d.vec3u) as WebGLUniformImpl<d.Vec3u>;
    const main = createGuardedComputeMain(d.vec3u(256, 1, 1), size, wrappedCallback);
    return new TgpuWebGLGuardedComputePipelineImpl(this.#computePipeline(main), size);
  }

  #computePipeline(compute: TgpuComputeFn): TgpuWebGLComputePipelineImpl {
    if (!this.#vao) throw new Error('Cannot create a pipeline on a destroyed WebGL root');
    const fakeRoot = tgpu.initFromDevice({ device: {} as GPUDevice });
    const fakePipeline = fakeRoot.createComputePipeline({ compute });
    const kernel = resolveGlslMapKernel([fakePipeline]);
    const key = kernel.vertex + '\0' + kernel.fragment;
    let program = this.#programCache.get(key);
    if (!program) {
      program = linkProgram(this.#gl, kernel.vertex, kernel.fragment);
      this.#programCache.set(key, program);
    }
    return new TgpuWebGLComputePipelineImpl(this.#gl, program, kernel, this.#vao);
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

    if (
      !this.#hasFirstProvokingVertex &&
      !this.#warnedAboutProvokingVertex &&
      manifest.hasFlatVaryings
    ) {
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
    // Destroyed buffers remove themselves from the set, which iteration tolerates
    for (const buffer of this.#buffers) {
      buffer.destroy();
    }
    this.#buffers.clear();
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
