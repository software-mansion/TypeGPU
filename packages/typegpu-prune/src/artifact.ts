/**
 * The shape of what a `precompile()` call turns into at build time.
 * Shared by the build-time serializer and other hosts.
 */

import type { SerializedDataSchema } from 'typegpu/~internal';
import type { Func } from './ir/nodes.ts';

export type Writer = (
  output: DataView,
  offset: number,
  value: unknown,
  littleEndian?: boolean,
  endOffset?: number,
) => void;

export type Reader = (input: DataView, offset: number, littleEndian?: boolean) => unknown;

/** A schema, reduced to what the CPU needs to move its values in and out of buffers */
export interface Codec {
  readonly size: number;
  readonly align: number;
  /** For arrays of `u16`, as index buffers are told apart by it */
  readonly u16?: boolean | undefined;
  readonly write?: Writer | undefined;
  readonly read?: Reader | undefined;
  /** Of structs, for `buffer.patch()`: where each field is, up to the next one, and its codec */
  readonly fields?:
    | Readonly<Record<string, readonly [offset: number, end: number, codec: CodecArtifact]>>
    | undefined;
  /** Of arrays, as on their schemas */
  readonly elementCount?: number | undefined;
}

/** Scalars an array codec can hold */
export type ScalarKind = 'f32' | 'f16' | 'u32' | 'i32';

/**
 * A codec of an array of scalars, emitted as data. Arrays that differ only in their length
 * would otherwise each get a generated writer and reader of their own
 */
export interface ArrayCodecArtifact {
  readonly size: number;
  readonly align: number;
  readonly array: { readonly element: ScalarKind; readonly count: number; readonly stride: number };
}

/**
 * A codec of a runtime-sized array, emitted as data. Called with a length at runtime,
 * as `d.arrayOf(T)` is in TypeGPU, it gives the codec of an array of that many elements
 */
export interface RuntimeArrayCodecArtifact {
  readonly size: 0;
  readonly align: number;
  readonly runtimeArray: {
    /** A scalar, read and written as array codecs do, or the codec of one element */
    readonly element: ScalarKind | Codec | ArrayCodecArtifact;
    readonly stride: number;
  };
}

/** Any codec as emitted */
export type CodecArtifact = Codec | ArrayCodecArtifact | RuntimeArrayCodecArtifact;

export type ResourceRef =
  | { readonly buffer: number; readonly offset?: number; readonly size?: number }
  | { readonly sampler: number }
  | { readonly textureView: number };

export interface BufferArtifact {
  readonly size: number;
  readonly usage: number;
  readonly name?: string | undefined;
  /** Index into `schemas`, when the schema of the buffer is known */
  readonly codec?: number | undefined;
  /** Initial contents, base64-encoded. Omitted when all zeros */
  readonly bytes?: string | undefined;
}

export interface LayoutArtifact {
  /** Key of each entry, in binding order (`null` for skipped bindings) */
  readonly keys: (string | null)[];
  readonly entries: GPUBindGroupLayoutEntry[];
  readonly name?: string | undefined;
  /** Schema of each buffer and texture entry, in binding order (`null` for other entries) */
  readonly schemas?: (number | null)[] | undefined;
  /** The group index set with `$idx` */
  readonly index?: number | undefined;
}

export interface BindGroupArtifact {
  readonly layout: number;
  readonly entries: (ResourceRef | null)[];
}

export interface VertexLayoutArtifact {
  readonly arrayStride: number;
  readonly stepMode: GPUVertexStepMode;
  readonly name?: string | undefined;
  /** Schema of one element */
  readonly schema: number;
  /** Set when the elements are laid out as in `d.disarrayOf`, instead of `d.arrayOf` */
  readonly packed?: true | undefined;
}

/** A bind group slot of a pipeline: which layout it expects, and a bind group if one is fixed */
export interface GroupArtifact {
  readonly layout: number;
  readonly bindGroup?: number | undefined;
}

export interface PipelineInputs {
  /** An earlier entry this one was derived from the same pipeline as, using `.with()`. They share a GPU pipeline */
  readonly sharedWith?: number | undefined;
  readonly immediate?: { readonly name: string; readonly schema: number } | undefined;
  /** Present when capturing keeps logs */
  readonly logs?: LogsArtifact | undefined;
}

export interface ComputePipelineArtifact extends PipelineInputs {
  readonly shader: number;
  readonly entryPoint?: string | undefined;
  readonly groups: (GroupArtifact | null)[];
  /** The pipeline this one is derived from with `.with()`, which it shares its GPU pipeline with */
  readonly base?: number | undefined;
}

export interface GuardedPipelineArtifact {
  readonly pipeline: number;
  /** Buffer holding the `vec3u` size uniform */
  readonly sizeBuffer: number;
  readonly workgroupSize: [number, number, number];
}

export interface RenderPipelineArtifact extends PipelineInputs {
  readonly shader: number;
  readonly groups: (GroupArtifact | null)[];
  /** As in compute pipelines */
  readonly base?: number | undefined;
  /** Vertex layout of each vertex buffer slot */
  readonly vertexSlots: number[];
  /** Vertex buffers bound at build time, as [vertex layout, buffer] */
  readonly vertexBuffers: [number, number][];
  /** The pipeline descriptor without `layout` and shader modules */
  readonly descriptor: {
    readonly vertex: Omit<GPUVertexState, 'module'>;
    readonly fragment?: Omit<GPUFragmentState, 'module'>;
    readonly primitive?: GPUPrimitiveState;
    readonly depthStencil?: GPUDepthStencilState;
    readonly multisample?: GPUMultisampleState;
  };
  /**
   * Fragment targets that were left without a format. Their format is the preferred
   * canvas format, known only at runtime.
   */
  readonly preferredFormatTargets?: number[] | undefined;
  /** The fragment output each color target draws, `null` for a single unnamed output */
  readonly targetKeys?: (string | null)[] | undefined;
}

/**
 * A counter and an array of entries in the pipeline's fixed bind group at `group`, each entry a
 * call's id followed by `words` u32s of its arguments
 */
export interface LogsArtifact {
  readonly group: number;
  readonly counterBinding: number;
  readonly entriesBinding: number;
  readonly capacity: number;
  readonly words: number;
  readonly calls: {
    readonly id: number;
    readonly op: string;
    readonly args: (string | { readonly schema: number })[];
  }[];
}

export interface SchemaLayout {
  readonly size: number;
  readonly align: number;
  readonly name?: string | undefined;
  readonly offsets?: number[] | undefined;
  readonly stride?: number | undefined;
  /** The view dimension of a texture schema */
  readonly dimension?: GPUTextureViewDimension | undefined;
}

/**
 * `serializeDataSchema`'s output with every node annotated with its layout, and textures with their view dimension.
 * Runtime-sized arrays have a `count` and `size` of 0
 */
export type SchemaArtifact = Annotated<SerializedDataSchema>;

/** Schemas nested in other schemas are annotated too */
type Annotated<T> = T extends SerializedDataSchema
  ? { readonly [K in keyof T]: AnnotatedField<T[K]> } & SchemaLayout
  : never;
type AnnotatedField<T> = T extends SerializedDataSchema
  ? SchemaArtifact
  : T extends [string, SerializedDataSchema][]
    ? [string, SchemaArtifact][]
    : T;

/** Numbers JSON has no way to write */
export type SpecialNumber = 'NaN' | 'Infinity' | '-Infinity' | '-0';

/** Elements of `BigInt64Array` and `BigUint64Array` are strings of digits followed by an `n` */
export type NumberArtifact = number | SpecialNumber | `${bigint}n`;

export type DeviceMember = 'queue' | 'limits' | 'features';

/** The value a `precompile()` arrow returned, with GPU objects as references into the tables */
export type SurfaceNode =
  | {
      readonly kind: 'object';
      readonly entries: Record<string, SurfaceNode>;
      readonly frozen?: true;
      /** Whether it has no prototype, as `Object.create(null)` */
      readonly bare?: true;
    }
  | { readonly kind: 'array'; readonly items: SurfaceNode[]; readonly frozen?: true }
  /** An element an array doesn't have, as the first one of `[, 1]` */
  | { readonly kind: 'hole' }
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'number'; readonly value: SpecialNumber }
  | { readonly kind: 'undefined' }
  | { readonly kind: 'bigint'; readonly value: string }
  | { readonly kind: 'typedArray'; readonly type: string; readonly values: NumberArtifact[] }
  | { readonly kind: 'schema'; readonly id: number }
  /** A partially applied `d.arrayOf(T)` or `d.disarrayOf(T)`, as the runtime-sized array schema */
  | { readonly kind: 'arrayOf'; readonly id: number }
  /** `binding` is whether it's what `root.createUniform()` and the like return, instead of the buffer within */
  | { readonly kind: 'buffer'; readonly id: number; readonly binding?: boolean }
  | { readonly kind: 'sampler'; readonly id: number }
  | { readonly kind: 'layout'; readonly id: number }
  | { readonly kind: 'bindGroup'; readonly id: number }
  | { readonly kind: 'vertexLayout'; readonly id: number }
  | { readonly kind: 'computePipeline'; readonly id: number }
  | { readonly kind: 'guardedPipeline'; readonly id: number }
  | { readonly kind: 'renderPipeline'; readonly id: number }
  | { readonly kind: 'texture'; readonly id: number }
  | { readonly kind: 'textureView'; readonly id: number }
  /** A vector instance, such as `d.vec3f(1, 2, 3)` */
  | { readonly kind: 'vector'; readonly type: string; readonly values: NumberArtifact[] }
  | { readonly kind: 'map'; readonly entries: [SurfaceNode, SurfaceNode][] }
  | { readonly kind: 'set'; readonly items: SurfaceNode[] }
  /** Told apart by its id, as in `[Symbol()]: value` */
  | { readonly kind: 'symbol'; readonly id: number; readonly description: string }
  | { readonly kind: 'weakMap'; readonly id: number }
  | {
      readonly kind: 'regexp';
      readonly id: number;
      readonly source: string;
      readonly flags: string;
    }
  /** What there is only at build time, though runtime code refers to it. Any use of it is an error */
  | { readonly kind: 'buildOnly'; readonly name: string }
  /** The root the result gets attached to */
  | { readonly kind: 'root' }
  /** Something of the device of that root, or the device itself */
  | { readonly kind: 'device'; readonly member?: DeviceMember }
  /** An object that's referenced more than once, as an index into `heap` */
  | { readonly kind: 'heap'; readonly id: number }
  /** A `runtime()` function */
  | { readonly kind: 'function'; readonly id: number };

/** What a runtime function reads from the outside */
export type CaptureNode =
  | SurfaceNode
  /** A variable that changes, shared by every function that captures it */
  | { readonly kind: 'cell'; readonly id: number }
  /** Something of the language or the platform, such as `Math` or `console` */
  | { readonly kind: 'global'; readonly name: string }
  /** Left as an import. Only a JS host can do that */
  | { readonly kind: 'import'; readonly source: string; readonly name: string };

export interface FunctionArtifact {
  readonly location: string;
  readonly ir: Func;
  readonly captures: Record<string, CaptureNode>;
  /** Buffers and textures each call has its own of, as well as whatever refers to them */
  readonly template?: { readonly buffers: number[]; readonly textures: number[] } | undefined;
}

/** Entries of the tables that belong to a call of a function, by the name of their getter */
export type TemplateEntries = Partial<Record<keyof AttachContext, number[]>>;

export interface CellArtifact {
  readonly name: string;
  readonly value: SurfaceNode;
  /** Whether any runtime function assigns it */
  readonly mutable: boolean;
}

/** What `runtime()` functions add to an artifact */
export interface RuntimeTables {
  readonly functions?: FunctionArtifact[] | undefined;
  readonly cells?: CellArtifact[] | undefined;
  readonly heap?: SurfaceNode[] | undefined;
  /** Functions to call once attached, in order */
  readonly inits?: number[] | undefined;
}

export interface TextureViewArtifact {
  readonly texture: number;
  readonly descriptor: GPUTextureViewDescriptor;
}

export const ARTIFACT_VERSION = 1;

export interface Artifact extends Omit<Tables, 'codecs' | 'shaders'>, RuntimeTables {
  readonly version: typeof ARTIFACT_VERSION;
  readonly surface: SurfaceNode;
  readonly schemas: SchemaArtifact[];
  readonly shaders: string[];
  readonly buffers: BufferArtifact[];
  readonly samplers: GPUSamplerDescriptor[];
  readonly layouts: LayoutArtifact[];
  readonly bindGroups: BindGroupArtifact[];
  readonly vertexLayouts: VertexLayoutArtifact[];
  readonly computePipelines: ComputePipelineArtifact[];
  readonly guardedPipelines: GuardedPipelineArtifact[];
  readonly renderPipelines: RenderPipelineArtifact[];
  readonly textures?: GPUTextureDescriptor[] | undefined;
  readonly textureViews?: TextureViewArtifact[] | undefined;
}

/** Looks up runtime objects for table entries, used by the generated code that rebuilds the returned value */
export interface AttachContext {
  codec(id: number): Codec;
  /** A codec that can be called as its schema can, when given what calling it does */
  schema(id: number, make?: (value?: never) => unknown): Codec;
  /** What calling a schema of a scalar or a vector does */
  make(key: string): (value?: never) => unknown;
  makeArray(count: number, element: (value?: never) => unknown): (value?: never) => unknown;
  vector(type: string, values: (number | boolean)[]): unknown;
  buildOnly(name: string): unknown;
  symbol(id: number, description: string): symbol;
  regexp(id: number, source: string, flags: string): RegExp;
  weakMap(id: number): WeakMap<object, unknown>;
  readonly root: unknown;
  /** A context with its own `entries`, and the rest shared */
  fork(entries: TemplateEntries): AttachContext;
  texture(id: number): unknown;
  textureView(id: number): unknown;
  /** The codec of `length` elements of a runtime-sized array codec, as `d.arrayOf(T)(length)` */
  arrayOf(id: number): (length: number) => Codec;
  buffer(id: number): unknown;
  /** What `root.createUniform()` and the like return, around a buffer */
  binding(id: number): unknown;
  sampler(id: number): unknown;
  layout(id: number): unknown;
  bindGroup(id: number): unknown;
  vertexLayout(id: number): unknown;
  compute(id: number): unknown;
  guarded(id: number): unknown;
  render(id: number): unknown;
}
