import { $comptimeValueOf, $ownSnippet } from '../../shared/symbols.ts';
import type { ResolutionCtx } from '../../types.ts';
import type { Generator } from './generator.ts';
import * as ir from '../../wgsir/index.ts';
import { isScalar } from '../../wgsir/typing.ts';
import { originOf } from './facts.ts';
import { box, isBox, type Value } from './value.ts';

/**
 * A copy of a struct or an array, `Schema(value)`. WGSL has no constructor that copies them, so
 * the copy is the value itself. When the value is a reference, a declaration has to know it was
 * copied (it owns the copy, `OWNS_COPY`), so the result is a box holding the reference: it reads
 * as the reference anywhere else.
 */
export class Copy {
  [$comptimeValueOf]() {
    return { comptime: false } as const;
  }

  readonly node: ir.ExprNode;

  constructor(node: ir.ExprNode) {
    this.node = node;
  }

  get [$ownSnippet](): Value {
    return this.node;
  }
}

/** Whether `value` is an explicit copy of a reference (see `Copy`) */
export function isCopy(value: Value): boolean {
  return isBox(value) && value.value instanceof Copy;
}

export function copyOf(ctx: ResolutionCtx, node: ir.ExprNode): Value {
  if (node[0] === ir.literalKind || node[0] === ir.constructKind) return node;
  // A copy of a named constant can have its own address, as in d.ref(d.f32(a)).
  return originOf(ctx.fn, node) === 'runtime' ? node : box(new Copy(node));
}

/** Only composite members of a copied value need to inherit the copy. */
export function copyMember(ctx: ResolutionCtx, member: Value | undefined): Value | undefined {
  return member && !isBox(member) && !isScalar(member[1]) ? copyOf(ctx, member) : member;
}

/**
 * The node of `value`. A copy that something takes the address of (a loop iterates it, a pointer
 * parameter takes it) is a local of its own, evaluated once before the statement, as
 * `const c = std.copy(x)` would be. It becomes a `var` once its address is taken.
 */
export function ownNode(g: Generator, value: Value): ir.ExprNode {
  const node = g.ctx.toNode(value);
  if (!isCopy(value)) return node;
  const local = g.hoist(node, 'copy');
  g.ctx.fn?.setOrigin(local, 'local-def');
  return local;
}
