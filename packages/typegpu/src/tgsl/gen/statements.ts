import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { convert } from './calls.ts';
import { MUTATED } from './facts.ts';
import { returnValue } from './functions.ts';
import type { Generator } from './generator.ts';
import { isBox, notPorted } from './value.ts';

// Work package `gen-stmt`. Ported: `let` with an initializer, plain assignment to a local,
// `if`/`else`, `return` with a declared return type, expression statements of calls.

function identifierOf(id: tinyest.Identifier): string {
  return typeof id === 'string' ? id : id[1];
}

export function returnStatement(g: Generator, node: tinyest.Return, out: ir.StmtNode[]): void {
  const ret: ir.ReturnNode = [ir.returnKind, returnValue(g, node[1], out)];
  if (g.ctx.fn?.returnType === undefined) {
    g.ctx.fn?.returns.push(ret);
  }
  out.push(ret);
}

export function ifStatement(g: Generator, node: tinyest.If, out: ir.StmtNode[]): void {
  const condition = g.typedExpression(node[1], ir.bool);
  const then = blockOf(g, node[2]);
  const alt = node[3];
  let otherwise: ir.BlockNode | ir.IfNode | undefined;
  if (alt !== undefined) {
    if (typeof alt === 'object' && alt[0] === NODE.if) {
      const nested: ir.StmtNode[] = [];
      ifStatement(g, alt as tinyest.If, nested);
      otherwise = nested[0] as ir.IfNode;
    } else {
      otherwise = blockOf(g, alt);
    }
  }
  out.push([ir.ifKind, condition, then, otherwise]);
}

/** A statement as a block of its own, for bodies written without braces */
function blockOf(g: Generator, node: tinyest.Statement): ir.BlockNode {
  if (typeof node === 'object' && node[0] === NODE.block) {
    return g.block(node as tinyest.Block);
  }
  return g.block([NODE.block, [node]] as unknown as tinyest.Block);
}

/**
 * `let x = e` becomes `var x = e` and `const x = e` becomes `let x = e`: JavaScript `let` can be
 * reassigned, so its local is a `var` from the start, and no node is patched later.
 */
export function declaration(
  g: Generator,
  node: tinyest.Let | tinyest.Const,
  out: ir.StmtNode[],
): void {
  const scope = g.ctx.fn;
  if (!scope) {
    throw new Error('declaration outside of a function');
  }
  const id = identifierOf(node[1]);
  const initNode = node[2];
  if (initNode === undefined) {
    return notPorted('gen-stmt', 'declarations without an initializer');
  }
  const init = g.expression(initNode);
  if (isBox(init)) {
    return notPorted('gen-stmt', 'locals holding values known at generation time');
  }
  const type = typing.concretize(init[1]);
  if (node[0] === NODE.const) {
    return notPorted('gen-stmt', '`const` declarations');
  }
  const decl: ir.VarDecl = [ir.varKind, type, id, convert(g, init, type)];
  scope.setOrigin(decl, 'function');
  scope.define(id, decl);
  out.push(decl);
}

export function assignment(
  g: Generator,
  node: tinyest.AssignmentExpression,
  out: ir.StmtNode[],
): void {
  if (node[2] !== '=') {
    return notPorted('gen-stmt', `compound assignment '${node[2]}'`);
  }
  const target = g.expression(node[1]);
  if (isBox(target) || target[0] !== ir.varKind) {
    return notPorted('gen-stmt', 'assignment to anything but a local variable');
  }
  g.ctx.fn?.setFlags(target, MUTATED);
  out.push([ir.assignKind, '=', target, g.typedExpression(node[3], target[1])]);
}

export function update(
  _g: Generator,
  _node: tinyest.PreUpdate | tinyest.PostUpdate,
  _out: ir.StmtNode[],
): void {
  notPorted('gen-stmt', 'increment and decrement');
}

export function forStatement(_g: Generator, _node: tinyest.For, _out: ir.StmtNode[]): void {
  notPorted('gen-stmt', 'for loops');
}

export function whileStatement(_g: Generator, _node: tinyest.While, _out: ir.StmtNode[]): void {
  notPorted('gen-stmt', 'while loops');
}

export function forOfStatement(_g: Generator, _node: tinyest.ForOf, _out: ir.StmtNode[]): void {
  notPorted('gen-stmt', 'for...of loops and unrolling');
}

export function switchStatement(_g: Generator, _node: tinyest.Switch, _out: ir.StmtNode[]): void {
  notPorted('gen-stmt', 'switch');
}

export function continueStatement(
  _g: Generator,
  _node: tinyest.Continue,
  out: ir.StmtNode[],
): void {
  out.push(ir.continueStmt);
}

export function breakStatement(_g: Generator, _node: tinyest.Break, out: ir.StmtNode[]): void {
  out.push(ir.breakStmt);
}

export function expressionStatement(
  g: Generator,
  node: tinyest.Expression,
  out: ir.StmtNode[],
): void {
  const value = g.expression(node);
  if (isBox(value)) {
    // A JavaScript value evaluated for nothing, e.g. a comptime call returning `undefined`
    return;
  }
  if (value[0] === ir.builtinCallKind && value[2] === 'discard') {
    out.push(ir.discardStmt);
    return;
  }
  out.push([ir.exprStmtKind, value]);
}
