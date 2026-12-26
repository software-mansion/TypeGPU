import type { INTERNAL_GlobalExt, RuntimeMark } from './shared/meta.ts';

const registry = globalThis as INTERNAL_GlobalExt;

/** Tells `runtime()` and its members apart from other functions, even those of another copy of TypeGPU */
const $marker = Symbol.for('typegpu:runtime-marker');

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
  /**
   * Marks a function that's split between build time and runtime: what doesn't depend on its
   * parameters, such as creating pipelines, is done at build time, and the rest at runtime.
   * Resources it creates belong to the call, as they do without precompiling.
   *
   * `buffers` are types of parameters that are buffers, for pipelines to be made for them. Their
   * length is left out, as in `d.arrayOf(d.u32)`.
   */
  staged<T extends AnyFunction>(fn: T, buffers?: readonly unknown[]): T;
}

function mark<T extends AnyFunction>(fn: T, details?: Partial<RuntimeMark>): T {
  // Only there while a build evaluates a `precompile()` call
  const marks = registry.__TYPEGPU_PRUNE_FUNCTIONS__;
  if (marks) {
    marks.set(fn, Object.assign(marks.get(fn) ?? {}, { explicit: true }, details));
  }
  return fn;
}

/**
 * Marks what a library leaves for runtime when it's called within `precompile()` of
 * `@typegpu/prune`. Does nothing otherwise, so libraries can use it without depending on that package.
 *
 * @experimental
 *
 * @example
 * ```ts
 * export function createBlur(root: TgpuRoot) {
 *   const pipeline = root.createComputePipeline({ compute: blur }); // at build time
 *   return { run: runtime((count: number) => pipeline.dispatchWorkgroups(count)) };
 * }
 * ```
 */
export const runtime: RuntimeMarker = /*#__PURE__*/ Object.assign(
  <T extends AnyFunction>(fn: T): T => mark(fn),
  {
    [$marker]: 'runtime',
    staged: /*#__PURE__*/ Object.assign(
      <T extends AnyFunction>(fn: T, buffers?: readonly unknown[]): T =>
        mark(fn, { staged: true, buffers }),
      { [$marker]: 'staged' },
    ),
    init(fn: () => void) {
      const inits = registry.__TYPEGPU_PRUNE_INIT__;
      if (inits) {
        inits.push(fn);
      } else {
        fn();
      }
    },
  },
);
