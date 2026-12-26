/**
 * `runtime()` of `typegpu` marks functions that `precompile()` leaves for runtime. When a build
 * evaluates an arrow, the functions it is called with were given their IR and captures by
 * `markRuntime.ts`. This is how both are read.
 */

import type { Func } from './ir/nodes.ts';

export interface CaptureSource {
  /** Reads the value the variable has now */
  value(): unknown;
  /** An object unique to the variable, for variables that change. Tells apart scopes entered many times */
  cell?(): object;
  /** Whether the function assigns the variable */
  writes?: boolean;
  /** Where the value was imported from, with `source` resolved to a path. `gpu` when that uses TypeGPU */
  import?: { source: string; name: string; gpu?: boolean };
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
  /** Whether it belongs to a library made for TypeGPU, instead of the app */
  library?: boolean | undefined;
  /** Given to `runtime.staged()` */
  staged?: boolean | undefined;
  /** Types of the buffers it's given, as `runtime.staged()` was told */
  buffers?: readonly unknown[] | undefined;
  /** Why there is no IR */
  error?: string;
  captures: Record<string, CaptureSource>;
  /** What to warn about when anything of the module is kept */
  notes?: string[];
}

/** On `globalThis`, as instrumented code and what captures it can come from different bundles */
interface Registry {
  __TYPEGPU_PRUNE_FUNCTIONS__?: WeakMap<object, Partial<RuntimeFunctionMeta>> | undefined;
  /** Functions given to `runtime.init()` while capturing */
  __TYPEGPU_PRUNE_INIT__?: (() => void)[] | undefined;
}
const registry = globalThis as Registry;

/** What `runtime()` was given, when it wasn't instrumented itself */
const UNKNOWN_SOURCE =
  'runtime() needs a function written in a module that imports runtime(). Wrap others in an arrow function: runtime((...args) => fn(...args))';

export function metaOf(fn: object): RuntimeFunctionMeta | undefined {
  const meta = registry.__TYPEGPU_PRUNE_FUNCTIONS__?.get(fn);
  if (meta && !meta.captures) {
    // Marked, but not instrumented
    Object.assign(meta, { location: '', error: UNKNOWN_SOURCE, captures: {} });
  }
  return meta as RuntimeFunctionMeta | undefined;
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

const $marker = Symbol.for('typegpu:runtime-marker');

/** Whether a function is `runtime()` or a member of it, even of another copy of TypeGPU */
export function markerKind(fn: object): string | undefined {
  return (fn as { [$marker]?: string })[$marker];
}
