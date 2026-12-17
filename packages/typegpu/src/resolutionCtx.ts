import { resolveData, structNamesOf, templateNames } from './core/resolve/resolveData.ts';
import { forEachChild } from './wgsir/meta.ts';
import { minify } from './minify.ts';
import { createFlattenState, type Target } from './wgsir/flatten/shared.ts';
import { wgslTarget } from './wgsir/flatten/wgsl.ts';
import * as ir from './wgsir/index.ts';
import type { TgpuBindGroupLayout } from './tgpuBindGroupLayout.ts';
import type { TgpuBindGroup } from './tgpuBindGroupLayout.ts';
import type { TgpuImmediateVar } from './core/immediate/immediateVar.ts';
import { type Probe, ProbeFrame, type ProbeSets } from './core/resolve/probe.ts';
import {
  directiveProbe,
  disabledExtensionProbe,
  explicitRootProbe,
  externalHintProbe,
  rawScopeProbe,
  extensionsSlot,
  logGeneratorSlot,
  logUseProbe,
  targetLanguageSlot,
} from './core/resolve/effects.ts';
import { bindingUseProbe, type BindingUse } from './core/resolve/bindingUse.ts';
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
import { safeStringify } from './shared/stringify.ts';
import { $internal, $providing, $resolve } from './shared/symbols.ts';
import { getName, hasTinyestMetadata } from './shared/meta.ts';
import { LogGeneratorImpl, nullLogGenerator } from './tgsl/consoleLog/logGenerator.ts';
import type { LogGenerator, LogResources, SupportedLogOp } from './tgsl/consoleLog/types.ts';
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
} from './types.ts';
import type { WgslEnableExtension } from './wgslExtensions.ts';
import type { FnScope } from './tgsl/gen/facts.ts';
import { Generator } from './tgsl/gen/generator.ts';
import { Box, box, isBox, type Value } from './tgsl/gen/value.ts';
import { moduleResources, reachableResources } from './tgsl/gen/moduleResources.ts';
import { constructKnown } from './tgsl/gen/construct.ts';
import { onModule } from './core/resolve/moduleHook.ts';

export type ResolutionCtxImplOptions = {
  readonly enableExtensions?: readonly WgslEnableExtension[] | undefined;
  readonly config?: ((cfg: Configurable) => Configurable) | undefined;
  readonly root?: ExperimentalTgpuRoot | undefined;
  readonly logGenerator?: LogGenerator | undefined;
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

  readSlot<T>(slot: TgpuSlot<T>, track = true, at?: ItemLayer): T | undefined {
    for (let i = at ? this.#stack.indexOf(at) : this.#stack.length - 1; i >= 0; --i) {
      const layer = this.#stack[i];
      if (layer?.type === 'item') {
        // Every item being generated depends on the slot
        if (track) layer.usedSlots.add(slot);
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

/** Shared only by requests of the same linker. Execution stacks belong to one request. */
export class GenerationMemo {
  readonly items = new WeakMap<object, MemoEntry[]>();
  readonly lazies = new WeakMap<TgpuLazy<unknown>, MemoEntry<unknown>[]>();
  readonly shelllessRepo = new ShelllessRepository();
  readonly stagedUses = new WeakMap<BindingUse, Partial<Record<ShaderStage, BindingUse>>>();
}

export class ResolutionCtxImpl implements ResolutionCtx {
  readonly #memo: GenerationMemo;
  /** Linkers also need the effects of individual declarations when projecting records. */
  readonly #effectsByNode: WeakMap<ir.RootNode, ProbeSets> | undefined;

  constructor(memo = new GenerationMemo(), effectsByNode?: WeakMap<ir.RootNode, ProbeSets>) {
    this.#memo = memo;
    this.#effectsByNode = effectsByNode;
  }

  /** Functions whose generation is in progress, for recursion detection */
  readonly #inProgress = new Map<object, ItemLayer[]>();
  readonly #stack = new ItemStateStackImpl();
  readonly #modeStack: ExecState[] = [];
  readonly #fnStack: FnScope[] = [];
  #frame = new ProbeFrame();

  get shelllessRepo() {
    return this.#memo.shelllessRepo;
  }
  readonly gen: Generator = new Generator(this);
  readonly [$internal] = { itemStateStack: this.#stack as ItemStateStack };
  expectedType: ir.TypeNode | undefined;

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
    return this.readSlot(shaderStageSlot) ?? undefined;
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
    const expected = this.expectedType;
    this.expectedType = undefined;
    this.#fnStack.push(scope);
    try {
      return this.gen.withoutHoisting(callback);
    } finally {
      this.expectedType = expected;
      this.#fnStack.pop();
    }
  }

  withShaderStage<T>(stage: ShaderStage, callback: () => T): T {
    return this.withSlots([[shaderStageSlot, stage]], () =>
      this.withProbeTransform(
        bindingUseProbe,
        (use) => {
          if (use.entryStage !== 'none') return use;
          // Probe frames deduplicate by identity, including on replay.
          let stages = this.#memo.stagedUses.get(use);
          if (!stages) this.#memo.stagedUses.set(use, (stages = {}));
          return (stages[stage] ??= { binding: use.binding, entryStage: stage });
        },
        callback,
      ),
    );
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
        if (isProviding(maybeEventual)) return this.unwrap(maybeEventual);
        maybeEventual = this.#getOrCompute(maybeEventual);
      } else {
        break;
      }
    }
    return maybeEventual;
  }

  #slotsHaveValues(slotToValueMap: SlotToValueMap): boolean {
    for (const [slot, expected] of slotToValueMap) {
      if (!slot.areEqual(this.#stack.readSlot(slot, false), expected)) {
        return false;
      }
    }
    // A miss must not make an unrelated specialization depend on the slots of a candidate.
    for (const slot of slotToValueMap.keys()) this.#stack.readSlot(slot);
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
      const entries = memo.get(key);
      const hit = entries?.find((entry) => this.#slotsHaveValues(entry.slotToValueMap));
      if (hit) {
        if (hit.effects) this.#replay(hit.effects);
        return hit.result;
      }

      const active = this.#inProgress.get(key) ?? [];
      for (const layer of active) {
        if (
          [...layer.usedSlots].every((slot) =>
            slot.areEqual(
              this.#stack.readSlot(slot, false, layer),
              this.#stack.readSlot(slot, false),
            ),
          )
        ) {
          throw new Error(
            `Recursive function ${safeStringify(key)} detected. Recursion is not allowed on the GPU.`,
          );
        }
      }
      active.push(this.#stack.topItem);
      this.#inProgress.set(key, active);
      const previousSize = entries?.length ?? 0;
      try {
        const [result, effects] = this.#capture(compute);
        // A nested describe can finish this very specialization while compute is running.
        const current = memo.get(key) ?? [];
        for (let i = previousSize; i < current.length; i++) {
          const nested = current[i] as MemoEntry<T>;
          if (this.#slotsHaveValues(nested.slotToValueMap)) {
            if (nested.effects) this.#replay(nested.effects);
            return nested.result;
          }
        }
        this.#replay(effects);
        current.push({
          slotToValueMap: this.#usedSlots(),
          result,
          effects: effects.isEmpty ? undefined : effects,
        });
        memo.set(key, current);
        return result;
      } finally {
        active.pop();
        if (!active.length) this.#inProgress.delete(key);
      }
    } catch (err) {
      if (err instanceof ResolutionError) {
        throw err.appendToTrace(key);
      }
      throw new ResolutionError(err, [key]);
    } finally {
      this.#stack.pop('item');
    }
  }

  collect<T>(compute: () => T): [T, ProbeSets] {
    const pair = this.#capture(compute);
    this.#replay(pair[1]);
    return pair;
  }

  // Delay replay until a nested request can no longer replace the result.
  #capture<T>(compute: () => T): [T, ProbeSets] {
    const outer = this.#frame;
    const frame = new ProbeFrame();
    this.#frame = frame;
    try {
      return [compute(), frame];
    } finally {
      this.#frame = outer;
    }
  }

  #getOrCompute<T>(lazy: TgpuLazy<T>): T {
    return this.#memoized(this.#memo.lazies as WeakMap<TgpuLazy<T>, MemoEntry<T>[]>, lazy, () => {
      this.pushMode(new NormalState());
      try {
        return lazy[$internal].compute();
      } finally {
        this.popMode('normal');
      }
    });
  }

  resolve(item: unknown): ResolvedNode {
    if (typeof item === 'string') {
      throw new WgslTypeError(
        `Strings cannot be injected into WGSL directly (tried to inject '${item}'). Look for TypeGPU APIs that cover your use-case, or resort to using tgpu['~unstable'].rawCodeSnippet for raw code injection.`,
      );
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item) && this.fn) this.fn.nonFinite = true;
      return [ir.literalKind, Number.isInteger(item) ? ir.abstractInt : ir.abstractFloat, item];
    }
    if (typeof item === 'boolean') {
      return [ir.literalKind, ir.bool, item];
    }
    if (isData(item)) {
      return this.resolveType(item);
    }
    if (isProviding(item)) {
      const { pairs, inner } = item[$providing];
      const node = this.withSlots(pairs, () => this.resolve(inner));
      const hint = getName(item);
      if (
        hint &&
        typeof node === 'object' &&
        (node[0] === ir.fnKind || node[0] === ir.rawDeclKind)
      ) {
        this.report(externalHintProbe, [node, hint]);
      }
      return node;
    }
    if (isSlot(item) || isLazy(item)) {
      return this.resolve(this.unwrap(item));
    }
    if (isSelfResolvable(item)) {
      return this.#memoized(this.#memo.items, item, () => {
        const node = item[$resolve](this);
        if (
          this.#effectsByNode &&
          typeof node === 'object' &&
          ir.isRoot(node) &&
          !this.#effectsByNode.has(node)
        ) {
          this.#effectsByNode.set(node, this.#frame);
        }
        return node;
      });
    }
    if (hasTinyestMetadata(item)) {
      // Resolving a function directly means calling it with no arguments
      const fn = item as (...args: never[]) => unknown;
      return this.#memoized(this.#memo.items, fn, () =>
        this.resolve(this.shelllessRepo.get(this, fn, undefined)),
      );
    }
    throw new WgslTypeError(`Value ${safeStringify(item)} is not resolvable`);
  }

  resolveType(schema: BaseData): ir.TypeNode {
    return resolveData(this, schema);
  }

  valueOf(value: unknown): Value {
    if (typeof value === 'number') {
      if (!Number.isFinite(value) && this.fn) this.fn.nonFinite = true;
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

  generateLog(op: SupportedLogOp, args: readonly Value[]): Value {
    return (this.readSlot(logGeneratorSlot) ?? nullLogGenerator).generateLog(this, op, args);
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

/** Standalone types and expressions can reference declarations without being roots themselves. */
export function addRoots(roots: Set<ir.RootNode>, node: ir.Node): void {
  if (typeof node !== 'object' || node[0] === ir.intrinsicTypeKind) return;
  if (ir.isRoot(node)) roots.add(node);
  else forEachChild(node, (child) => addRoots(roots, child));
}

/** Run one request. The caller chooses how to number the bindings its roots reach. */
export function generate(
  ctx: ResolutionCtxImpl,
  options: ResolutionCtxImplOptions,
  resolve: (roots: Set<ir.RootNode>) => void,
): ir.Module {
  const roots = new Set<ir.RootNode>();
  const extensions = options.enableExtensions ?? [];
  const bottom: SlotValuePair[] = [
    [targetLanguageSlot, options.languageKey ?? 'wgsl'],
    [extensionsSlot, extensions],
    [logGeneratorSlot, options.logGenerator ?? nullLogGenerator],
  ];
  const config = options.config ? options.config(new ConfigurableImpl([])).bindings : [];
  ctx.pushMode(new CodegenState());
  try {
    provideCtx(ctx, () => ctx.withSlots([...bottom, ...config], () => resolve(roots)));
  } catch (error) {
    if (error instanceof ResolutionError) throw error.appendToTrace('<root>');
    throw error;
  } finally {
    ctx.popMode('codegen');
  }

  const effects = ctx.rootEffects;
  for (const root of effects.get(explicitRootProbe)) roots.add(root);
  const directives: ir.DirectiveNode[] = extensions.map((ext) => [ir.enableKind, ext]);
  for (const directive of effects.get(directiveProbe)) directives.push(directive);
  const structNames = structNamesOf(effects);
  const rawNames = new Map<ir.RawParts, ReadonlySet<string>>();
  let directiveComments: Map<ir.DirectiveNode, string> | undefined;
  for (const scope of effects.get(rawScopeProbe)) {
    const { node, directives: own, directiveComments: comments } = scope;
    const fixed = templateNames(scope, structNames);
    if (comments && own?.[0]) (directiveComments ??= new Map()).set(own[0], comments);
    if (fixed) rawNames.set(node[0] === ir.rawDeclKind ? node[4] : node[3], fixed);
  }
  const externalHints = new Map<ir.RootNode, string>();
  for (const [node, hint] of effects.get(externalHintProbe)) {
    if (!externalHints.has(node)) externalHints.set(node, hint);
  }
  return {
    directives,
    directiveComments,
    roots: [...roots],
    structNames,
    rawNames,
    externalHints,
  };
}

export function generateModule(
  items: readonly unknown[],
  options: ResolutionCtxImplOptions,
): GeneratedModule {
  const effectsByNode = new WeakMap<ir.RootNode, ProbeSets>();
  const ctx = new ResolutionCtxImpl(undefined, effectsByNode);
  const logGenerator =
    options.root && (options.languageKey ?? 'wgsl') === 'wgsl'
      ? new LogGeneratorImpl(options.root)
      : nullLogGenerator;
  const generated = generate(ctx, { ...options, logGenerator }, (roots) => {
    for (const item of items) addRoots(roots, ctx.resolve(item));
  });
  const effects = ctx.rootEffects;
  const reachable = reachableResources(generated.roots, (node) => effectsByNode.get(node));
  const { bindings, ...resources } = moduleResources(effects, options.root, reachable);
  const module: ir.Module = {
    ...generated,
    // Roots take their names before their dependencies (an entry point keeps the plain name of a
    // helper it calls), as in the old generator and in a linker
    namePriority: generated.roots,
    bindings,
    disabledExtensions:
      (options.languageKey ?? 'wgsl') === 'wgsl' ? effects.get(disabledExtensionProbe) : undefined,
  };
  onModule?.(module, options.languageKey ?? 'wgsl');
  return {
    module,
    ...resources,
    logResources: logGenerator.resourcesFor(effects.get(logUseProbe)),
  };
}

/** Standalone resolves and pipelines each have their own generation and flattening state. */
export function resolveModule(
  items: readonly unknown[],
  options: ResolutionCtxImplOptions & {
    target?: Target | undefined;
    minify?: boolean | undefined;
    names?: 'strict' | 'random' | undefined;
    onGenerated?: (module: ir.Module) => void;
    includeDeclaration?: (node: ir.RootNode) => boolean;
  },
): ResolutionResult {
  const target = options.target ?? options.root?.target ?? wgslTarget;
  const { module, ...resources } = generateModule(items, {
    ...options,
    languageKey: target.languageKey,
  });
  options.onGenerated?.(module);
  const flattened = target.flatten(module, createFlattenState(options.names));
  const format = (code: string) => (options.minify ? minify(code) : code);
  return {
    ...resources,
    code: format(flattened.code.replace(/\n$/, '')),
    declarations: flattened.declarations
      .filter(({ node, code }) => code && (options.includeDeclaration?.(node) ?? true))
      .map(({ name, code }) => ({ name, code: format(code) })),
  };
}
