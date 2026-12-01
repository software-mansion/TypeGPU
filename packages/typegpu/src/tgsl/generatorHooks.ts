import type * as tinyest from 'tinyest';
import type { Snippet } from '../data/snippet.ts';
import type { ExternalMap } from '../core/resolve/externals.ts';
import type { ResolutionCtx } from '../types.ts';
import type { ResolvedStatement } from './shaderGenerator.ts';

// Slots that optional features fill to extend the shader generator (see docs/treeshaking.md).
// This module has to stay tiny and import nothing at runtime: the features that fill these slots
// import it, and must not drag the generator along with them.

/**
 * Unrolling `for...of` loops is only possible with `tgpu.unroll`, so that's where its logic lives.
 * `tgpu.unroll` fills this slot when the app uses it (see docs/treeshaking.md).
 */
export let unrollForOf: UnrollForOf | undefined;

export function INTERNAL_setUnrollForOf(fn: UnrollForOf) {
  unrollForOf = fn;
}

export type UnrollForOf = (
  host: UnrollHost,
  loop: {
    iterableNode: tinyest.Expression;
    iterableExpr: Snippet;
    loopVarName: string;
    body: tinyest.Block;
    prevUnrollingChain: number[];
  },
) => ResolvedStatement | undefined;

/**
 * The parts of the generator that unrolling needs access to.
 */
export interface UnrollHost {
  readonly ctx: ResolutionCtx;
  unrollingChain: number[];
  blockStatement(block: tinyest.Block, externalMap?: ExternalMap): ResolvedStatement;
}

