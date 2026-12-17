import * as ir from './wgsir/index.ts';
import type { TgpuBindGroupLayout } from './tgpuBindGroupLayout.ts';
import type { TgpuBindGroup } from './tgpuBindGroupLayout.ts';
import type { TgpuImmediateVar } from './core/immediate/immediateVar.ts';
import { type Probe, ProbeFrame, type ProbeSets } from './core/resolve/probe.ts';
import {
  directiveProbe,
  explicitRootProbe,
  extensionsSlot,
  layoutUseProbe,
  schemaReadProbe,
  targetLanguageSlot,
} from './core/resolve/effects.ts';
import { bindingUseProbe } from './core/resolve/bindingUse.ts';
import { ShelllessRepository } from './tgsl/shellless.ts';
import { ConfigurableImpl } from './core/root/configurableImpl.ts';
import type { Configurable, ExperimentalTgpuRoot } from './core/root/rootTypes.ts';
import {
  type Eventual,
  isLazy,
  isProviding,
  isSlot,
  type SlotValuePair,
  type TgpuLazy,
  type TgpuSlot,
} from './core/slot/slotTypes.ts';
import { shaderStageSlot } from './core/slot/internalSlots.ts';
import { isData } from './data/dataTypes.ts';
import type { BaseData } from './data/wgslTypes.ts';
import { invariant, MissingSlotValueError, ResolutionError, WgslTypeError } from './errors.ts';
import { provideCtx, topLevelState } from './execMode.ts';
import { naturalsExcept } from './shared/generators.ts';
import { safeStringify } from './shared/stringify.ts';
import { $internal, $providing, $resolve } from './shared/symbols.ts';
import { hasTinyestMetadata } from './shared/meta.ts';
import type { LogResources, SupportedLogOp } from './tgsl/consoleLog/types.ts';
import {
  CodegenState,
  type ExecMode,
  type ExecState,
  getOwnSnippet,
  isSelfResolvable,
  type ItemLayer,
  type ItemStateStack,
  NormalState,
  type ResolutionCtx,
  type ResolvedNode,
  type ShaderStage,
  type StackLayer,
  type Wgsl,
} from './types.ts';
import type { WgslEnableExtension } from './wgslExtensions.ts';
import type { FnScope } from './tgsl/gen/facts.ts';
import { Generator } from './tgsl/gen/generator.ts';
import { Box, box, isBox, notPorted, type Value } from './tgsl/gen/value.ts';
import { groupOf } from './tgsl/gen/resources.ts';
import { constructKnown } from './tgsl/gen/construct.ts';
import { onModule } from './core/resolve/moduleHook.ts';

export type ResolutionCtxImplOptions = {
  readonly enableExtensions?: WgslEnableExtension[] | undefined;
  readonly config?: ((cfg: Configurable) => Configurable) | undefined;
  readonly root?: ExperimentalTgpuRoot | undefined;
  /** The language the module is generated for, read by generation through `targetLanguageSlot` */
  readonly languageKey?: string | undefined;
};

type SlotToValueMap = Map<TgpuSlot<unknown>, unknown>;

/**
 * One memoized generation: the node, the slot values it read (the key, besides the item), and
 * the effects it reported, replayed on every hit (`core/resolve/effects.ts`).
 */
export interface MemoEntry<T = ResolvedNode> {
  readonly slotToValueMap: SlotToValueMap;
  readonly result: T;
  readonly effects: ProbeSets | undefined;
}

class ItemStateStackImpl implements ItemStateStack {
  readonly #stack: StackLayer[] = [];
  #itemDepth = 0;

  get itemDepth(): number {
    return this.#itemDepth;
  }

  get topItem(): ItemLayer {
    const state = this.#stack[this.#stack.length - 1];
    if (!state || state.type !== 'item') {
      throw new Error('Internal error, expected item layer to be on top.');
    }
    return state;
  }

  pushItem() {
    this.#itemDepth++;
    this.#stack.push({ type: 'item', usedSlots: new Set() });
  }

  pushSlotBindings(pairs: SlotValuePair[]) {
    this.#stack.push({ type: 'slotBinding', bindingMap: new WeakMap(pairs) });
  }

  pop<T extends StackLayer['type']>(type: T): Extract<StackLayer, { type: T }>;
  pop(): StackLayer | undefined;
  pop(type?: StackLayer['type']) {
    const layer = this.#stack[this.#stack.length - 1];
    if (!layer || (type && layer.type !== type)) {
      throw new Error(`Internal error, expected a ${type} layer to be on top.`);
    }
    const popped = this.#stack.pop();
    if (type === 'item') {
      this.#itemDepth--;
    }
    return popped;
  }

  /**
   * The value `slot` has for the item `layer` (the top of the stack by default), without
   * recording a use.
   */
  peekSlot<T>(slot: TgpuSlot<T>, layer?: ItemLayer): T | undefined {
    const start = layer ? this.#stack.lastIndexOf(layer) : this.#stack.length - 1;
    for (let i = start; i >= 0; --i) {
      const l = this.#stack[i];
      if (l?.type === 'slotBinding') {
        const boundValue = l.bindingMap.get(slot);
        if (boundValue !== undefined) {
          return boundValue as T;
        }
      }
    }
    return slot.defaultValue;
  }

  readSlot<T>(slot: TgpuSlot<T>): T | undefined {
    for (let i = this.#stack.length - 1; i >= 0; --i) {
      const layer = this.#stack[i];
      if (layer?.type === 'item') {
        // Every item being generated depends on the slot
        layer.usedSlots.add(slot);
      } else if (layer?.type === 'slotBinding') {
        const boundValue = layer.bindingMap.get(slot);
        if (boundValue !== undefined) {
          return boundValue as T;
        }
      }
    }
    return slot.defaultValue;
  }
}

export class ResolutionCtxImpl implements ResolutionCtx {
  readonly #memo = new WeakMap<object, MemoEntry[]>();
  readonly #memoLazy = new WeakMap<TgpuLazy<unknown>, MemoEntry<unknown>[]>();
  /** Items whose generation is in progress, with their item layers, for recursion detection */
  readonly #inProgress = new Map<object, ItemLayer[]>();
  readonly #stack = new ItemStateStackImpl();
  readonly #modeStack: ExecState[] = [];
  readonly #fnStack: FnScope[] = [];
  #frame = new ProbeFrame();
  #shaderStage: ShaderStage | undefined;

  readonly shelllessRepo = new ShelllessRepository();
  readonly gen: Generator = new Generator(this);
  readonly [$internal] = { itemStateStack: this.#stack as ItemStateStack };
  expectedType: ir.TypeNode | readonly ir.TypeNode[] | undefined;

  /** Effects reported while generating the module, read when it is assembled */
  get rootEffects(): ProbeSets {
    return this.#frame;
  }

  get mode(): ExecState {
    return this.#modeStack[this.#modeStack.length - 1] ?? topLevelState;
  }

  get fn(): FnScope | undefined {
    return this.#fnStack[this.#fnStack.length - 1];
  }

  get shaderStage(): ShaderStage | undefined {
    return this.#shaderStage;
  }

  pushMode(mode: ExecState) {
    this.#modeStack.push(mode);
  }

  popMode(expected?: ExecMode) {
    const mode = this.#modeStack.pop();
    if (expected !== undefined) {
      invariant(mode?.type === expected, 'Unexpected mode');
    }
  }

  withFnScope<T>(scope: FnScope, callback: () => T): T {
    this.#fnStack.push(scope);
    try {
      return callback();
    } finally {
      this.#fnStack.pop();
    }
  }

  withShaderStage<T>(stage: ShaderStage, callback: () => T): T {
    const prev = this.#shaderStage;
    this.#shaderStage = stage;
    try {
      return this.withSlots([[shaderStageSlot, stage]], callback);
    } finally {
      this.#shaderStage = prev;
    }
  }

  report<T>(probe: Probe<T>, payload: T): void {
    this.#frame.report(probe, payload);
  }

  withProbeTransform<T, R>(probe: Probe<T>, transform: (payload: T) => T, callback: () => R): R {
    return this.#frame.withTransform(probe, transform, callback);
  }

  #replay(effects: ProbeSets) {
    for (const [probe, payloads] of effects.entries()) {
      for (const payload of payloads) {
        this.report(probe, payload);
      }
    }
  }

  readSlot<T>(slot: TgpuSlot<T>): T {
    const value = this.#stack.readSlot(slot);
    if (value === undefined) {
      throw new MissingSlotValueError(slot);
    }
    return value;
  }

  withSlots<T>(pairs: SlotValuePair[], callback: () => T): T {
    if (pairs.length === 0) {
      return callback();
    }
    this.#stack.pushSlotBindings(pairs);
    try {
      return callback();
    } finally {
      this.#stack.pop('slotBinding');
    }
  }

  unwrap<T>(eventual: Eventual<T>): T {
    if (isProviding(eventual)) {
      return this.withSlots(
        eventual[$providing].pairs,
        () => this.unwrap(eventual[$providing].inner) as T,
      );
    }
    let maybeEventual = eventual;
    while (true) {
      if (isSlot(maybeEventual)) {
        maybeEventual = this.readSlot(maybeEventual);
      } else if (isLazy(maybeEventual)) {
        maybeEventual = this.#getOrCompute(maybeEventual);
      } else {
        break;
      }
    }
    return maybeEventual;
  }

  #slotsHaveValues(slotToValueMap: SlotToValueMap): boolean {
    for (const [slot, expected] of slotToValueMap) {
      if (!slot.areEqual(this.#stack.readSlot(slot), expected)) {
        return false;
      }
    }
    return true;
  }

  #usedSlots(): SlotToValueMap {
    const map: SlotToValueMap = new Map();
    for (const slot of this.#stack.topItem.usedSlots) {
      map.set(slot, this.#stack.readSlot(slot));
    }
    return map;
  }

  /**
   * Runs `compute` as the generation of one memoized item: in its own effect frame, keyed by the
   * slots it reads. On a hit, the entry's effects are replayed into the current frame.
   */
  #memoized<K extends object, T>(memo: WeakMap<K, MemoEntry<T>[]>, key: K, compute: () => T): T {
    this.#stack.pushItem();
    try {
      const entries = memo.get(key) ?? [];
      for (const entry of entries) {
        if (this.#slotsHaveValues(entry.slotToValueMap)) {
          if (entry.effects) {
            this.#replay(entry.effects);
          }
          return entry.result;
        }
      }

      const outer = this.#frame;
      const frame = new ProbeFrame();
      this.#frame = frame;
      let result: T;
      try {
        result = compute();
      } finally {
        this.#frame = outer;
        this.#replay(frame);
      }

      entries.push({
        slotToValueMap: this.#usedSlots(),
        result,
        effects: frame.isEmpty ? undefined : frame,
      });
      memo.set(key, entries);
      return result;
    } catch (err) {
      if (err instanceof ResolutionError) {
        throw err.appendToTrace(key);
      }
      throw new ResolutionError(err, [key]);
    } finally {
      this.#stack.pop('item');
    }
  }

  /**
   * Whether generating `item` now would generate a specialization that is already in progress:
   * one that saw the same values of every slot it has read so far. A specialization that differs
   * in a slot is a different function (`fn.with(slot, x)` calling `fn`), not recursion.
   */
  #isRecursive(item: object): boolean {
    const layers = this.#inProgress.get(item);
    if (!layers) {
      return false;
    }
    return layers.some((layer) => {
      for (const slot of layer.usedSlots) {
        if (!slot.areEqual(this.#stack.peekSlot(slot), this.#stack.peekSlot(slot, layer))) {
          return false;
        }
      }
      return true;
    });
  }

  #getOrCompute<T>(lazy: TgpuLazy<T>): T {
    return this.#memoized(this.#memoLazy as WeakMap<TgpuLazy<T>, MemoEntry<T>[]>, lazy, () => {
      this.pushMode(new NormalState());
      try {
        return lazy[$internal].compute();
      } finally {
        this.popMode('normal');
      }
    });
  }

  resolve(item: unknown): ResolvedNode {
    if (typeof item === 'number') {
      return [ir.literalKind, Number.isInteger(item) ? ir.abstractInt : ir.abstractFloat, item];
    }
    if (typeof item === 'boolean') {
      return [ir.literalKind, ir.bool, item];
    }
    if (isData(item)) {
      return this.resolveType(item);
    }
    if (isProviding(item)) {
      const { inner, pairs } = item[$providing];
      return this.withSlots(pairs, () => this.resolve(inner));
    }
    if (isSlot(item) || isLazy(item)) {
      return this.resolve(this.unwrap(item as Eventual<unknown>));
    }
    if (isSelfResolvable(item)) {
      return this.#memoized(this.#memo, item, () => {
        if (this.#isRecursive(item)) {
          throw new Error(
            `Recursive function ${item} detected. Recursion is not allowed on the GPU.`,
          );
        }
        const layers = this.#inProgress.get(item) ?? [];
        layers.push(this.#stack.topItem);
        this.#inProgress.set(item, layers);
        try {
          return item[$resolve](this);
        } finally {
          layers.pop();
          if (layers.length === 0) {
            this.#inProgress.delete(item);
          }
        }
      });
    }
    if (hasTinyestMetadata(item)) {
      // Resolving a function directly means calling it with no arguments
      const fn = item as (...args: never[]) => unknown;
      return this.#memoized(this.#memo, fn, () =>
        this.resolve(this.shelllessRepo.get(this, fn, undefined)),
      );
    }
    throw new WgslTypeError(`Value ${safeStringify(item)} is not resolvable`);
  }

  resolveType(schema: BaseData): ir.TypeNode {
    const node = ir.nodeOf(schema);
    if (node === undefined) {
      return notPorted('resources', `the type node of ${String(schema)} (auto-structs, u16)`);
    }
    this.report(schemaReadProbe, schema);
    return node;
  }

  valueOf(value: unknown): Value {
    if (typeof value === 'number') {
      return [ir.literalKind, Number.isInteger(value) ? ir.abstractInt : ir.abstractFloat, value];
    }
    if (typeof value === 'boolean') {
      return [ir.literalKind, ir.bool, value];
    }
    const own = getOwnSnippet(value);
    if (own !== undefined) {
      return own;
    }
    return box(value);
  }

  toNode(value: Value): ir.ExprNode {
    if (!isBox(value)) {
      return value;
    }
    const v = (value as Box).value;
    const own = getOwnSnippet(v);
    if (own !== undefined) {
      return this.toNode(own);
    }
    if (isSelfResolvable(v) || isSlot(v) || isLazy(v) || isProviding(v)) {
      const node = this.resolve(v);
      if (typeof node === 'object' && ir.isExpr(node)) {
        return node;
      }
    }
    const constructed = constructKnown(this, v);
    if (constructed === undefined) {
      throw new WgslTypeError(`${safeStringify(v)} has no shader representation`);
    }
    return constructed;
  }

  generateLog(_op: SupportedLogOp, _args: readonly Value[]): Value {
    return notPorted('std', 'console.log');
  }
}

/**
 * A module-scope declaration emitted by a resolution.
 *
 * @property name - The identifier the declaration declares, or `undefined` for declarations that
 *   don't declare one (e.g. `tgpu['~unstable'].declare`).
 * @property code - The WGSL code of the declaration.
 */
export interface ResolvedDeclaration {
  name: string | undefined;
  code: string;
}

/**
 * The results of a WGSL resolution.
 *
 * @param code - The resolved code.
 * @param declarations - The module-scope declarations emitted during this resolution, in order.
 * @param usedBindGroupLayouts - List of used `tgpu.bindGroupLayout`s, at their group index.
 * @param catchall - Automatically constructed bind group for fixed resources, preceded by its index.
 * @param logResources - Buffers and information about used console.logs needed to decode the raw data.
 * @param usedImmediate - The immediate variable used by the shader, if any.
 */
export interface ResolutionResult {
  code: string;
  declarations: ResolvedDeclaration[];
  usedBindGroupLayouts: TgpuBindGroupLayout[];
  catchall: [number, TgpuBindGroup] | undefined;
  logResources: LogResources | undefined;
  usedImmediate: TgpuImmediateVar | undefined;
}

/** A generated module and what its effects say about it */
export interface GeneratedModule {
  readonly module: ir.Module;
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  readonly catchall: [number, TgpuBindGroup] | undefined;
  readonly logResources: LogResources | undefined;
  readonly usedImmediate: TgpuImmediateVar | undefined;
}

/**
 * Module assembly: generates `items` with a fresh context and turns the effects reported at the
 * root into the module's roots, directives and binding table.
 *
 * - **roots**: the nodes of the items that are declarations, in order, then explicit roots
 *   (`explicitRootProbe`). Everything else is found by reachability.
 * - **directives**: `enable` for each extension the options enable, then the directives raw
 *   snippets asked for (`directiveProbe`). Enables that content needs are derived by the flattener.
 * - **bindings**: the catch-all group takes the first free index, then every used layout its
 *   `$idx` or the next free one (same order as the string generator). Bindings of the catch-all
 *   group are numbered in order of first use.
 */
export function generateModule(
  items: readonly unknown[],
  options: ResolutionCtxImplOptions,
): GeneratedModule {
  const ctx = new ResolutionCtxImpl();
  const roots: ir.RootNode[] = [];
  const extensions = options.enableExtensions ?? [];

  const bottom: SlotValuePair[] = [
    [targetLanguageSlot, options.languageKey ?? 'wgsl'],
    [extensionsSlot, extensions],
  ];
  const config = options.config ? options.config(new ConfigurableImpl([])).bindings : [];

  ctx.pushMode(new CodegenState());
  try {
    provideCtx(ctx, () =>
      ctx.withSlots([...bottom, ...config], () => {
        for (const item of items) {
          const node = ctx.resolve(item);
          if (typeof node === 'object' && ir.isRoot(node) && !roots.includes(node)) {
            roots.push(node);
          }
        }
      }),
    );
  } finally {
    ctx.popMode('codegen');
  }

  const effects = ctx.rootEffects;
  for (const root of effects.get(explicitRootProbe)) {
    if (!roots.includes(root)) roots.push(root);
  }

  const directives: ir.DirectiveNode[] = extensions.map((ext) => [ir.enableKind, ext]);
  for (const directive of effects.get(directiveProbe)) {
    directives.push(directive);
  }

  if (effects.get(bindingUseProbe).size > 0) {
    notPorted('resources', 'the catch-all bind group (fixed resources)');
  }

  const layouts = [...effects.get(layoutUseProbe)];
  const taken = new Set<number>();
  for (const layout of layouts) {
    if (layout.index !== undefined) taken.add(layout.index);
  }
  const free = naturalsExcept(taken);
  const bindings = new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>();
  const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
  for (const layout of layouts) {
    const index = layout.index ?? free.next().value;
    bindings.set(groupOf(layout), index);
    usedBindGroupLayouts[index] = layout;
  }

  const module: ir.Module = { directives, roots, bindings };
  onModule?.(module);
  return {
    module,
    usedBindGroupLayouts,
    catchall: undefined,
    logResources: undefined,
    usedImmediate: undefined,
  };
}

/** Kept for the pipelines and the linker until their packages move to `generateModule` */
export function resolve(_item: Wgsl, _options: ResolutionCtxImplOptions): ResolutionResult {
  return notPorted('resolution', 'pipelines and the linker resolving through the IR');
}
