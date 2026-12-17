import { $comptimeValueOf, $gpuCallable, $internal, $ownSnippet } from '../../shared/symbols.ts';
import { setName } from '../../shared/meta.ts';
import type { ComptimeValue, DualFn, WithComptimeValue, WithOwnSnippet } from '../../types.ts';
import { knownValue } from '../function/callArguments.ts';
import { box, type Value } from '../../tgsl/gen/value.ts';
import { $forOf, $forOfCall, $writesArgument } from '../../tgsl/gen/hooks.ts';
import { unrollCall, unrolled } from '../../tgsl/gen/unroll.ts';
import type { ForOfHook } from '../../tgsl/forOfUtils.ts';

/**
 * The result of calling `tgpu.unroll(...)` in a shader: a box of this tells a `for...of` loop to
 * unroll. Anywhere else it stands for the iterable it wraps, just like in JavaScript.
 */
export class UnrollableIterable implements WithOwnSnippet, WithComptimeValue {
  readonly [$internal] = true;
  readonly iterable: Value;

  constructor(iterable: Value) {
    this.iterable = iterable;
  }

  get [$ownSnippet](): Value {
    return this.iterable;
  }

  [$comptimeValueOf](): ComptimeValue {
    const known = knownValue(this.iterable);
    return known ? { comptime: true, value: known.value } : { comptime: false };
  }

  /** A `for...of` loop over it is unrolled (`tgsl/gen/unroll.ts`) */
  [$forOf](...[g, scope, name, body, out, source]: Parameters<ForOfHook>): void {
    unrolled(g, scope, name, this.iterable, source, body, out);
  }
}

/**
 * Marks an iterable to be unrolled by the shader generator when used in a for loop.
 *
 * @example
 * ```ts
 * const neighborOffsets = [d.vec2i(0, 1), d.vec2i(0, -1), d.vec2i(1, 0), d.vec2i(-1, 0)];
 *
 * // Unrolls into 4 blocks of code, one for each offset.
 * for (const offset of tgpu.unroll(neighborOffsets)) {
 *   // ...
 * }
 * ```
 *
 * If you'd like to unroll over a range of numbers, use `tgpu.unroll(std.range(n))`.
 *
 * @example
 * ```ts
 * // (...)
 * const FBM_OCTAVES = 3;
 *
 * function fbm(pos: d.v3f): number {
 *   'use gpu';
 *   let sum = d.f32();
 *
 *   // i = 0, 1, 2
 *   for (const i of tgpu.unroll(std.range(FBM_OCTAVES))) {
 *     sum +=
 *       noise3d(pos * (CLOUD_FREQUENCY * FBM_LACUNARITY ** i)) *
 *       (CLOUD_AMPLITUDE * FBM_PERSISTENCE ** i);
 *   }
 *
 *   return sum;
 * }
 *
 * ```
 *
 * Generates:
 *
 * ```wgsl
 * // (...)
 *
 * fn fbm(pos: vec3f) -> f32 {
 *   var sum = 0f;
 *   // unrolled iteration #0
 *   sum += noise3d(pos * 1.4f) * 1f;
 *   // unrolled iteration #1
 *   sum += noise3d(pos * 2.8f) * 0.5f;
 *   // unrolled iteration #2
 *   sum += noise3d(pos * 5.6f) * 0.25f;
 *   // ---
 *   return sum;
 * }
 * ```
 */
export const unroll = (() => {
  function jsImpl<T extends Iterable<unknown>>(iterable: T): T {
    return iterable;
  }

  const impl = jsImpl as unknown as DualFn<typeof jsImpl> & { [$internal]: true };

  setName(impl, 'unroll');
  impl.toString = () => 'unroll';
  impl[$internal] = true;
  const hooks = impl as typeof impl & { [$forOfCall]: unknown; [$writesArgument]: true };
  hooks[$forOfCall] = unrollCall;
  // The unrolled iterations index the iterable, so its local stays in memory
  hooks[$writesArgument] = true;
  impl[$gpuCallable] = (_ctx, args) => {
    const [value] = args;
    if (!value || args.length !== 1) {
      throw new Error(`tgpu.unroll() expects exactly one argument, got ${args.length}`);
    }
    return box(new UnrollableIterable(value));
  };

  return impl;
})();
