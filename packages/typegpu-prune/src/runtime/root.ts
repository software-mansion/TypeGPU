import { hydrateCodec } from './codecs.ts';
import { PrunedComputePass, PrunedRenderPass } from './passes.ts';
import type { Codec } from '../artifact.ts';

const usageFlags: Record<string, number> = {
  uniform: 0x40, // GPUBufferUsage.UNIFORM
  storage: 0x80, // GPUBufferUsage.STORAGE
  vertex: 0x20, // GPUBufferUsage.VERTEX
  index: 0x10, // GPUBufferUsage.INDEX
  indirect: 0x100, // GPUBufferUsage.INDIRECT
};

// GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
const COPY_SRC_DST = 0x4 | 0x8;

function isGPUBuffer(value: unknown): value is GPUBuffer {
  return typeof value === 'object' && value !== null && 'mapAsync' in value;
}

function isBufferSource(value: unknown): value is ArrayBuffer | ArrayBufferView {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

/**
 * A buffer of the pruned runtime. Mirrors the CPU-side API of `TgpuBuffer`,
 * moving values in and out through a codec generated at build time.
 */
export class PrunedBuffer {
  readonly root: PrunedRoot;
  readonly dataType: Codec;
  #flags: number;
  #initial: unknown;
  #raw: GPUBuffer | undefined;
  #host: DataView | undefined;
  #destroyed = false;

  constructor(root: PrunedRoot, dataType: Codec, initial?: unknown, flags = COPY_SRC_DST) {
    this.root = root;
    this.dataType = dataType;
    this.#flags = flags;
    if (isGPUBuffer(initial)) {
      this.#raw = initial;
    }
    this.#initial = initial;
  }

  get size(): number {
    return this.#raw?.size ?? this.dataType.size;
  }

  get destroyed(): boolean {
    return this.#destroyed;
  }

  $usage(...usages: string[]): this {
    for (const usage of usages) {
      this.#flags |= usageFlags[usage] ?? 0;
    }
    return this;
  }

  $addFlags(flags: GPUBufferUsageFlags): this {
    this.#flags |= flags;
    return this;
  }

  $name(_label: string): this {
    return this;
  }

  /** Bindings are only a matter of the bind group layout in the pruned runtime */
  as(_usage: string): this {
    return this;
  }

  unwrap(): GPUBuffer {
    if (this.#destroyed) {
      throw new Error('This buffer has been destroyed');
    }
    if (!this.#raw) {
      const initial = this.#initial;
      this.#raw = this.root.device.createBuffer({
        size: this.dataType.size,
        usage: this.#flags,
        // As in TypeGPU, there's nothing to write for a zero, which buffers start with
        mappedAtCreation: !!initial,
      });
      if (initial) {
        const mapped = this.#raw.getMappedRange();
        if (isBufferSource(initial)) {
          new Uint8Array(mapped).set(toBytes(initial));
        } else {
          this.#writer()(new DataView(mapped), 0, initial);
        }
        this.#raw.unmap();
      }
      this.root._track(this);
    }
    return this.#raw;
  }

  get buffer(): GPUBuffer {
    return this.unwrap();
  }

  write(data: unknown): void {
    const raw = this.unwrap();
    if (isBufferSource(data)) {
      this.root.device.queue.writeBuffer(raw, 0, toBytes(data));
      return;
    }
    this.#host ??= new DataView(new ArrayBuffer(this.dataType.size));
    this.#writer()(this.#host, 0, data);
    this.root.device.queue.writeBuffer(raw, 0, this.#host.buffer);
  }

  async read(): Promise<unknown> {
    const read = this.dataType.read;
    if (!read) {
      throw new Error('[@typegpu/prune] This schema has no precompiled reader.');
    }
    const raw = this.unwrap();
    const device = this.root.device;
    const staging = device.createBuffer({ size: raw.size, usage: 0x1 | 0x8 }); // MAP_READ | COPY_DST
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(raw, 0, staging, 0, raw.size);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(0x1); // GPUMapMode.READ
    const result = read(new DataView(staging.getMappedRange().slice(0)), 0);
    staging.destroy();
    return result;
  }

  /** As in TypeGPU, writes just the given fields of a struct, those next to each other at once */
  patch(data: Record<string, unknown>): void {
    const raw = this.unwrap();
    this.#host ??= new DataView(new ArrayBuffer(this.dataType.size));
    const host = this.#host;
    const runs: { start: number; end: number; next: number }[] = [];
    const collect = (codec: Codec, value: unknown, start: number, next: number) => {
      if (value === undefined || value === null) {
        return;
      }
      if (codec.fields) {
        for (const [key, [offset, until, field]] of Object.entries(codec.fields)) {
          const given = (value as Record<string, unknown>)[key];
          collect(hydrateCodec(field), given, start + offset, start + until);
        }
        return;
      }
      if (!codec.write || (codec.elementCount !== undefined && !isWhole(value, codec))) {
        throw new Error('[@typegpu/prune] patch() of a part of an array is not supported yet.');
      }
      const end = start + codec.size;
      codec.write(host, start, value, true, end);
      const last = runs.at(-1);
      if (last?.next === start) {
        last.end = end;
        last.next = next;
      } else {
        runs.push({ start, end, next });
      }
    };
    collect(this.dataType, data, 0, this.dataType.size);
    for (const { start, end } of runs) {
      this.root.device.queue.writeBuffer(raw, start, host.buffer.slice(start, end));
    }
  }

  /** As in TypeGPU, on its own or as a part of `encoder` */
  clear(encoder?: PrunedCommandEncoder): void {
    this.#record(encoder, (raw) => raw.clearBuffer(this.unwrap()));
  }

  copyFrom(source: PrunedBuffer, encoder?: PrunedCommandEncoder): void {
    this.#record(encoder, (raw) =>
      raw.copyBufferToBuffer(source.unwrap(), 0, this.unwrap(), 0, this.dataType.size),
    );
  }

  #record(encoder: PrunedCommandEncoder | undefined, record: (raw: GPUCommandEncoder) => void) {
    const { device } = this.root;
    const raw = encoder?.unwrap() ?? device.createCommandEncoder();
    record(raw);
    if (!encoder) {
      device.queue.submit([raw.finish()]);
    }
  }

  destroy(): void {
    if (!this.#destroyed) {
      this.#destroyed = true;
      if (!isGPUBuffer(this.#initial)) {
        this.#raw?.destroy();
      }
    }
  }

  #writer() {
    const write = this.dataType.write;
    if (!write) {
      throw new Error('[@typegpu/prune] This schema has no precompiled writer.');
    }
    return write;
  }
}

/** What `root.createUniform()` and the like return: a buffer to be used in one way */
export class PrunedBufferBinding {
  readonly buffer: PrunedBuffer;

  constructor(buffer: PrunedBuffer) {
    this.buffer = buffer;
  }

  $name(_label: string): this {
    return this;
  }

  unwrap(): GPUBuffer {
    return this.buffer.unwrap();
  }

  write(data: unknown): void {
    this.buffer.write(data);
  }

  read(): Promise<unknown> {
    return this.buffer.read();
  }

  patch(data: Record<string, unknown>): void {
    this.buffer.patch(data);
  }

  clear(encoder?: PrunedCommandEncoder): void {
    this.buffer.clear(encoder);
  }

  copyFrom(source: PrunedBuffer, encoder?: PrunedCommandEncoder): void {
    this.buffer.copyFrom(source, encoder);
  }
}

const isWhole = (value: unknown, { elementCount }: Codec) =>
  Array.isArray(value) && value.length === elementCount;

function toBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  return data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export class PrunedLayout {
  readonly keys: (string | null)[];
  readonly entries: GPUBindGroupLayoutEntry[];

  constructor(keys: (string | null)[], entries: GPUBindGroupLayoutEntry[]) {
    this.keys = keys;
    this.entries = entries;
  }

  $name(_label: string): this {
    return this;
  }
}

export class PrunedVertexLayout {
  readonly stride: number;
  readonly stepMode: GPUVertexStepMode;

  constructor(stride: number, stepMode: GPUVertexStepMode) {
    this.stride = stride;
    this.stepMode = stepMode;
  }
}

// GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
const TEXTURE_COPY_SRC_DST = 0x1 | 0x2;

const textureUsageFlags: Record<PrunedTextureUsage, number> = {
  sampled: 0x4, // GPUTextureUsage.TEXTURE_BINDING
  storage: 0x8, // GPUTextureUsage.STORAGE_BINDING
  render: 0x10, // GPUTextureUsage.RENDER_ATTACHMENT
};

export type PrunedTextureUsage = 'sampled' | 'storage' | 'render';

/** As TypeGPU's texture props */
export interface PrunedTextureProps {
  size: readonly number[];
  format: GPUTextureFormat;
  viewFormats?: GPUTextureFormat[] | undefined;
  dimension?: GPUTextureDimension | undefined;
  mipLevelCount?: number | undefined;
  sampleCount?: number | undefined;
}

/**
 * What a view needs from a texture schema, such as `d.texture2d()` or
 * `d.textureStorage2d('rgba8unorm')` returned from `precompile()`
 */
export interface PrunedTextureViewSchema {
  readonly dimension?: GPUTextureViewDimension | undefined;
  readonly format?: GPUTextureFormat | undefined;
}

/** As TypeGPU's texture view descriptor */
export interface PrunedTextureViewDescriptor {
  aspect?: GPUTextureAspect;
  baseMipLevel?: GPUIntegerCoordinate;
  mipLevelCount?: GPUIntegerCoordinate;
  baseArrayLayer?: GPUIntegerCoordinate;
  arrayLayerCount?: GPUIntegerCoordinate;
  format?: GPUTextureFormat;
  /** Only meaningful to TypeGPU's types, ignored by the GPU */
  sampleType?: 'float' | 'unfilterable-float';
}

/**
 * A texture of the pruned runtime. Mirrors the subset of `TgpuTexture` that creates, binds and
 * destroys it. Textures are created at runtime only, as they can't be precompiled.
 */
export class PrunedTexture {
  readonly resourceType = 'texture';
  readonly root: PrunedRoot;
  readonly props: PrunedTextureProps;
  usableAsSampled = false;
  usableAsStorage = false;
  usableAsRender = false;
  #flags: number;
  #raw: GPUTexture | undefined;
  #destroyed = false;

  constructor(root: PrunedRoot, props: PrunedTextureProps, flags = TEXTURE_COPY_SRC_DST) {
    this.root = root;
    this.props = props;
    this.#flags = flags;
  }

  get destroyed(): boolean {
    return this.#destroyed;
  }

  $name(_label: string): this {
    return this;
  }

  $usage(...usages: PrunedTextureUsage[]): this {
    for (const usage of usages) {
      this.#flags |= textureUsageFlags[usage] ?? 0;
    }
    this.usableAsSampled ||= usages.includes('sampled');
    this.usableAsStorage ||= usages.includes('storage');
    this.usableAsRender ||= usages.includes('render');
    return this;
  }

  /**
   * As in TypeGPU: without a schema, a view of the texture's own dimension and format. With a
   * texture schema, of the schema's dimension (and format, for storage textures). With
   * `'render'`, a view for render pass attachments.
   */
  createView(
    schema?: PrunedTextureViewSchema | 'render',
    descriptor: PrunedTextureViewDescriptor = {},
  ): PrunedTextureView {
    const { sampleType: _sampleType, ...rest } = descriptor;
    if (schema === 'render') {
      return new PrunedTextureView(this, rest);
    }
    return new PrunedTextureView(this, {
      ...rest,
      format: rest.format ?? schema?.format ?? this.props.format,
      dimension: schema?.dimension ?? this.props.dimension ?? '2d',
    });
  }

  unwrap(): GPUTexture {
    if (this.#destroyed) {
      throw new Error('This texture has been destroyed');
    }
    if (!this.#raw) {
      const props = this.props;
      this.#raw = this.root.device.createTexture({
        format: props.format,
        size: [...props.size],
        usage: this.#flags,
        dimension: props.dimension ?? '2d',
        viewFormats: props.viewFormats ?? [],
        mipLevelCount: props.mipLevelCount ?? 1,
        sampleCount: props.sampleCount ?? 1,
      });
    }
    return this.#raw;
  }

  destroy(): void {
    if (this.#destroyed) {
      return;
    }
    this.#destroyed = true;
    this.#raw?.destroy();
  }
}

/** As `isTexture` of `typegpu`, which runtime functions importing it get instead */
export function isTexture(value: unknown): value is PrunedTexture {
  return value instanceof PrunedTexture;
}

/** A view of a `PrunedTexture`, created once it is first bound or attached */
export class PrunedTextureView {
  readonly resourceType = 'texture-view';
  readonly texture: PrunedTexture;
  readonly descriptor: GPUTextureViewDescriptor;
  #raw: GPUTextureView | undefined;

  constructor(texture: PrunedTexture, descriptor: GPUTextureViewDescriptor) {
    this.texture = texture;
    this.descriptor = descriptor;
  }

  get size(): readonly number[] {
    return this.texture.props.size;
  }

  $name(_label: string): this {
    return this;
  }

  unwrap(): GPUTextureView {
    this.#raw ??= this.texture.unwrap().createView(this.descriptor);
    return this.#raw;
  }
}

type Unwrappable = { unwrap(): unknown };

/** A texture bound directly gets a view as the layout entry describes it, as in TypeGPU */
function textureEntryView(texture: PrunedTexture, entry: GPUBindGroupLayoutEntry | undefined) {
  if (entry?.storageTexture) {
    const { viewDimension, format } = entry.storageTexture;
    return texture.createView({ dimension: viewDimension, format });
  }
  if (entry?.externalTexture) {
    return texture.createView({ dimension: '2d' }, { mipLevelCount: 1 });
  }
  return texture.createView({ dimension: entry?.texture?.viewDimension });
}

function toResource(value: unknown, entry?: GPUBindGroupLayoutEntry): GPUBindingResource {
  if (value instanceof PrunedBuffer || value instanceof PrunedBufferBinding) {
    return { buffer: value.unwrap() };
  }
  if (isGPUBuffer(value)) {
    return { buffer: value };
  }
  if (value instanceof PrunedTexture) {
    return textureEntryView(value, entry).unwrap();
  }
  if (typeof value === 'object' && value !== null && 'unwrap' in value) {
    return (value as Unwrappable).unwrap() as GPUBindingResource;
  }
  return value as GPUBindingResource;
}

export class PrunedBindGroup {
  readonly root: PrunedRoot;
  readonly layout: PrunedLayout;
  readonly #entries: Record<string, unknown> | (() => GPUBindGroupEntry[]);
  #raw: GPUBindGroup | undefined;

  constructor(
    root: PrunedRoot,
    layout: PrunedLayout,
    entries: Record<string, unknown> | (() => GPUBindGroupEntry[]),
  ) {
    this.root = root;
    this.layout = layout;
    this.#entries = entries;
  }

  unwrap(): GPUBindGroup {
    if (!this.#raw) {
      const entries = this.#entries;
      this.#raw = this.root.device.createBindGroup({
        layout: this.root.unwrapLayout(this.layout),
        entries:
          typeof entries === 'function'
            ? entries()
            : this.layout.keys.flatMap((key, binding) => {
                if (key === null) {
                  return [];
                }
                if (!(key in entries)) {
                  throw new Error(`[@typegpu/prune] Missing bind group entry '${key}'.`);
                }
                return [
                  {
                    binding,
                    resource: toResource(
                      entries[key],
                      this.layout.entries.find((entry) => entry.binding === binding),
                    ),
                  },
                ];
              }),
      });
    }
    return this.#raw;
  }
}

/** What a render pass attachment can be given as: a canvas context, a texture or a view */
export type AttachmentView =
  | GPUCanvasContext
  | GPUTexture
  | GPUTextureView
  | PrunedTexture
  | PrunedTextureView;

/** As in TypeGPU, a texture given as an attachment is drawn to through one default view */
const defaultViews = new WeakMap<PrunedTexture, PrunedTextureView>();

export function toView(view: AttachmentView): GPUTextureView {
  if (view instanceof PrunedTextureView) {
    return view.unwrap();
  }
  if (view instanceof PrunedTexture) {
    let defaultView = defaultViews.get(view);
    if (!defaultView) {
      defaultView = new PrunedTextureView(view, {});
      defaultViews.set(view, defaultView);
    }
    return defaultView.unwrap();
  }
  if ('getCurrentTexture' in view) {
    return view.getCurrentTexture().createView();
  }
  if ('createView' in view) {
    return view.createView();
  }
  return view;
}

export interface PrunedColorAttachment extends Omit<
  GPURenderPassColorAttachment,
  'view' | 'resolveTarget' | 'loadOp' | 'storeOp'
> {
  view: AttachmentView;
  resolveTarget?: AttachmentView | undefined;
  loadOp?: GPULoadOp | undefined;
  storeOp?: GPUStoreOp | undefined;
}

export interface PrunedDepthStencilAttachment extends Omit<
  GPURenderPassDepthStencilAttachment,
  'view'
> {
  view: GPUTexture | GPUTextureView | PrunedTexture | PrunedTextureView;
}

export interface PrunedRenderPassDescriptor extends Omit<
  GPURenderPassDescriptor,
  'colorAttachments' | 'depthStencilAttachment'
> {
  colorAttachments?: PrunedColorAttachment | readonly (PrunedColorAttachment | null)[] | undefined;
  depthStencilAttachment?: PrunedDepthStencilAttachment | undefined;
}

/**
 * Mirrors `TgpuCommandEncoder`: batches passes, and the draws and dispatches that pipelines
 * record into them with `.with(pass)`, into a single submission.
 */
export class PrunedCommandEncoder {
  readonly resourceType = 'command-encoder';
  readonly root: PrunedRoot;
  readonly #raw: GPUCommandEncoder;

  constructor(root: PrunedRoot, raw: GPUCommandEncoder) {
    this.root = root;
    this.#raw = raw;
  }

  unwrap(): GPUCommandEncoder {
    return this.#raw;
  }

  beginRenderPass(descriptor: PrunedRenderPassDescriptor): PrunedRenderPass {
    const { colorAttachments, depthStencilAttachment: depth, ...rest } = descriptor;
    const colors = colorAttachments === undefined ? [] : [colorAttachments].flat();
    const pass = this.#raw.beginRenderPass({
      ...rest,
      colorAttachments: colors.map((color) => {
        if (color === null) {
          return null;
        }
        const { resolveTarget, ...rest } = color;
        return {
          ...rest,
          loadOp: color.loadOp ?? 'clear',
          storeOp: color.storeOp ?? 'store',
          view: toView(color.view),
          ...(resolveTarget !== undefined && { resolveTarget: toView(resolveTarget) }),
        };
      }),
      ...(depth && {
        depthStencilAttachment: {
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 1,
          ...depth,
          view: toView(depth.view),
        },
      }),
    });
    return new PrunedRenderPass(pass);
  }

  beginComputePass(descriptor?: GPUComputePassDescriptor): PrunedComputePass {
    return new PrunedComputePass(this.#raw.beginComputePass(descriptor));
  }

  /** Finishes the recording and submits it to the device queue */
  submit(): void {
    this.root.device.queue.submit([this.#raw.finish()]);
  }

  /** Finishes the recording without submitting it */
  finish(descriptor?: GPUCommandBufferDescriptor): GPUCommandBuffer {
    return this.#raw.finish(descriptor);
  }
}

export interface ConfigureContextOptions extends Omit<GPUCanvasConfiguration, 'device' | 'format'> {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  format?: GPUTextureFormat | undefined;
}

/**
 * The root of the pruned runtime. Mirrors the subset of `TgpuRoot` that
 * works on precompiled objects.
 */
export class PrunedRoot {
  readonly device: GPUDevice;
  readonly #ownsDevice: boolean;
  readonly #buffers = new Set<PrunedBuffer>();
  readonly #layouts = new Map<PrunedLayout, GPUBindGroupLayout>();

  constructor(device: GPUDevice, ownsDevice: boolean) {
    this.device = device;
    this.#ownsDevice = ownsDevice;
  }

  createBuffer(dataType: Codec, initial?: unknown): PrunedBuffer {
    return new PrunedBuffer(this, dataType, initial);
  }

  createUniform(dataType: Codec, initial?: unknown): PrunedBufferBinding {
    return new PrunedBufferBinding(this.createBuffer(dataType, initial).$usage('uniform'));
  }

  createMutable(dataType: Codec, initial?: unknown): PrunedBufferBinding {
    return new PrunedBufferBinding(this.createBuffer(dataType, initial).$usage('storage'));
  }

  createReadonly(dataType: Codec, initial?: unknown): PrunedBufferBinding {
    return new PrunedBufferBinding(this.createBuffer(dataType, initial).$usage('storage'));
  }

  /** As `root.createTexture()` in TypeGPU */
  createTexture(props: PrunedTextureProps): PrunedTexture {
    return new PrunedTexture(this, props);
  }

  createBindGroup(layout: PrunedLayout, entries: Record<string, unknown>): PrunedBindGroup {
    return new PrunedBindGroup(this, layout, entries);
  }

  createCommandEncoder(descriptor?: GPUCommandEncoderDescriptor): PrunedCommandEncoder {
    return new PrunedCommandEncoder(this, this.device.createCommandEncoder(descriptor));
  }

  configureContext(options: ConfigureContextOptions): GPUCanvasContext {
    const context = options.canvas.getContext('webgpu');
    if (!context) {
      throw new Error("Unable to initialize 'webgpu' context on the provided canvas.");
    }
    const { canvas: _, ...config } = options;
    context.configure({
      ...config,
      device: this.device,
      format: options.format ?? navigator.gpu.getPreferredCanvasFormat(),
    });
    return context;
  }

  unwrapLayout(layout: PrunedLayout): GPUBindGroupLayout {
    let raw = this.#layouts.get(layout);
    if (!raw) {
      raw = this.device.createBindGroupLayout({ entries: layout.entries });
      this.#layouts.set(layout, raw);
    }
    return raw;
  }

  unwrap(resource: Unwrappable | PrunedLayout): unknown {
    return resource instanceof PrunedLayout ? this.unwrapLayout(resource) : resource.unwrap();
  }

  /** @internal */
  _track(buffer: PrunedBuffer): void {
    this.#buffers.add(buffer);
  }

  destroy(): void {
    for (const buffer of this.#buffers) {
      buffer.destroy();
    }
    this.#buffers.clear();
    if (this.#ownsDevice) {
      this.device.destroy();
    }
  }
}

export async function init(options?: {
  adapter?: GPURequestAdapterOptions | undefined;
  device?: GPUDeviceDescriptor | undefined;
}): Promise<PrunedRoot> {
  const adapter = await navigator.gpu.requestAdapter(options?.adapter);
  if (!adapter) {
    throw new Error('Could not find a compatible GPU');
  }
  return new PrunedRoot(await adapter.requestDevice(options?.device), true);
}

export function initFromDevice(options: { device: GPUDevice }): PrunedRoot {
  return new PrunedRoot(options.device, false);
}
