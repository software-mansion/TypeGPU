import type { ResolvedSnippet } from '../../data/snippet.ts';
import { $internal } from '../../shared/symbols.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { TgpuLazy, TgpuSlot } from '../slot/slotTypes.ts';
import type { ProbeSets } from './probe.ts';
import type { LogGenerator } from '../../tgsl/consoleLog/types.ts';
import { createFlattenState, type FlattenState } from '../../wgsir/target.ts';

type SlotToValueMap = Map<TgpuSlot<unknown>, unknown>;

export interface NamespaceInternal {
  /**
   * Names handed out by flattening, shared by every module flattened in this namespace, so that
   * identifiers never clash and declarations aren't emitted twice.
   */
  readonly flattenState: FlattenState;
  readonly shelllessRepo: ShelllessRepository;
  readonly strategy: 'random' | 'strict';
  /** One per root, see `LogGeneratorImpl` */
  readonly logGenerators: WeakMap<object, LogGenerator>;

  memoizedResolves: WeakMap<
    // WeakMap because if the item does not exist anymore,
    // apart from this map, there is no way to access the cached value anyway.
    object,
    { slotToValueMap: SlotToValueMap; result: ResolvedSnippet; probes?: ProbeSets | undefined }[]
  >;

  memoizedLazy: WeakMap<
    // WeakMap because if the "lazy" does not exist anymore,
    // apart from this map, there is no way to access the cached value anyway.
    TgpuLazy<unknown>,
    { slotToValueMap: SlotToValueMap; result: unknown }[]
  >;
}

export interface Namespace {
  readonly [$internal]: NamespaceInternal;
}

class NamespaceImpl implements Namespace {
  readonly [$internal]: NamespaceInternal;

  constructor(strategy: 'random' | 'strict') {
    this[$internal] = {
      strategy,
      flattenState: createFlattenState(strategy),
      shelllessRepo: new ShelllessRepository(),
      memoizedResolves: new WeakMap(),
      memoizedLazy: new WeakMap(),
      logGenerators: new WeakMap(),
    };
  }
}

export interface NamespaceOptions {
  names?: 'random' | 'strict' | undefined;
}

export function namespace(options?: NamespaceOptions): Namespace {
  const { names = 'strict' } = options ?? {};

  return new NamespaceImpl(names);
}
