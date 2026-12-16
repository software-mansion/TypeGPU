import type { ResolvedSnippet } from '../../data/snippet.ts';
import { $internal } from '../../shared/symbols.ts';
import type { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { TgpuSlot } from '../slot/slotTypes.ts';
import type { ProbeSets } from './probe.ts';
import type { LogGenerator } from '../../tgsl/consoleLog/types.ts';
import type { FlattenState } from '../../wgsir/target.ts';
import { generationScope } from './scope.ts';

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
}

/**
 * Names shared by every resolution of a linker (or of a `tgpu['~unstable'].namespace()`), so that
 * identifiers never clash and a declaration is spelled the same way everywhere. A resolution that
 * starts while another one is generating (e.g. from a callback of the host) completes and commits
 * first.
 */
export interface SharedNames {
  /** What successful flattenings committed. Lowering reads and annotates it. */
  readonly state: FlattenState;
  /**
   * A state for one flattening, which reads through to `state` and keeps its own changes until
   * `commit`. A failed flattening is simply dropped, so flattening again (e.g. after fixing what
   * made it throw) gives the same names as a first attempt would have.
   */
  begin(): { readonly state: FlattenState; commit(): void };
}

export interface NamespaceInternal {
  readonly strategy: 'random' | 'strict';
  /** Only in a namespace of the user's, see `SharedNames` */
  readonly sharedNames: SharedNames | undefined;
  readonly shelllessRepo: ShelllessRepository;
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
}

export interface Namespace {
  readonly [$internal]: NamespaceInternal;
}

function sharedNames(strategy: 'random' | 'strict'): SharedNames {
  const state = {
    strategy,
    takenGlobalNames: new Set<string>(),
    names: new WeakMap<object, string>(),
  } satisfies FlattenState as FlattenState & {
    takenGlobalNames: Set<string>;
    names: WeakMap<object, string>;
  };
  return {
    state,
    begin() {
      const taken = new Set<string>();
      const names = new Map<object, string>();
      const enabled = new Set<string>();
      // What a target keeps for itself (the helpers of GLSL) is staged like the names are
      const data = new Map<unknown, unknown>();
      const targetData = {
        get: (key: unknown) => (data.has(key) ? data.get(key) : state.targetData?.get(key)),
        has: (key: unknown) => data.has(key) || !!state.targetData?.has(key),
        set: (key: unknown, value: unknown) => data.set(key, value),
      } as Map<unknown, unknown>;
      return {
        state: {
          strategy,
          takenGlobalNames: {
            has: (name) => taken.has(name) || state.takenGlobalNames.has(name),
            add: (name) => taken.add(name),
          },
          names: {
            get: (decl) => names.get(decl) ?? state.names.get(decl),
            has: (decl) => names.has(decl) || state.names.has(decl),
            set: (decl, name) => names.set(decl, name),
          },
          enabled: {
            has: (extension) => enabled.has(extension) || !!state.enabled?.has(extension),
            add: (extension) => enabled.add(extension),
          },
          scope: state,
          // Set by lowering (during generation, before flattening begins)
          ...(state.lowered && { lowered: state.lowered }),
          aliasName: state.aliasName,
          targetData,
        },
        commit() {
          for (const name of taken) state.takenGlobalNames.add(name);
          for (const [decl, name] of names) state.names.set(decl, name);
          for (const extension of enabled) (state.enabled ??= new Set()).add(extension);
          for (const [key, value] of data) (state.targetData ??= new Map()).set(key, value);
        },
      };
    },
  };
}

export interface NamespaceOptions {
  names?: 'random' | 'strict' | undefined;
}

/**
 * @deprecated Use a linker (`unstable_linker` from `typegpu`). A namespace only returns what a
 * call was the first to emit, so the caller has to keep track of what's installed where, and
 * calls that share one don't agree on `@group` and `@binding` numbers. A linker returns a record
 * for every declaration (its name, its code and what it depends on), and owns those numbers.
 */
export function namespace(options?: NamespaceOptions): Namespace {
  const { names = 'strict' } = options ?? {};
  return { [$internal]: { ...generationScope(names)[$internal], sharedNames: sharedNames(names) } };
}
