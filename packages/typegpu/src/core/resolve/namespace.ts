import type { ResolvedSnippet } from '../../data/snippet.ts';
import { $internal } from '../../shared/symbols.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { InstanceMap } from '../slot/slotScope.ts';
import type { TgpuLazy } from '../slot/slotTypes.ts';
import type { ProbeSets } from './probe.ts';

/**
 * A resolved item, along with the probes reached while resolving it,
 * which get reported again whenever the instance is reused.
 */
export type ResolvedInstance = { snippet: ResolvedSnippet; probes?: ProbeSets | undefined };

export interface NamespaceInternal {
  /**
   * Global identifiers taken by resolved items. Reserved WGSL words are checked separately,
   * so that creating a namespace doesn't have to copy them.
   */
  readonly takenGlobalIdentifiers: Set<string>;
  readonly shelllessRepo: ShelllessRepository;
  readonly strategy: 'random' | 'strict';

  // InstanceMap is a WeakMap, because if the item does not exist anymore,
  // apart from this map, there is no way to access its instances anyway.
  resolvedInstances: InstanceMap<object, ResolvedInstance>;
  lazyInstances: InstanceMap<TgpuLazy<unknown>, unknown>;
}

export interface Namespace {
  readonly [$internal]: NamespaceInternal;
}

class NamespaceImpl implements Namespace {
  readonly [$internal]: NamespaceInternal;

  constructor(strategy: 'random' | 'strict') {
    this[$internal] = {
      strategy,
      takenGlobalIdentifiers: new Set(),
      shelllessRepo: new ShelllessRepository(),
      resolvedInstances: new WeakMap(),
      lazyInstances: new WeakMap(),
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
