import type { AnyData } from '../data/dataTypes.ts';
import { isMatInstance, isVecInstance, WORKAROUND_getSchema } from '../data/wgslTypes.ts';
import { box, isBox, undefinedBox, type Value } from '../tgsl/gen/value.ts';
import * as ir from '../wgsir/index.ts';
import { publicSchema } from './reflection.ts';
import { AtomicCompareExchangeResults } from './atomic.ts';
import { FrexpResults, ModfResult } from './numeric.ts';
import { setName } from '../shared/meta.ts';
import { $gpuCallable, $internal } from '../shared/symbols.ts';
import { getOwnSnippet, type GPUCallable } from '../types.ts';

interface TypeOf extends GPUCallable {
  (arg: unknown): AnyData | undefined;
}

/**
 * Returns the type of an expression, the one it will have during shader execution. That information can
 * be used to introspect or specialize the shader. It will return `undefined` if the expression cannot
 * be represented in shader code, or if the type is unknown at the point where the query is made.
 *
 * The returned value is only known at shader-generation time and has no WGSL representation, so it
 * cannot be stored in a variable (e.g. `const t = std.typeOf(a)` throws). Consume it immediately,
 * e.g. by comparing it (`std.typeOf(a) === d.f32`) or passing it to a comptime function.
 *
 * @example
 * function double(value: number) {
 *   'use gpu';
 *   if (std.typeOf(value) === d.f32) {
 *     return value * 2;
 *   }
 *   return value << 1;
 * }
 *
 * function main() {
 *   'use gpu';
 *   double(1.5); // generates double(f32), which multiplies by 2
 *   double(1); // generates double(i32), which shifts left by 1
 * }
 */
export const typeOf = ((): TypeOf => {
  const impl = (() => {
    // Deducing the WGSL type of a value at comptime is near-impossible with
    // the current comptime type flowing. We can lift this restriction once it
    // becomes more capable.
    throw new Error(
      'std.typeOf() cannot be called in JS, it can only be used in the GPU context. You can use std.isBeingTranspiled() to branch off and provide a fallback.',
    );
  }) as unknown as TypeOf;

  setName(impl, 'typeOf');
  impl.toString = () => 'typeOf';
  impl[$gpuCallable] = (ctx, args) => {
    let arg: Value | undefined = args[0];
    if (!arg || args.length > 1) {
      throw new Error(`std.typeOf() expects exactly one argument, got ${args.length}`);
    }
    if (isBox(arg)) {
      const value = arg.value;
      if (isVecInstance(value) || isMatInstance(value)) return box(WORKAROUND_getSchema(value));
      arg = getOwnSnippet(value);
      if (!arg || isBox(arg)) return undefinedBox;
    }
    const type = arg[1];
    if (typeof type === 'object' && type[0] === ir.intrinsicTypeKind) {
      for (const family of [FrexpResults, ModfResult, AtomicCompareExchangeResults]) {
        const result = Object.values(family).find((schema) => ir.nodeOf(schema) === type);
        if (result) return box(result);
      }
    }
    // Directly, not through the generator: reflection reaches every vector and matrix schema, and
    // std.typeOf works only in shaders, so a bundle with it always resolves (and has the generator)
    return box(publicSchema(ctx, type));
  };
  // Mark as internal
  Object.defineProperty(impl, $internal, { value: true });

  return impl;
})();
