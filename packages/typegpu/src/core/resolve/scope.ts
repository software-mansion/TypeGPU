import { $internal } from '../../shared/symbols.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { Namespace, NamespaceInternal } from './namespace.ts';

/**
 * What a single resolution needs from a namespace: its caches, and the naming strategy of a fresh
 * flatten state. A `tgpu.resolve` without a namespace of the user's, and every pipeline, gets a new
 * one. Names are not shared (`sharedNames` is undefined), so flattening uses a throwaway state.
 */
export function generationScope(strategy: 'random' | 'strict'): Namespace {
  const scope: NamespaceInternal = {
    strategy,
    sharedNames: undefined,
    shelllessRepo: new ShelllessRepository(),
    memoizedResolves: new WeakMap(),
    loggingResolves: new WeakMap(),
    memoizedLazy: new WeakMap(),
    logGenerators: new WeakMap(),
  };
  return { [$internal]: scope };
}
