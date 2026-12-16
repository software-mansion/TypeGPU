import type { ResolvedSnippet } from '../../data/snippet.ts';
import { $internal } from '../../shared/symbols.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { TgpuSlot } from '../slot/slotTypes.ts';
import type { ProbeSets } from './probe.ts';
import type { LogGenerator } from '../../tgsl/consoleLog/types.ts';
import { createFlattenState, type FlattenState } from '../../wgsir/target.ts';

type SlotToValueMap = Map<TgpuSlot<unknown>, unknown>;

/**
 * What an item (or a lazy) resolved to for some slot values, reused by later resolutions of the
 * namespace
 */
export interface CachedResolve<T = ResolvedSnippet> {
  readonly slotToValueMap: SlotToValueMap;
  readonly result: T;
  /** The effects of its generation, replayed whenever it's reused */
  readonly probes?: ProbeSets | undefined;
  /**
   * The cached items its generation reached directly (reused or generated). A resolution that
   * reuses this one has reached all of them too, see `FlattenState.claims`.
   */
  readonly deps?: readonly CachedResolve[] | undefined;
}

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
    CachedResolve[]
  >;
  /**
   * Cached items whose code logs, per log generator. Such code calls the generator's buffers
   * (and holds its root), so it's only reused by resolutions with the same generator, and it
   * goes away with the generator even if the item outlives it.
   */
  readonly loggingResolves: WeakMap<LogGenerator, WeakMap<object, CachedResolve[]>>;

  memoizedLazy: WeakMap<
    // WeakMap because if the "lazy" does not exist anymore,
    // apart from this map, there is no way to access the cached value anyway.
    object,
    CachedResolve<unknown>[]
  >;
  /**
   * Like `loggingResolves`, for lazies whose computation reached code that logs (a nested
   * resolution named a declaration this one had generated with its generator)
   */
  readonly loggingLazy: WeakMap<LogGenerator, WeakMap<object, CachedResolve<unknown>[]>>;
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
      loggingResolves: new WeakMap(),
      memoizedLazy: new WeakMap(),
      loggingLazy: new WeakMap(),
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
