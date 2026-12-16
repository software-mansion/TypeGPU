import type { TgpuImmediateVar } from './core/immediate/immediateVar.ts';
import type { CachedResolve, Namespace, NamespaceInternal } from './core/resolve/namespace.ts';
import {
  type BindingUse,
  bindingUseProbe,
  type FixedBindingConfig,
  immediateUseProbe,
  layoutEntryForUses,
  layoutUseProbe,
} from './core/resolve/bindingUse.ts';
import { type Probe, ProbeFrame, type ProbeSets } from './core/resolve/probe.ts';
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
import {
  shaderStageSlot,
  targetLanguageSlot,
  varyingLocationsSlot,
} from './core/slot/internalSlots.ts';
import { type AnyData, isData, isLooseData, UnknownData } from './data/dataTypes.ts';
import { bool } from './data/numeric.ts';
import {
  isResolved,
  type Origin,
  type ResolvedSnippet,
  rsnip,
  snip,
  type Snippet,
} from './data/snippet.ts';
import { type BaseData, isPtr, isVoid, isWgslArray, isWgslStruct, Void } from './data/wgslTypes.ts';
import {
  attributesOf,
  readNodesInto,
  schemaReadProbe,
  startGeneration,
  typeNodeOf,
} from './data/wgsirNode.ts';
import { invariant, MissingSlotValueError, ResolutionError, WgslTypeError } from './errors.ts';
import { provideCtx, topLevelState } from './execMode.ts';
import { isMarkedInternal } from './shared/symbols.ts';
import type { Infer } from './shared/repr.ts';
import { safeStringify } from './shared/stringify.ts';
import { $internal, $providing, $resolve } from './shared/symbols.ts';
import {
  bindGroupLayout,
  type TgpuBindGroup,
  TgpuBindGroupImpl,
  type TgpuBindGroupLayout,
  type TgpuLayoutEntry,
} from './tgpuBindGroupLayout.ts';
import { LogGeneratorImpl, logUseProbe, nullLogGenerator } from './tgsl/consoleLog/logGenerator.ts';
import type { LogGenerator, LogResources, SupportedLogOp } from './tgsl/consoleLog/types.ts';
import { getBestConversion } from './tgsl/conversion.ts';
import { coerceToSnippet, concretize, numericLiteralToSnippet } from './tgsl/generationHelpers.ts';
import type { OmittedParam, ShaderGenerator } from './tgsl/shaderGenerator.ts';
import { WgslGenerator } from './tgsl/wgslGenerator.ts';
import type {
  BlockScopeLayer,
  ExecMode,
  ExecState,
  ResolveFunctionOptions,
  FunctionArgumentAccess,
  FunctionScopeLayer,
  ItemLayer,
  ItemStateStack,
  ResolutionCtx,
  StackLayer,
  ShaderStage,
  Wgsl,
} from './types.ts';
import {
  CodegenState,
  isSelfResolvable,
  isTransient,
  NormalState,
  type FunctionArgument,
} from './types.ts';
import type { WgslEnableExtension } from './wgslExtensions.ts';
import { getName, hasTinyestMetadata, isNamable, setName } from './shared/meta.ts';
import { FuncParameterType } from 'tinyest';
import { accessProp } from './tgsl/accessProp.ts';
import { createIoSchema } from './core/function/ioSchema.ts';
import { isShelllessImpl } from './core/function/shelllessImpl.ts';
import { isTgpuFn } from './core/function/tgpuFn.ts';
import type { IOData } from './core/function/fnTypes.ts';
import { AutoStruct } from './data/autoStruct.ts';
import { EntryInputRouter } from './core/function/entryInputRouter.ts';
import { minify } from './minify.ts';
import * as wgsir from './wgsir/index.ts';
import type { Claim, FlattenedDeclaration, ShaderTarget } from './wgsir/target.ts';
import { wgslTarget } from './wgsir/flattenWgsl.ts';
import { describeNode } from './tgsl/stringifySnippet.ts';
import { bannedTokens } from './nameUtils.ts';
import { explicitRootProbe, moduleOf } from './core/resolve/moduleRoots.ts';
import { isAttribute } from './core/vertexLayout/connectAttributesToShader.ts';

/**
 * The `@group` attribute shared by every variable of a bind group layout. Its index is -1, and
 * every module maps it to the layout's group index (`Module.bindings`): the whole tree has to be
 * traversed to collect every use of a bind group layout before numbering them (layouts can have
 * explicitly imposed group indices, and they cannot collide), while the variables are cached in
 * a namespace and can end up in modules of other resolutions.
 */
export const layoutGroups = new WeakMap<TgpuBindGroupLayout, wgsir.GroupAttributeNode>();

/**
 * The `@group` attribute of the automatically generated catch-all bind group, which holds
 * resources that are used directly (without a layout). Each module maps it to an index.
 */
export const catchallGroup: wgsir.GroupAttributeNode = [wgsir.groupKind, -1];

export type ResolutionCtxImplOptions = {
  readonly enableExtensions?: WgslEnableExtension[] | undefined;
  /**
   * The language the IR is flattened to.
   * @default wgslTarget
   */
  readonly target?: ShaderTarget | undefined;
  /**
   * Replaces the IR generator. Only meant for test utilities that inspect the snippets
   * produced during generation by subclassing `WgslGenerator`.
   */
  readonly generator?: ShaderGenerator | undefined;
  readonly config?: ((cfg: Configurable) => Configurable) | undefined;
  readonly root?: ExperimentalTgpuRoot | undefined;
  readonly namespace: Namespace;
  readonly minify: boolean;
};

class ItemStateStackImpl implements ItemStateStack {
  private _stack: StackLayer[] = [];
  private _itemDepth = 0;

  get itemDepth(): number {
    return this._itemDepth;
  }

  get topItem(): ItemLayer {
    const state = this._stack[this._stack.length - 1];
    if (!state || state.type !== 'item') {
      throw new Error('Internal error, expected item layer to be on top.');
    }
    return state;
  }

  get topFunctionScope(): FunctionScopeLayer | undefined {
    return this._stack.findLast((e) => e.type === 'functionScope');
  }

  get topBlockScope(): BlockScopeLayer | undefined {
    return this._stack.findLast((e) => e.type === 'blockScope');
  }

  get blockDepth(): number {
    let depth = 0;
    for (let i = this._stack.length - 1; i >= 0; --i) {
      const layer = this._stack[i];
      if (layer?.type === 'functionScope') {
        break;
      }
      if (layer?.type === 'blockScope') {
        depth++;
      }
    }

    return depth;
  }

  pushItem() {
    this._itemDepth++;
    this._stack.push({
      type: 'item',
      usedSlots: new Set(),
    });
  }

  pushSlotBindings(pairs: SlotValuePair[]) {
    this._stack.push({
      type: 'slotBinding',
      bindingMap: new WeakMap(pairs),
    });
  }

  pushFunctionScope(
    functionType: 'normal' | ShaderStage,
    argAccess: Record<string, FunctionArgumentAccess>,
    returnType: BaseData | undefined,
    externalMap: Record<string, unknown>,
  ): FunctionScopeLayer {
    const scope: FunctionScopeLayer = {
      type: 'functionScope',
      functionType,
      argAccess,
      returnType,
      externalMap,
      externalSnippets: new Map(),
      reportedReturnTypes: new Set(),
      deferredLocals: new Set(),
    };

    this._stack.push(scope);
    return scope;
  }

  pushBlockScope() {
    this._stack.push({
      type: 'blockScope',
      declarations: new Map(),
      externals: new Map(),
    });
  }

  pop<T extends StackLayer['type']>(type: T): Extract<StackLayer, { type: T }>;
  pop(): StackLayer | undefined;
  pop(type?: StackLayer['type']) {
    const layer = this._stack[this._stack.length - 1];
    if (!layer || (type && layer.type !== type)) {
      throw new Error(`Internal error, expected a ${type} layer to be on top.`);
    }

    const poppedValue = this._stack.pop();
    if (type === 'item') {
      this._itemDepth--;
    }
    return poppedValue;
  }

  readSlot<T>(slot: TgpuSlot<T>): T | undefined {
    for (let i = this._stack.length - 1; i >= 0; --i) {
      const layer = this._stack[i];
      if (layer?.type === 'item') {
        // Binding not available yet, so this layer is dependent on the slot's value.
        layer.usedSlots.add(slot);
      } else if (layer?.type === 'slotBinding') {
        const boundValue = layer.bindingMap.get(slot);

        if (boundValue !== undefined) {
          return boundValue as T;
        }
      } else if (layer?.type === 'functionScope' || layer?.type === 'blockScope') {
        // Skip
      } else {
        throw new Error('Unknown layer type.');
      }
    }

    return slot.defaultValue;
  }

  get depth(): number {
    return this._stack.length;
  }

  /**
   * The value of `slot` as seen by an item at `depth` (the whole stack by default), without
   * making any item depend on it.
   */
  peekSlot<T>(slot: TgpuSlot<T>, depth = this._stack.length): T | undefined {
    for (let i = depth - 1; i >= 0; --i) {
      const layer = this._stack[i];
      if (layer?.type === 'slotBinding') {
        const boundValue = layer.bindingMap.get(slot);
        if (boundValue !== undefined) {
          return boundValue as T;
        }
      }
    }
    return slot.defaultValue;
  }

  getSnippetById(id: string): Snippet | undefined {
    for (let i = this._stack.length - 1; i >= 0; --i) {
      const layer = this._stack[i];

      if (layer?.type === 'functionScope') {
        const access = layer.argAccess[id];
        if (access) {
          return access();
        }

        const cached = layer.externalSnippets.get(id);
        if (cached) {
          return cached;
        }
        if (Object.hasOwn(layer.externalMap, id)) {
          const external = layer.externalMap[id];
          if (isNamable(external) && getName(external) === undefined) {
            setName(external, id.replaceAll('.', '_'));
          }
          const snippet = coerceToSnippet(external);
          layer.externalSnippets.set(id, snippet);
          return snippet;
        }

        return undefined;
      }

      if (layer?.type === 'blockScope') {
        // the order matters
        const snippet = layer.declarations.get(id) ?? layer.externals.get(id);
        if (snippet !== undefined) {
          return snippet;
        }
      } else {
        // Skip
      }
    }

    return undefined;
  }

  defineBlockVariable(id: string, snippet: Snippet): void {
    if (snippet.dataType === UnknownData) {
      throw Error(`Tried to define variable '${id}' of unknown type`);
    }

    for (let i = this._stack.length - 1; i >= 0; --i) {
      const layer = this._stack[i];

      if (layer?.type === 'blockScope') {
        layer.declarations.set(id, snippet);
        return;
      }
    }

    throw new Error('No block scope found to define a variable in.');
  }

  setBlockExternals(externals: Record<string, Snippet>) {
    for (let i = this._stack.length - 1; i >= 0; --i) {
      const layer = this._stack[i];
      if (layer?.type === 'blockScope') {
        Object.entries(externals).forEach(([id, snippet]) => {
          layer.externals.set(id, snippet);
        });
        return;
      }
    }
    throw new Error('No block scope found to set externals in.');
  }

  clearBlockExternals() {
    for (let i = this._stack.length - 1; i >= 0; --i) {
      const layer = this._stack[i];
      if (layer?.type === 'blockScope') {
        layer.externals.clear();
        return;
      }
    }
    throw new Error('No block scope found to clear externals in.');
  }
}

/**
 * The parameter's type isn't known before the body is generated when it's an auto-struct
 * (its members are collected while generating), so it gets patched in afterwards.
 */
function paramNodeOf(nameHint: string, type: BaseData): wgsir.ParamDecl {
  return [
    wgsir.paramKind,
    type instanceof AutoStruct ? (undefined as unknown as wgsir.TypeNode) : typeNodeOf(type),
    nameHint,
    attributesOf(type),
  ];
}

function createArgument(
  nameHint: string,
  type: BaseData,
  origin: Origin = 'argument',
): FunctionArgument {
  const node = paramNodeOf(nameHint, type);
  let used = false;

  return {
    node,
    access: () => {
      used = true;
      return rsnip(node, type, origin, /* possibleSideEffects */ false);
    },
    decoratedType: type,
    get used() {
      return used;
    },
  };
}

function createArgumentPropAccess(
  argAccess: FunctionArgumentAccess,
  prop: string,
): FunctionArgumentAccess {
  return () => {
    const argSnippet = argAccess();
    if (!argSnippet) {
      return undefined;
    }
    return accessProp(argSnippet, prop);
  };
}

/**
 * What a resolution has reached so far: every item it resolved, including cached ones, and what
 * those reached when they were generated. Only expanded when a nested flattening asks (see
 * `FlattenState.claims`), so that reusing cached code costs the same as before.
 */
class ClaimedDecls {
  readonly #reached: CachedResolve[] = [];
  #expanded = 0;
  readonly #visited = new Set<CachedResolve>();
  readonly #decls = new Map<unknown, CachedResolve>();

  add(instance: CachedResolve): void {
    this.#reached.push(instance);
  }

  has(decl: object): boolean {
    return this.get(decl) !== undefined;
  }

  /** A cached item that resolved to `decl`, if one was reached */
  get(decl: object): CachedResolve | undefined {
    const reached = this.#reached;
    if (this.#expanded < reached.length) {
      const pending = reached.slice(this.#expanded);
      this.#expanded = reached.length;
      for (let instance = pending.pop(); instance !== undefined; instance = pending.pop()) {
        if (!this.#visited.has(instance)) {
          this.#visited.add(instance);
          this.#decls.set(instance.result.value, instance);
          if (instance.deps !== undefined) {
            pending.push(...instance.deps);
          }
        }
      }
    }
    return this.#decls.get(decl);
  }
}

/** `err` with `item` added to its resolution trace */
function traced(err: unknown, item: unknown): ResolutionError {
  return err instanceof ResolutionError
    ? err.appendToTrace(item)
    : new ResolutionError(err, [item]);
}

/** A function whose resolution is in progress, see `ResolutionCtxImpl.#activeFunctionResolves` */
interface ActiveResolve {
  readonly layer: ItemLayer;
  /** How deep in the item state stack its item layer is */
  readonly depth: number;
}

export class ResolutionCtxImpl implements ResolutionCtx {
  readonly #namespaceInternal: NamespaceInternal;

  private readonly _itemStateStack = new ItemStateStackImpl();
  readonly #modeStack: ExecState[] = [];
  /**
   * Base (slot-less) functions whose generation is in progress. Generating one of them again is
   * recursion, unless every slot the one in progress has read so far has another value now
   * (then it's another specialization, e.g. `fn.with(flag, false)` called by
   * `fn.with(flag, true)`). Reusing a cached specialization is never recursion. Whether some
   * other specialization has been cached before doesn't matter.
   */
  readonly #activeFunctionResolves = new Map<object, ActiveResolve[]>();
  /** The cached items reached so far by the item being generated, see `CachedResolve.deps` */
  #deps: CachedResolve[] | undefined;
  /**
   * Schemas already checked by `assertRepresentable` in this context. Schemas can share
   * subtrees, and some checks depend on the context's extensions.
   */
  readonly #representableSchemas = new Set<object>();
  readonly #logGenerator: LogGenerator;

  readonly gen: ShaderGenerator;
  readonly #target: ShaderTarget;

  get varyingLocations() {
    return this._itemStateStack.readSlot(varyingLocationsSlot);
  }

  readonly [$internal] = {
    itemStateStack: this._itemStateStack,
  };

  #topProbeFrame: ProbeFrame = new ProbeFrame();

  public readonly enableExtensions: WgslEnableExtension[] | undefined;
  public expectedType: BaseData | undefined;

  #usedImmediate: TgpuImmediateVar | undefined;

  /**
   * What every item resolved so far (including cache hits) resolved to. A resolution nested in
   * this one (sharing the namespace) leaves those declarations for this one to emit, see
   * `FlattenState.claims`.
   */
  readonly claimed = new ClaimedDecls();

  constructor(opts: ResolutionCtxImplOptions) {
    startGeneration();
    this.enableExtensions = opts.enableExtensions;
    this.#namespaceInternal = opts.namespace[$internal];
    this.#target = opts.target ?? wgslTarget;
    const languageKey = this.#target.languageKey;
    if (languageKey !== 'wgsl') {
      // At the bottom of the stack for the context's whole life
      this._itemStateStack.pushSlotBindings([[targetLanguageSlot, languageKey]]);
    }
    // Logging goes through storage buffers, which only exist in WGSL. Other targets get the
    // placeholder comment and decide themselves how to report it.
    const root = opts.root;
    let logGenerator = nullLogGenerator;
    if (root && languageKey === 'wgsl') {
      const generators = this.#namespaceInternal.logGenerators;
      logGenerator = generators.get(root) ?? new LogGeneratorImpl(root);
      generators.set(root, logGenerator);
    }
    this.#logGenerator = logGenerator;
    this.gen = opts.generator ?? new WgslGenerator();
    this.gen.initGenerator(this);
  }

  get languageKey(): string {
    return this.#target.languageKey;
  }

  describe(node: wgsir.Node): string {
    return describeNode(node);
  }

  isIdentifierBanned(identifier: string): boolean {
    return bannedTokens.has(identifier);
  }

  registerImmediate(immediate: TgpuImmediateVar): void {
    this.report(immediateUseProbe, immediate);
  }

  /** Also called when a cached item that used `immediate` is reused */
  #useImmediate(immediate: TgpuImmediateVar): void {
    if (this.#usedImmediate !== undefined && this.#usedImmediate !== immediate) {
      throw new Error(
        `Cannot use both immediate variables '${getName(this.#usedImmediate) ?? '<unnamed>'}' and '${
          getName(immediate) ?? '<unnamed>'
        }' in a single shader. At most one immediate variable is allowed per resolution.`,
      );
    }
    this.#usedImmediate = immediate;
  }

  get usedImmediate(): TgpuImmediateVar | undefined {
    return this.#usedImmediate;
  }

  get topFunctionScope() {
    return this._itemStateStack.topFunctionScope;
  }

  get topFunctionReturnType() {
    const scope = this._itemStateStack.topFunctionScope;
    invariant(scope, 'Internal error, expected function scope to be present.');
    return scope.returnType;
  }

  get shelllessRepo() {
    return this.#namespaceInternal.shelllessRepo;
  }

  get blockDepth(): number {
    return this._itemStateStack.blockDepth;
  }

  getById(id: string): Snippet | null {
    const item = this._itemStateStack.getSnippetById(id);

    if (item === undefined) {
      return null;
    }

    return item;
  }

  defineVariable(id: string, snippet: Snippet) {
    this._itemStateStack.defineBlockVariable(id, snippet);
  }

  reportReturnType(dataType: BaseData) {
    const scope = this._itemStateStack.topFunctionScope;
    invariant(scope, 'Internal error, expected function scope to be present.');
    scope.reportedReturnTypes.add(dataType);
  }

  pushBlockScope() {
    this._itemStateStack.pushBlockScope();
  }

  popBlockScope() {
    this._itemStateStack.pop('blockScope');
  }

  setBlockExternals(externals: Record<string, Snippet>) {
    this._itemStateStack.setBlockExternals(externals);
  }

  clearBlockExternals() {
    this._itemStateStack.clearBlockExternals();
  }

  generateLog(op: SupportedLogOp, args: readonly Snippet[]): Snippet {
    return this.#logGenerator.generateLog(this, op, args);
  }

  get logResources(): LogResources | undefined {
    return this.logResourcesFor(this.#topProbeFrame);
  }

  logResourcesFor(probes: ProbeSets): LogResources | undefined {
    return this.#logGenerator.resourcesFor(probes.get(logUseProbe));
  }

  /**
   * Runs `compute` in a probe frame of its own, and returns what was reported in it (it's
   * reported to the enclosing frame too). Links use it to tell apart the effects of each item.
   */
  withOwnProbes<T>(compute: () => T): [T, ProbeSets] {
    const probes = new ProbeFrame();
    const prevProbeFrame = this.#topProbeFrame;
    this.#topProbeFrame = probes;
    const prevReads = readNodesInto(probes);
    try {
      return [compute(), probes];
    } finally {
      this.#topProbeFrame = prevProbeFrame;
      readNodesInto(prevReads);
      this.#reportAll(probes);
    }
  }

  resolveFunction(options: ResolveFunctionOptions): { node: wgsir.FnDecl; returnType: BaseData } {
    try {
      const scope = this._itemStateStack.pushFunctionScope(
        options.functionType,
        {},
        options.returnType,
        options.externalMap,
      );
      // Pushing a block scope as well, so that any identifiers declared at this point will be scoped to the function body.
      this._itemStateStack.pushBlockScope();

      // Shelled functions have their signature defined by the shell, so there's no
      // room for parameters to be omitted.
      const shellless = options.returnType === undefined;
      if (!shellless) {
        for (const param of options.params) {
          if (param.type === FuncParameterType.identifier && param.default !== undefined) {
            throw new Error(
              `Parameter '${param.name}' has a default value, which is only supported in shellless functions.`,
            );
          }
        }
      }

      const args: FunctionArgument[] = [];

      if (options.entryInput) {
        const { dataSchema, positionalArgs } = options.entryInput;
        const firstParam = options.params[0];

        const structArg = dataSchema ? createArgument('_arg_0', dataSchema) : undefined;

        if (structArg) {
          args.push(structArg);
        }

        if (firstParam?.type === FuncParameterType.destructuredObject) {
          // Route each destructured prop to a positional arg or struct field.
          for (const { name, alias } of firstParam.props) {
            const argInfo = positionalArgs.find((a) => a.schemaKey === name);
            if (argInfo) {
              const arg = createArgument(alias, argInfo.type);
              args.push(arg);
              scope.argAccess[alias] = arg.access;
            } else if (structArg) {
              scope.argAccess[alias] = createArgumentPropAccess(structArg.access, name);
            }
          }
        } else if (firstParam?.type === FuncParameterType.identifier) {
          // Create named arg snippets, then a proxy for property access routing.
          const proxyEntries: Array<{ schemaKey: string; arg: FunctionArgumentAccess }> = [];
          for (const a of positionalArgs) {
            const arg = createArgument(a.schemaKey, a.type);
            args.push(arg);
            proxyEntries.push({ schemaKey: a.schemaKey, arg: arg.access });
          }
          const router = new EntryInputRouter(structArg?.access, proxyEntries);
          // The router is never resolved itself, only its props are accessed
          scope.argAccess[firstParam.name] = () => snip(router, router, 'argument');
        } else {
          // No first param: push positional args with schema key names.
          for (const a of positionalArgs) {
            const argName = `_arg_${a.schemaKey}`;
            const arg = createArgument(argName, a.type);
            args.push(arg);
            scope.argAccess[argName] = arg.access;
          }
        }
      } else {
        for (const [i, argType] of options.argTypes.entries()) {
          if (isVoid(argType)) {
            // Omitted at the call site, the parameter's default value is used instead
            continue;
          }
          const astParam = options.params[i];
          // We know if arguments are passed by reference or by value, because we
          // enforce that based on the whether the argument is a pointer or not.
          //
          // It still applies for shell-less functions, since we determine the type
          // of the argument based on the argument's referentiality.
          // In other words, if we pass a reference to a function, it's typed as a pointer,
          // otherwise it's typed as a value.
          const origin = isPtr(argType)
            ? argType.addressSpace === 'storage'
              ? argType.access === 'read'
                ? 'readonly'
                : 'mutable'
              : argType.addressSpace
            : 'argument';

          switch (astParam?.type) {
            case FuncParameterType.identifier: {
              const arg = createArgument(astParam.name, argType, origin);
              args.push(arg);
              scope.argAccess[astParam.name] = arg.access;
              break;
            }
            case FuncParameterType.destructuredObject: {
              const objArg = createArgument(`_arg_${i}`, argType, origin);
              args.push(objArg);
              for (const { name, alias } of astParam.props) {
                scope.argAccess[alias] = createArgumentPropAccess(objArg.access, name);
              }
              break;
            }
            case undefined: {
              // Only push the argument if it's not an auto-struct.
              // If we're not using an auto-struct, it's not going to
              // have any properties anyway.
              if (!(argType instanceof AutoStruct)) {
                args.push({
                  node: paramNodeOf(`_arg_${i}`, argType),
                  access: () => {
                    throw new Error(
                      `Unreachable: Accessing an argument that wasn't named in the function signature`,
                    );
                  },
                  decoratedType: argType,
                  used: false,
                });
              }
            }
          }
        }
      }

      // Parameters omitted at the call site fall back to their default values (`(a, b = 2) => ...`),
      // or become comptime-known `undefined` if they don't have one (`(a, b?: number) => ...`)
      const omittedParams: OmittedParam[] = [];
      if (shellless) {
        for (const [i, param] of options.params.entries()) {
          const argType = options.argTypes[i];
          const omitted = argType === undefined || isVoid(argType);
          if (omitted && param.type === FuncParameterType.identifier) {
            omittedParams.push({ name: param.name, default: param.default });
          }
        }
      }

      let returnType: BaseData | undefined;

      const node = this.gen.functionDefinition({
        functionType: options.functionType,
        nameHint: options.nameHint,
        workgroupSize: options.workgroupSize,
        args,
        body: options.body,
        omittedParams,
        determineReturnType: () => {
          if (returnType) {
            // Already determined
            return returnType;
          }

          returnType = options.returnType;
          if (returnType instanceof AutoStruct) {
            // We're expecting an "auto" return type, so if there were structs returned,
            // we accept the struct, otherwise we let the rest of the code unify on a
            // primitive type.
            if (isWgslStruct(scope.reportedReturnTypes.values().next().value)) {
              returnType = returnType.completeStruct;
            } else {
              returnType = undefined;
            }
          }

          if (!returnType) {
            const returnTypes = [...scope.reportedReturnTypes];
            if (returnTypes.length === 0) {
              returnType = Void;
            } else {
              const conversion = getBestConversion(returnTypes);
              if (conversion && !conversion.hasImplicitConversions) {
                returnType = conversion.targetType;
              }
            }

            if (!returnType) {
              throw new Error(
                `Expected function to have a single return type, got [${returnTypes.join(
                  ', ',
                )}]. Cast explicitly to the desired type.`,
              );
            }

            returnType = concretize(returnType);

            if (options.functionType === 'vertex' || options.functionType === 'fragment') {
              returnType = createIoSchema(returnType as IOData);
            }
          }
          return returnType;
        },
      });

      if (!returnType) {
        throw new Error(`Failed to determine return type`);
      }

      for (const arg of args) {
        if (arg.decoratedType instanceof AutoStruct) {
          // Only complete now that the body has been generated
          (arg.node as unknown as unknown[])[1] = typeNodeOf(arg.decoratedType.completeStruct);
        }
      }

      return { node, returnType };
    } finally {
      this._itemStateStack.pop('blockScope');
      this._itemStateStack.pop('functionScope');
    }
  }

  allocateLayoutEntry(layout: TgpuBindGroupLayout): wgsir.GroupAttributeNode {
    this.report(layoutUseProbe, layout);
    let group = layoutGroups.get(layout);
    if (!group) {
      group = [wgsir.groupKind, -1];
      layoutGroups.set(layout, group);
    }
    return group;
  }

  allocateFixedEntry(
    layoutEntry: TgpuLayoutEntry,
    resource: object,
  ): { group: wgsir.GroupAttributeNode; binding: wgsir.BindingAttributeNode } {
    const config: FixedBindingConfig = {
      layoutEntry,
      resource,
      attribute: [wgsir.bindingKind, -1],
    };
    this.report(bindingUseProbe, { binding: config, entryStage: 'none' });

    return { group: catchallGroup, binding: config.attribute };
  }

  /**
   * Gives users of the resolution context access to the probes reached during resolution. Only carries
   * the correct values once resolution is done, not to be used internally.
   */
  get rootProbes(): ProbeSets {
    return this.#topProbeFrame;
  }

  report<T>(probe: Probe<T>, payload: T): void {
    if (probe === immediateUseProbe) {
      this.#useImmediate(payload as TgpuImmediateVar);
    }
    this.#topProbeFrame.report(probe, payload);
  }

  withProbeTransform<T, R>(probe: Probe<T>, transform: (payload: T) => T, callback: () => R): R {
    return this.#topProbeFrame.withTransform(probe, transform, callback);
  }

  withShaderStage<T>(stage: ShaderStage, callback: () => T): T {
    const assignStage = (use: BindingUse): BindingUse =>
      use.entryStage === 'none' ? { ...use, entryStage: stage } : use;

    return this.withSlots([[shaderStageSlot, stage]], () =>
      this.withProbeTransform(bindingUseProbe, assignStage, callback),
    );
  }

  #reportAll(probes: ProbeSets) {
    for (const [probe, payloads] of probes.entries()) {
      for (const payload of payloads) {
        this.report(probe, payload);
      }
    }
  }

  readSlot<T>(slot: TgpuSlot<T>): T {
    const value = this._itemStateStack.readSlot(slot);

    if (value === undefined) {
      throw new MissingSlotValueError(slot);
    }

    return value;
  }

  withSlots<T>(pairs: SlotValuePair[], callback: () => T): T {
    if (pairs.length === 0) {
      return callback();
    }

    this._itemStateStack.pushSlotBindings(pairs);

    try {
      return callback();
    } finally {
      this._itemStateStack.pop('slotBinding');
    }
  }

  withVaryingLocations<T>(locations: Record<string, number>, callback: () => T): T {
    return this.withSlots([[varyingLocationsSlot, locations]], callback);
  }

  withRenamed<T>(item: object, name: string | undefined, callback: () => T): T {
    if (!name) {
      return callback();
    }
    const oldName = getName(item);
    try {
      setName(item, name);
      return callback();
    } finally {
      if (oldName) {
        setName(item, oldName);
      }
    }
  }

  unwrap<T>(eventual: Eventual<T>): T {
    if (isProviding(eventual)) {
      return this.withRenamed(eventual[$providing].inner, getName(eventual), () =>
        this.withSlots(
          eventual[$providing].pairs,
          () => this.unwrap(eventual[$providing].inner) as T,
        ),
      );
    }

    let maybeEventual = eventual;

    // Unwrapping all layers of slots.
    while (true) {
      if (isSlot(maybeEventual)) {
        maybeEventual = this.readSlot(maybeEventual);
      } else if (isLazy(maybeEventual)) {
        maybeEventual = this._getOrCompute(maybeEventual);
      } else {
        break;
      }
    }

    return maybeEventual;
  }

  /**
   * Whether every slot in the map currently has a value equal to the one recorded in it.
   */
  #slotsHaveValues(slotToValueMap: Map<TgpuSlot<unknown>, unknown>): boolean {
    for (const [slot, expectedValue] of slotToValueMap) {
      if (!slot.areEqual(this._itemStateStack.readSlot(slot), expectedValue)) {
        return false;
      }
    }
    return true;
  }

  #findCached<T>(instances: CachedResolve<T>[] | undefined): CachedResolve<T> | undefined {
    if (instances !== undefined) {
      for (const instance of instances) {
        if (this.#slotsHaveValues(instance.slotToValueMap)) {
          return instance;
        }
      }
    }
    return undefined;
  }

  /**
   * Caches `instance` of `key`. Code that logs calls the buffers of this context's log generator
   * (or holds its placeholder), so it's kept with the generator.
   */
  #store<T>(
    key: object,
    instance: CachedResolve<T>,
    shared: WeakMap<object, CachedResolve<T>[]>,
    partitions: WeakMap<LogGenerator, WeakMap<object, CachedResolve<T>[]>>,
  ): void {
    let memoized = shared;
    if (instance.probes?.get(logUseProbe).size) {
      // Looked up every time, a nested resolution may have created it in the meantime
      memoized = partitions.get(this.#logGenerator) ?? new WeakMap();
      partitions.set(this.#logGenerator, memoized);
    }
    const instances = memoized.get(key);
    if (instances === undefined) {
      memoized.set(key, [instance]);
    } else {
      instances.push(instance);
    }
  }

  /** Records that the item being generated reached `instance` */
  #reached(instance: CachedResolve): void {
    this.claimed.add(instance);
    (this.#deps ??= []).push(instance);
  }

  /** Replays the effects of `instance`, which is being reused */
  #reuse(instance: CachedResolve<unknown>): void {
    if (instance.probes) {
      this.#reportAll(instance.probes);
    }
    for (const dep of instance.deps ?? []) {
      this.#reached(dep);
    }
  }

  /**
   * Runs `compute` for an item or lazy about to be cached. What it reports and the cached items it
   * reaches are collected (and reported to the enclosing item too), so that a reuse can replay them.
   */
  #collect<T>(compute: () => T): [T, ProbeFrame, CachedResolve[] | undefined] {
    const probes = new ProbeFrame();
    const prevProbeFrame = this.#topProbeFrame;
    this.#topProbeFrame = probes;
    const prevReads = readNodesInto(probes);
    const prevDeps = this.#deps;
    this.#deps = undefined;
    try {
      return [compute(), probes, this.#deps];
    } finally {
      this.#topProbeFrame = prevProbeFrame;
      readNodesInto(prevReads);
      this.#reportAll(probes);
      this.#deps = prevDeps;
    }
  }

  /**
   * A nested flattening named `decl`, which this resolution reached (see `Claim.addRoot`). The
   * item being generated now needs it as a root, along with whatever generating it reported
   * (bindings, the immediate...), since it may be reused without whatever reached `decl` here.
   */
  addRoot(decl: wgsir.GlobalDecl): void {
    this.report(explicitRootProbe, decl);
    const instance = this.claimed.get(decl);
    if (instance) {
      this.#reuse(instance);
      this.#reached(instance);
    }
  }

  #assertNotRecursive(item: { toString(): string }): void {
    const active = this.#activeFunctionResolves.get(item);
    if (active === undefined) {
      return;
    }
    const stack = this._itemStateStack;
    for (const { layer, depth } of active) {
      let sameSpecialization = true;
      for (const slot of layer.usedSlots) {
        if (!slot.areEqual(stack.peekSlot(slot, depth), stack.peekSlot(slot))) {
          sameSpecialization = false;
          break;
        }
      }
      if (sameSpecialization) {
        throw new Error(
          `Recursive function ${item} detected. Recursion is not allowed on the GPU.`,
        );
      }
    }
  }

  _getOrCompute<T>(lazy: TgpuLazy<T>): T {
    const namespace = this.#namespaceInternal;

    this._itemStateStack.pushItem();

    try {
      const instance =
        this.#findCached(namespace.memoizedLazy.get(lazy)) ??
        this.#findCached(namespace.loggingLazy.get(this.#logGenerator)?.get(lazy));
      if (instance) {
        // e.g. a nested resolve in the computation named a declaration
        this.#reuse(instance);
        return instance.result as T;
      }

      // If we got here, no item with the given slot-to-value combo exists in cache yet
      // Getting out of codegen or simulation mode so we can execute JS normally.
      this.pushMode(new NormalState());

      let collected: [T, ProbeFrame, CachedResolve[] | undefined];
      try {
        collected = this.#collect(() => lazy[$internal].compute());
      } finally {
        this.popMode('normal');
      }
      const [result, probes, deps] = collected;
      for (const dep of deps ?? []) {
        this.#reached(dep);
      }

      // We know which slots the item used while resolving
      const slotToValueMap = new Map<TgpuSlot<unknown>, unknown>();
      for (const usedSlot of this._itemStateStack.topItem.usedSlots) {
        slotToValueMap.set(usedSlot, this._itemStateStack.readSlot(usedSlot));
      }

      this.#store(
        lazy,
        { slotToValueMap, result, probes: probes.isEmpty ? undefined : probes, deps },
        namespace.memoizedLazy,
        namespace.loggingLazy,
      );
      return result;
    } catch (err) {
      throw traced(err, lazy);
    } finally {
      this._itemStateStack.pop('item');
    }
  }

  /**
   * @param item The item whose resolution should be either retrieved from the cache (if there is a cache hit), or resolved.
   */
  _getOrInstantiate(item: object): ResolvedSnippet {
    const namespace = this.#namespaceInternal;

    this._itemStateStack.pushItem();

    // A memoized version of `item` for the current slot values, if there is one
    let cached: CachedResolve | undefined;
    const fn = isTgpuFn(item) || isShelllessImpl(item);
    try {
      cached =
        this.#findCached(namespace.memoizedResolves.get(item)) ??
        this.#findCached(namespace.loggingResolves.get(this.#logGenerator)?.get(item));
      if (cached === undefined && fn) {
        // Outside of the try below: the item didn't start generating, so it's not in the trace
        this.#assertNotRecursive(item);
      }
    } catch (err) {
      this._itemStateStack.pop('item');
      throw err;
    }

    try {
      if (cached !== undefined) {
        if (cached.probes) {
          this.#reportAll(cached.probes);
        }
        this.#reached(cached);
        return cached.result;
      }

      // If we got here, no item with the given slot-to-value combo exists in cache yet
      if (fn) {
        const active = this.#activeFunctionResolves.get(item) ?? [];
        active.push({ layer: this._itemStateStack.topItem, depth: this._itemStateStack.depth - 1 });
        this.#activeFunctionResolves.set(item, active);
      }
      let memoize = true;
      let collected: [ResolvedSnippet, ProbeFrame, CachedResolve[] | undefined];
      try {
        collected = this.#collect(() => {
          if (isData(item)) {
            assertRepresentable(this, item, this.#representableSchemas);
            // The data type is arbitrary, as we're resolving a schema
            return rsnip(typeNodeOf(item), Void, /* origin */ 'runtime');
          }
          if (isLazy(item) || isSlot(item)) {
            return this.resolve(this.unwrap(item));
          }
          if (isSelfResolvable(item)) {
            return item[$resolve](this);
          }
          if (hasTinyestMetadata(item)) {
            // Resolving a function with tinyest metadata directly means calling it with no arguments, since
            // we cannot infer the types of the arguments from a WGSL string.
            const shellless = namespace.shelllessRepo.get(item, /* no arguments */ undefined);
            if (!shellless) {
              throw new Error(
                `Couldn't resolve ${item.name}. Make sure it's a function that accepts no arguments, or call it from another TypeGPU function.`,
              );
            }

            // The shell-less function is what gets cached
            memoize = false;
            return this.resolve(shellless);
          }
          throw new TypeError(`Unresolvable internal value: ${safeStringify(item)}`);
        });
      } finally {
        if (fn) {
          this.#activeFunctionResolves.get(item)?.pop();
        }
      }
      const [result, probes, deps] = collected;

      if (!memoize) {
        for (const dep of deps ?? []) {
          this.#reached(dep);
        }
        return result;
      }

      // We know which slots the item used while resolving
      const slotToValueMap = new Map<TgpuSlot<unknown>, unknown>();
      for (const usedSlot of this._itemStateStack.topItem.usedSlots) {
        slotToValueMap.set(usedSlot, this._itemStateStack.readSlot(usedSlot));
      }

      const instance: CachedResolve = {
        slotToValueMap,
        result,
        probes: probes.isEmpty ? undefined : probes,
        deps,
      };
      this.#store(item, instance, namespace.memoizedResolves, namespace.loggingResolves);
      this.#reached(instance);

      return result;
    } catch (err) {
      throw traced(err, item);
    } finally {
      this._itemStateStack.pop('item');
    }
  }

  resolve(item: unknown, schema?: BaseData | UnknownData): ResolvedSnippet {
    if (typeof item === 'string') {
      throw new Error(
        `Strings cannot be injected into WGSL directly (tried to inject '${item}'). Look for TypeGPU APIs that cover your use-case, or resort to using tgpu['~unstable'].rawCodeSnippet for raw code injection.`,
      );
    }

    if (isProviding(item)) {
      return this.withRenamed(item[$providing].inner, getName(item), () =>
        this.withSlots(item[$providing].pairs, () => this.resolve(item[$providing].inner, schema)),
      );
    }

    if (isMarkedInternal(item) || hasTinyestMetadata(item)) {
      // Top-level resolve
      if (this._itemStateStack.itemDepth === 0) {
        try {
          this.pushMode(new CodegenState());
          return provideCtx(this, () => this._getOrInstantiate(item));
        } finally {
          this.popMode('codegen');
        }
      }

      if (isTransient(item)) {
        // A new instance for every use, so there'd be nothing to reuse
        try {
          return item[$resolve](this);
        } catch (err) {
          throw traced(err, item);
        }
      }

      return this._getOrInstantiate(item);
    }

    // This is a value that comes from the outside, maybe we can coerce it
    if (typeof item === 'number') {
      const realSchema = schema ?? numericLiteralToSnippet(item).dataType;
      invariant(realSchema !== UnknownData, 'Schema has to be known for resolving numbers');

      return this.gen.numericLiteral(item, realSchema);
    }

    if (typeof item === 'boolean') {
      return rsnip([wgsir.literalKind, wgsir.bool, item], bool, /* origin */ 'constant', false);
    }

    if (schema && isWgslArray(schema)) {
      if (!Array.isArray(item)) {
        throw new WgslTypeError(`Cannot coerce ${item} into value of type '${schema}'`);
      }

      if (schema.elementCount !== item.length) {
        throw new WgslTypeError(
          `Cannot create value of type '${schema}' from an array of length: ${item.length}`,
        );
      }

      return this.gen.typeInstantiation(
        schema,
        item.map((element) => snip(element, schema.elementType, /* origin */ 'runtime')),
      );
    }

    if (schema && isWgslStruct(schema)) {
      return this.gen.typeInstantiation(
        schema,
        Object.entries(schema.propTypes).map(([key, propType]) =>
          snip((item as Infer<typeof schema>)[key], propType, /* origin */ 'runtime'),
        ),
      );
    }

    if (item === null) {
      throw new WgslTypeError(
        `'null' is not resolvable. 'null' is only allowed in comptime checks.`,
      );
    }

    throw new WgslTypeError(
      `Value ${safeStringify(item)} is not resolvable${
        schema && schema !== UnknownData ? ` to type ${safeStringify(schema)}` : ''
      }`,
    );
  }

  resolveSnippet(snippet: Snippet): ResolvedSnippet {
    if (isResolved(snippet)) {
      return snippet;
    }
    const resolved = this.resolve(snippet.value, snippet.dataType);
    return rsnip(
      resolved.value,
      // e.g. functions are passed around as snippets of unknown type
      snippet.dataType === UnknownData ? resolved.dataType : snippet.dataType,
      snippet.origin,
      snippet.possibleSideEffects,
    );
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

  get mode(): ExecState {
    return this.#modeStack[this.#modeStack.length - 1] ?? topLevelState;
  }
}

/**
 * Throws for schemas that have an IR type node, but can't be spelled out in a shader
 * (e.g. abstract structs), or that need an extension.
 */
function assertRepresentable(ctx: ResolutionCtx, data: AnyData, checked: Set<object>): void {
  if (!checked.has(data)) {
    checkRepresentable(ctx, data, checked);
    checked.add(data);
  }
}

function checkRepresentable(ctx: ResolutionCtx, data: AnyData, checked: Set<object>): void {
  if (isLooseData(data)) {
    if (data.type === 'unstruct') {
      for (const prop of Object.values(data.propTypes)) {
        if (!isAttribute(prop)) {
          assertRepresentable(ctx, prop as AnyData, checked);
        }
      }
    } else if (data.type === 'disarray' || data.type === 'loose-decorated') {
      const inner = data.type === 'disarray' ? data.elementType : data.inner;
      if (!isAttribute(inner)) {
        assertRepresentable(ctx, inner as AnyData, checked);
      }
    }
    return;
  }

  switch (data.type) {
    case 'struct':
      if (data[$internal].isAbstruct) {
        throw new Error('Cannot resolve abstract struct types to WGSL.');
      }
      for (const prop of Object.values(data.propTypes)) {
        assertRepresentable(ctx, prop as AnyData, checked);
      }
      return;
    case 'array':
      assertRepresentable(ctx, data.elementType as AnyData, checked);
      return;
    case 'atomic':
    case 'decorated':
    case 'ptr':
      assertRepresentable(ctx, data.inner as AnyData, checked);
      return;
    case 'buffer':
      if (data.byteSize % 4 !== 0 && !ctx.enableExtensions?.includes('f16')) {
        throw new Error(
          `d.${data} needs the 'f16' extension, without it buffer sizes have to be a multiple of 4.`,
        );
      }
      return;
    case 'abstractInt':
    case 'abstractFloat':
    case 'void':
    case 'u16':
      throw new Error(`${data.type} has no representation in WGSL`);
    default:
      return;
  }
}

/**
 * The results of a WGSL resolution.
 *
 * @param code - The resolved code.
 * @param declarations - The module-scope declarations emitted by TypeGPU
 *  during this resolution, in emission order. When resolving an array without a
 *  template, `code` equals `declarations.map((d) => d.code).join('\n\n')` (unless extensions are enabled or minification is enabled).
 *  When resolving a template, the template itself is not included in `declarations`.
 *  With a shared namespace, only declarations emitted by *this* resolution are
 *  included (memoized ones are not re-emitted).
 * @param usedBindGroupLayouts - List of used `tgpu.bindGroupLayout`s.
 * @param catchall - Automatically constructed bind group for buffer usages and buffer bindings, preceded by its index.
 * @param logResources - Buffers and information about used console.logs needed to decode the raw data.
 * @param usedImmediate - The immediate variable used by the shader, if any.
 * @param module - The IR module that `code` was flattened from.
 */
export interface ResolutionResult {
  code: string;
  declarations: ResolvedDeclaration[];
  usedBindGroupLayouts: TgpuBindGroupLayout[];
  catchall: [number, TgpuBindGroup] | undefined;
  logResources: LogResources | undefined;
  usedImmediate: TgpuImmediateVar | undefined;
  module: wgsir.Module;
}

/**
 * A single module-scope declaration emitted during resolution.
 *
 * @property name - The resolved identifier the declaration declares (a fn, struct, var or const
 *   name), or `undefined` for declarations that don't declare a single identifier (e.g.
 *   `tgpu['~unstable'].declare`).
 * @property code - The WGSL code of the declaration.
 */
export type ResolvedDeclaration = FlattenedDeclaration;

export type GenerationResult = Omit<ResolutionResult, 'code' | 'declarations'>;

/**
 * The group and binding indices a link has committed to (see `core/resolve/link.ts`). A single
 * resolve starts from an empty table and throws it away. A linker keeps it, so that numbers
 * never change once code that spells them out has been handed out.
 */
export interface BindingTable {
  /** The group index of each bind group layout, and of the catch-all group (`catchallGroup`) */
  readonly groups: ReadonlyMap<TgpuBindGroupLayout | wgsir.GroupAttributeNode, number>;
  /** The binding index of each automatic binding in the catch-all group */
  readonly fixed: ReadonlyMap<FixedBindingConfig, number>;
  /** Every stage use of the automatic bindings, which decides their visibility */
  readonly uses: readonly BindingUse[];
}

/**
 * Numbers the bind groups and automatic bindings that `probes` report. Explicit `$idx` pins
 * come first, then the catch-all group, then the remaining layouts in the order they were
 * first used, each taking the lowest free index. Everything in `committed` keeps its number:
 * a pin that conflicts with a committed number throws, and nothing is committed by this
 * function (the caller keeps the returned table if what it generated is published).
 */
export function numberBindings(
  probes: ProbeSets,
  root: ExperimentalTgpuRoot | undefined,
  committed?: BindingTable,
  /** Report every committed layout and the catch-all group, not only what `probes` use */
  whole = false,
) {
  const groups = new Map(committed?.groups);
  const fixed = new Map(committed?.fixed);
  const ownUses = probes.get(bindingUseProbe);
  const uses = committed ? [...committed.uses, ...ownUses] : [...ownUses];
  const usedLayouts = probes.get(layoutUseProbe);
  const taken = new Set(groups.values());

  for (const layout of usedLayouts) {
    if (layout.index === undefined || groups.has(layout)) {
      continue;
    }
    if (taken.has(layout.index)) {
      let other: unknown;
      for (const [key, idx] of groups) if (idx === layout.index) other = key;
      throw new Error(
        other === catchallGroup || committed?.groups.has(other as TgpuBindGroupLayout)
          ? `Bind group layout '${getName(layout) ?? '<unnamed>'}' has the group index ${layout.index} (set with '.$idx()'), which was already given to ${other === catchallGroup ? 'the automatic catch-all group' : `'${getName(other) ?? '<unnamed>'}'`} by earlier code of this link.`
          : `Bind group layouts '${getName(other) ?? '<unnamed>'}' and '${getName(layout) ?? '<unnamed>'}' are both used by the shader, and both have the group index ${layout.index} (set with '.$idx()').`,
      );
    }
    groups.set(layout, layout.index);
    taken.add(layout.index);
  }

  let next = 0;
  const nextFree = () => {
    while (taken.has(next)) next++;
    taken.add(next);
    return next;
  };

  for (const use of ownUses) {
    if (!fixed.has(use.binding)) fixed.set(use.binding, fixed.size);
  }
  // Retrieving the catch-all binding index first, because it's inherently
  // the least swapped bind group (fixed and cannot be swapped).
  if (fixed.size > 0 && !groups.has(catchallGroup)) {
    groups.set(catchallGroup, nextFree());
  }
  for (const layout of usedLayouts) {
    if (!groups.has(layout)) groups.set(layout, nextFree());
  }

  // Bind group indices are only known now. The attributes of the variables stay as they are
  // (the variables are cached, and can be shared with other modules), the module maps them
  // to their indices instead.
  const bindings = new Map<wgsir.GroupAttributeNode | wgsir.BindingAttributeNode, number>();
  for (const [key, idx] of groups) {
    bindings.set(
      key === catchallGroup
        ? catchallGroup
        : (layoutGroups.get(key as TgpuBindGroupLayout) as wgsir.GroupAttributeNode),
      idx,
    );
  }
  for (const [binding, idx] of fixed) bindings.set(binding.attribute, idx);

  const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
  let catchall: [number, TgpuBindGroup] | undefined;
  const catchallIdx = groups.get(catchallGroup);
  if (catchallIdx !== undefined && (whole || ownUses.size > 0 || !committed)) {
    const catchallLayout = bindGroupLayout(
      Object.fromEntries(
        [...fixed].map(([binding, idx]) => [String(idx), layoutEntryForUses(binding, uses)]),
      ),
    );
    usedBindGroupLayouts[catchallIdx] = catchallLayout;
    catchall = [
      catchallIdx,
      new TgpuBindGroupImpl(
        // Undefined only in rootless `tgpu.resolve()`, where the group is never unwrapped
        root as ExperimentalTgpuRoot,
        catchallLayout,
        Object.fromEntries(
          // oxlint-disable-next-line typescript/no-explicit-any -- it's fine
          [...fixed].map(([binding, idx]) => [String(idx), binding.resource] as [string, any]),
        ),
      ),
    ];
  }
  for (const [layout, idx] of groups) {
    if (layout !== catchallGroup && (whole || usedLayouts.has(layout as TgpuBindGroupLayout))) {
      usedBindGroupLayouts[idx] = layout as TgpuBindGroupLayout;
    }
  }

  return { bindings, usedBindGroupLayouts, catchall, table: { groups, fixed, uses } };
}

/**
 * Generates the IR module of `item`, without flattening it.
 */
export function generate(item: Wgsl, options: ResolutionCtxImplOptions): GenerationResult {
  const { table: _, ...result } = generateWith(item, options);
  return result;
}

/** {@link generate}, numbering bindings on top of `committed`, see {@link numberBindings} */
export function generateWith(
  item: Wgsl,
  options: ResolutionCtxImplOptions,
  committed?: BindingTable,
): GenerationResult & { table: BindingTable } {
  const ctx = new ResolutionCtxImpl(options);
  const flattenState = options.namespace[$internal].flattenState;
  const claim: Claim = {
    decls: ctx.claimed,
    // Reported in the frame of the item being generated, so that it's replayed with it
    addRoot: (decl) => ctx.addRoot(decl),
  };
  flattenState.claims.push(claim);
  // A resolution can be nested in another one, whose frame stays the same
  const outerReads = readNodesInto(ctx.rootProbes as ProbeFrame);
  let snippet: ResolvedSnippet;
  try {
    snippet = options.config
      ? ctx.withSlots(options.config(new ConfigurableImpl([])).bindings, () => ctx.resolve(item))
      : ctx.resolve(item);
    // Cached items don't read the schemas they use again, their probes do it for them: reading a
    // node in a new resolution refreshes its name hint
    for (const schema of ctx.rootProbes.get(schemaReadProbe)) {
      wgsir.nodeOf(schema);
    }
  } finally {
    flattenState.claims.splice(flattenState.claims.indexOf(claim), 1);
    readNodesInto(outerReads);
  }

  const { bindings, usedBindGroupLayouts, catchall, table } = numberBindings(
    ctx.rootProbes,
    options.root,
    committed,
  );

  const module: wgsir.Module = {
    ...moduleOf(
      snippet.value,
      options.enableExtensions ?? [],
      // Includes what the output of a nested resolution refers to
      ctx.rootProbes.get(explicitRootProbe),
    ),
    bindings,
  };
  return {
    module: options.target?.lowerRaw?.(module, flattenState) ?? module,
    usedBindGroupLayouts,
    catchall,
    logResources: ctx.logResources,
    usedImmediate: ctx.usedImmediate,
    table,
  };
}

export function resolve(item: Wgsl, options: ResolutionCtxImplOptions): ResolutionResult {
  const generated = generate(item, options);
  const target = options.target ?? wgslTarget;
  const flattened = target.flatten(generated.module, options.namespace[$internal].flattenState);

  let code = flattened.code;
  let declarations = flattened.declarations;
  if (options.minify) {
    code = minify(code);
    // TODO(#2804): remove this workaround
    declarations = declarations.map((entry) => ({ ...entry, code: minify(entry.code) }));
  }

  return { ...generated, code, declarations };
}
