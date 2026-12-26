import { d, tgpu, type TgpuComputePipeline, type TgpuRenderPipeline, type TgpuRoot } from 'typegpu';
import {
  getLogResources,
  getName,
  type LogResources,
  serializeDataSchema,
  snapshotResource,
} from 'typegpu/~internal';
import {
  type Artifact,
  ARTIFACT_VERSION,
  type BindGroupArtifact,
  type BufferArtifact,
  type CaptureNode,
  type CellArtifact,
  type ComputePipelineArtifact,
  type FunctionArtifact,
  type GroupArtifact,
  type GuardedPipelineArtifact,
  type LayoutArtifact,
  type LogsArtifact,
  type NumberArtifact,
  type PipelineInputs,
  type RenderPipelineArtifact,
  type ResourceRef,
  type SchemaArtifact,
  type SpecialNumber,
  type SurfaceNode,
  type TextureViewArtifact,
  type VertexLayoutArtifact,
} from '../artifact.ts';
import {
  type CaptureSource,
  collectInits,
  markerKind,
  metaOf,
  type RuntimeFunctionMeta,
} from '../runtimeFunction.ts';
import {
  RUNTIME_COUNTERPARTS,
  type StageAssumptions,
  StageError,
  Stager,
  staysImport,
} from './stage.ts';
import {
  createRecordingDevice,
  installRecordingNavigator,
  installWebGPUGlobals,
  PREFERRED_FORMAT,
  type RecordedBuffer,
  recordOf,
} from './recordingDevice.ts';

export interface CaptureOptions {
  /**
   * Features of the recording device, each enabled in every shader
   * @default []
   */
  features?: GPUFeatureName[] | undefined;
  /**
   * WGSL language features of the recording device, such as `immediate_address_space`
   * @default []
   */
  wgslLanguageFeatures?: string[] | undefined;
  /** @default true */
  stripLogs?: boolean | undefined;
  /** @default true */
  minify?: boolean | undefined;
  /** As `tgpu.init`'s `unstable_names` */
  names?: 'random' | 'strict' | undefined;
}

export interface CaptureContext {
  /**
   * Resolves a pipeline while the arrow runs, as on a device that has `features` too.
   * Pipelines left alone resolve once the arrow is done, with the features of the capture.
   * A pipeline resolves once, so resolving it again changes nothing.
   */
  resolve: (pipeline: Pipeline, features?: GPUFeatureName[]) => void;
}

export interface CaptureResult {
  artifact: Artifact;
  async: boolean;
  warnings: string[];
}

export class PrecompileError extends Error {
  constructor(message: string) {
    super(`[@typegpu/prune] ${message}`);
    this.name = 'PrecompileError';
  }
}

/** Something that TypeGPU uses to make pipelines, and there is no use for afterwards */
class BuildOnlyError extends PrecompileError {}

type Layout = { entries: Record<string, unknown>; index?: number | undefined };
type VertexLayout = {
  stride: number;
  stepMode: GPUVertexStepMode;
  schemaForCount(n: number): { type: string; elementType: d.BaseData };
};
type Pipeline = TgpuComputePipeline | TgpuRenderPipeline;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A number as JSON can hold it */
function numberArtifact(value: number | bigint | boolean): NumberArtifact {
  if (typeof value === 'bigint') {
    return `${value}n`;
  }
  const number = Number(value);
  return Number.isFinite(number) && !Object.is(number, -0)
    ? number
    : Object.is(number, -0)
      ? '-0'
      : (String(number) as NumberArtifact);
}

/** What an object has that wouldn't be there at runtime, if anything */
function lostWithin(value: object): string | undefined {
  const isArray = Array.isArray(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      return `properties with a symbol as the key, such as ${String(key)},`;
    }
    if (isArray && (key === 'length' || String(Number(key) >>> 0) === key)) {
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key) as PropertyDescriptor;
    if (isArray) {
      return `arrays with properties of their own, such as '${key}',`;
    }
    if (desc.get || desc.set) {
      return `getters and setters, such as '${key}',`;
    }
    if (!desc.enumerable) {
      return `properties that aren't enumerable, such as '${key}',`;
    }
    if (key === '__proto__') {
      return "properties named '__proto__'";
    }
  }
  return Object.isExtensible(value) || Object.isFrozen(value)
    ? undefined
    : 'objects that are sealed, but not frozen,';
}

function toBase64(bytes: Uint8Array): string | undefined {
  if (bytes.every((byte) => byte === 0)) {
    return undefined;
  }
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function data<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_, item) => {
      if (recordOf(item)) {
        throw new PrecompileError('Internal: a GPU object leaked into serialized data.');
      }
      return item;
    }),
  ) as T;
}

function entrySchema(entry: unknown): d.BaseData | undefined {
  const { uniform, storage, texture, storageTexture, externalTexture } = (entry ?? {}) as Record<
    string,
    unknown
  >;
  const schema = uniform ?? storage ?? texture ?? storageTexture ?? externalTexture;
  if (schema === undefined) {
    return undefined;
  }
  return d.isData(schema) ? schema : (schema as (length: number) => d.BaseData)(0);
}

class Capturer {
  readonly root: TgpuRoot;
  readonly warnings: string[] = [];

  readonly schemas: SchemaArtifact[] = [];
  readonly shaders: string[] = [];
  readonly buffers: BufferArtifact[] = [];
  readonly samplers: GPUSamplerDescriptor[] = [];
  readonly layouts: LayoutArtifact[] = [];
  readonly bindGroups: BindGroupArtifact[] = [];
  readonly vertexLayouts: VertexLayoutArtifact[] = [];
  readonly computePipelines: ComputePipelineArtifact[] = [];
  readonly guardedPipelines: GuardedPipelineArtifact[] = [];
  readonly renderPipelines: RenderPipelineArtifact[] = [];
  readonly textures: GPUTextureDescriptor[] = [];
  readonly textureViews: TextureViewArtifact[] = [];
  readonly functions: FunctionArtifact[] = [];
  readonly cells: CellArtifact[] = [];
  readonly heap: SurfaceNode[] = [];
  readonly inits: number[] = [];
  /** What staged functions can't do at runtime, and values that they can't use then */
  readonly buildOnly = new Set<string>();
  /** Whether what is captured is for staged code of libraries */
  #isOfLibrary = false;
  readonly #mutable = new Set<object>();
  readonly #assumed: StageAssumptions;
  /** Where each object was first described, for the second reference to move it to the heap */
  readonly #objects = new Map<object, SurfaceNode>();
  /** The first array seen over each piece of memory */
  readonly #memory = new Map<ArrayBufferLike, object>();

  readonly #symbols: symbol[] = [];
  readonly #regexps: RegExp[] = [];
  readonly #namespaces = new Map<object, object>();
  readonly #weakMaps: WeakMap<object, unknown>[] = [];
  readonly #ids = new Map<unknown, number>();
  /** The first entry of each GPU pipeline */
  readonly #rawPipelines = new Map<unknown, number>();

  constructor(root: TgpuRoot, changing: Set<object>) {
    this.root = root;
    this.#assumed = { read: new Map(), written: new Set(changing) };
  }

  #memo<T>(key: unknown, table: T[], create: () => T): number {
    const existing = this.#ids.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const id = table.length;
    this.#ids.set(key, id);
    // Reserving the slot first, so that recursive references see the id
    table.push(undefined as T);
    table[id] = create();
    return id;
  }

  schema(schema: d.BaseData): number {
    return this.#memo(schema, this.schemas, () => describeSchema(schema));
  }

  /** Identical WGSL (e.g. of pipelines that differ only in their target format) is stored once */
  shader(code: string): number {
    return this.#memo(`shader:${code}`, this.shaders, () => code);
  }

  /** A buffer by its recorded GPU buffer, with the schema when it is known */
  rawBuffer(raw: RecordedBuffer, schema?: d.BaseData): number {
    const label = recordOf<GPUBufferDescriptor>(raw)?.desc.label;
    const id = this.#memo(raw, this.buffers, () => ({
      size: raw.size,
      usage: raw.usage,
      bytes: toBase64(raw.shadow),
      ...(label && { name: label }),
    }));
    const art = this.buffers[id] as BufferArtifact;
    if (schema && art.codec === undefined) {
      this.buffers[id] = { ...art, codec: this.schema(schema) };
    }
    return id;
  }

  buffer(buffer: { dataType: d.BaseData }): number {
    return this.rawBuffer(this.#unwrapBuffer(buffer), buffer.dataType);
  }

  #unwrapBuffer(buffer: unknown): RecordedBuffer {
    return this.root.unwrap(buffer as never) as unknown as RecordedBuffer;
  }

  rawSampler(raw: unknown): number {
    return this.#memo(raw, this.samplers, () => recordOf<GPUSamplerDescriptor>(raw)?.desc ?? {});
  }

  rawLayout(raw: unknown): number {
    return this.#memo(raw, this.layouts, () => {
      const desc = recordOf<GPUBindGroupLayoutDescriptor>(raw)?.desc;
      if (!desc) {
        throw new PrecompileError('Internal: expected a recorded bind group layout.');
      }
      const entries = [...desc.entries];
      return {
        keys: entries.map(() => null),
        entries: entries.map(({ binding, visibility, ...rest }) => ({
          binding,
          visibility,
          ...rest,
        })),
      };
    });
  }

  layout(layout: Layout): number {
    const id = this.rawLayout(this.root.unwrap(layout as never));
    // A layout first seen through a bind group has no keys yet
    const art = this.layouts[id] as LayoutArtifact;
    if (art.name === undefined && art.keys.every((key) => key === null)) {
      const entries = Object.entries(layout.entries);
      const schemas = entries.map(([, entry]) => {
        const schema = entrySchema(entry);
        return schema ? this.schema(schema) : null;
      });
      this.layouts[id] = {
        ...art,
        keys: entries.map(([key, entry]) => (entry === null ? null : key)),
        name: getName(layout),
        ...(schemas.some((schema) => schema !== null) && { schemas }),
        ...(layout.index !== undefined && { index: layout.index }),
      };
    }
    return id;
  }

  rawBindGroup(raw: unknown): number {
    return this.#memo(raw, this.bindGroups, () => {
      const desc = recordOf<GPUBindGroupDescriptor>(raw)?.desc;
      if (!desc) {
        throw new PrecompileError('Internal: expected a recorded bind group.');
      }
      const entries: (ResourceRef | null)[] = [];
      for (const entry of desc.entries) {
        entries[entry.binding] = this.#resource(entry.resource);
      }
      return {
        layout: this.rawLayout(desc.layout),
        entries: Array.from(entries, (entry) => entry ?? null),
      };
    });
  }

  #resource(resource: unknown): ResourceRef {
    const kind = recordOf(resource)?.kind;
    if (kind === 'buffer') {
      return { buffer: this.rawBuffer(resource as RecordedBuffer) };
    }
    if (kind === 'sampler') {
      return { sampler: this.rawSampler(resource) };
    }
    if (kind === 'textureView') {
      return { textureView: this.rawTextureView(resource) };
    }
    if (typeof resource === 'object' && resource !== null && 'buffer' in resource) {
      const { buffer, offset, size } = resource as GPUBufferBinding;
      return {
        buffer: this.rawBuffer(buffer as unknown as RecordedBuffer),
        ...(offset !== undefined && { offset }),
        ...(size !== undefined && { size }),
      };
    }
    throw new PrecompileError('Only buffers, samplers and textures can be bound at build time.');
  }

  #described<TDesc>(raw: unknown): TDesc {
    const found = recordOf<TDesc>(raw);
    if (!found) {
      throw new PrecompileError('Internal: expected a recorded GPU object.');
    }
    return found.desc;
  }

  rawTexture(raw: unknown): number {
    return this.#memo(raw, this.textures, () => {
      const { label: _label, ...desc } = this.#described<GPUTextureDescriptor>(raw);
      return desc;
    });
  }

  rawTextureView(raw: unknown): number {
    return this.#memo(raw, this.textureViews, () => {
      const { texture, desc } = this.#described<{
        texture: object;
        desc: GPUTextureViewDescriptor;
      }>(raw);
      const { label: _label, ...descriptor } = desc;
      return { texture: this.rawTexture(texture), descriptor };
    });
  }

  /** A function and everything it captures. Functions it calls come along with it */
  function(fn: Function, path: string): number {
    return this.#memo(fn, this.functions, () => {
      const meta = metaOf(fn);
      if (!meta) {
        throw new PrecompileError(`${path}: there is no IR of this function.`);
      }
      if (!meta.ir) {
        throw new PrecompileError(`${meta.location || path}: ${meta.error}.`);
      }
      meta.notes?.forEach((note) => this.#warn(note));
      const own = Reflect.ownKeys(fn).filter(
        (key) => !['length', 'name', 'prototype', 'arguments', 'caller'].includes(key as string),
      );
      if (own.length > 0) {
        throw new PrecompileError(
          `${path}: functions with properties, such as '${String(own[0])}', can't be kept for runtime. Return the property next to the function instead.`,
        );
      }
      if (meta.staged) {
        return this.#staged(fn, meta);
      }
      return {
        location: meta.location,
        ir: meta.ir,
        captures: Object.fromEntries(
          Object.entries(meta.captures).map(([name, source]) => [
            name,
            this.#capture(source, `${meta.location}: '${name}'`, name),
          ]),
        ),
      };
    });
  }

  /** The part of a function that's left for runtime */
  #staged(fn: Function, meta: RuntimeFunctionMeta): FunctionArtifact {
    let staged;
    const stager = new Stager(this.root, this.#assumed);
    try {
      staged = stager.stage(fn);
    } catch (error) {
      throw error instanceof StageError ? new PrecompileError(error.message) : error;
    }
    stager.buildOnly.forEach((reason) => this.buildOnly.add(reason));
    const outer = this.#isOfLibrary;
    this.#isOfLibrary = staged.usesLibraries || (meta.library ?? false);
    const captures = Object.fromEntries(
      Array.from(staged.captures, ([id, item]) => {
        return [
          id,
          'source' in item
            ? this.#capture(item.source, `${meta.location}: '${item.name}'`, item.name)
            : this.surface(item.value, `${meta.location}: something used at runtime`, true),
        ];
      }),
    );
    this.#isOfLibrary = outer;
    // Only what was captured above has an id
    const { buffers, textures, guarded } = staged.resources;
    const ids = (raws: unknown[]) =>
      raws.flatMap((raw) => {
        const id = this.#ids.get(raw);
        return id === undefined ? [] : [id];
      });
    const template = {
      buffers: [
        ...ids(
          [...buffers].map((buffer) =>
            this.#unwrapBuffer(
              (buffer as { resourceType: string }).resourceType === 'buffer'
                ? buffer
                : snapshotBuffer(buffer),
            ),
          ),
        ),
        ...ids([...guarded]).map(
          (id) => (this.guardedPipelines[id] as GuardedPipelineArtifact).sizeBuffer,
        ),
      ],
      textures: ids([...textures].map((texture) => this.root.unwrap(texture as never))),
    };
    return { location: meta.location, ir: staged.ir, captures, template };
  }

  /** Objects that staged functions took for constant, though something could change them at runtime */
  wrongAssumptions(): object[] {
    return [...this.#assumed.read.keys()].filter(
      (object) => this.#objects.has(object) || this.#memory.has(object as ArrayBuffer),
    );
  }

  #capture(source: CaptureSource, path: string, name: string): CaptureNode {
    if (source.global) {
      return { kind: 'global', name };
    }
    if (source.moduleState) {
      this.#warnModuleState(path);
    }
    const key = source.cell?.();
    if (key) {
      if (source.writes) {
        this.#mutable.add(key);
      }
      const id = this.#memo(key, this.cells, () => ({
        name,
        value: this.surface(source.value(), path, true),
        mutable: this.#mutable.has(key),
      }));
      if (source.writes && this.cells[id]) {
        this.cells[id] = { ...(this.cells[id] as CellArtifact), mutable: true };
      }
      return { kind: 'cell', id };
    }
    const value = source.value();
    if (
      source.import?.name === '*' &&
      !source.import.gpu &&
      !/^typegpu(\/|$)/.test(source.import.source)
    ) {
      return { kind: 'import', source: source.import.source, name: '*' };
    }
    if (
      source.import?.name === '*' &&
      isPlainObject(value) &&
      Object.values(value).every((item) => typeof item === 'function')
    ) {
      // Bundlers make namespaces out of getters
      let members = this.#namespaces.get(value);
      if (!members) {
        members = { ...value };
        this.#namespaces.set(value, members);
      }
      return this.surface(members, path, true);
    }
    if (source.import?.source === 'typegpu' && RUNTIME_COUNTERPARTS.has(source.import.name)) {
      return { kind: 'import', source: '@typegpu/prune/runtime', name: source.import.name };
    }
    if (typeof value === 'function' && markerKind(value) === 'runtime') {
      // Small and on its own, so it doesn't bring TypeGPU along
      return { kind: 'import', source: 'typegpu', name: 'runtime' };
    }
    if (source.import && staysImport(source, value)) {
      // Members of a namespace are captured one at a time, as in `module.create`
      const member = source.import.name === '*' ? name.split('.')[1] : undefined;
      return { kind: 'import', source: source.import.source, name: member ?? source.import.name };
    }
    return this.surface(value, path, true);
  }

  #warnModuleState(path: string): void {
    this.#warn(
      `${path} belongs to the module, and is changed by a runtime function. Every precompile() call and every root it is attached to gets one of its own, instead of sharing one. Create it in the function that is precompiled, if that is what you want.`,
    );
  }

  #warn(warning: string): void {
    if (!this.warnings.includes(warning)) {
      this.warnings.push(warning);
    }
  }

  /** Describes an object once, and refers to it everywhere, so that it's one object at runtime too */
  #shared(value: object, describe: () => SurfaceNode, fill: () => void): SurfaceNode {
    const first = this.#objects.get(value);
    if (!first) {
      const node = describe();
      this.#objects.set(value, node);
      fill();
      return node;
    }
    if (first.kind !== 'heap') {
      const id = this.heap.length;
      this.heap.push({ ...first });
      for (const key of Object.keys(first)) {
        delete (first as unknown as Record<string, unknown>)[key];
      }
      Object.assign(first, { kind: 'heap', id });
    }
    return { ...first };
  }

  bindGroup(bindGroup: unknown): number {
    if (recordOf(bindGroup)) {
      return this.rawBindGroup(bindGroup);
    }
    const { layout, entries } = bindGroup as { layout: Layout; entries: Record<string, unknown> };
    this.layout(layout);
    // The raw bind group knows nothing of the schemas of its buffers
    for (const resource of Object.values(entries)) {
      const type = resourceTypeOf(resource);
      if (type === 'buffer') {
        this.buffer(resource as { dataType: d.BaseData });
      } else if (type === 'uniform' || type === 'mutable' || type === 'readonly') {
        this.buffer(snapshotBuffer(resource));
      }
    }
    return this.rawBindGroup(this.root.unwrap(bindGroup as never));
  }

  vertexLayout(layout: VertexLayout): number {
    return this.#memo(layout, this.vertexLayouts, () => {
      const array = layout.schemaForCount(0);
      return {
        arrayStride: layout.stride,
        stepMode: layout.stepMode,
        name: getName(layout),
        schema: this.schema(array.elementType),
        ...(array.type === 'disarray' && { packed: true as const }),
      };
    });
  }

  /** Pipelines derived with `.with()` have the same GPU pipeline, which should stay one at runtime */
  #base(raw: unknown, pipeline: object): { base?: number } {
    const id = this.#ids.get(pipeline) as number;
    const base = this.#bases.get(raw);
    if (base === undefined) {
      this.#bases.set(raw, id);
      return {};
    }
    return { base };
  }

  #groups(
    usedLayouts: (Layout | undefined)[] | undefined,
    bound: [unknown, unknown][] | undefined,
  ): (GroupArtifact | null)[] {
    return Array.from(usedLayouts ?? [], (layout) => {
      if (!layout) {
        return null;
      }
      const prior = bound?.find(([key]) => key === layout)?.[1];
      return {
        layout: this.layout(layout),
        ...(prior !== undefined && { bindGroup: this.bindGroup(prior) }),
      };
    });
  }

  #sharedWith(raw: unknown, table: unknown[]): { sharedWith?: number } {
    const first = this.#rawPipelines.get(raw);
    if (first !== undefined) {
      return { sharedWith: first };
    }
    this.#rawPipelines.set(raw, table.length - 1);
    return {};
  }

  #inputs(
    pipeline: Pipeline,
    immediate: { dataType: d.BaseData } | undefined,
    groups: (GroupArtifact | null)[],
  ): PipelineInputs {
    const logs = getLogResources(pipeline);
    const name = getName(pipeline);
    return {
      ...(name !== undefined && { name }),
      ...(immediate && {
        immediate: {
          name: getName(immediate) ?? 'immediate',
          schema: this.schema(immediate.dataType),
        },
      }),
      ...(logs && { logs: this.#logs(logs, groups) }),
    };
  }

  #logs(logs: LogResources, groups: (GroupArtifact | null)[]): LogsArtifact {
    const counter = this.rawBuffer(this.#unwrapBuffer(snapshotBuffer(logs.indexBuffer)));
    const entries = this.rawBuffer(this.#unwrapBuffer(snapshotBuffer(logs.dataBuffer)));
    for (const [group, slot] of groups.entries()) {
      const bound = this.bindGroups[slot?.bindGroup ?? -1]?.entries ?? [];
      const bindingOf = (buffer: number) =>
        bound.findIndex((ref) => ref !== null && 'buffer' in ref && ref.buffer === buffer);
      const counterBinding = bindingOf(counter);
      const entriesBinding = bindingOf(entries);
      if (counterBinding >= 0 && entriesBinding >= 0) {
        return {
          group,
          counterBinding,
          entriesBinding,
          capacity: logs.options.logCountLimit,
          words: Math.ceil(logs.options.logSizeLimit / 4),
          calls: Array.from(logs.logIdToMeta, ([id, { op, argTypes }]) => ({
            id,
            op: op.name,
            args: argTypes.map((type) =>
              typeof type === 'string' ? type : { schema: this.schema(type) },
            ),
          })),
        };
      }
    }
    throw new PrecompileError(
      "Internal: a pipeline's log buffers aren't in its fixed bind groups.",
    );
  }

  computePipeline(pipeline: object): number {
    return this.#memo(pipeline, this.computePipelines, () => {
      const soul = snapshotResource(pipeline) as unknown as {
        raw: unknown;
        usedBindGroupLayouts?: Layout[];
        bindGroups?: [unknown, unknown][];
        usedImmediate?: { dataType: d.BaseData };
      };
      const desc = recordOf<GPUComputePipelineDescriptor>(soul.raw)?.desc;
      if (!desc) {
        throw new PrecompileError('Internal: expected a recorded compute pipeline.');
      }
      const shared = this.#sharedWith(soul.raw, this.computePipelines);
      const code = recordOf<GPUShaderModuleDescriptor>(desc.compute.module)?.desc.code ?? '';
      const groups = this.#groups(soul.usedBindGroupLayouts, soul.bindGroups);
      return {
        shader: this.shader(code),
        ...(desc.compute.entryPoint !== undefined && { entryPoint: desc.compute.entryPoint }),
        groups,
        ...shared,
        ...this.#inputs(pipeline as Pipeline, soul.usedImmediate, groups),
      };
    });
  }

  guardedPipeline(pipeline: object): number {
    return this.#memo(pipeline, this.guardedPipelines, () => {
      const soul = snapshotResource(pipeline) as unknown as {
        pipeline: object;
        size: { uniform: object };
        workgroupSize: ArrayLike<number>;
      };
      const sizeSoul = snapshotResource(soul.size.uniform) as unknown as {
        buffer: { dataType: d.BaseData };
      };
      return {
        pipeline: this.computePipeline(soul.pipeline),
        sizeBuffer: this.buffer(sizeSoul.buffer),
        workgroupSize: Array.from(soul.workgroupSize) as [number, number, number],
      };
    });
  }

  renderPipeline(pipeline: object, path: string): number {
    return this.#memo(pipeline, this.renderPipelines, () => {
      const soul = snapshotResource(pipeline) as unknown as {
        raw: unknown;
        usedBindGroupLayouts?: Layout[];
        bindGroups?: [unknown, unknown][];
        usedVertexLayouts?: VertexLayout[];
        vertexBuffers?: [VertexLayout, { dataType?: d.BaseData }][];
        connectedTargets?: ({ key: string | undefined } | null)[];
        indexBuffer?: unknown;
        usedImmediate?: { dataType: d.BaseData };
      };
      if (soul.indexBuffer) {
        throw new PrecompileError(
          `${path}: index buffers bound at build time are not supported yet. Bind them with .withIndexBuffer() at runtime.`,
        );
      }
      const desc = recordOf<GPURenderPipelineDescriptor>(soul.raw)?.desc;
      if (!desc) {
        throw new PrecompileError('Internal: expected a recorded render pipeline.');
      }
      const shared = this.#sharedWith(soul.raw, this.renderPipelines);
      const code = recordOf<GPUShaderModuleDescriptor>(desc.vertex.module)?.desc.code ?? '';
      const { module: _vertexModule, ...vertex } = desc.vertex;
      // Targets without a format got the placeholder for the preferred canvas format
      const preferredFormatTargets: number[] = [];
      const fragment = desc.fragment
        ? (({ module: _fragmentModule, targets, ...rest }) => ({
            ...rest,
            targets: [...targets].map((target, idx) => {
              if (!target || (target.format as string) !== PREFERRED_FORMAT) {
                return target;
              }
              preferredFormatTargets.push(idx);
              const { format: _format, ...withoutFormat } = target;
              return withoutFormat;
            }),
          }))(desc.fragment)
        : undefined;
      const targetKeys = (soul.connectedTargets ?? []).map((target) => target?.key ?? null);
      const groups = this.#groups(soul.usedBindGroupLayouts, soul.bindGroups);

      return {
        shader: this.shader(code),
        groups,
        ...this.#base(soul.raw, pipeline),
        vertexSlots: (soul.usedVertexLayouts ?? []).map((layout) => this.vertexLayout(layout)),
        vertexBuffers: (soul.vertexBuffers ?? []).map(([layout, buffer]) => {
          const raw = recordOf(buffer)
            ? (buffer as unknown as RecordedBuffer)
            : this.#unwrapBuffer(buffer);
          return [this.vertexLayout(layout), this.rawBuffer(raw, buffer.dataType)] as [
            number,
            number,
          ];
        }),
        descriptor: data({
          vertex,
          fragment,
          primitive: desc.primitive,
          depthStencil: desc.depthStencil,
          multisample: desc.multisample,
        }) as RenderPipelineArtifact['descriptor'],
        ...(preferredFormatTargets.length > 0 && { preferredFormatTargets }),
        ...(targetKeys.some((key) => key !== null) && { targetKeys }),
        ...shared,
        ...this.#inputs(pipeline as Pipeline, soul.usedImmediate, groups),
      };
    });
  }

  /** `inRuntime` is whether a runtime function leads to the value, so that functions in it needn't be marked */
  surface(value: unknown, path: string, inRuntime = false): SurfaceNode {
    try {
      return this.#surface(value, path, inRuntime);
    } catch (error) {
      if (!inRuntime || !this.#isOfLibrary || !(error instanceof BuildOnlyError)) {
        throw error;
      }
      this.buildOnly.add(error.message);
      return { kind: 'buildOnly', name: error.message };
    }
  }

  #surface(value: unknown, path: string, inRuntime: boolean): SurfaceNode {
    if (value === this.root) {
      return { kind: 'root' };
    }
    if (value === this.root.device) {
      return { kind: 'device' };
    }
    for (const member of ['queue', 'limits', 'features'] as const) {
      if (value === this.root.device[member]) {
        return { kind: 'device', member };
      }
    }
    if (value === undefined) {
      return { kind: 'undefined' };
    }
    if (typeof value === 'bigint') {
      return { kind: 'bigint', value: String(value) };
    }
    if (typeof value === 'number' && typeof numberArtifact(value) === 'string') {
      return { kind: 'number', value: numberArtifact(value) as SpecialNumber };
    }
    if (typeof value === 'symbol') {
      if (inRuntime && Symbol.keyFor(value) === undefined) {
        const id = this.#memo(value, this.#symbols, () => value);
        return { kind: 'symbol', id, description: value.description ?? '' };
      }
      throw new PrecompileError(`${path}: symbols can't be kept for runtime.`);
    }
    if (d.isData(value)) {
      return { kind: 'schema', id: this.schema(value as d.BaseData) };
    }
    if (typeof value === 'function') {
      const meta = metaOf(value);
      if (meta && (meta.explicit || inRuntime)) {
        return { kind: 'function', id: this.function(value, path) };
      }
      const sized = runtimeSizedArray(value);
      if (sized) {
        return { kind: 'arrayOf', id: this.schema(sized) };
      }
      throw new (inRuntime ? BuildOnlyError : PrecompileError)(
        inRuntime
          ? `${path}: this function can't be used at runtime. Mark it with runtime(), or import it from a module that doesn't use TypeGPU.`
          : `${path}: functions can't be returned from precompile() unless they are marked with runtime(). For GPU functions, return pipelines built from them instead.`,
      );
    }
    if (value === null || typeof value !== 'object') {
      return { kind: 'value', value };
    }
    if (Array.isArray(value) && typeof (value as { kind?: unknown }).kind === 'string') {
      return this.#shared(
        value,
        () => ({
          kind: 'vector',
          type: (value as unknown as { kind: string }).kind,
          values: Array.from(value as ArrayLike<number | boolean>, Number),
        }),
        () => {},
      );
    }
    if (inRuntime && value instanceof WeakMap) {
      this.#warn(
        `${path}: this WeakMap starts empty at runtime, without what was put in it at build time.`,
      );
      return { kind: 'weakMap', id: this.#memo(value, this.#weakMaps, () => value) };
    }
    if (inRuntime && value instanceof RegExp && Object.getPrototypeOf(value) === RegExp.prototype) {
      const id = this.#memo(value, this.#regexps, () => value);
      return { kind: 'regexp', id, source: value.source, flags: value.flags };
    }
    const lost =
      Array.isArray(value) || isPlainObject(value) ? lostWithin(value as object) : undefined;
    if (
      inRuntime &&
      lost !== undefined &&
      /Symbol\(typegpu:.*\$internal\)/.test(lost) &&
      !('resourceType' in (value as object))
    ) {
      throw new BuildOnlyError(`${path}: slots, accessors and such can't be used at runtime.`);
    }
    // Resources of TypeGPU are told apart further down
    if (lost !== undefined && (value as { resourceType?: string }).resourceType === undefined) {
      throw new PrecompileError(
        `${path}: ${lost} can't be kept for runtime.${
          lost.startsWith('getters')
            ? " They come from a module that uses neither TypeGPU nor runtime(), so what they do isn't known."
            : ''
        }`,
      );
    }
    const frozen = Object.isFrozen(value) && { frozen: true as const };
    if (
      (Array.isArray(value) && Object.getPrototypeOf(value) !== Array.prototype) ||
      (value instanceof Map && Object.getPrototypeOf(value) !== Map.prototype) ||
      (value instanceof Set && Object.getPrototypeOf(value) !== Set.prototype)
    ) {
      throw new PrecompileError(`${path}: ${describeInstance(value)} can't be kept for runtime.`);
    }
    if (Array.isArray(value)) {
      const items: SurfaceNode[] = [];
      return this.#shared(
        value,
        () => ({ kind: 'array', items, ...frozen }),
        () => {
          for (const [idx, item] of value.entries()) {
            items.push(
              idx in value ? this.surface(item, `${path}[${idx}]`, inRuntime) : { kind: 'hole' },
            );
          }
        },
      );
    }
    if (value instanceof Map) {
      const entries: [SurfaceNode, SurfaceNode][] = [];
      return this.#shared(
        value,
        () => ({ kind: 'map', entries }),
        () => {
          for (const [key, item] of value) {
            entries.push([
              this.surface(key, `${path} key`, inRuntime),
              this.surface(item, `${path} value`, inRuntime),
            ]);
          }
        },
      );
    }
    if (value instanceof Set) {
      const items: SurfaceNode[] = [];
      return this.#shared(
        value,
        () => ({ kind: 'set', items }),
        () => {
          for (const item of value) {
            items.push(this.surface(item, `${path} item`, inRuntime));
          }
        },
      );
    }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      const type = Object.prototype.toString.call(value).slice(8, -1);
      if (value.constructor.name !== type) {
        throw new PrecompileError(`${path}: ${describeInstance(value)} can't be kept for runtime.`);
      }
      const before = this.#memory.get(value.buffer);
      if (before && before !== value) {
        throw new PrecompileError(
          `${path}: arrays that share their memory with others can't be kept for runtime. Create them in a runtime function.`,
        );
      }
      this.#memory.set(value.buffer, value);
      return this.#shared(
        value,
        () => ({
          kind: 'typedArray',
          type,
          values: Array.from(value as unknown as ArrayLike<number | bigint>, numberArtifact),
        }),
        () => {},
      );
    }

    if (recordOf(value)?.kind === 'bindGroup') {
      return { kind: 'bindGroup', id: this.rawBindGroup(value) };
    }

    const resourceType = resourceTypeOf(value);
    switch (resourceType) {
      case 'buffer':
        return { kind: 'buffer', id: this.buffer(value as { dataType: d.BaseData }) };
      case 'uniform':
      case 'mutable':
      case 'readonly':
        return { kind: 'buffer', id: this.buffer(snapshotBuffer(value)), binding: true };
      case 'sampler':
      case 'sampler-comparison':
        return { kind: 'sampler', id: this.rawSampler(this.root.unwrap(value as never)) };
      case 'bind-group-layout':
        return { kind: 'layout', id: this.layout(value as Layout) };
      case 'bind-group':
        return { kind: 'bindGroup', id: this.bindGroup(value) };
      case 'vertex-layout':
        return { kind: 'vertexLayout', id: this.vertexLayout(value as VertexLayout) };
      case 'compute-pipeline':
        return { kind: 'computePipeline', id: this.computePipeline(value) };
      case 'guarded-compute-pipeline':
        return { kind: 'guardedPipeline', id: this.guardedPipeline(value) };
      case 'render-pipeline':
        return { kind: 'renderPipeline', id: this.renderPipeline(value, path) };
      case 'texture':
        return { kind: 'texture', id: this.rawTexture(this.root.unwrap(value as never)) };
      case 'texture-view':
        return { kind: 'textureView', id: this.rawTextureView(this.root.unwrap(value as never)) };
      case undefined:
        break;
      default:
        throw new BuildOnlyError(`${path}: '${resourceType}' can't be precompiled yet.`);
    }

    if (isPlainObject(value)) {
      const accessor = Object.entries(Object.getOwnPropertyDescriptors(value)).find(
        ([, property]) => property.get || property.set,
      );
      if (accessor && inRuntime) {
        throw new PrecompileError(
          `${path}.${accessor[0]}: getters and setters of objects used at runtime are not supported yet. Use a method instead.`,
        );
      }
      const entries: Record<string, SurfaceNode> = {};
      const accessors: Record<string, { get?: number; set?: number }> = {};
      const props = Object.entries(Object.getOwnPropertyDescriptors(value)).filter(
        ([, { enumerable }]) => enumerable,
      );
      // Reading an accessor now would freeze what it gives at runtime. Ones without an IR
      // come from modules that don't use `runtime()`, and are read as they always were
      const isLive = ({ get, set }: PropertyDescriptor) =>
        !!((get && metaOf(get)) || (set && metaOf(set)));
      return this.#shared(
        value,
        () => ({
          kind: 'object',
          entries,
          ...frozen,
          ...(Object.getPrototypeOf(value) === null && { bare: true as const }),
        }),
        () => {
          for (const [key, prop] of props) {
            const { get, set } = prop;
            const at = `${path}.${key}`;
            if (isLive(prop)) {
              accessors[key] = {
                ...(get && { get: this.function(get, at) }),
                ...(set && { set: this.function(set, at) }),
              };
            } else {
              entries[key] = this.surface(value[key], at, inRuntime);
            }
          }
        },
      );
    }

    throw new PrecompileError(
      `${path}: ${describeInstance(value)} can't be ${inRuntime ? 'kept for runtime. Create it in a runtime function' : 'returned from precompile()'}.`,
    );
  }

  artifact(surface: SurfaceNode): Artifact {
    return data({
      version: ARTIFACT_VERSION,
      surface,
      schemas: this.schemas,
      shaders: this.shaders,
      buffers: this.buffers,
      samplers: this.samplers,
      layouts: this.layouts,
      bindGroups: this.bindGroups,
      vertexLayouts: this.vertexLayouts,
      computePipelines: this.computePipelines,
      guardedPipelines: this.guardedPipelines,
      renderPipelines: this.renderPipelines,
      ...(this.textures.length > 0 && {
        textures: this.textures,
        textureViews: this.textureViews,
      }),
      ...(this.functions.length > 0 && {
        functions: this.functions,
        cells: this.cells,
        inits: this.inits,
      }),
      ...(this.heap.length > 0 && { heap: this.heap }),
    });
  }
}

function describeInstance(value: object): string {
  const { name } = value.constructor ?? {};
  return name ? `an instance of ${name}` : Object.prototype.toString.call(value);
}

type ArraySchema = d.BaseData & { elementType: d.BaseData; elementCount: number };

function asArraySchema(value: unknown): ArraySchema | undefined {
  const schema = value as Partial<ArraySchema> | undefined;
  return d.isData(value) &&
    (schema?.type === 'array' || schema?.type === 'disarray') &&
    typeof schema.elementCount === 'number'
    ? (schema as ArraySchema)
    : undefined;
}

/**
 * The runtime-sized array a partially applied `d.arrayOf(T)` or `d.disarrayOf(T)` stands for.
 * Only functions shaped like them are probed: comptime functions, as `d.arrayOf(T)` is, and
 * functions of one parameter, as `d.disarrayOf(T)` is. Each has to make an array of `T` of
 * exactly the length it's given.
 */
function runtimeSizedArray(fn: Function): d.BaseData | undefined {
  if (String(fn) !== 'comptime' && fn.length !== 1) {
    return undefined;
  }
  const probe = (count: number) => {
    try {
      const schema = asArraySchema((fn as (count: number) => unknown)(count));
      return schema?.elementCount === count ? schema : undefined;
    } catch {
      return undefined;
    }
  };
  const one = probe(1);
  const two = probe(2);
  if (!one || !two || one.type !== two.type || one.elementType !== two.elementType) {
    return undefined;
  }
  return probe(0);
}

function resourceTypeOf(value: unknown): string | undefined {
  return (value as { resourceType?: string } | undefined)?.resourceType;
}

function snapshotBuffer(usage: unknown): { dataType: d.BaseData } {
  return (snapshotResource(usage) as unknown as { buffer: { dataType: d.BaseData } }).buffer;
}

function describeSchema(schema: d.BaseData): SchemaArtifact {
  return annotate(schema, serializeDataSchema(schema)) as SchemaArtifact;
}

function annotate(schema: d.BaseData, serialized: object): object {
  const node = serialized as Record<string, unknown>;
  if (node.type === 'external-texture') {
    return node;
  }
  if (node.type === 'sampled-texture' || node.type === 'storage-texture') {
    // No memory layout, but the view dimension, which hosts create views of
    return { ...node, dimension: (schema as unknown as { dimension: string }).dimension };
  }
  const isVoid = (schema as { type: string }).type === 'void';
  const size = isVoid ? 0 : d.sizeOf(schema as d.AnyData);
  const layout = {
    size: Number.isFinite(size) ? size : 0,
    align: isVoid ? 1 : d.alignmentOf(schema as d.AnyData),
  };
  switch (node.type) {
    case 'struct':
    case 'unstruct': {
      const propTypes = (schema as unknown as { propTypes: Record<string, d.BaseData> }).propTypes;
      const props = (node.props as [string, object][]).map(
        ([key, prop]) => [key, annotate(propTypes[key] as d.BaseData, prop)] as const,
      );
      const offsets = Object.keys(propTypes).map(
        (key) =>
          d.memoryLayoutOf(schema as d.AnyData, (s) => (s as Record<string, unknown>)[key]).offset,
      );
      return { ...node, props, ...layout, name: getName(schema), offsets };
    }
    case 'array':
    case 'disarray': {
      const element = (schema as unknown as { elementType: d.BaseData }).elementType;
      const one =
        node.type === 'array'
          ? d.arrayOf(element as d.AnyWgslData, 1)
          : d.disarrayOf(element as d.AnyData, 1);
      return {
        ...node,
        element: annotate(element, node.element as object),
        ...layout,
        stride: d.sizeOf(one as d.AnyData),
      };
    }
    case 'atomic':
    case 'decorated':
      return {
        ...node,
        inner: annotate((schema as unknown as { inner: d.BaseData }).inner, node.inner as object),
        ...layout,
      };
    case 'd':
      return { ...node, ...layout };
    default:
      return node;
  }
}

export async function capture(
  fn: (root: TgpuRoot, context: CaptureContext) => unknown,
  options: CaptureOptions = {},
): Promise<CaptureResult> {
  installWebGPUGlobals();

  const recordingNavigator = installRecordingNavigator(options.wgslLanguageFeatures);
  const collected = collectInits();
  try {
    const features = new Set<string>(options.features);
    const root = tgpu.initFromDevice({
      device: createRecordingDevice(features),
      unstable_minify: options.minify ?? true,
      ...(options.names && { unstable_names: options.names }),
      unstable_logOptions: { stripLogs: options.stripLogs ?? true },
    });
    const context: CaptureContext = {
      resolve(pipeline, extra = []) {
        const added = extra.filter((feature) => !features.has(feature));
        for (const feature of added) {
          features.add(feature);
        }
        recordingNavigator.allowPreferredFormat();
        try {
          root.unwrap(pipeline as never);
        } finally {
          recordingNavigator.allowPreferredFormat(false);
          for (const feature of added) {
            features.delete(feature);
          }
        }
      },
    };

    const pending = fn(root, context);
    const isAsync = pending instanceof Promise;
    const result = await pending;

    // Pipelines are created lazily, so TypeGPU picks the default format of their targets only now
    recordingNavigator.allowPreferredFormat();
    // Objects that can change at runtime are left for runtime by staged functions. Whether one can is
    // known only once everything was captured, so it's done again when that turns out to be the case
    const changing = new Set<object>();
    let capturer: Capturer;
    let surface: SurfaceNode;
    for (;;) {
      capturer = new Capturer(root, changing);
      surface = capturer.surface(result, 'result');
      for (const init of collected.inits) {
        capturer.inits.push(capturer.function(init, 'runtime.init()'));
      }
      const wrong = capturer.wrongAssumptions();
      if (wrong.length === 0) {
        break;
      }
      wrong.forEach((object) => changing.add(object));
    }
    const artifact = capturer.artifact(surface);
    if (JSON.stringify(artifact).includes(PREFERRED_FORMAT)) {
      throw new PrecompileError(
        'Internal: the preferred canvas format was used outside of render pipeline targets.',
      );
    }
    if (capturer.buildOnly.size > 0) {
      const [first, ...others] = capturer.buildOnly;
      capturer.warnings.push(
        `Some of what libraries give works only at build time, and throws when it's used at runtime. ${first}${
          others.length > 0 ? ` (and ${others.length} more)` : ''
        }`,
      );
    }
    return { artifact, async: isAsync, warnings: capturer.warnings };
  } finally {
    collected.stop();
    recordingNavigator.restore();
  }
}
