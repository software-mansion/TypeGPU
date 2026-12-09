import type { ResolvedSnippet } from '../../data/snippet.ts';
import { $internal } from '../../shared/symbols.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { TgpuLazy, TgpuSlot } from '../slot/slotTypes.ts';
import type { ProbeSets } from './probe.ts';
import type { ExternalDefinition } from './externalDefinitions.ts';

type SlotToValueMap = Map<TgpuSlot<unknown>, unknown>;

export interface NamespaceInternal {
  /**
   * Global identifiers taken by resolved items. Reserved WGSL words are checked separately,
   * so that creating a namespace doesn't have to copy them.
   */
  readonly takenGlobalIdentifiers: Set<string>;
  readonly shelllessRepo: ShelllessRepository;
  readonly strategy: 'random' | 'strict';
  /**
   * External definitions passed when creating the namespace. They get registered by
   * every resolution that uses the namespace.
   */
  readonly declaredExternalDefinitions: readonly ExternalDefinition[];
  /**
   * External definitions registered so far, mapped to the identifier they claimed.
   * Their identifiers are also present in `takenGlobalIdentifiers`.
   */
  readonly externalDefinitions: Map<object, string>;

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

  constructor(strategy: 'random' | 'strict', externalDefinitions: readonly ExternalDefinition[]) {
    this[$internal] = {
      strategy,
      takenGlobalIdentifiers: new Set(),
      shelllessRepo: new ShelllessRepository(),
      declaredExternalDefinitions: externalDefinitions,
      externalDefinitions: new Map(),
      memoizedResolves: new WeakMap(),
      memoizedLazy: new WeakMap(),
    };
  }
}

export interface NamespaceOptions {
  names?: 'random' | 'strict' | undefined;
  /**
   * Resources defined by the environment the generated code gets embedded into, for every
   * resolution that uses this namespace. See `TgpuResolveOptions.externalDefinitions`.
   */
  externalDefinitions?: readonly ExternalDefinition[] | undefined;
}

export function namespace(options?: NamespaceOptions): Namespace {
  const { names = 'strict', externalDefinitions = [] } = options ?? {};

  return new NamespaceImpl(names, externalDefinitions);
}
