import * as ir from '../index.ts';
import { isGlobalDecl, Rewriter } from './rewrite.ts';

export interface RemovedPointers {
  readonly module: ir.Module;
  /**
   * Parameters that were writable pointers, with the pointee as their type. The function writes
   * through them: a target passes them by reference (GLSL `inout`), or copies them in and back out.
   * WGSL doesn't let a pointer parameter alias anything the function writes otherwise, so copying
   * in and out is the same as writing through the pointer.
   */
  readonly byReference: ReadonlySet<ir.ParamDecl>;
  /** The module-scope declarations this pass replaced, original to rewritten */
  readonly copies: ReadonlyMap<ir.RootNode, ir.RootNode>;
}

function isPtr(type: ir.TypeNode): type is ir.PtrTypeNode {
  return typeof type === 'object' && type[0] === ir.ptrKind;
}

/**
 * Removes pointers, for targets that have none (GLSL, JavaScript, WebAssembly):
 *
 * - `&place` is `place`, and `*p` is what `p` points to.
 * - A `let` of a pointer becomes an alias: every use of it is the place it points to. Index
 *   expressions in the place that could change before a use (a call, a `var`) are evaluated once,
 *   where the `let` was, into `let`s of their own.
 * - A pointer parameter takes the pointee type. One that can be written through is listed in
 *   `byReference`: arguments are the places, which the target passes by reference. A pointer
 *   into read-only memory (`uniform`, read-only `storage`) is passed by value.
 */
export function removePointers(module: ir.Module): RemovedPointers {
  const byReference = new Set<ir.ParamDecl>();

  /**
   * Evaluates to the same value wherever it's repeated in a function. Asked on rewritten nodes: a
   * by-reference parameter is memory that a later statement can write, not a value.
   */
  function isStable(node: ir.ExprNode): boolean {
    const kind = node[0];
    return (
      kind === ir.literalKind ||
      (kind === ir.paramKind && !byReference.has(node as ir.ParamDecl)) ||
      kind === ir.letKind ||
      kind === ir.constKind ||
      kind === ir.globalConstKind ||
      (kind === ir.unaryKind && isStable(node[3])) ||
      (kind === ir.constructKind && node[2].every(isStable))
    );
  }

  /** What replaces each `let` of a pointer as a statement: the `let`s of its hoisted indices */
  const hoistedBy = new Map<ir.LetDecl, ir.StmtNode[]>();

  function hoist(place: ir.ExprNode, out: ir.StmtNode[]): ir.ExprNode {
    switch (place[0]) {
      case ir.memberKind:
      case ir.swizzleKind: {
        const object = hoist(place[2], out);
        return object === place[2]
          ? place
          : ([place[0], place[1], object, place[3]] as ir.MemberNode | ir.SwizzleNode);
      }
      case ir.indexKind: {
        const object = hoist(place[2], out);
        let index = place[3];
        if (!isStable(index)) {
          const local: ir.LetDecl = [ir.letKind, index[1], 'idx', index];
          out.push(local);
          index = local;
        }
        return object === place[2] && index === place[3]
          ? place
          : [ir.indexKind, place[1], object, index];
      }
    }
    return place;
  }

  const rewriter = new Rewriter({
    pre(node, self) {
      if (isGlobalDecl(node) && node[0] !== ir.fnKind) {
        return node;
      }
      if (node[0] === ir.paramKind && isPtr(node[1])) {
        const param: ir.ParamDecl = [ir.paramKind, node[1][2], node[2], node[3]];
        // Nothing writes through a pointer into read-only memory (a uniform): it is a value
        if (node[1][3] !== 'read') byReference.add(param);
        return param;
      }
      if (node[0] === ir.letKind && isPtr(node[1])) {
        // As an expression, the let is the place. As a statement, see `blockKind` below.
        const hoisted: ir.StmtNode[] = [];
        hoistedBy.set(node, hoisted);
        return hoist(self.node(node[3]), hoisted);
      }
      return undefined;
    },
    post(node, mapped) {
      switch (node[0]) {
        case ir.unaryKind:
          // `&place` and `*pointer`: the operand is the place now
          return node[2] === '&' || node[2] === '*' ? (mapped as ir.UnaryNode)[3] : mapped;
        case ir.blockKind: {
          const original = node[1] as readonly ir.StmtNode[];
          if (!original.some((s) => hoistedBy.has(s as ir.LetDecl))) {
            return mapped;
          }
          const statements = (mapped as ir.BlockNode)[1];
          const flat: ir.StmtNode[] = [];
          for (let i = 0; i < original.length; i++) {
            const hoisted = hoistedBy.get(original[i] as ir.LetDecl);
            if (hoisted) {
              flat.push(...hoisted);
            } else {
              flat.push(statements[i] as ir.StmtNode);
            }
          }
          const attributes = (mapped as ir.BlockNode)[2];
          return attributes ? [ir.blockKind, flat, attributes] : [ir.blockKind, flat];
        }
      }
      return mapped;
    },
  });
  const rewritten = rewriter.module(module);
  return { module: rewritten, byReference, copies: rewriter.declarations() };
}
