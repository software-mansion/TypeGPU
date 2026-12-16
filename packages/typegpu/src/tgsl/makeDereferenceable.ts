import type { Snippet } from '../data/snippet.ts';
import {
  $comptimeValueOf,
  $gpuValueOf,
  $internal,
  $ownSnippet,
  $resolve,
  $transient,
} from '../shared/symbols.ts';
import { valueProxyHandler } from '../core/valueProxyUtils.ts';
import { runtimeOnly, type SimulationState } from '../types.ts';
import { getExecMode } from '../execMode.ts';
import { assertExhaustive } from '../shared/utilityTypes.ts';
import type { makeResolvable } from './makeResolvable.ts';

/**
 * WARNING: This is an API that touches a lot of internals, and is not stable
 * (can change between patches). You should probably talk to the TypeGPU team
 * before using this, maybe we can provide a better public API for your use case.
 *
 * Defines additional properties on `value` (mutates it) that makes TypeGPU
 * understand how it should handle using .$ on that object. All dereferenceable
 * value must also be made resolvable (through the makeResolvable API).
 *
 * `value` can in particular be the prototype of a class, meaning all instances
 * of that class will be dereferenceable.
 */
export function makeDereferenceable<T extends makeResolvable.Resolvable, TValue>(
  value: T,
  options: makeDereferenceable.Options<T, TValue>,
): T & { $: TValue } {
  // The proxy has no state of its own (its snippet is computed on every access), so each
  // resource needs only one, instead of a new one every time `.$` is used in a shader
  const proxies = new WeakMap<object, TValue>();

  Object.defineProperty(value, $gpuValueOf, {
    get() {
      if ('get' in options.codegenMode) {
        return options.codegenMode.get.apply(this);
      }

      const cached = proxies.get(this);
      if (cached !== undefined) {
        return cached;
      }

      // oxlint-disable-next-line typescript/no-this-alias
      const resource = this;
      const proxy = new Proxy(
        {
          [$internal]: true,
          // Resolves to the resource, which is memoized on its own
          [$transient]: true,
          get [$ownSnippet]() {
            if (!('getBaseSnippet' in options.codegenMode)) {
              throw new Error(`Expected 'getBaseSnippet' to be defined.`);
            }
            return options.codegenMode.getBaseSnippet.apply(resource, [this]);
          },
          [$comptimeValueOf]: runtimeOnly,
          [$resolve]: (ctx) => ctx.resolve(resource),
          toString: () => `${resource.toString()}.$`,
        },
        valueProxyHandler,
      ) as TValue;
      proxies.set(this, proxy);
      return proxy;
    },
  });

  Object.defineProperty(value, '$', {
    get() {
      const mode = getExecMode();

      if (mode.type === 'codegen') {
        return this[$gpuValueOf];
      }

      if (mode.type === 'simulate') {
        if (options.simulateMode?.get) {
          return options.simulateMode.get.apply(this, [mode]);
        }
        return options.normalMode.get.apply(this);
      }

      if (mode.type === 'normal') {
        return options.normalMode.get.apply(this);
      }

      return assertExhaustive(mode, 'makeDereferenceable.ts#$ (get)');
    },
    set(value: TValue) {
      const mode = getExecMode();

      if (mode.type === 'normal') {
        if (!options.normalMode.set) {
          throw new Error(`'${this.toString()}' cannot be set in normal mode`);
        }
        options.normalMode.set.apply(this, [value]);
        return;
      }

      if (mode.type === 'simulate') {
        if (options.simulateMode?.set) {
          options.simulateMode.set.apply(this, [mode, value]);
        } else if (options.normalMode.set) {
          // Falling back to the 'normal' set
          options.normalMode.set.apply(this, [value]);
        } else {
          throw new Error(`'${this.toString()}' cannot be set in simulate mode`);
        }
        return;
      }

      if (mode.type === 'codegen') {
        // The shader generator handles assignment, and does not defer to
        // whatever's being assigned to generate the shader code.
        throw new Error('Unreachable makeDerefenceable.ts#$ (set)');
      }

      return assertExhaustive(mode, 'makeDereferenceable.ts#$ (set)');
    },
  });

  return value as T & { $: TValue };
}

export namespace makeDereferenceable {
  export interface Options<T extends makeResolvable.Resolvable, TValue> {
    normalMode: {
      get(this: T): TValue;
      set?(this: T, value: TValue): void;
    };
    codegenMode:
      | {
          /**
           * Should return a representative value that is accessible on the GPU.
           * If not provided, `codegenMode.getBaseSnippet` is used instead.
           */
          get(this: T): TValue;
        }
      | {
          /**
           * Used if `codegenMode.get` is not defined. The snippet returned from
           * this function should represent the value that exists on .$
           *
           * The value of the snippet should in most cases be `trackingProxy` that
           * is provided as the argument.
           * @param trackingProxy
           */
          getBaseSnippet(this: T, trackingProxy: TValue): Snippet;
        };
    /** @deprecated 'simulate' mode is planned to be removed in the future */
    simulateMode?: {
      get?(this: T, state: SimulationState): TValue;
      set?(this: T, state: SimulationState, value: TValue): void;
    };
  }
}
