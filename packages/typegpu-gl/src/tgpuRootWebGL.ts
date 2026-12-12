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
  type Configurable,
  type TgpuAccessor,
  type TgpuBuffer,
  type TgpuFixedSampler,
  type TgpuMutableAccessor,
  type TgpuRenderPipeline,
  type TgpuRoot,
  type TgpuSlot,
  type TgpuTexture,
  type TgpuVertexFn,
  type TextureProps,
  type Withable,
} from 'typegpu';
import { getName, makeDereferenceable, makeResolvable, setName, snip } from 'typegpu/~internal';

import { WebGLFallbackUnsupportedError } from './errors.ts';
import { GlslGenerator, CrossShaderStageState, getCrossShaderStageState } from './glslGenerator.ts';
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

export interface WebGLRenderContext {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly alphaMode?: string | undefined;
}

export interface TgpuWebGLRenderPipeline {
  withColorAttachment(attachment: WebGLColorAttachment): this;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number): void;
}

interface WebGLColorAttachment {
  view: WebGLRenderContext | WebGLTextureRenderView;
  loadOp?: GPULoadOp;
  storeOp?: GPUStoreOp;
  clearValue?: GPUColor;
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
  uniform: WebGLUniform;
  location: WebGLUniformLocation;
  setter: (gl: WebGL2RenderingContext, loc: WebGLUniformLocation, data: ArrayBuffer) => void;
}

interface TextureBinding {
  view: WebGLTextureView;
  sampler: WebGLSamplerImpl | undefined;
  location: WebGLUniformLocation;
  flipLocation: WebGLUniformLocation | null;
}

function uniformSetterFor(
  schema: d.AnyWgslData,
): (gl: WebGL2RenderingContext, loc: WebGLUniformLocation, dataView: ArrayBuffer) => void {
  const typeName = (schema as { type: string }).type;
  if (typeName === 'f32')
    return (gl, loc, data) => gl.uniform1f(loc, new Float32Array(data)[0] ?? 0);
  if (typeName === 'u32')
    return (gl, loc, data) => gl.uniform1ui(loc, new Uint32Array(data)[0] ?? 0);
  if (typeName === 'i32') return (gl, loc, data) => gl.uniform1i(loc, new Int32Array(data)[0] ?? 0);
  if (typeName === 'vec2f') return (gl, loc, data) => gl.uniform2fv(loc, new Float32Array(data));
  if (typeName === 'vec3f')
    return (gl, loc, data) => gl.uniform3fv(loc, new Float32Array(data).subarray(0, 3));
  if (typeName === 'vec4f') return (gl, loc, data) => gl.uniform4fv(loc, new Float32Array(data));
  if (typeName === 'mat2x2f')
    return (gl, loc, data) => gl.uniformMatrix2fv(loc, false, new Float32Array(data));
  if (typeName === 'mat3x3f')
    return (gl, loc, data) => gl.uniformMatrix3fv(loc, false, new Float32Array(data));
  if (typeName === 'mat4x4f')
    return (gl, loc, data) => gl.uniformMatrix4fv(loc, false, new Float32Array(data));
  return () => {};
}

class TgpuWebGLRenderPipelineImpl implements TgpuWebGLRenderPipeline {
  #gl: WebGL2RenderingContext;
  #program: WebGLProgram;
  #uniformBindings: UniformBinding[];
  #textureBindings: TextureBinding[];
  #colorAttachment: WebGLColorAttachment | null = null;
  #offscreen: OffscreenCanvas;
  #vao: WebGLVertexArrayObject;

  constructor(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    crossShaderStageState: CrossShaderStageState,
    offscreen: OffscreenCanvas,
    vao: WebGLVertexArrayObject,
  ) {
    this.#gl = gl;
    this.#program = program;
    this.#offscreen = offscreen;
    this.#vao = vao;

    // Discover bindings from shader references, without retaining a root-wide uniform history.
    const bindings: UniformBinding[] = [];
    for (const [uniform, name] of crossShaderStageState.globalIdentifierMap) {
      if (!(uniform instanceof WebGLUniformImpl)) continue;

      const location = gl.getUniformLocation(program, name);
      if (location === null) {
        continue; // Not used in the shader
      }

      bindings.push({
        uniform,
        location,
        setter: uniformSetterFor(uniform.dataType),
      });
    }
    this.#uniformBindings = bindings;

    const resourcesByName = new Map(
      [...crossShaderStageState.globalIdentifierMap].map(([resource, name]) => [name, resource]),
    );
    const samplers = [...crossShaderStageState.globalIdentifierMap.keys()].filter(
      (resource): resource is WebGLSamplerImpl => resource instanceof WebGLSamplerImpl,
    );
    this.#textureBindings = [];
    for (const [resource, name] of crossShaderStageState.globalIdentifierMap) {
      if (!(resource instanceof WebGLTextureView)) continue;
      const location = gl.getUniformLocation(program, name);
      if (location === null) continue;
      const samplerName = crossShaderStageState.textureSamplerPairs.get(name);
      const pairedSampler = samplerName ? resourcesByName.get(samplerName) : undefined;
      const sampler = pairedSampler instanceof WebGLSamplerImpl ? pairedSampler : samplers[0];
      const flipName = crossShaderStageState.textureFlipIdentifiers.get(name);
      this.#textureBindings.push({
        view: resource,
        sampler,
        location,
        flipLocation: flipName ? gl.getUniformLocation(program, flipName) : null,
      });
    }
  }

  withColorAttachment(attachment: WebGLColorAttachment): this {
    this.#colorAttachment = attachment;
    return this;
  }

  draw(vertexCount: number, _instanceCount = 1, firstVertex = 0): void {
    const gl = this.#gl;

    const target = this.#colorAttachment?.view;
    if (target && !(target instanceof WebGLTextureRenderView)) {
      const canvas = target.canvas;
      this.#offscreen.width = canvas.width;
      this.#offscreen.height = canvas.height;
    }

    if (target instanceof WebGLTextureRenderView) {
      target.texture.needsYFlipWhenSampling = true;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.viewport(0, 0, target.size[0], target.size[1]);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.#offscreen.width, this.#offscreen.height);
    }

    if (this.#colorAttachment?.loadOp !== 'load') {
      const clear = this.#colorAttachment?.clearValue ?? [0, 0, 0, 0];
      const rgba =
        Symbol.iterator in Object(clear)
          ? [...(clear as Iterable<number>)]
          : [
              (clear as GPUColorDict).r,
              (clear as GPUColorDict).g,
              (clear as GPUColorDict).b,
              (clear as GPUColorDict).a,
            ];
      gl.clearColor(rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, rgba[3] ?? 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    gl.useProgram(this.#program);
    gl.bindVertexArray(this.#vao);

    // Upload current uniform values
    for (const b of this.#uniformBindings) {
      b.setter(gl, b.location, b.uniform.buffer);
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

    gl.drawArrays(gl.TRIANGLES, firstVertex, vertexCount);

    gl.bindVertexArray(null);

    if (target && !(target instanceof WebGLTextureRenderView)) {
      const canvas = target.canvas as HTMLCanvasElement;
      const bitmapCtx = canvas.getContext('bitmaprenderer');
      if (bitmapCtx) {
        const bitmap = this.#offscreen.transferToImageBitmap();
        bitmapCtx.transferFromImageBitmap(bitmap);
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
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
          const crossShaderStageState = getCrossShaderStageState(ctx);

          let id = crossShaderStageState.globalIdentifierMap.get(this);
          if (!id) {
            id = ctx.makeUniqueIdentifier(getName(this), 'global');
            crossShaderStageState.globalIdentifierMap.set(this, id);
          }

          return ctx.gen.declareGlobalVar({
            id,
            dataType: this.dataType,
            init: undefined,
            scope: 'uniform',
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

type SlotOrAccessor = TgpuSlot<unknown> | TgpuAccessor | TgpuMutableAccessor;
type Configure = (cfg: Configurable) => Configurable;
type CompilePipeline = (pipeline: TgpuRenderPipeline) => TgpuWebGLRenderPipeline;

// Forward the already type-checked arguments without repeating WithBinding's overloads.
interface ShaderBuilder {
  with(slot: SlotOrAccessor, value: unknown): ShaderBuilder;
  pipe(transform: Configure): ShaderBuilder;
  createRenderPipeline(descriptor: TgpuRenderPipeline.Descriptor): TgpuRenderPipeline;
}

// Keep slot bindings on TypeGPU's immutable pipeline builder. All branches compile
// through the same WebGL root, which owns the program cache and native resources.
class WebGLWithBinding {
  readonly #builder: ShaderBuilder;
  readonly #compile: CompilePipeline;

  constructor(builder: ShaderBuilder, compile: CompilePipeline) {
    this.#builder = builder;
    this.#compile = compile;
  }

  readonly with: Withable<WebGLWithBinding>['with'] = (slot: SlotOrAccessor, value: unknown) =>
    new WebGLWithBinding(this.#builder.with(slot, value), this.#compile);

  pipe(transform: Configure): WebGLWithBinding {
    return new WebGLWithBinding(this.#builder.pipe(transform), this.#compile);
  }

  createRenderPipeline(descriptor: TgpuRenderPipeline.Descriptor): TgpuWebGLRenderPipeline {
    const fakePipeline = this.#builder.createRenderPipeline(descriptor);
    return this.#compile(fakePipeline);
  }

  createComputePipeline(): never {
    throw new WebGLFallbackUnsupportedError('createComputePipeline');
  }

  createGuardedComputePipeline(): never {
    throw new WebGLFallbackUnsupportedError('createGuardedComputePipeline');
  }
}

export class TgpuRootWebGL extends WebGLWithBinding {
  #gl: WebGL2RenderingContext;
  #offscreen: OffscreenCanvas;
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
    // Only used to resolve shaders, never to materialize a WebGPU pipeline.
    super(tgpu.initFromDevice({ device: {} as GPUDevice }), (pipeline) =>
      this.#compilePipeline(pipeline),
    );
    this.#gl = gl;
    this.#offscreen = gl.canvas as OffscreenCanvas;
    // Pipelines use vertex/instance builtins only; no API configures vertex attributes.
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create VAO');
    this.#vao = vao;

    // WGSL's 'flat' interpolation takes the value from the first vertex of a primitive,
    // while GL defaults to the last one. When the extension is missing, integer and
    // explicitly flat varyings read the last vertex's value instead.
    // NOTE: This changes the state of the context, which might have been provided by the user.
    const provokingVertex = gl.getExtension('WEBGL_provoking_vertex');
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

  #compilePipeline(pipeline: TgpuRenderPipeline): TgpuWebGLRenderPipeline {
    if (!this.#vao) throw new Error('Cannot create a pipeline on a destroyed WebGL root');
    const crossShaderStageState = new CrossShaderStageState();

    const vertexCode = tgpu.resolve([pipeline], {
      unstable_shaderGenerator: new GlslGenerator('vertex', crossShaderStageState),
    });

    const fragmentCode = tgpu.resolve([pipeline], {
      unstable_shaderGenerator: new GlslGenerator('fragment', crossShaderStageState),
    });

    if (
      !this.#hasFirstProvokingVertex &&
      !this.#warnedAboutProvokingVertex &&
      [...crossShaderStageState.varyingQualifiers.values()].includes('flat ')
    ) {
      this.#warnedAboutProvokingVertex = true;
      console.warn(
        "WebGL fallback: WEBGL_provoking_vertex isn't available, so 'flat' varyings (including integer ones) take their value from the last vertex of a primitive instead of the first.",
      );
    }

    const vertexGlsl = GLSL_HEADER + vertexCode;
    const fragmentGlsl = GLSL_HEADER + fragmentCode;

    const key = vertexGlsl + '\0' + fragmentGlsl;
    let program = this.#programCache.get(key);
    if (!program) {
      program = linkProgram(this.#gl, vertexGlsl, fragmentGlsl);
      this.#programCache.set(key, program);
    }

    return new TgpuWebGLRenderPipelineImpl(
      this.#gl,
      program,
      crossShaderStageState,
      this.#offscreen,
      this.#vao,
    );
  }

  withVertex(_entryFn: TgpuVertexFn): never {
    throw new WebGLFallbackUnsupportedError('withVertex is deprecated (use createRenderPipeline)');
  }

  withCompute(): never {
    throw new WebGLFallbackUnsupportedError(
      'withCompute is deprecated (use createComputePipeline)',
    );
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
  }
}

export function isGLRoot(value: unknown): value is TgpuRootWebGL {
  return value instanceof TgpuRootWebGL;
}
