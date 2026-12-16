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
import type { Probe } from './core/resolve/probe.ts';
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
  $transient,
} from './shared/symbols.ts';
import type { TgpuBindGroupLayout, TgpuLayoutEntry } from './tgpuBindGroupLayout.ts';
import type { WgslEnableExtension } from './wgslExtensions.ts';
import type { Infer } from './shared/repr.ts';
import type { ShaderGenerator } from './tgsl/shaderGenerator.ts';
import type { StorageFlag } from './extension.ts';
import type { TgpuBufferBinding } from './core/buffer/bufferBinding.ts';
import type { ShelllessRepository } from './tgsl/shellless.ts';
import type { SupportedLogOp } from './tgsl/consoleLog/types.ts';
import type * as wgsir from './wgsir/index.ts';
import { isResolved } from './data/snippet.ts';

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
  /**
   * Only a suggestion, the flattener gives each function a unique name.
   */
  nameHint: string | undefined;
  /**
   * `Void` marks an argument omitted at the call site (passed as `undefined`), in which
   * case the parameter's default value is used. Same goes for parameters past the end.
   */
  argTypes: BaseData[];
  /**
   * The return type of the function. If undefined, the type should be inferred
   * from the implementation (relevant for shellless functions).
   */
  returnType: BaseData | undefined;
  body: Block;
  params: FuncParameter[];
  externalMap: Record<string, unknown>;
  /**
   * For entry functions: positional args and optional data struct.
   * When provided, takes precedence over `argTypes` for WGSL header generation.
   */
  entryInput?: SeparatedEntryArgs | undefined;
}

export type ItemLayer = {
  type: 'item';
  usedSlots: Set<TgpuSlot<unknown>>;
};

export type FunctionArgumentAccess = () => Snippet | undefined;

export interface FunctionArgument {
  /**
   * The parameter's declaration. References to the argument in the function body are this very node.
   */
  node: wgsir.ParamDecl;
  access: FunctionArgumentAccess;
  decoratedType: BaseData;
  used: boolean;
}

export type FunctionScopeLayer = {
  type: 'functionScope';
  functionType: 'normal' | 'compute' | 'vertex' | 'fragment';
  argAccess: Record<string, FunctionArgumentAccess>;
  externalMap: Record<string, unknown>;
  /** Snippets of externals already looked up in this function, so each is only coerced once */
  externalSnippets: Map<string, Snippet>;
  /**
   * The return type of the function. If undefined, the type should be inferred
   * from the implementation (relevant for shellless functions).
   */
  returnType: BaseData | undefined;
  /**
   * All types used in `return` statements.
   */
  reportedReturnTypes: Set<BaseData>;
  /**
   * Local declarations that were emitted as `let`, but have to become `var` if they
   * turn out to be modified later on in the function (their kind is flipped in place).
   */
  deferredLocals: Set<wgsir.LocalDecl>;
};

export type SlotBindingLayer = {
  type: 'slotBinding';
  bindingMap: WeakMap<TgpuSlot<unknown>, unknown>;
};

export type BlockScopeLayer = {
  type: 'blockScope';
  declarations: Map<string, Snippet>;
  externals: Map<string, Snippet>;
};

export type StackLayer = ItemLayer | SlotBindingLayer | FunctionScopeLayer | BlockScopeLayer;

export interface ItemStateStack {
  readonly itemDepth: number;
  readonly topItem: ItemLayer;
  readonly topBlockScope: BlockScopeLayer | undefined;
  readonly topFunctionScope: FunctionScopeLayer | undefined;

  pushItem(): void;
  pushSlotBindings(pairs: SlotValuePair[]): void;
  pushFunctionScope(
    functionType: 'normal' | ShaderStage,
    argAccess: Record<string, FunctionArgumentAccess>,
    /**
     * The return type of the function. If undefined, the type should be inferred
     * from the implementation (relevant for shellless functions).
     */
    returnType: BaseData | undefined,
    externalMap: Record<string, unknown>,
  ): FunctionScopeLayer;
  pushBlockScope(): void;
  setBlockExternals(externals: Record<string, Snippet>): void;
  clearBlockExternals(): void;

  pop<T extends StackLayer['type']>(type: T): Extract<StackLayer, { type: T }>;
  pop(): StackLayer | undefined;

  readSlot<T>(slot: TgpuSlot<T>): T | undefined;
  getSnippetById(id: string): Snippet | undefined;
  defineBlockVariable(id: string, snippet: Snippet): void;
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
 * Passed into each resolvable item. All items in a tree share a resolution ctx,
 * but there can be layers added and removed from the item stack when going down
 * and up the tree.
 */
export interface ResolutionCtx {
  [$internal]: {
    itemStateStack: ItemStateStack;
  };

  readonly mode: ExecState;
  readonly enableExtensions: WgslEnableExtension[] | undefined;
  readonly gen: ShaderGenerator;
  /**
   * The key of the shader language that the IR will ultimately be flattened to (e.g. 'wgsl').
   */
  readonly languageKey: string;

  /**
   * A WGSL-like spelling of IR (a type or an expression), for error messages.
   *
   * This and `isIdentifierBanned` are reached through the context, rather than imported where
   * they're needed (schemas, std), so that the spelling and the reserved words, which are shared
   * with the flattener, only get bundled together with resolution.
   */
  describe(node: wgsir.Node): string;
  isIdentifierBanned(identifier: string): boolean;

  /**
   * Used by `typedExpression` to signal downstream
   * expression resolution what type is expected of them.
   *
   * It is used exclusively for inferring the types of structs and arrays.
   * It is modified exclusively by `typedExpression` function.
   */
  expectedType: (BaseData | BaseData[]) | undefined;

  readonly topFunctionScope: FunctionScopeLayer | undefined;
  readonly topFunctionReturnType: BaseData | undefined;
  readonly blockDepth: number;
  readonly shelllessRepo: ShelllessRepository;

  /**
   * Reserves a bind group number for `layout`. The returned attribute node is shared by every
   * variable of that layout. Its index is -1, the module that the resolution process produces
   * maps it to the layout's index, once every used layout is known.
   */
  allocateLayoutEntry(layout: TgpuBindGroupLayout): wgsir.GroupAttributeNode;

  /**
   * Reserves a spot in the catch-all bind group, without the indirection of a bind-group.
   * This means the resource is 'fixed', and cannot be swapped between code execution.
   */
  allocateFixedEntry(
    layoutEntry: TgpuLayoutEntry,
    resource: object,
  ): {
    group: wgsir.GroupAttributeNode;
    binding: wgsir.BindingAttributeNode;
  };

  withSlots<T>(pairs: SlotValuePair[], callback: () => T): T;

  report<T>(probe: Probe<T>, payload: T): void;

  withProbeTransform<T, R>(probe: Probe<T>, transform: (payload: T) => T, callback: () => R): R;

  withShaderStage<T>(stage: ShaderStage, callback: () => T): T;

  pushMode(state: ExecState): void;
  popMode(expected?: ExecMode): void;

  /**
   * Unwraps all layers of slot/lazy indirection and returns the concrete value if available.
   * @throws {MissingSlotValueError}
   */
  unwrap<T>(eventual: Eventual<T>): T;

  /**
   * Returns the snippet representing `item`, whose value is an IR node:
   * - an expression for values (literals, constructors, references to variables and constants),
   * - a type node for schemas,
   * - a declaration node for functions and other module-scope declarations.
   *
   * Resolving a resource doesn't register its declaration anywhere. A declaration is part of
   * the module as long as something reachable from the module's roots references its node.
   *
   * @param item The value to resolve
   * @param schema Additional information about the item's data type
   */
  resolve(item: unknown, schema?: BaseData | UnknownData): ResolvedSnippet;

  /**
   * Returns `snippet` as is if it's already resolved (see `isResolved`), otherwise it's equivalent to
   * `rsnip(ctx.resolve(snippet.value, snippet.dataType).value, snippet.dataType, snippet.origin, snippet.possibleSideEffects)`.
   */
  resolveSnippet(snippet: Snippet): ResolvedSnippet;

  resolveFunction(options: ResolveFunctionOptions): {
    node: wgsir.FnDecl;
    returnType: BaseData;
  };

  withVaryingLocations<T>(locations: Record<string, number>, callback: () => T): T;

  get varyingLocations(): Record<string, number> | undefined;

  /**
   * Temporarily renames the item.
   * Useful for resolutions with slots,
   * since functions with different slots should have different names,
   * and all hold the same inner function that is being resolved multiple times.
   * @param item the item to rename
   * @param name the temporary name to assign to the item (if missing, just returns `callback()`)
   */
  withRenamed<T>(item: object, name: string | undefined, callback: () => T): T;

  /**
   * Registers the use of an immediate variable in the current resolution.
   * At most one `var<immediate>` is allowed per resolution.
   * @throws When a different immediate variable has already been registered.
   */
  registerImmediate(immediate: TgpuImmediateVar): void;

  pushBlockScope(): void;
  popBlockScope(): void;
  generateLog(op: SupportedLogOp, args: readonly Snippet[]): Snippet;
  getById(id: string): Snippet | null;
  defineVariable(id: string, snippet: Snippet): void;
  setBlockExternals(externals: Record<string, Snippet>): void;
  clearBlockExternals(): void;

  /**
   * Types that are used in `return` statements are
   * reported using this function, and used to infer
   * the return type of the owning function.
   */
  reportReturnType(dataType: BaseData): void;
}

/**
 * Houses a method on the symbol '$resolve` that returns the
 * IR representing it, as opposed to offloading the
 * resolution to another mechanism.
 */
export interface SelfResolvable {
  [$internal]: unknown;
  [$resolve](ctx: ResolutionCtx): ResolvedSnippet;
  toString(): string;
}

export function isSelfResolvable(value: unknown): value is SelfResolvable {
  return !!(value as SelfResolvable)?.[$resolve];
}

/**
 * A value that resolves to an expression and is created anew for (almost) every use, see
 * {@link $transient}.
 */
export interface TransientResolvable extends SelfResolvable {
  readonly [$transient]: true;
}

export function isTransient(value: unknown): value is TransientResolvable {
  return !!(value as Partial<TransientResolvable> | undefined)?.[$transient];
}

export interface WithGPUValue<T> {
  readonly [$gpuValueOf]: T;
}

export interface WithOwnSnippet {
  readonly [$ownSnippet]: Snippet;
}

export function getOwnSnippet(value: unknown): Snippet | undefined {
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

export type GPUCallableStrictSignature = {
  argTypes: (BaseData | BaseData[])[];
  returnType: BaseData;
};

export interface GPUCallable<TArgs extends unknown[] = unknown[]> {
  [$gpuCallable](ctx: ResolutionCtx, args: MapValueToSnippet<TArgs>): Snippet;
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
  if (isResolved(snippet)) {
    // IR, only known at runtime
    return undefined;
  }
  const { value } = snippet;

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
