import * as ir from '../../wgsir/index.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import type { FnScope } from './facts.ts';

// Kept apart from `facts.ts`: the walk needs the kind table, which must not be pulled into the
// data-only bundle through the typed-call choke point.

/**
 * Whether evaluating `node` may have side effects. Asked only where an expression is omitted,
 * duplicated or reordered. Calls to user functions and raw code count as effectful, references
 * stop the walk.
 */
export function mayHaveSideEffects(node: ir.ExprNode, scope?: FnScope): boolean {
  const kind = node[0];
  if (kind === ir.callKind || kind === ir.rawExprKind) {
    return true;
  }
  if (kind === ir.builtinCallKind && (!scope || scope.effectfulBuiltins.has(node[2]))) {
    return true;
  }
  if (ir.isValueDecl(node)) {
    return false;
  }
  let found = false;
  forEachChild(node, (child) => {
    if (!found && ir.isExpr(child) && mayHaveSideEffects(child, scope)) {
      found = true;
    }
  });
  return found;
}
