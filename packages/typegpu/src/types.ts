import type { Block, FuncParameter } from 'tinyest';
import type { IndexFlag, TgpuBuffer, UniformFlag, VertexFlag } from './core/buffer/buffer.ts';
import type { TgpuConst } from './core/constant/tgpuConstant.ts';
import type { TgpuDeclare } from './core/declare/tgpuDeclare.ts';
import type { TgpuComputeFn } from './core/function/tgpuComputeFn.ts';
import type { TgpuFn } from './core/function/tgpuFn.ts';
import type { TgpuFragmentFn } from './core/function/tgpuFragmentFn.ts';
import type { SeparatedEntryArgs } from './core/function/fnTypes.ts';
import type { TgpuVertexFn } from './core/function/tgpuVertexFn.ts';
import type { TgpuComputePipeline } from './core/pipeline/computePipeline.ts';
import type { TgpuRenderPipeline } from './core/pipeline/renderPipeline.ts';
import type { Probe, ProbeSets } from './core/resolve/probe.ts';
import type { TgpuSampler } from './core/sampler/sampler.ts';
import {
  type Eventual,
  isLazy,
  isProviding,
  isSlot,
  type SlotValuePair,
  type TgpuAccessor,
  type TgpuLazy,
  type TgpuSlot,
} from './core/slot/slotTypes.ts';
import type { TgpuExternalTexture } from './core/texture/externalTexture.ts';
import type { TgpuTexture, TgpuTextureView } from './core/texture/texture.ts';
import type { TgpuImmediateVar } from './core/immediate/immediateVar.ts';
import type { TgpuVar } from './core/variable/tgpuVariable.ts';
import { type AnyData, UnknownData } from './data/dataTypes.ts';
import { withValue } from './data/snippet.ts';
import type { MapValueToSnippet, ResolvedSnippet, Snippet } from './data/snippet.ts';
import type * as wgsir from './wgsir/index.ts';
import type * as wgsir_typing from './wgsir/typing.ts';
import type { Value } from './tgsl/gen/value.ts';
import type { FnScope } from './tgsl/gen/facts.ts';
import type { Generator } from './tgsl/gen/generator.ts';
import {
  type AnyMatInstance,
  type AnyVecInstance,
  type BaseData,
  isWgslData,
} from './data/wgslTypes.ts';
import {
  $cast,
  $comptimeValueOf,
  $gpuCallable,
  $gpuCallableStrictSignature,
  $gpuValueOf,
  $internal,
  $ownSnippet,
  $resolve,
} from './shared/symbols.ts';
import type { TgpuBindGroupLayout, TgpuLayoutEntry } from './tgpuBindGroupLayout.ts';
import type { WgslEnableExtension } from './wgslExtensions.ts';
import type { Infer } from './shared/repr.ts';
import type { StorageFlag } from './extension.ts';
import type { TgpuBufferBinding } from './core/buffer/bufferBinding.ts';
import type { ShelllessRepository } from './tgsl/shellless.ts';
import type { SupportedLogOp } from './tgsl/consoleLog/types.ts';

export type ResolvableObject =
  | SelfResolvable
  | TgpuLazy<unknown>
  | TgpuConst
  | TgpuDeclare
  | TgpuBindGroupLayout
  | TgpuFn
  | TgpuComputeFn
  | TgpuFragmentFn
  | TgpuComputePipeline
  | TgpuRenderPipeline
  | TgpuVertexFn
  | TgpuSampler
  | TgpuAccessor
  | TgpuExternalTexture
  | TgpuTexture
  | TgpuTextureView
  | TgpuBufferBinding<BaseData>
  | TgpuVar
  | TgpuImmediateVar
  | AnyVecInstance
  | AnyMatInstance
  | AnyData
  | ((...args: never[]) => unknown);

export type Wgsl = Eventual<number | boolean | ResolvableObject>;

export type ShaderStage = 'compute' | 'vertex' | 'fragment';

export interface ResolveFunctionOptions {
  functionType: 'normal' | ShaderStage;
  workgroupSize?: readonly number[] | undefined;
  /** The function's name hint, the flattener picks the name */
  name: string | undefined;
  /**
   * Types of the arguments at the call site. `voidType` marks an argument omitted at the call
   * site (passed as `undefined`), in which case the parameter's default value is used. Same goes
   * for parameters past the end.
   */
  argTypes: readonly wgsir.TypeNode[];
  /** Schemas of the parameters when the shell gives them (attributes belong to the holder) */
  argSchemas?: readonly BaseData[] | undefined;
  /**
   * The return type of the function. If undefined, the type is inferred from the
   * implementation (shell-less functions).
   */
  returnType: BaseData | undefined;
  body: Block;
  params: FuncParameter[];
  externalMap: Record<string, unknown>;
  /**
   * For entry functions: positional args and optional data struct.
   * When provided, takes precedence over `argTypes` for the header.
   */
  entryInput?: SeparatedEntryArgs | undefined;
}

export type ItemLayer = {
  type: 'item';
  usedSlots: Set<TgpuSlot<unknown>>;
};

export interface FunctionArgument {
  name: string;
  decoratedType: BaseData;
  used: boolean;
}

export type SlotBindingLayer = {
  type: 'slotBinding';
  bindingMap: WeakMap<TgpuSlot<unknown>, unknown>;
};

export type StackLayer = ItemLayer | SlotBindingLayer;

/** Slot bindings and the slots each item being generated has read (they become its memo key). */
export interface ItemStateStack {
  readonly itemDepth: number;
  readonly topItem: ItemLayer;

  pushItem(): void;
  pushSlotBindings(pairs: SlotValuePair[]): void;
  pop<T extends StackLayer['type']>(type: T): Extract<StackLayer, { type: T }>;
  pop(): StackLayer | undefined;

  readSlot<T>(slot: TgpuSlot<T>): T | undefined;
}

/**
 * # What are execution modes/states? 🤷
 * They're used to control how each TypeGPU resource reacts
 * to actions upon them.
 *
 * ## Normal mode
 * This is the default mode, where resources are acted upon
 * by code either:
 * - Not wrapped inside any of our execution-altering APIs
 * like tgpu.resolve or tgpu.simulate.
 * - Inside tgpu.lazy definitions, where we're taking a break
 *   from codegen/simulation to create resources on-demand.
 *
 * ```ts
 * const count = tgpu.privateVar(d.f32);
 * count.$ += 1; // Illegal in top-level
 *
 * const root = await tgpu.init();
 * const countMutable = root.createMutable(d.f32);
 * countMutable.$ = [1, 2, 3]; // Illegal in top-level
 * countMutable.write([1, 2, 3]); // OK!
 * ```
 *
 * ## Codegen mode
 * Brought upon by `tgpu.resolve()` (or higher-level APIs using it like our pipelines).
 * Resources are expected to generate WGSL code that represents them, instead of
 * fulfilling their task in JS.
 *
 * ```ts
 * const foo = tgpu.fn([], d.f32)(() => 123);
 * // The following is running in `codegen` mode
 * console.log(foo()); // Prints `foo_0()`
 * ```
 *
 * ## Simulate mode
 * Callbacks passed to `tgpu.simulate()` are executed in this mode. Each 'simulation'
 * is isolated, and does not share state with other simulations (even nested ones).
 * Variables and buffers can be accessed and mutated directly, and their state
 * is returned at the end of the simulation.
 *
 * ```ts
 * const var = tgpu.privateVar(d.f32, 0);
 *
 * const result = tgpu.simulate(() => {
 *   // This is running in `simulate` mode
 *   var.$ += 1; // Direct access is legal
 *   return var.$; // Returns 1
 * });
 *
 * console.log(result.value); // Prints 1
 * ```
 */
export type ExecMode = 'normal' | 'codegen' | 'simulate';

export class NormalState {
  readonly type = 'normal' as const;
}

export class CodegenState {
  readonly type = 'codegen' as const;
}

export class SimulationState {
  readonly type = 'simulate' as const;
  readonly buffers: Map<TgpuBuffer<BaseData>, unknown>;
  readonly vars: {
    private: Map<TgpuVar, unknown>;
    workgroup: Map<TgpuVar, unknown>;
  };

  constructor(
    buffers: Map<TgpuBuffer<BaseData>, unknown>,
    vars: {
      private: Map<TgpuVar, unknown>;
      workgroup: Map<TgpuVar, unknown>;
    },
  ) {
    this.buffers = buffers;
    this.vars = vars;
  }
}

export type ExecState = NormalState | CodegenState | SimulationState;

/**
 * What `ctx.resolve(item)` returns, by kind of item (the full table is in `docs/ir-generation.md`):
 *
 * | Item                                                        | Node                                  |
 * | ----------------------------------------------------------- | ------------------------------------- |
 * | schema                                                      | its type node (`wgsir.nodeOf`)        |
 * | `tgpu.fn`, entry function, shell-less function              | `FnDecl`                              |
 * | WGSL-implemented function                                   | `RawDecl`                             |
 * | buffer usage, laid-out buffer, variable, constant, texture  |                                       |
 * | view, sampler, immediate                                    | its global declaration (a reference)  |
 * | `tgpu.declare`                                              | `RawDecl`, reported as an explicit root |
 * | slot, lazy, accessor, providing                             | what its value resolves to            |
 * | number, boolean                                             | `LiteralNode` (abstract type)         |
 * | vector, matrix instance                                     | `ConstructNode`                       |
 *
 * Everything else throws. A JavaScript value that has no node is turned into a `Box` by
 * `ctx.valueOf`, which is what the generator calls for identifiers.
 */
export type ResolvedNode =
  | wgsir.ExprNode
  | wgsir.TypeNode
  | wgsir.FnDecl
  | wgsir.RawDecl
  | wgsir.AliasDecl;

/**
 * Passed into each resolvable item. All items in a tree share a resolution ctx, but there can be
 * layers added and removed from the item stack when going down and up the tree.
 *
 * Generation reads and writes nothing but what this interface offers. Its effects are reported
 * (`report`), its inputs are slots (`unwrap`, `readSlot`), see `core/resolve/effects.ts`.
 */
export interface ResolutionCtx {
  [$internal]: {
    itemStateStack: ItemStateStack;
  };

  readonly mode: ExecState;
  /** The walk that generates function bodies, one per resolution */
  readonly gen: Generator;

  /**
   * Set by `typedExpression` to tell the expression below what type is expected of it. Only used
   * to infer the types of struct and array literals, and of `&&`/`||` operands that become
   * `bool`. One type node: a list of types couldn't be told apart from a compound type node.
   */
  expectedType: wgsir.TypeNode | undefined;

  /** The function whose body is being generated */
  readonly fn: FnScope | undefined;
  readonly shelllessRepo: ShelllessRepository;

  /**
   * The node that stands for `item` (see `ResolvedNode`), memoized per item and the slot values
   * it read, with its effects replayed on every hit.
   */
  resolve(item: unknown): ResolvedNode;

  /** The type node of a schema. Reports the schema read. */
  resolveType(schema: BaseData): wgsir.TypeNode;

  /**
   * A JavaScript value as a generation value: a literal node for a number or a boolean, the
   * declaration node for a resource, a node for a value with its own (a `.$` proxy), a box for
   * anything else.
   */
  valueOf(value: unknown): Value;

  /**
   * An expression node for a value, constructing values known at generation time (vectors,
   * matrices, structs, arrays) and resolving resources. Throws for a box that has no node.
   */
  toNode(value: Value): wgsir.ExprNode;

  /** Effects of the current frame, including the original schemas for public reflection. */
  readonly rootEffects: ProbeSets;

  /** Records an effect of the item being generated. Replayed on every memo hit. */
  report<T>(probe: Probe<T>, payload: T): void;

  withProbeTransform<T, R>(probe: Probe<T>, transform: (payload: T) => T, callback: () => R): R;

  withSlots<T>(pairs: SlotValuePair[], callback: () => T): T;

  /**
   * Unwraps all layers of slot/lazy indirection and returns the concrete value if available.
   * @throws {MissingSlotValueError}
   */
  unwrap<T>(eventual: Eventual<T>): T;

  /** Reads a slot's value. The value becomes part of the memo key of the items being generated. */
  readSlot<T>(slot: TgpuSlot<T>): T;

  withShaderStage<T>(stage: ShaderStage, callback: () => T): T;
  readonly shaderStage: ShaderStage | undefined;

  pushMode(state: ExecState): void;
  popMode(expected?: ExecMode): void;

  /** Runs `callback` with `scope` as the function being generated. */
  withFnScope<T>(scope: FnScope, callback: () => T): T;

  generateLog(op: SupportedLogOp, args: readonly Value[]): Value;
}

/**
 * Houses a method on the symbol '$resolve` that returns a
 * code string representing it, as opposed to offloading the
 * resolution to another mechanism.
 */
export interface SelfResolvable {
  [$internal]: unknown;
  [$resolve](ctx: ResolutionCtx): ResolvedNode;
  toString(): string;
}

export function isSelfResolvable(value: unknown): value is SelfResolvable {
  return !!(value as SelfResolvable)?.[$resolve];
}

export interface WithGPUValue<T> {
  readonly [$gpuValueOf]: T;
}

/**
 * A JavaScript object that stands for shader code it already has, e.g. the `.$` proxy of a
 * buffer usage (`buffer.$.particles[0]`). Read while generating, so the getter can use
 * `getResolutionCtx()`.
 */
export interface WithOwnSnippet {
  readonly [$ownSnippet]: Value;
}

export function getOwnSnippet(value: unknown): Value | undefined {
  return (value as WithOwnSnippet)?.[$ownSnippet];
}

export type ComptimeValue = { comptime: false } | { comptime: true; value: unknown };

export interface WithComptimeValue {
  /**
   * @returns The value that this object represents at comptime,
   * or `{ comptime: false }` if it is only known at runtime.
   */
  [$comptimeValueOf](): ComptimeValue;
}

/**
 * A `[$comptimeValueOf]` implementation for resources that are only known at runtime
 */
export function runtimeOnly(): ComptimeValue {
  return { comptime: false };
}

export type GPUCallableStrictSignature = wgsir_typing.Signature;

/**
 * Something generation can call: std functions, operators, schemas (constructors), TypeGPU
 * functions. Std functions, operators and constructors go through the typed-call choke point
 * (`core/function/callArguments.ts`), which chooses the overload, converts the arguments, folds
 * on the CPU and builds the call node.
 */
export interface GPUCallable<_TArgs extends unknown[] = unknown[]> {
  [$gpuCallable](ctx: ResolutionCtx, args: readonly Value[]): Value;
  [$gpuCallableStrictSignature]?: GPUCallableStrictSignature | undefined;
}

export function isGPUCallable(value: unknown): value is GPUCallable {
  return !!(value as GPUCallable)?.[$gpuCallable];
}

export type WithCast<T = BaseData> = GPUCallable<[v?: Infer<T>]> & {
  readonly [$cast]: (v?: Infer<T>) => Infer<T>;
};

export function hasCast(value: unknown): value is WithCast {
  return !!(value as WithCast)?.[$cast];
}

type AnyFn = (...args: never[]) => unknown;
export type DualFn<T extends AnyFn> = T & GPUCallable<Parameters<T>>;

/**
 * @returns A snippet holding the JS value that `snippet` represents at comptime,
 * or `undefined` if it is only known at runtime.
 */
export function asComptime(snippet: Snippet): Snippet | undefined {
  const { value } = snippet;
  if (typeof value === 'string' && snippet.dataType !== UnknownData) {
    // Resolved WGSL code
    return undefined;
  }

  const getter = (value as WithComptimeValue | undefined)?.[$comptimeValueOf];
  if (!getter) {
    // Objects that meet the criteria and didn't explicitly opt out of
    // being known at comptime, are treated as known at comptime.
    // That's mainly because there are far more objects that are eligible
    // and we want to be treated as known at comptime than those that are
    // special cases and need to opt out.
    return snippet;
  }

  const result = getter.call(value);
  return result.comptime ? withValue(result.value, snippet) : undefined;
}

export function isConstant(snippet: Snippet): boolean {
  return (
    asComptime(snippet) !== undefined ||
    snippet.origin === 'constant' ||
    snippet.origin === 'constant-immutable-def'
  );
}

export function isWgsl(value: unknown): value is Wgsl {
  return (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    isSelfResolvable(value) ||
    isWgslData(value) ||
    isSlot(value) ||
    isLazy(value) ||
    isProviding(value)
  );
}

export type BindableBufferUsage = 'uniform' | 'readonly' | 'mutable';

export function isGPUBuffer(value: unknown): value is GPUBuffer {
  return !!value && typeof value === 'object' && 'getMappedRange' in value && 'mapAsync' in value;
}

export function isBuffer(value: unknown): value is TgpuBuffer<BaseData> {
  return (value as TgpuBuffer<BaseData>).resourceType === 'buffer';
}

export function isUsableAsVertex<T extends TgpuBuffer<BaseData>>(
  buffer: T,
): buffer is T & VertexFlag {
  return !!buffer.usableAsVertex;
}

export function isUsableAsIndex<T extends TgpuBuffer<BaseData>>(
  buffer: T,
): buffer is T & IndexFlag {
  return !!buffer.usableAsIndex;
}

export function isUsableAsUniform<T extends TgpuBuffer<BaseData>>(
  buffer: T,
): buffer is T & UniformFlag {
  return !!buffer.usableAsUniform;
}

export function isUsableAsStorage<T>(value: T): value is T & StorageFlag {
  return !!(value as StorageFlag)?.usableAsStorage;
}
