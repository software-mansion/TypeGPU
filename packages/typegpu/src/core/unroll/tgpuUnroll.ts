import type * as tinyest from 'tinyest';
import {
  $comptimeValueOf,
  $gpuCallable,
  $internal,
  $modifiesFirstArg,
  $resolve,
} from '../../shared/symbols.ts';
import { setName } from '../../shared/meta.ts';
import {
  asComptime,
  type ComptimeValue,
  type DualFn,
  type ResolutionCtx,
  type SelfResolvable,
  type WithComptimeValue,
} from '../../types.ts';
import {
  isStoredInMemory,
  type ResolvedSnippet,
  snip,
  type Snippet,
  withValue,
} from '../../data/snippet.ts';
import { u32 } from '../../data/numeric.ts';
import { isNaturallyEphemeral } from '../../data/wgslTypes.ts';
import { WgslTypeError } from '../../errors.ts';
import { stringifyNode } from '../../shared/tseynit.ts';
import { isTgpuRange } from '../../std/range.ts';
import { ArrayExpression, coerceToSnippet } from '../../tgsl/generationHelpers.ts';
import * as forOfUtils from '../../tgsl/forOfUtils.ts';
import type { ResolvedStatement } from '../../tgsl/shaderGenerator.ts';
import { INTERNAL_setUnrollForOf, type UnrollForOf } from '../../tgsl/generatorHooks.ts';

/**
 * The result of calling `tgpu.unroll(...)`. The code responsible for
 * generating shader code can check if the value of a snippet is
 * an instance of `UnrollableIterable`, and act accordingly.
 */
export class UnrollableIterable implements SelfResolvable, WithComptimeValue {
  readonly [$internal] = true;
  readonly snippet: Snippet;

  constructor(snippet: Snippet) {
    this.snippet = snippet;
  }

  [$comptimeValueOf](): ComptimeValue {
    // Outside of for-of loops, `tgpu.unroll(...)` is transparent, just like in JS
    const known = asComptime(this.snippet);
    return known ? { comptime: true, value: known.value } : { comptime: false };
  }

  [$resolve](ctx: ResolutionCtx): ResolvedSnippet {
    return ctx.resolveSnippet(this.snippet);
  }
}

/**
 * Generates `for (const x of tgpu.unroll(iterable)) { ... }`, as one block per element.
 * Returns `undefined` for loops that don't unroll, the generator handles those.
 */
const unrollForOf: UnrollForOf = (host, loop) => {
  if (!(loop.iterableExpr.value instanceof UnrollableIterable)) {
    return undefined;
  }

  const { ctx } = host;
  const iterableSnippet = loop.iterableExpr.value.snippet;
  const range = forOfUtils.getRangeSnippets(ctx, iterableSnippet, /* shouldUnroll */ true);

  const knownEnd = asComptime(range.end);
  if (!knownEnd) {
    throw new Error('Cannot unroll loop. Length of iterable is unknown at comptime.');
  }
  const { value } = iterableSnippet;

  const elements = isTgpuRange(value)
    ? value.map((i) => coerceToSnippet(i))
    : value instanceof ArrayExpression
      ? value.elements
      : Array.from({ length: knownEnd.value as number }, (_, i) =>
          forOfUtils.getElementSnippet(iterableSnippet, snip(i, u32, 'constant', false)),
        );

  if (elements.length === 0) {
    return { code: '', definesInNearestScope: false };
  }

  const constructedInPlace = (e: Snippet) =>
    !isStoredInMemory(e) && asComptime(e) === undefined && !isNaturallyEphemeral(e.dataType);
  if (elements.some(constructedInPlace)) {
    throw new WgslTypeError(
      `Cannot unroll '${stringifyNode(loop.iterableNode as tinyest.Expression)}'. The elements of iterable are constructed in place but are not value types.`,
    );
  }

  let blocksCode = '';
  let endsWithControlFlow: ResolvedStatement['endsWithControlFlow'];
  let definesInNearestScope = false;
  for (let i = 0; i < elements.length; i++) {
    const e = elements[i];
    host.unrollingChain = [...loop.prevUnrollingChain, i];

    const resolvedBlock = host.blockStatement(loop.body, { [loop.loopVarName]: e });

    definesInNearestScope ||= resolvedBlock.definesInNearestScope;

    blocksCode += `${ctx.pre}// unrolled iteration ${host.unrollingChain.map((idx) => `#${idx}`).join(' / ')}\n${
      resolvedBlock.code
    }\n`;

    if (resolvedBlock.endsWithControlFlow !== undefined) {
      endsWithControlFlow = resolvedBlock.endsWithControlFlow;
      break;
    }
  }

  return {
    code: `${blocksCode}${ctx.pre}// ---`,
    endsWithControlFlow,
    definesInNearestScope,
  };
};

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
// Not actually pure! It installs `unrollForOf` into the shader generator. That's the trick:
// if nobody uses `unroll`, the bundler drops this call, and the unrolling logic with it.
// See docs/treeshaking.md.
export const unroll = /*#__PURE__*/ (() => {
  INTERNAL_setUnrollForOf(unrollForOf);

  function jsImpl<T extends Iterable<unknown>>(iterable: T): T {
    return iterable;
  }

  const impl = jsImpl as unknown as DualFn<typeof jsImpl> & { [$internal]: true };

  setName(impl, 'unroll');
  impl.toString = () => 'unroll';
  impl[$internal] = true;
  (impl as { [$modifiesFirstArg]?: true })[$modifiesFirstArg] = true;
  impl[$gpuCallable] = (_ctx, [value]) => {
    return withValue(new UnrollableIterable(value), value);
  };

  return impl;
})();
