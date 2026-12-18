import { rawFunction } from '../../tgsl/gen/raw.ts';
import type { AnyData } from '../../data/dataTypes.ts';
import * as ir from '../../wgsir/index.ts';
import type { Signature } from '../../wgsir/typing.ts';
import { schemaCallWrapper } from '../../data/schemaCallWrapper.ts';
import { schemasEqualNominally } from '../../data/schemasEqual.ts';
import { type BaseData, type U32, Void } from '../../data/wgslTypes.ts';
import { ExecutionError } from '../../errors.ts';
import { provideInsideTgpuFn } from '../../execMode.ts';
import type { TgpuNamable } from '../../shared/meta.ts';
import { getName, setName } from '../../shared/meta.ts';
import { isMarkedInternal } from '../../shared/symbols.ts';
import type { InferGPU } from '../../shared/repr.ts';
import { $getNameForward, $internal, $providing, $resolve } from '../../shared/symbols.ts';
import type { Prettify } from '../../shared/utilityTypes.ts';
import type { DualFn, ResolutionCtx, ResolvedNode, SelfResolvable } from '../../types.ts';
import {
  isAccessor,
  isMutableAccessor,
  type Providing,
  type SlotValuePair,
  type TgpuAccessor,
  type TgpuMutableAccessor,
  type TgpuSlot,
} from '../slot/slotTypes.ts';
import { dualImpl } from './dualImpl.ts';
import { createFnCore, type FnCore } from './fnCore.ts';
import { isGenericFn } from './fnTypes.ts';
import type {
  AnyFn,
  Implementation,
  InferArgs,
  InferImplSchema,
  InheritArgNames,
} from './fnTypes.ts';
import { stripTemplate } from './templateUtils.ts';
import { comptime } from './comptime.ts';
import { ConfigurableImpl } from '../root/configurableImpl.ts';
import type { Configurable, Withable } from '../root/rootTypes.ts';

// ----------
// Public API
// ----------

/**
 * Describes a function signature (its arguments and return type)
 */
type TgpuFnShellHeader<Args extends BaseData[], Return extends BaseData> = {
  readonly [$internal]: true;
  readonly argTypes: Args;
  readonly returnType: Return;
};

/**
 * Describes a function signature (its arguments and return type).
 * Allows creating tgpu functions by calling this shell
 * and passing the implementation (as WGSL string or JS function) as the argument.
 * An already shelled function is reused when its argument and return schemas match.
 */
export type TgpuFnShell<Args extends BaseData[], Return extends BaseData> = TgpuFnShellHeader<
  Args,
  Return
> &
  (<T extends (...args: InferArgs<Args>) => InferGPU<Return>>(
    implementation: T,
  ) => TgpuFn<Prettify<InheritArgNames<(...args: Args) => Return, T>>['result']>) &
  ((implementation: string) => TgpuFn<(...args: Args) => Return>) &
  ((strings: TemplateStringsArray, ...values: unknown[]) => TgpuFn<(...args: Args) => Return>);

interface TgpuFnBase<ImplSchema extends AnyFn> extends TgpuNamable, Withable<TgpuFn<ImplSchema>> {
  [$internal]: {
    implementation: Implementation<ImplSchema>;
  };
  readonly resourceType: 'function';
  readonly shell: TgpuFnShellHeader<
    Parameters<ImplSchema>,
    Extract<ReturnType<ImplSchema>, BaseData>
  >;
  readonly [$providing]?: Providing | undefined;

  $uses(dependencyMap: Record<string, unknown>): this;

  /**
   * Applies a configuration transform to the slots and accessors this function reads,
   * as `root.pipe` does to a pipeline's.
   */
  pipe(transform: (cfg: Configurable) => Configurable): TgpuFn<ImplSchema>;
}

// oxlint-disable-next-line typescript/no-explicit-any -- the widest type requires `any`
export type TgpuFn<ImplSchema extends AnyFn = (...args: any[]) => any> = DualFn<
  InferImplSchema<ImplSchema>
> &
  TgpuFnBase<ImplSchema>;

/**
 * A function wrapper that allows providing slot and accessor overrides for shellless functions
 */
export interface TgpuGenericFn<T extends AnyFn> extends TgpuNamable, Withable<TgpuGenericFn<T>> {
  readonly [$internal]: {
    inner: T;
  };
  readonly [$providing]?: Providing | undefined;
  readonly resourceType: 'generic-function';

  /**
   * Applies a configuration transform to the slots and accessors this function reads,
   * as `root.pipe` does to a pipeline's.
   */
  pipe(transform: (cfg: Configurable) => Configurable): TgpuGenericFn<T>;

  (...args: Parameters<T>): ReturnType<T>;
}

export function fn<Args extends BaseData[] | []>(
  argTypes: Args,
  returnType?: undefined,
): TgpuFnShell<Args, Void>;

export function fn<Args extends BaseData[] | [], Return extends BaseData>(
  argTypes: Args,
  returnType: Return,
): TgpuFnShell<Args, Return>;

export function fn<T extends AnyFn>(inner: T): TgpuGenericFn<T>;

/*#__NO_SIDE_EFFECTS__*/
export function fn<Args extends BaseData[] | [], Return extends BaseData = Void>(
  argTypesOrCallback: Args | AnyFn,
  returnType?: Return,
): TgpuFnShell<Args, Return> | TgpuGenericFn<AnyFn> {
  if (typeof argTypesOrCallback === 'function') {
    return createGenericFn(argTypesOrCallback, []);
  }

  const argTypes = argTypesOrCallback;
  const shell: TgpuFnShellHeader<Args, Return> = {
    [$internal]: true,
    argTypes,
    returnType: returnType ?? (Void as unknown as Return),
  };

  const call = (arg: Implementation | TemplateStringsArray, ...values: unknown[]) =>
    createFn(shell as unknown as TgpuFnShellHeader<never[], never>, stripTemplate(arg, ...values));

  return Object.assign(call, shell) as unknown as TgpuFnShell<Args, Return>;
}

export function isTgpuFn<Args extends BaseData[] | [], Return extends BaseData>(
  value: unknown,
): value is TgpuFn<(...args: Args) => Return> {
  return (
    (value as TgpuFn<(...args: Args) => Return>)?.resourceType === 'function' &&
    isMarkedInternal(value)
  );
}

// --------------
// Implementation
// --------------

/** The shell's signature on type nodes, for the typed-call choke point */
function signatureOf(shell: TgpuFnShellHeader<BaseData[], BaseData>): Signature {
  return {
    argTypes: shell.argTypes.map((schema) => ir.nodeOf(schema) as ir.TypeNode),
    returnType: ir.nodeOf(shell.returnType) as ir.TypeNode,
  };
}

function stringifyPair([slot, value]: SlotValuePair): string {
  return `${getName(slot) ?? '<unnamed>'}=${value}`;
}

function bindingsOf(transform: (cfg: Configurable) => Configurable): SlotValuePair[] {
  return transform(new ConfigurableImpl([])).bindings;
}

/** Shared by the public function shell and the fixed signature of guarded callbacks. */
function prepareImplementation<T extends AnyFn | string>(
  shell: TgpuFnShellHeader<BaseData[], BaseData>,
  input: T,
  equal: (a: AnyData, b: AnyData) => boolean,
): { existing: TgpuFn } | { implementation: T; pairs?: SlotValuePair[] | undefined } {
  if (isTgpuFn(input)) {
    const inner = input.shell;
    if (
      !equal(inner.returnType as AnyData, shell.returnType as AnyData) ||
      inner.argTypes.length !== shell.argTypes.length ||
      !shell.argTypes.every((type, i) => equal(type as AnyData, inner.argTypes[i] as AnyData))
    ) {
      throw new Error('Cannot wrap a shelled function with a different signature');
    }
    return { existing: input };
  }
  if (isGenericFn(input)) {
    return { implementation: input[$internal].inner as T, pairs: input[$providing]?.pairs };
  }
  return { implementation: input };
}

function resolvableFn(shell: TgpuFnShellHeader<BaseData[], BaseData>, core: FnCore) {
  return {
    [$getNameForward]: core,
    [$resolve](ctx: ResolutionCtx): ir.FnDecl | ir.RawDecl {
      return core.resolve(ctx, { argSchemas: shell.argTypes, returnType: shell.returnType });
    },
  };
}

/**
 * The guard references this declaration by name in its raw WGSL body.
 * Leave CPU execution, typed calls and the public binding methods to tgpu.fn.
 */
export function INTERNAL_createCallback(
  argTypes: [U32, U32, U32],
  callback: (...args: number[]) => void,
) {
  const shell = { [$internal]: true, argTypes, returnType: Void } as const;
  // For u32 and void, nominal equality is just equality of the type tags.
  const prepared = prepareImplementation(shell, callback, (a, b) => a.type === b.type);
  if ('existing' in prepared) return prepared.existing;
  const { implementation, pairs } = prepared;

  const core = createFnCore(implementation, 'normal');
  const inner = {
    [$internal]: true,
    ...resolvableFn(shell, core),
    toString: () => `fn:${getName(core) ?? '<unnamed>'}`,
  };
  if (!pairs?.length) return inner;

  const bound = { [$providing]: { inner, pairs } };
  const name = getName(inner);
  if (name) setName(bound, name);
  return bound;
}

function createFn<ImplSchema extends AnyFn, Impl extends Implementation<ImplSchema>>(
  shell: TgpuFnShellHeader<Parameters<ImplSchema>, Extract<ReturnType<ImplSchema>, BaseData>>,
  input: Impl,
): TgpuFn<ImplSchema> {
  const prepared = prepareImplementation(shell, input, schemasEqualNominally);
  if ('existing' in prepared) return prepared.existing as TgpuFn<ImplSchema>;
  const { implementation, pairs } = prepared;

  type This = TgpuFnBase<ImplSchema> & SelfResolvable & { [$getNameForward]: FnCore };
  const core = createFnCore(implementation, 'normal', rawFunction);

  const fnBase = {
    shell,
    resourceType: 'function' as const,
    [$internal]: { implementation },

    $uses(newExternals: Record<string, unknown>) {
      core.setExternals('userProvided', newExternals);
      return this;
    },

    ...resolvableFn(shell, core),
    $name(label: string): This {
      setName(this, label);
      return this;
    },

    with: comptime(
      (
        slot: TgpuSlot<unknown> | TgpuAccessor | TgpuMutableAccessor,
        value: unknown,
      ): TgpuFn<ImplSchema> => {
        const s = isAccessor(slot) || isMutableAccessor(slot) ? slot.slot : slot;
        return createBoundFunction(fn, [[s, value]]);
      },
    ) as TgpuFn['with'],

    pipe: comptime(
      (transform: (cfg: Configurable) => Configurable): TgpuFn<ImplSchema> =>
        createBoundFunction(fn, bindingsOf(transform)),
    ) as TgpuFn['pipe'],
  } as This;

  const call = dualImpl<InferImplSchema<ImplSchema>>({
    name: undefined, // the name is forwarded to the core anyway
    noComptime: true,
    get signature() {
      return signatureOf(shell);
    },
    normalImpl: (...args) =>
      provideInsideTgpuFn(() => {
        try {
          if (typeof implementation === 'string') {
            throw new Error('Cannot execute on the CPU functions constructed with raw WGSL');
          }

          const castAndCopiedArgs = args.map((arg, index) =>
            schemaCallWrapper(shell.argTypes[index] as unknown as BaseData, arg),
          ) as InferArgs<Parameters<ImplSchema>>;

          const result = implementation(...castAndCopiedArgs);
          // Casting the result to the appropriate schema
          return schemaCallWrapper(shell.returnType, result);
        } catch (err) {
          if (err instanceof ExecutionError) {
            throw err.appendToTrace(fn);
          }
          throw new ExecutionError(err, [fn]);
        }
      }),
    codegenImpl: (ctx, args, returnType) => [
      ir.callKind,
      returnType,
      ctx.resolve(fn) as ir.FnDecl | ir.RawDecl,
      args,
    ],
    sideEffects: true,
  });

  const fn = Object.assign(call, fnBase) as TgpuFn<ImplSchema>;

  Object.defineProperty(fn, 'toString', {
    value() {
      return `fn:${getName(core) ?? '<unnamed>'}`;
    },
  });

  if (pairs?.length) {
    return createBoundFunction(fn, pairs);
  }
  return fn;
}

function createBoundFunction<ImplSchema extends AnyFn>(
  innerFn: TgpuFn<ImplSchema>,
  pairs: SlotValuePair[],
): TgpuFn<ImplSchema> {
  type This = TgpuFnBase<ImplSchema>;

  const fnBase: This = {
    resourceType: 'function',
    shell: innerFn.shell,
    [$internal]: { implementation: innerFn[$internal].implementation },
    [$providing]: { inner: innerFn, pairs },

    $uses(newExternals) {
      innerFn.$uses(newExternals);
      return this;
    },

    $name(label: string): This {
      setName(this, label);
      return this;
    },

    with: comptime(
      (
        slot: TgpuSlot<unknown> | TgpuAccessor | TgpuMutableAccessor,
        value: unknown,
      ): TgpuFn<ImplSchema> => {
        const s = isAccessor(slot) || isMutableAccessor(slot) ? slot.slot : slot;
        return createBoundFunction(innerFn, [...pairs, [s, value]]);
      },
    ),

    pipe: comptime(
      (transform: (cfg: Configurable) => Configurable): TgpuFn<ImplSchema> =>
        createBoundFunction(innerFn, [...pairs, ...bindingsOf(transform)]),
    ),
  };

  const call = dualImpl<InferImplSchema<ImplSchema>>({
    name: undefined, // setting name here would override autonaming
    noComptime: true,
    get signature() {
      return signatureOf(innerFn.shell);
    },
    normalImpl: innerFn,
    codegenImpl: (ctx, args, returnType) => [
      ir.callKind,
      returnType,
      ctx.resolve(fn) as ir.FnDecl | ir.RawDecl,
      args,
    ],
    sideEffects: true,
  });

  const fn = Object.assign(call, fnBase) as TgpuFn<ImplSchema>;

  Object.defineProperty(fn, 'toString', {
    value() {
      const fnLabel = getName(this) ?? '<unnamed>';

      return `fn:${fnLabel}[${pairs.map(stringifyPair).join(', ')}]`;
    },
  });

  const innerName = getName(innerFn);
  if (innerName) {
    setName(fn, innerName);
  }

  return fn;
}

function createGenericFn<T extends AnyFn>(inner: T, pairs: SlotValuePair[]): TgpuGenericFn<T> {
  const fnBase = {
    [$internal]: { inner },
    resourceType: 'generic-function' as const,
    [$providing]: pairs.length > 0 ? { inner, pairs } : undefined,

    $name(label: string): TgpuGenericFn<T> {
      setName(this, label);
      // Giving `inner` a name if it doesn't have one
      if (!getName(inner)) {
        setName(inner, label);
      }
      return this as TgpuGenericFn<T> & SelfResolvable;
    },

    [$resolve](ctx: ResolutionCtx): ResolvedNode {
      return ctx.withSlots(pairs, () => ctx.resolve(inner));
    },

    with: comptime(
      (
        slot: TgpuSlot<unknown> | TgpuAccessor | TgpuMutableAccessor,
        value: unknown,
      ): TgpuGenericFn<T> => {
        const s = isAccessor(slot) || isMutableAccessor(slot) ? slot.slot : slot;
        return createGenericFn(inner, [...pairs, [s, value]]);
      },
    ) as TgpuGenericFn<T>['with'],

    pipe: comptime(
      (transform: (cfg: Configurable) => Configurable): TgpuGenericFn<T> =>
        createGenericFn(inner, [...pairs, ...bindingsOf(transform)]),
    ) as TgpuGenericFn<T>['pipe'],
  };

  const call = (...args: Parameters<T>): ReturnType<T> => {
    return inner(...args) as ReturnType<T>;
  };

  const genericFn = Object.assign(call, fnBase) as unknown as TgpuGenericFn<T>;

  // Inheriting name from `inner`, if it exists
  const innerName = getName(inner);
  if (innerName) {
    setName(genericFn, innerName);
  }

  Object.defineProperty(genericFn, 'toString', {
    value() {
      const fnLabel = getName(genericFn) ?? '<unnamed>';
      if (pairs.length > 0) {
        return `fn*:${fnLabel}[${pairs.map(stringifyPair).join(', ')}]`;
      }
      return `fn*:${fnLabel}`;
    },
  });
  return genericFn;
}
