import {
  d,
  patchArrayBuffer,
  readFromArrayBuffer,
  writeToArrayBuffer,
  type BufferInitialData,
  type BufferWriteOptions,
} from 'typegpu';
import { getName, setName, wgsir } from 'typegpu/~internal';
import { WebGLFallbackUnsupportedError } from './errors.ts';
import { DATA_TEXTURE_WIDTH } from './glsl/helper.ts';

type Usage = 'uniform' | 'storage' | 'vertex' | 'index' | 'indirect';

/**
 * A view of a buffer that shaders can declare (`buffer.as('uniform')`, `buffer.as('readonly')`).
 * Each is created once per buffer, so a buffer is one global variable in a shader no matter how
 * many times it's viewed.
 */
export interface BufferView {
  readonly buffer: WebGLBufferImpl<d.AnyWgslData>;
}

export interface BufferHooks {
  createView(
    buffer: WebGLBufferImpl<d.AnyWgslData>,
    usage: 'uniform' | 'readonly' | 'mutable',
  ): BufferView;
  /** Called when the buffer starts or stops owning GL objects that the root has to delete */
  track(buffer: WebGLBufferImpl<d.AnyWgslData>, ownsGlObjects: boolean): void;
}

/**
 * A TypeGPU buffer for the WebGL fallback. The data lives on the CPU (`arrayBuffer`), laid out the
 * way TypeGPU lays out GPU buffers. What WebGL needs is made from it when it's used, and remade
 * after a write:
 * - a GL buffer (`ARRAY_BUFFER` or `ELEMENT_ARRAY_BUFFER`) for vertex and index usage,
 * - uniform values for `.as('uniform')`,
 * - a data texture for `.as('readonly')` and `.as('mutable')` (see `glsl/storageTextures.ts`),
 *   which map-style compute pipelines render the buffer's next contents into, after which the
 *   CPU copy is read back when it's next needed.
 */
export class WebGLBufferImpl<TData extends d.AnyWgslData> {
  readonly resourceType = 'buffer' as const;
  readonly dataType: TData;
  readonly #arrayBuffer: ArrayBuffer;
  readonly initial: d.InferInput<TData> | undefined;
  readonly usages: Usage[] = [];
  usableAsUniform = false;
  usableAsStorage = false;
  usableAsVertex = false;
  usableAsIndex = false;
  usableAsIndirect = false;

  readonly #gl: WebGL2RenderingContext;
  readonly #hooks: BufferHooks;
  readonly #views = new Map<string, BufferView>();
  /** Bumped by every change to the data, so whatever was made from it knows when it's stale */
  #version = 0;
  /**
   * GL buffers by target. WebGL 2 doesn't let a buffer that was bound as an index buffer be bound
   * to any other target, so a buffer used both ways has two.
   */
  readonly #glBuffers = new Map<'vertex' | 'index', { raw: WebGLBuffer; version: number }>();
  #dataTexture: { raw: WebGLTexture; version: number } | undefined;
  /**
   * What map-style compute passes render into: a texture laid out like the data texture, which
   * then takes its place (and the old one becomes the next spare).
   */
  #spare: { raw: WebGLTexture; framebuffer: WebGLFramebuffer } | undefined;
  /** Whether a compute pass wrote the data texture since the CPU copy was last read back */
  #cpuStale = false;
  #destroyed = false;

  constructor(
    gl: WebGL2RenderingContext,
    dataType: TData,
    initial: BufferInitialData<TData> | undefined,
    hooks: BufferHooks,
  ) {
    if (isGPUBuffer(initial)) {
      throw new WebGLFallbackUnsupportedError('creating a buffer from a GPUBuffer');
    }
    this.#gl = gl;
    this.#hooks = hooks;
    this.dataType = dataType;
    // Like WebGPU buffers, sizes are rounded up to 4 bytes
    this.#arrayBuffer = new ArrayBuffer(Math.ceil(d.sizeOf(dataType) / 4) * 4);
    if (initial !== undefined) {
      const data =
        typeof initial === 'function'
          ? (initial as (buffer: this) => d.InferInput<TData>)(this)
          : (initial as d.InferInput<TData>);
      this.initial = data;
      writeToArrayBuffer(this.#arrayBuffer, dataType, data);
    }
  }

  /**
   * The data, laid out like a GPU buffer. It's the source of truth, except after a map-style
   * compute pass wrote the buffer on the GPU, when it's read back first.
   */
  get arrayBuffer(): ArrayBuffer {
    this.#syncCpu();
    return this.#arrayBuffer;
  }

  get version(): number {
    return this.#version;
  }

  get destroyed(): boolean {
    return this.#destroyed;
  }

  get buffer(): never {
    throw new WebGLFallbackUnsupportedError(
      'buffer.buffer',
      'WebGL buffers have no GPUBuffer behind them',
    );
  }

  $name(label: string): this {
    setName(this, label);
    return this;
  }

  $usage(...usages: Usage[]): this {
    for (const usage of usages) {
      if (usage === 'indirect') {
        throw new WebGLFallbackUnsupportedError("the 'indirect' buffer usage");
      }
      if (!this.usages.includes(usage)) this.usages.push(usage);
      this.usableAsUniform ||= usage === 'uniform';
      this.usableAsStorage ||= usage === 'storage';
      this.usableAsVertex ||= usage === 'vertex';
      this.usableAsIndex ||= usage === 'index';
    }
    return this;
  }

  $addFlags(_flags: number): this {
    return this;
  }

  compileWriter(): void {
    // Writes go straight to the CPU copy
  }

  write(data: d.InferInput<TData> | ArrayBuffer, options?: BufferWriteOptions): void {
    writeToArrayBuffer(this.arrayBuffer, this.dataType, data, options);
    this.#version++;
  }

  writePartial(data: d.InferPatch<TData>): void {
    this.patch(data);
  }

  patch(data: d.InferPatch<TData>): void {
    patchArrayBuffer(this.arrayBuffer, this.dataType, data);
    this.#version++;
  }

  clear(): void {
    new Uint8Array(this.arrayBuffer).fill(0);
    this.#version++;
  }

  copyFrom(source: { arrayBuffer: ArrayBuffer }): void {
    new Uint8Array(this.arrayBuffer).set(new Uint8Array(source.arrayBuffer));
    this.#version++;
  }

  read(): Promise<d.Infer<TData>> {
    return Promise.resolve(readFromArrayBuffer(this.arrayBuffer, this.dataType));
  }

  as(usage: 'uniform' | 'readonly' | 'mutable'): BufferView {
    const required = usage === 'uniform' ? 'uniform' : 'storage';
    if (!this.usages.includes(required)) {
      throw new Error(
        `Cannot pass ${String(this)} to as('${usage}'), as it is not allowed to be used as ${required}. To allow it, call .$usage('${required}') when creating the buffer.`,
      );
    }
    // Not through a local variable, which the TypeGPU plugin would name the view after
    if (!this.#views.has(usage)) {
      this.#views.set(usage, this.#hooks.createView(this as WebGLBufferImpl<d.AnyWgslData>, usage));
    }
    return this.#views.get(usage) as BufferView;
  }

  /**
   * @internal The GL buffer for vertex or index usage, with the latest data. Binds it to its
   * target (`ARRAY_BUFFER` or `ELEMENT_ARRAY_BUFFER`), so an index buffer has to be asked for
   * with the vertex array it's for bound.
   */
  bindAs(usage: 'vertex' | 'index'): void {
    const gl = this.#gl;
    if (usage === 'vertex' ? !this.usableAsVertex : !this.usableAsIndex) {
      throw new Error(
        `${String(this)} is used as a${usage === 'index' ? 'n' : ''} ${usage} buffer, but it doesn't have the '${usage}' usage. Call .$usage('${usage}') when creating the buffer.`,
      );
    }
    const target = usage === 'vertex' ? gl.ARRAY_BUFFER : gl.ELEMENT_ARRAY_BUFFER;
    let entry = this.#glBuffers.get(usage);
    if (entry === undefined) {
      const raw = gl.createBuffer();
      if (!raw) throw new Error('Failed to create a WebGL buffer');
      entry = { raw, version: -1 };
      this.#glBuffers.set(usage, entry);
      this.#hooks.track(this as WebGLBufferImpl<d.AnyWgslData>, true);
    }
    gl.bindBuffer(target, entry.raw);
    if (entry.version !== this.#version) {
      gl.bufferData(target, new Uint8Array(this.arrayBuffer), gl.DYNAMIC_DRAW);
      entry.version = this.#version;
    }
  }

  /**
   * @internal Binds the buffer's data as an RGBA32UI texture (see `glsl/storageTextures.ts`) to
   * the active texture unit, uploading it first if it changed.
   */
  bindDataTexture(): void {
    const gl = this.#gl;
    let entry = this.#dataTexture;
    if (entry === undefined) {
      const raw = gl.createTexture();
      if (!raw) throw new Error('Failed to create a WebGL texture');
      entry = { raw, version: -1 };
      this.#dataTexture = entry;
      this.#hooks.track(this as WebGLBufferImpl<d.AnyWgslData>, true);
      gl.bindTexture(gl.TEXTURE_2D, raw);
      // Integer textures can't be filtered, and the default filter needs mipmaps
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, entry.raw);
    }
    if (entry.version !== this.#version) {
      const [width, height] = this.dataTextureSize;
      const data = new Uint32Array(width * height * 4);
      data.set(new Uint32Array(this.arrayBuffer));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32UI,
        width,
        height,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_INT,
        data,
      );
      entry.version = this.#version;
    }
  }

  /** The size of the data texture, in texels */
  get dataTextureSize(): readonly [number, number] {
    const texels = Math.max(1, Math.ceil(this.#arrayBuffer.byteLength / 16));
    return [Math.min(texels, DATA_TEXTURE_WIDTH), Math.ceil(texels / DATA_TEXTURE_WIDTH)];
  }

  /** @internal The current data texture, for tests */
  get dataTexture(): WebGLTexture | undefined {
    return this.#dataTexture?.raw;
  }

  /**
   * @internal Binds a framebuffer to render the buffer's next contents into, a texture laid out
   * like its data texture. {@link finishGpuWrite} makes that texture the data texture.
   */
  beginGpuWrite(): readonly [number, number] {
    const gl = this.#gl;
    const [width, height] = this.dataTextureSize;
    if (this.#spare === undefined) {
      const raw = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      if (!raw || !framebuffer) throw new Error('Failed to create a WebGL texture');
      this.#spare = { raw, framebuffer };
      this.#hooks.track(this as WebGLBufferImpl<d.AnyWgslData>, true);
      gl.bindTexture(gl.TEXTURE_2D, raw);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32UI,
        width,
        height,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_INT,
        null,
      );
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#spare.framebuffer);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.#spare.raw,
      0,
    );
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    return [width, height];
  }

  /** @internal The texture rendered into since {@link beginGpuWrite} is the buffer's data now */
  finishGpuWrite(): void {
    const spare = this.#spare;
    const current = this.#dataTexture;
    if (spare === undefined || current === undefined) {
      throw new Error('Internal error, a GPU write to a buffer without a data texture.');
    }
    [current.raw, spare.raw] = [spare.raw, current.raw];
    this.#version++;
    current.version = this.#version;
    this.#cpuStale = true;
  }

  /** Reads what compute passes wrote back into the CPU copy */
  #syncCpu(): void {
    if (!this.#cpuStale) return;
    this.#cpuStale = false;
    const gl = this.#gl;
    const texture = this.#dataTexture;
    const spare = this.#spare;
    if (texture === undefined || spare === undefined) return;
    const [width, height] = this.dataTextureSize;
    const texels = new Uint32Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, spare.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture.raw, 0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, texels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    new Uint8Array(this.#arrayBuffer).set(
      new Uint8Array(texels.buffer, 0, this.#arrayBuffer.byteLength),
    );
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    for (const { raw } of this.#glBuffers.values()) {
      this.#gl.deleteBuffer(raw);
    }
    this.#glBuffers.clear();
    if (this.#dataTexture !== undefined) {
      this.#gl.deleteTexture(this.#dataTexture.raw);
      this.#dataTexture = undefined;
    }
    if (this.#spare !== undefined) {
      this.#gl.deleteTexture(this.#spare.raw);
      this.#gl.deleteFramebuffer(this.#spare.framebuffer);
      this.#spare = undefined;
    }
    this.#cpuStale = false;
    this.#hooks.track(this as WebGLBufferImpl<d.AnyWgslData>, false);
  }

  toString(): string {
    return `buffer:${getName(this) ?? '<unnamed>'}`;
  }
}

function isGPUBuffer(value: unknown): boolean {
  return typeof GPUBuffer !== 'undefined' && value instanceof GPUBuffer;
}

// ----------------
// Vertex formats
// ----------------

export interface VertexFormatInfo {
  /** The name of the `WebGL2RenderingContext` constant for the component type */
  readonly type: keyof WebGL2RenderingContext;
  readonly size: 1 | 2 | 3 | 4;
  /** Read with `vertexAttribIPointer`, into an integer shader input */
  readonly integer: boolean;
  readonly signed: boolean;
  readonly normalized: boolean;
}

const componentTypes = {
  uint8: 'UNSIGNED_BYTE',
  sint8: 'BYTE',
  unorm8: 'UNSIGNED_BYTE',
  snorm8: 'BYTE',
  uint16: 'UNSIGNED_SHORT',
  sint16: 'SHORT',
  unorm16: 'UNSIGNED_SHORT',
  snorm16: 'SHORT',
  float16: 'HALF_FLOAT',
  float32: 'FLOAT',
  uint32: 'UNSIGNED_INT',
  sint32: 'INT',
} as const;

/**
 * How WebGL 2 reads a WebGPU vertex format. Every format but `unorm8x4-bgra` has a
 * `vertexAttribPointer` or `vertexAttribIPointer` equivalent.
 */
export function vertexFormatInfo(format: GPUVertexFormat): VertexFormatInfo {
  if (format === 'unorm10-10-10-2') {
    // Both put the first component in the lowest bits
    return {
      type: 'UNSIGNED_INT_2_10_10_10_REV',
      size: 4,
      integer: false,
      signed: false,
      normalized: true,
    };
  }
  const match = /^((u|s)int|(u|s)norm|float)(8|16|32)(?:x([234]))?$/.exec(format);
  if (match === null) {
    throw new WebGLFallbackUnsupportedError(
      `the '${format}' vertex format`,
      'WebGL 2 has no BGRA vertex attributes',
    );
  }
  const base = `${match[1]}${match[4]}` as keyof typeof componentTypes;
  return {
    type: componentTypes[base],
    size: Number(match[5] ?? 1) as 1 | 2 | 3 | 4,
    integer: match[2] !== undefined,
    signed: match[2] === 's' || match[3] === 's' || match[1] === 'float',
    normalized: match[3] !== undefined,
  };
}

/**
 * Checks that an attribute of the format can feed a shader input of the type, the way WebGPU
 * validates pipelines. WebGL doesn't check, and reads garbage instead.
 */
export function checkVertexFormat(
  format: GPUVertexFormat,
  info: VertexFormatInfo,
  type: wgsir.TypeNode,
  key: string | undefined,
): void {
  const scalar = wgsir.getScalarBasis(type);
  const expected = info.integer ? (info.signed ? wgsir.i32 : wgsir.u32) : wgsir.f32;
  if (scalar === expected || (scalar === wgsir.f16 && !info.integer)) {
    return;
  }
  const kinds = new Map<unknown, string>([
    [wgsir.f32, 'f32'],
    [wgsir.i32, 'i32'],
    [wgsir.u32, 'u32'],
    [wgsir.f16, 'f16'],
  ]);
  throw new Error(
    `The '${format}' vertex format${key === undefined ? '' : ` of the '${key}' attribute`} can't be read as ${kinds.get(scalar) ?? 'this type'} in the shader, it needs ${kinds.get(expected)}.`,
  );
}
