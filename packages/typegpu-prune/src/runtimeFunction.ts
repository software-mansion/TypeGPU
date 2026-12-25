/**
 * `runtime()` marks functions that `precompile()` leaves for runtime. When a build evaluates an
 * arrow, the functions it is called with were given their IR and captures by `markRuntime.ts`.
 */

import type { Func } from './ir/nodes.ts';

export interface CaptureSource {
  /** Reads the value the variable has now */
  value(): unknown;
  /** An object unique to the variable, for variables that change. Tells apart scopes entered many times */
  cell?(): object;
  /** Whether the function assigns the variable */
  writes?: boolean;
  /** Where the value was imported from, with `source` resolved to a path */
  import?: { source: string; name: string };
  /** Not declared anywhere, so looked up by its name wherever the function runs */
  global?: boolean;
  /** Set for variables of the module that the function changes, or changes what they hold */
  moduleState?: boolean;
}

export interface RuntimeFunctionMeta {
  location: string;
  /** Marked with `runtime()`, not just instrumented since a runtime function may call it */
  explicit: boolean;
  ir?: Func;
  /** Why there is no IR */
  error?: string;
  captures: Record<string, CaptureSource>;
  /** What to warn about when anything of the module is kept */
  notes?: string[];
}

/** On `globalThis`, as instrumented code and what captures it can come from different bundles */
interface Registry {
  __TYPEGPU_PRUNE_FUNCTIONS__?: WeakMap<object, RuntimeFunctionMeta> | undefined;
  /** Functions given to `runtime.init()` while capturing */
  __TYPEGPU_PRUNE_INIT__?: (() => void)[] | undefined;
}
const registry = globalThis as Registry;

/** What `runtime()` was given, when it wasn't instrumented itself */
const UNKNOWN_SOURCE =
  'runtime() needs a function written in a module that imports runtime(). Wrap others in an arrow function: runtime((...args) => fn(...args))';

export function metaOf(fn: object): RuntimeFunctionMeta | undefined {
  return registry.__TYPEGPU_PRUNE_FUNCTIONS__?.get(fn);
}

/** Collects what `runtime.init()` is given instead of running it, until `stop()` is called */
export function collectInits(): { inits: (() => void)[]; stop(): void } {
  const previous = registry.__TYPEGPU_PRUNE_INIT__;
  const inits: (() => void)[] = [];
  registry.__TYPEGPU_PRUNE_INIT__ = inits;
  return {
    inits,
    stop() {
      registry.__TYPEGPU_PRUNE_INIT__ = previous;
    },
  };
}

// oxlint-disable-next-line typescript/no-explicit-any -- any function can be marked
type AnyFunction = (...args: any[]) => any;

export interface RuntimeMarker {
  /**
   * Marks a function that runs at runtime. Everything it uses from the outside is worked out at
   * build time when called within `precompile()`, and shipped along with it: plain values,
   * objects, pipelines, buffers, schemas and other such functions. Anywhere else, it returns
   * the function as it is.
   */
  <T extends AnyFunction>(fn: T): T;
  /**
   * Runs a function once the resources around it exist: when a precompiled result is attached
   * to a root, or right away outside of `precompile()`.
   */
  init(fn: () => void): void;
}

function mark<T extends AnyFunction>(fn: T): T {
  // Only there while a build evaluates an arrow
  const functions = registry.__TYPEGPU_PRUNE_FUNCTIONS__;
  if (functions) {
    const meta = functions.get(fn);
    if (meta) {
      meta.explicit = true;
    } else {
      functions.set(fn, { location: '', explicit: true, error: UNKNOWN_SOURCE, captures: {} });
    }
  }
  return fn;
}

export const runtime: RuntimeMarker = /*#__PURE__*/ Object.assign(mark, {
  init(fn: () => void) {
    const inits = registry.__TYPEGPU_PRUNE_INIT__;
    if (inits) {
      inits.push(fn);
    } else {
      fn();
    }
  },
});
