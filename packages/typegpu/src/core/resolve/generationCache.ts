import type { ResolvedSnippet } from '../../data/snippet.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { TgpuSlot } from '../slot/slotTypes.ts';
import type { LogGenerator } from '../../tgsl/consoleLog/types.ts';
import type * as wgsir from '../../wgsir/index.ts';

/** Explicit inclusions have to survive even if the caller folds away the entire call. */
export type Dependency = CachedResolve | { readonly root: wgsir.GlobalDecl };

export interface CachedResolve<T = ResolvedSnippet> {
  readonly slotToValueMap: Map<TgpuSlot<unknown>, unknown>;
  readonly result: T;
  /** Direct generation edges, including calls absent from the final expression. */
  readonly deps?: readonly Dependency[] | undefined;
}

class Memo {
  readonly memoizedResolves = new WeakMap<object, CachedResolve[]>();
  readonly memoizedLazy = new WeakMap<object, CachedResolve<unknown>[]>();
}

// Ordinary specializations can cross the boundary between a pipeline and a
// rootless nested resolve. Only code that read the logger needs a partition.
export class GenerationCache extends Memo {
  readonly shelllessRepo = new ShelllessRepository();
  // Most sessions have no forced inclusions. Skip walking the generation
  // graph until a declare or nested claim has actually created an edge.
  hasInclusions = false;
  readonly loggers = new WeakMap<object, LogGenerator>();
  readonly partitions = new WeakMap<LogGenerator, Memo>();

  forLogger(logger: LogGenerator): Memo {
    let memo = this.partitions.get(logger);
    if (!memo) {
      memo = new Memo();
      this.partitions.set(logger, memo);
    }
    return memo;
  }
}

const globalCache = new WeakMap<object, GenerationCache>();
export function cacheFor(key: object): GenerationCache {
  let cache = globalCache.get(key);
  if (!cache) {
    cache = new GenerationCache();
    globalCache.set(key, cache);
  }
  return cache;
}
