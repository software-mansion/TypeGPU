import { setName } from '../shared/meta.ts';
import { $gpuCallable, $internal } from '../shared/symbols.ts';
import type { DualFn } from '../types.ts';
import { $writesArgument } from '../tgsl/gen/hooks.ts';
import { refCall } from '../tgsl/gen/ref.ts';

// ----------
// Public API
// ----------

interface ref<T> {
  readonly [$internal]: { type: 'ref' };

  /**
   * Derefences the reference, and gives access to the underlying value.
   *
   * @example ```ts
   * const boid = Boid({ pos: d.vec3f(3, 2, 1) });
   * const posRef = d.ref(boid.pos);
   *
   * // Actually updates `boid.pos`
   * posRef.$ = d.vec3f(1, 2, 3);
   * console.log(boid.pos); // Output: vec3f(1, 2, 3)
   * ```
   */
  $: T;
}

/**
 * A reference to a value `T`. Can be passed to other functions to give them
 * mutable access to the underlying value.
 *
 * Conceptually, it represents a WGSL pointer.
 */
export type _ref<T> = T extends object ? T & ref<T> : ref<T>;

type RefFn = DualFn<<T>(value: T) => _ref<T>> & { [$internal]: true };

export const _ref = (() => {
  const impl = (<T>(value: T) => INTERNAL_createRef(value)) as unknown as RefFn;

  setName(impl, 'ref');
  impl.toString = () => 'ref';
  impl[$internal] = true;
  impl[$gpuCallable] = refCall;
  // `d.ref(x)` keeps `x` in memory: its local is written to
  (impl as RefFn & { [$writesArgument]: true })[$writesArgument] = true;

  return impl;
})();

export function isRef<T>(value: unknown): value is ref<T> {
  return (value as ref<T>)?.[$internal]?.type === 'ref';
}

// --------------
// Implementation
// --------------

export function INTERNAL_createRef<T>(value: T): ref<T> {
  const target = {
    [$internal]: { type: 'ref' },

    get $(): T {
      return value;
    },

    set $(newValue: T) {
      if (newValue && typeof newValue === 'object') {
        // Setting an object means updating the properties of the original object.
        // e.g.: foo.$ = Boid();
        for (const key of Object.keys(newValue) as (keyof T)[]) {
          value[key] = newValue[key];
        }
      } else {
        value = newValue;
      }
    },
  };

  if (value === undefined || value === null) {
    throw new Error('Cannot create a ref from undefined or null');
  }

  if (typeof value === 'object') {
    return new Proxy(target, {
      get(target, prop) {
        if (prop in target) {
          return target[prop as keyof typeof target];
        }
        return value[prop as keyof T];
      },
      set(_target, prop, propValue) {
        if (prop === $internal) {
          return false;
        }
        if (prop === '$') {
          return Reflect.set(target, prop, propValue);
        }
        return Reflect.set(value as object, prop, propValue);
      },
    }) as ref<T>;
  }

  return target as ref<T>;
}

export { RefOperator } from '../tgsl/gen/ref.ts';

/** @deprecated Dereference nodes with `deref` from `tgsl/accessProp.ts`. */
export function derefSnippet(..._args: unknown[]): never {
  throw new Error('derefSnippet was replaced by `deref` on nodes (tgsl/accessProp.ts)');
}
