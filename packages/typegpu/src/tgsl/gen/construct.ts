import type * as ir from '../../wgsir/index.ts';
import type { ResolutionCtx } from '../../types.ts';
import { notPorted } from './value.ts';

// Work package `gen-expr`: values known at generation time as nodes. `ctx.toNode` calls this for
// a box that has no node of its own.

/**
 * The node of a JavaScript value known at generation time: a vector or matrix instance becomes
 * a `constructKind` node of its type, a struct or array instance given its schema the same, with
 * literal arguments. `undefined` when the value has no shader representation.
 */
export function constructKnown(_ctx: ResolutionCtx, value: unknown): ir.ExprNode | undefined {
  return notPorted('gen-expr', `constructing ${String(value)} known at generation time`);
}
