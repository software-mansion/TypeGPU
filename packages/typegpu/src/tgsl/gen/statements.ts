import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { forEachChild, mapChildren } from '../../wgsir/meta.ts';
import { vecOf } from '../../wgsir/typeNodes.ts';
import { WgslForbiddenStatementError, WgslTypeError } from '../../errors.ts';
import { stringifyNode } from '../../shared/tseynit.ts';
import { getOwnSnippet } from '../../types.ts';
import { convert } from './calls.ts';
import { isCopy } from './copy.ts';
import { RefOperator } from '../../data/ref.ts';
import { TgpuDeclareImpl } from '../../core/declare/tgpuDeclare.ts';
import {
  argumentType,
  convertNode,
  defaultInitializer,
  knownValue,
} from '../../core/function/callArguments.ts';
import {
  ALIAS,
  type FnScope,
  IMPLICIT_PTR,
  MUTATED,
  OWNS_COPY,
  isValueOrigin,
  originOf,
} from './facts.ts';
import { returnValue } from './functions.ts';
import { typeName } from './typeName.ts';
import type { Generator } from './generator.ts';
import { isBox, type Value } from './value.ts';

// Work package `gen-stmt`: locals, assignment, control flow, unreachable code.

type Origin = ReturnType<typeof originOf>;

export function identifierOf(id: tinyest.Identifier): string {
  return typeof id === 'string' ? id : id[1];
}

export function fnScope(g: Generator): FnScope {
  const scope = g.ctx.fn;
  if (!scope) {
    throw new Error('Statements can only be generated inside a function');
  }
  return scope;
}

// ---------------------------------------------------------------------------------------------
// Origins, mutability and the `let` that becomes a `var`
// ---------------------------------------------------------------------------------------------

/** Origins whose values live in memory that can be written */
const mutableOrigins: ReadonlySet<Origin> = new Set<Origin>([
  'mutable',
  'workgroup',
  'private',
  'function',
  'local-def',
]);

const immutabilityReasons: Partial<Record<Origin, string>> = {
  constant: 'the left side is a constant',
  'constant-immutable-def': 'the left side is a constant',
  'runtime-immutable-def': 'the left side is immutable',
  uniform: 'uniform buffers cannot be mutated',
  readonly: 'readonly buffers cannot be mutated',
  immediate: 'immediate variables cannot be mutated',
  argument: 'non-pointer arguments cannot be mutated',
  handle: 'textures and samplers cannot be mutated',
};

/** The local, parameter or global a chain of accesses reads, or the dereferenced pointer */
function rootOf(node: ir.ExprNode): ir.ExprNode {
  let root = node;
  while (root[0] === ir.memberKind || root[0] === ir.indexKind || root[0] === ir.swizzleKind) {
    root = root[2];
  }
  return root;
}

/** Throws unless `target` can be written: a reference to mutable memory */
function assertWritable(scope: FnScope, target: Value, source: tinyest.AnyNode): ir.ExprNode {
  if (isBox(target)) {
    throw new WgslTypeError(
      `'${stringifyNode(source)}' is invalid, because the left side is immutable during shader execution. Try using tgpu.privateVar or buffers.`,
    );
  }
  let base = target;
  if (base[0] === ir.swizzleKind) {
    if (base[2][0] === ir.swizzleKind) {
      throw new Error(
        `'${stringifyNode(source)}' is invalid. Nested swizzle mutation is disallowed for JS consistency.`,
      );
    }
    base = base[2];
  }
  const root = rootOf(base);
  if (root[0] === ir.unaryKind && root[2] === '*') {
    const ptr = root[3][1];
    if (typing.isPtr(ptr) && typing.isWritablePtr(ptr)) {
      return target;
    }
    throw new WgslTypeError(
      `'${stringifyNode(source)}' is invalid, because the pointer is read-only.`,
    );
  }
  // An omitted parameter's literal default is a `const` that keeps the restrictions of an
  // argument (its recorded origin), so it is rejected with the same message as a passed one
  const origin =
    (root[0] === ir.constKind ? scope.recordedOrigin(root) : undefined) ?? originOf(scope, base);
  if (!mutableOrigins.has(origin)) {
    const reason =
      base[0] === ir.literalKind
        ? 'the left side is immutable during shader execution. Try using tgpu.privateVar or buffers'
        : (immutabilityReasons[origin] ?? 'the left side is not a reference to an existing value');
    throw new WgslTypeError(`'${stringifyNode(source)}' is invalid, because ${reason}.`);
  }
  return target;
}

/** `target` read through: an implicit pointer becomes its pointee */
export function derefImplicit(g: Generator, node: ir.ExprNode): ir.ExprNode {
  if (typing.isPtr(node[1]) && fnScope(g).flags(node) & IMPLICIT_PTR) {
    return [ir.unaryKind, typing.derefType(node[1]), '*', node];
  }
  return node;
}

/**
 * A copy of an expression for a second use in the same statement (`a[i] = a[i] * b`).
 * Declarations are references and stay shared, everything else is copied.
 */
export function copyExpr(node: ir.ExprNode): ir.ExprNode {
  if (ir.isValueDecl(node)) {
    return node;
  }
  const mapped = mapChildren(node, (child) =>
    ir.isExpr(child as ir.IRNode) ? copyExpr(child as ir.ExprNode) : child,
  );
  return mapped === node ? ([...node] as unknown as ir.ExprNode) : mapped;
}

// ---------------------------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------------------------

function isHandleType(t: ir.TypeNode): boolean {
  const kind = ir.kindOf(t);
  return kind >= ir.texture1dKind && kind <= ir.samplerComparison;
}

/** A value WGSL can evaluate at shader creation: literals, `const`s and what's built from them */
function isConstExpr(node: ir.ExprNode): boolean {
  switch (node[0]) {
    case ir.literalKind:
    case ir.constKind:
    case ir.globalConstKind:
      return true;
    case ir.memberKind:
    case ir.swizzleKind:
      return isConstExpr(node[2]);
    case ir.indexKind:
      return isConstExpr(node[2]) && isConstExpr(node[3]);
    case ir.unaryKind:
      return node[2] !== '&' && node[2] !== '*' && isConstExpr(node[3]);
    case ir.binaryKind:
      return isConstExpr(node[3]) && isConstExpr(node[4]);
    case ir.constructKind:
      return node[2].every(isConstExpr);
    default:
      return false;
  }
}

/** A `const` declaration or a part of one, read through constant indices */
/**
 * Whether `node` reads a local `const`. v1 forgot that a local was a constant, so a `const`
 * initialized from one became a `let`, and so does it here.
 */
function refersToLocalConst(node: ir.Node): boolean {
  if (typeof node !== 'object' || node === null) {
    return false;
  }
  const kind = ir.kindOf(node as ir.IRNode);
  if (kind === ir.constKind) {
    return true;
  }
  if (ir.isLocalDecl(node as ir.IRNode) || ir.isType(node as ir.IRNode)) {
    return false;
  }
  let found = false;
  forEachChild(node as ir.IRNode, (child) => {
    found ||= refersToLocalConst(child);
  });
  return found;
}

function isConstReference(node: ir.ExprNode): boolean {
  const root = rootOf(node);
  return (root[0] === ir.constKind || root[0] === ir.globalConstKind) && isConstExpr(node);
}

function suggestion(declaration: string, rhs: string, value: Value): string {
  if (!isBox(value)) {
    return '';
  }
  const v = value.value;
  if (v === null || v === undefined || typeof v === 'string') {
    return '';
  }
  return `
-----
- Try using or defining a schema that matches your desired value the most, and wrap the value with it: '${declaration} = Schema(${rhs})'
-----`;
}

function unknownTypeError(declaration: string, initNode: tinyest.Expression, value: Value) {
  const rhs = stringifyNode(initNode);
  return new WgslTypeError(
    `'${declaration} = ${rhs}' is invalid, cannot determine WGSL type of '${rhs}'${suggestion(declaration, rhs, value)}`,
  );
}

/** The initializer of a local as a node, or an error naming the declaration */
function initializerNode(
  g: Generator,
  declaration: string,
  initNode: tinyest.Expression,
  value: Value,
): ir.ExprNode {
  let node: ir.ExprNode;
  if (isBox(value)) {
    const v = value.value;
    if (v === null || v === undefined || typeof v === 'string') {
      throw unknownTypeError(declaration, initNode, value);
    }
    try {
      node = g.ctx.toNode(value);
    } catch (err) {
      if (err instanceof WgslTypeError) {
        throw unknownTypeError(declaration, initNode, value);
      }
      throw err;
    }
  } else {
    node = value;
  }
  if (node[1] === ir.voidType || node[1] === ir.unknownType) {
    throw unknownTypeError(declaration, initNode, value);
  }
  return node;
}

/** `const x = d.ref(value)`: a `var` holding the value, `x` stands for a pointer to it */
function refLocal(scope: FnScope, id: string, ref: RefOperator): ir.VarDecl {
  const decl: ir.VarDecl = [ir.varKind, ref.ptrType[2], id, ref.value];
  scope.setOrigin(decl, 'local-def');
  scope.setFlags(decl, MUTATED);
  scope.define(id, [ir.unaryKind, ref.ptrType, '&', decl]);
  return decl;
}

/**
 * A JavaScript `const`. Its value needs a WGSL type, as in the old generator: a function, a
 * schema or a plain object known at generation time can't be stored. A texture or a sampler is
 * an alias of the handle and declares nothing. A reference becomes an implicit pointer, a
 * constant a `const`, anything else a `let` (which becomes a `var` if it's written through
 * later).
 */
function constLocal(
  g: Generator,
  scope: FnScope,
  id: string,
  initNode: tinyest.Expression,
  init: Value,
): ir.LocalDecl | undefined {
  let value = init;
  if (isBox(value) && value.value instanceof RefOperator) {
    return refLocal(scope, id, value.value);
  }
  if (isBox(value)) {
    const own = getOwnSnippet(value.value);
    if (own !== undefined) {
      value = own;
    }
  }
  // Every `const` has a WGSL type, also one holding a value known at generation time
  const node = initializerNode(g, `const ${id}`, initNode, value);
  const type = node[1];
  if (isHandleType(type)) {
    scope.define(id, node);
    return undefined;
  }

  if (node[0] === ir.unaryKind && node[2] === '&') {
    const rhs = stringifyNode(initNode);
    throw new WgslTypeError(
      `'const ${id} = ${rhs}' is invalid, cannot store ${rhs} in a variable if it references another value. Copy the value passed into d.ref() instead, or inline ${rhs}.`,
    );
  }
  let origin = originOf(scope, node);
  let flags = 0;
  if (isCopy(init)) {
    origin = 'runtime';
    flags = OWNS_COPY;
  }

  let decl: ir.LocalDecl;
  let declOrigin: Origin = 'local-def';
  if (typing.isPtr(type)) {
    // An alias keeps the parameter or local pointer’s access convention.
    decl = [ir.letKind, type, id, node];
    flags |= (scope.flags(node) & IMPLICIT_PTR) | ALIAS;
    declOrigin = origin;
  } else if (origin === 'argument') {
    // Arguments are immutable. A scalar copied out of one is a plain local, anything else keeps
    // the restrictions of the argument.
    decl = [ir.letKind, type, id, node];
    declOrigin = typing.isScalar(type) ? 'local-def' : 'argument';
    scope.setFlags(decl, flags);
    scope.setOrigin(decl, declOrigin);
    scope.define(id, decl);
    return decl;
  } else if (
    !(flags & OWNS_COPY) &&
    ((node[0] === ir.rawExprKind && origin === 'constant') ||
      isConstReference(node) ||
      (typing.isScalar(type) && isConstExpr(node))) &&
    !refersToLocalConst(node)
  ) {
    decl = [ir.constKind, type, id, node];
    declOrigin = 'constant';
  } else if (origin === 'runtime-immutable-def' && !typing.isScalar(type)) {
    // A runtime index into a module constant yields a value without an address.
    decl = [ir.letKind, type, id, node];
    declOrigin = origin;
  } else if (typing.isScalar(type) || isValueOrigin(origin)) {
    decl = [ir.letKind, typing.concretize(type), id, defaultInitializer(g.ctx, node)];
  } else {
    // A reference: the local is an implicit pointer to it, so writes go through to the original
    const ptr = typing.addressOf(node);
    scope.markWritten(node);
    decl = [ir.letKind, ptr, id, [ir.unaryKind, ptr, '&', node]];
    flags |= IMPLICIT_PTR | ALIAS;
    declOrigin = origin;
  }
  scope.setFlags(decl, flags);
  scope.setOrigin(decl, declOrigin);
  scope.define(id, decl);
  return decl;
}

/**
 * A JavaScript `let`: a `let` that becomes a `var` once it's written. It can't hold a texture, a
 * sampler or a reference to non-scalar memory (that would need a copy).
 */
function letLocal(
  g: Generator,
  scope: FnScope,
  id: string,
  initNode: tinyest.Expression,
  init: Value,
): ir.LocalDecl {
  if (isBox(init) && init.value instanceof RefOperator) {
    const rhs = stringifyNode(initNode);
    throw new WgslTypeError(
      `'let ${id} = ${rhs}' is invalid, cannot initialize 'let' variables with d.ref()
-----
- Try 'const ${id} = ${rhs}'.
-----`,
    );
  }
  let node = initializerNode(g, `let ${id}`, initNode, init);
  if (typing.isPtr(node[1]) && scope.flags(node) & IMPLICIT_PTR) {
    node = convertNode(g.ctx, node, typing.derefType(node[1]));
  }
  const type = node[1];
  if (isHandleType(type)) {
    const rhs = stringifyNode(initNode);
    throw new WgslTypeError(
      `'let ${id} = ${rhs}' is invalid, because textures and samplers cannot be assigned to 'let' variable declarations.
-----
- Try 'const ${id} = ${rhs}' instead.
-----`,
    );
  }
  let flags = 0;
  if (isCopy(init)) {
    flags = OWNS_COPY;
  } else if (!typing.isScalar(type) && !isValueOrigin(originOf(scope, node))) {
    const rhs = stringifyNode(initNode);
    throw new WgslTypeError(
      `'let ${id} = ${rhs}' is invalid, because references cannot be assigned to 'let' variable declarations.
-----
- Try 'let ${id} = ${typeName(type)}(${rhs})' if you need to reassign '${id}' later
- Try 'const ${id} = ${rhs}' if you won't reassign '${id}' later.
-----`,
    );
  }
  const decl: ir.LetDecl = [
    ir.letKind,
    typing.concretize(type),
    id,
    defaultInitializer(g.ctx, node),
  ];
  scope.setFlags(decl, flags);
  scope.setOrigin(decl, 'local-def');
  scope.define(id, decl);
  return decl;
}

export function declaration(
  g: Generator,
  node: tinyest.Let | tinyest.Const,
  out: ir.StmtNode[],
): void {
  const scope = fnScope(g);
  const id = identifierOf(node[1]);
  const initNode = node[2];
  if (initNode === undefined) {
    throw new Error(`'${stringifyNode(node)}' is invalid because all variables need initializers.`);
  }
  const init = g.expression(initNode);
  const decl =
    node[0] === NODE.const
      ? constLocal(g, scope, id, initNode, init)
      : letLocal(g, scope, id, initNode, init);
  if (decl !== undefined) {
    out.push(decl);
  }
}

// ---------------------------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------------------------

/** Operators that WGSL has a compound assignment for */
const compoundOperators = new Set(['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>']);

export function assignment(
  g: Generator,
  node: tinyest.AssignmentExpression,
  out: ir.StmtNode[],
): void {
  const scope = fnScope(g);
  let lhs = derefImplicit(g, assertWritable(scope, g.expression(node[1]), node));
  const type = lhs[1];
  // WGSL shifts unsigned values logically. Keep the compound assignment so the address is evaluated once.
  const op = node[2] === '>>>=' && typing.componentOf(type) === ir.u32 ? '>>=' : node[2];
  scope.markWritten(lhs);
  if (lhs[0] === ir.swizzleKind && lhs[3].length > 1) {
    const [, , base, lanes] = lhs;
    if (new Set(lanes).size !== lanes.length) {
      throw new WgslTypeError(`Cannot write a repeated swizzle component in '${lanes}'.`);
    }
    // Preserve the address even if the RHS changes an index used by the target.
    if (
      !ir.isValueDecl(base) &&
      !(base[0] === ir.unaryKind && base[2] === '*' && ir.isValueDecl(base[3]))
    ) {
      const ptr = g.hoist([ir.unaryKind, typing.addressOf(base), '&', base], 'target');
      lhs = [ir.swizzleKind, type, [ir.unaryKind, base[1], '*', ptr], lanes];
    }
  }
  if (op === '=') {
    const read = () => g.expression(node[3]);
    const referenceError = () =>
      new WgslTypeError(
        `'${stringifyNode(node)}' is invalid, because references cannot be assigned.\n-----\nTry '${stringifyNode(node[1])} = ${typeName(type)}(${stringifyNode(node[3])})' to copy the value instead.\n-----`,
      );
    // JavaScript evaluates the target before the right side: its address is kept by `after`
    const target: Value[] = [lhs];
    const [rhs, copied] = g.withExpectedType(type, () => {
      const value = g.after(target, read, 1);
      if (
        !isBox(value) &&
        typing.isPtr(value[1]) &&
        !typing.isPtr(type) &&
        !(scope.flags(value) & IMPLICIT_PTR)
      ) {
        // An explicit pointer (a `d.ref` parameter) is a reference too, not a value to convert
        throw referenceError();
      }
      return [convert(g, value, type, node[3]), isCopy(value)] as const;
    });
    if (!typing.isScalar(type) && !isValueOrigin(originOf(scope, rhs)) && !copied) {
      throw referenceError();
    }
    store(g, out, target[0] as ir.ExprNode, '=', rhs);
    return;
  }
  const binaryOp = op.slice(0, -1) as tinyest.BinaryOperator;
  if (compoundOperators.has(binaryOp)) {
    // JavaScript reads the target before the right side. If the right side hoists, `after` keeps
    // the target's address and its old value, and the store is `target = old op rhs`.
    const operands: Value[] = [lhs, lhs];
    // The right-hand side takes the type of the left-hand side when it can (a shift amount is
    // unsigned), so the operator keeps the type of what it writes
    let rhs = g.after(operands, () => g.ctx.toNode(g.expression(node[3])), 1);
    const shift = binaryOp === '<<' || binaryOp === '>>';
    const target = shift
      ? typing.isVector(type)
        ? vecOf(typing.componentCount(type), ir.u32)
        : ir.u32
      : type;
    if (typing.conversion(argumentType(g.ctx, rhs), target, true) !== typing.NO_CONVERSION) {
      rhs = convertNode(g.ctx, rhs, target);
    }
    let signature: typing.Signature;
    try {
      signature = typing.binarySignature(binaryOp as typing.BinaryOperator, type, rhs[1]);
    } catch (err) {
      if (err instanceof typing.SignatureError) {
        throw new WgslTypeError(`Expression '${stringifyNode(node)}' is invalid: ${err.message}.`);
      }
      throw err;
    }
    if (typing.typesEqual(signature.returnType, type)) {
      const converted = convertNode(g.ctx, rhs, signature.argTypes[1] as ir.TypeNode);
      const [place, old] = operands as [ir.ExprNode, ir.ExprNode];
      if (old === lhs) {
        store(g, out, lhs, op as ir.AssignmentOperator, converted);
      } else {
        const value: ir.ExprNode = [
          ir.binaryKind,
          type,
          binaryOp as ir.BinaryOperator,
          old,
          converted,
        ];
        store(g, out, place, '=', value);
      }
      return;
    }
  }
  throw new WgslTypeError(`Unsupported assignment operator ${op}.`);
}

function store(
  g: Generator,
  out: ir.StmtNode[],
  lhs: ir.ExprNode,
  op: ir.AssignmentOperator,
  rhs: ir.ExprNode,
): void {
  if (lhs[0] !== ir.swizzleKind || lhs[3].length === 1) {
    out.push([ir.assignKind, op, lhs, rhs]);
    return;
  }
  // Snapshot before the first component store, including for overlapping permutations.
  const value = g.hoist(
    op === '=' ? rhs : [ir.binaryKind, lhs[1], op.slice(0, -1) as ir.BinaryOperator, lhs, rhs],
    'swizzle',
  );
  const component = typing.componentOf(lhs[1]) as ir.TypeNode;
  for (let i = 0; i < lhs[3].length; i++) {
    out.push([
      ir.assignKind,
      '=',
      [ir.swizzleKind, component, copyExpr(lhs[2]), lhs[3][i] as string],
      [ir.swizzleKind, component, value, 'xyzw'[i] as string],
    ]);
  }
}

/** An assignment or update where a value is expected */
export function assignmentValue(
  _g: Generator,
  node: tinyest.AssignmentExpression | tinyest.PreUpdate | tinyest.PostUpdate,
): never {
  throw new Error(
    node[0] === NODE.assignmentExpr
      ? `'${stringifyNode(node)}' is invalid because assignment is only allowed as a standalone statement.`
      : `'${stringifyNode(node)}' is invalid because update is only allowed as a statement.`,
  );
}

export function update(
  g: Generator,
  node: tinyest.PreUpdate | tinyest.PostUpdate,
  out: ir.StmtNode[],
): void {
  const scope = fnScope(g);
  const target = derefImplicit(g, assertWritable(scope, g.expression(node[2]), node));
  if (!typing.isNumericScalar(target[1])) {
    throw new WgslTypeError(
      `'${stringifyNode(node)}' is invalid, '${node[1]}' only applies to numeric scalars.`,
    );
  }
  scope.markWritten(target);
  if (target[1] === ir.f32 || target[1] === ir.f16) {
    out.push([
      ir.assignKind,
      node[1] === '++' ? '+=' : '-=',
      target,
      [ir.literalKind, target[1], 1],
    ]);
  } else {
    out.push([ir.incDecKind, node[1], target]);
  }
}

// ---------------------------------------------------------------------------------------------
// Blocks and control flow
// ---------------------------------------------------------------------------------------------

/** Whether control never reaches the statement after `node` */
export function endsControlFlow(node: ir.StmtNode): boolean {
  if (node === ir.breakStmt || node === ir.continueStmt) {
    return true;
  }
  if (typeof node === 'number') {
    return false;
  }
  if (node[0] === ir.returnKind) {
    return true;
  }
  if (node[0] === ir.ifKind) {
    return node[3] !== undefined && endsControlFlow(node[2]) && endsControlFlow(node[3]);
  }
  if (node[0] === ir.switchKind) {
    return node[2].every((clause) => endsControlFlow(clause[3]) && !mayBreak(clause[3]));
  }
  if (node[0] === ir.blockKind) {
    const last = node[1][node[1].length - 1];
    return last !== undefined && endsControlFlow(last);
  }
  return false;
}

/**
 * Appends a block's statements to `out`, wrapped in the block only when it declares something
 * that must not leak into the enclosing scope.
 */
export function pushInlined(out: ir.StmtNode[], block: ir.BlockNode): void {
  const statements = block[1];
  if (statements.some((s) => typeof s === 'object' && ir.isLocalDecl(s))) {
    out.push(block);
  } else {
    out.push(...statements);
  }
}

/** The statements of a list in the current scope, stopping after one that ends control flow */
export function statementsOf(
  g: Generator,
  statements: readonly tinyest.Statement[],
): ir.StmtNode[] {
  const out: ir.StmtNode[] = [];
  for (const statement of statements) {
    const before = out.length;
    g.statement(statement, out);
    const last = out[out.length - 1];
    if (out.length > before && last !== undefined && endsControlFlow(last)) {
      break;
    }
  }
  return out;
}

/** A statement as a block of its own, for bodies written without braces */
export function asBlock(node: tinyest.Statement): tinyest.Block {
  return typeof node === 'object' && node[0] === NODE.block
    ? node
    : ([NODE.block, [node]] as unknown as tinyest.Block);
}

/** `{ ... }` written as a statement: its statements go to the enclosing block unless they declare */
export function blockStatement(g: Generator, node: tinyest.Block, out: ir.StmtNode[]): void {
  pushInlined(out, g.block(node));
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
  const alt = node[3];
  if (condition[0] === ir.literalKind) {
    // Known at generation time, only the branch taken is generated
    const taken = condition[2] ? node[2] : alt;
    if (taken === undefined) {
      return;
    }
    const block = asBlock(taken);
    const only = block[1].length === 1 ? block[1][0] : undefined;
    if (typeof only === 'object' && only[0] === NODE.if) {
      ifStatement(g, only as tinyest.If, out);
      return;
    }
    blockStatement(g, block, out);
    return;
  }
  const then = g.block(asBlock(node[2]));
  const otherwise = alt === undefined ? undefined : g.block(asBlock(alt));
  out.push([
    ir.ifKind,
    condition,
    then,
    otherwise === undefined || otherwise[1].length === 0 ? undefined : otherwise,
  ]);
}

/**
 * Loops that aren't unrolled reset the unrolling depth: `break` and `continue` in their body
 * belong to them.
 */
export function inLoop<T>(scope: FnScope, body: () => T): T {
  const unrolling = scope.unrolling;
  const switchDepth = scope.switchDepth;
  scope.switchDepth = 0;
  scope.unrolling = 0;
  try {
    return body();
  } finally {
    scope.unrolling = unrolling;
    scope.switchDepth = switchDepth;
  }
}

/** The single statement a `for` header slot holds, `undefined` for an empty slot */
function headerStatement(
  g: Generator,
  node: tinyest.Statement | null,
  what: string,
  hoisted?: ir.StmtNode[],
): ir.StmtNode | undefined {
  if (node === null) {
    return undefined;
  }
  const out: ir.StmtNode[] = [];
  g.header(node, out, hoisted);
  if (out.length > 1) {
    throw new WgslTypeError(`The ${what} of a for loop must be a single statement`);
  }
  return out[0];
}

export function forStatement(g: Generator, node: tinyest.For, out: ir.StmtNode[]): void {
  const scope = fnScope(g);
  const [, initNode, conditionNode, updateNode, body] = node;
  scope.pushBlock();
  try {
    // The initializer runs once, before the loop: its temporaries go before the loop too
    const init = headerStatement(g, initNode, 'initializer', out);
    const condition =
      conditionNode === null
        ? undefined
        : g.withoutHoisting(() => g.typedExpression(conditionNode, ir.bool));
    const step = headerStatement(g, updateNode, 'update');
    const block = inLoop(scope, () => g.block(asBlock(body)));
    out.push([ir.forKind, init, condition, step, block]);
  } finally {
    scope.popBlock();
  }
}

export function whileStatement(g: Generator, node: tinyest.While, out: ir.StmtNode[]): void {
  const scope = fnScope(g);
  const condition = g.withoutHoisting(() => g.typedExpression(node[1], ir.bool));
  const block = inLoop(scope, () => g.block(asBlock(node[2])));
  out.push([ir.whileKind, condition, block]);
}

export function continueStatement(g: Generator, _node: tinyest.Continue, out: ir.StmtNode[]): void {
  if (fnScope(g).unrolling > 0) {
    throw new WgslTypeError('Cannot unroll loop containing `continue`');
  }
  out.push(ir.continueStmt);
}

export function breakStatement(g: Generator, _node: tinyest.Break, out: ir.StmtNode[]): void {
  const scope = fnScope(g);
  if (scope.unrolling > scope.switchDepth) {
    throw new WgslTypeError('Cannot unroll loop containing `break`');
  }
  out.push(ir.breakStmt);
}

// ---------------------------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------------------------

interface Clause {
  readonly isDefault: boolean;
  readonly selectors: ir.ExprNode[];
  readonly body: ir.StmtNode[];
}

/**
 * Whether a `break` in `node` could leave an enclosing `switch`. Raw code may contain one.
 */
function mayBreak(node: ir.Node): boolean {
  if (node === ir.breakStmt) {
    return true;
  }
  const kind = ir.kindOf(node as ir.IRNode);
  if (
    kind === ir.switchKind ||
    kind === ir.whileKind ||
    kind === ir.forKind ||
    kind === ir.loopKind
  ) {
    return false;
  }
  if (kind === ir.rawStmtKind || kind === ir.rawExprKind) {
    return true;
  }
  if (kind === ir.exprStmtKind) {
    return (node as ir.ExprStmtNode)[1][0] === ir.rawExprKind;
  }
  if (!ir.isStmt(node as ir.IRNode) || ir.isLocalDecl(node as ir.IRNode)) {
    return false;
  }
  let found = false;
  forEachChild(node as ir.IRNode, (child) => {
    if (!found && mayBreak(child)) {
      found = true;
    }
  });
  return found;
}

/** `null` when the value has no shader representation, so a test can say which one failed. */
function toNodeOrNull(g: Generator, value: Value): ir.ExprNode | null {
  try {
    return g.ctx.toNode(value);
  } catch {
    return null;
  }
}

export function switchStatement(g: Generator, node: tinyest.Switch, out: ir.StmtNode[]): void {
  const scope = fnScope(g);
  const [, discriminantNode, cases] = node;
  const discriminantValue = g.expression(discriminantNode);
  let consequents = cases.map(([, consequent]) => consequent);
  const known = knownValue(discriminantValue);
  const testValues: (Value | undefined)[] = [];
  let constant = known !== undefined;
  let matched = -1;
  for (const [test] of cases) {
    const value = test === null ? undefined : g.withoutHoisting(() => g.expression(test));
    testValues.push(value);
    if (value === undefined) continue;
    const selector = knownValue(value);
    if (!selector) constant = false;
    if (constant && selector?.value === known?.value) {
      matched = testValues.length - 1;
      break;
    }
  }

  let matchedCaseWasNotLast = false;
  let pruned = false;
  let discriminant: ir.ExprNode;
  let tests: (ir.ExprNode | null | undefined)[];
  if (constant) {
    if (matched === -1) matched = testValues.indexOf(undefined);
    if (matched === -1) {
      return;
    }
    const consequent = consequents.slice(matched).find((c) => c.length !== 0);
    if (consequent === undefined) {
      return;
    }
    // JavaScript falls through into the next case if this one doesn't end control flow
    matchedCaseWasNotLast = consequent !== consequents[consequents.length - 1];
    pruned = true;
    discriminant = [ir.literalKind, ir.u32, 0];
    tests = [undefined];
    consequents = [consequent];
  } else {
    discriminant = g.ctx.toNode(discriminantValue);
    tests = testValues.map((test) => (test === undefined ? undefined : toNodeOrNull(g, test)));
  }

  const discriminantType = argumentType(g.ctx, discriminant);
  const switchType = discriminantType === ir.u32 ? ir.u32 : ir.i32;
  try {
    discriminant = convertNode(g.ctx, discriminant, switchType);
  } catch {
    throw new WgslTypeError(
      `Cannot convert '${stringifyNode(discriminantNode)}' of type '${typeName(discriminantType)}' to any of the target types: [i32, u32]`,
    );
  }
  const seen = new Set<number>();
  const selectors = tests.map((test, i) => {
    if (test === undefined) {
      return undefined;
    }
    let converted: ir.ExprNode;
    try {
      if (test === null) {
        throw new Error('no shader representation');
      }
      converted = convertNode(g.ctx, test, switchType);
    } catch {
      if (test === null) {
        throw new Error(`Failed to convert one of the switch tests to '${typeName(switchType)}'`);
      }
      throw new WgslTypeError(
        `Cannot convert '${stringifyNode(cases[i]?.[0] as tinyest.Expression)}' of type '${typeName(argumentType(g.ctx, test))}' to any of the target types: [${typeName(switchType)}]`,
      );
    }
    if (!isConstExpr(converted)) {
      throw new Error(`All of switch tests must be constant.
Test '${stringifyNode(cases[i]?.[0] as tinyest.Expression)}' is not constant, making the following switch statement invalid.
This error may be caused by an implicit conversion.
${stringifyNode(node)}`);
    }
    const value = typing.constantInt(converted);
    if (value !== undefined) {
      if (seen.has(value)) throw new WgslTypeError(`Duplicate switch selector ${value}.`);
      seen.add(value);
    }
    return converted;
  });

  const bodies = consequents.map((consequent) => {
    const previous = scope.switchDepth;
    scope.switchDepth = scope.unrolling;
    scope.pushBlock();
    try {
      return statementsOf(g, consequent);
    } finally {
      scope.popBlock();
      scope.switchDepth = previous;
    }
  });

  const lastChecked = matchedCaseWasNotLast ? bodies.length : bodies.length - 1;
  for (let i = 0; i < lastChecked; i++) {
    const last = bodies[i]?.at(-1);
    if (consequents[i]?.length && (last === undefined || !endsControlFlow(last))) {
      throw new Error(`Switch statement cannot have non-trivial fallthrough.
The following switch statement is invalid:
${stringifyNode(node)}`);
    }
  }

  const clauses: Clause[] = [];
  let group: { isDefault: boolean; selectors: ir.ExprNode[] } = { isDefault: false, selectors: [] };
  bodies.forEach((body, i) => {
    const selector = selectors[i];
    if (selector === undefined) {
      group.isDefault = true;
    } else {
      group.selectors.push(selector);
    }
    if (body.length > 0 || i === bodies.length - 1) {
      if (body.at(-1) === ir.breakStmt) {
        body = body.slice(0, -1);
      }
      clauses.push({ ...group, body });
      group = { isDefault: false, selectors: [] };
    }
  });
  if (!clauses.some((clause) => clause.isDefault)) {
    clauses.push({ isDefault: true, selectors: [], body: [] });
  }

  // A pruned switch whose case can't break out of it is just a block
  const only = clauses.length === 1 ? clauses[0] : undefined;
  if (pruned && only !== undefined && only.selectors.length === 0 && !only.body.some(mayBreak)) {
    out.push([ir.blockKind, only.body]);
    return;
  }

  out.push([
    ir.switchKind,
    discriminant,
    clauses.map(({ isDefault, selectors, body }) => [
      ir.caseClauseKind,
      isDefault,
      selectors,
      [ir.blockKind, body],
    ]),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Expression statements
// ---------------------------------------------------------------------------------------------

const forbiddenStatements = new Set<number>([
  NODE.numericLiteral,
  NODE.booleanLiteral,
  NODE.identifier,
  NODE.binaryExpr,
  NODE.unaryExpr,
  NODE.logicalExpr,
  NODE.arrayExpr,
  NODE.objectExpr,
  NODE.nullLiteral,
]);

export function expressionStatement(
  g: Generator,
  node: tinyest.Expression,
  out: ir.StmtNode[],
): void {
  if (typeof node === 'boolean' || (typeof node === 'object' && forbiddenStatements.has(node[0]))) {
    if (typeof node === 'object' && node[0] === NODE.identifier) {
      identifierStatement(g, node[1], node, out);
      return;
    }
    throw new WgslForbiddenStatementError(node);
  }
  if (typeof node === 'string') {
    identifierStatement(g, node, node, out);
    return;
  }
  const value = g.expression(node);
  if (isBox(value)) {
    if (typeof value.value === 'string') {
      // Throws: a string in a statement reads like an attempt to inject code
      g.ctx.resolve(value.value);
    }
    if (isCopy(value)) {
      const expr = g.ctx.toNode(value);
      if (g.mayHaveSideEffects(expr)) out.push([ir.exprStmtKind, expr]);
    }
    // A JavaScript value evaluated for nothing, e.g. a comptime call returning `undefined`
    return;
  }
  if (value[0] === ir.builtinCallKind && value[2] === 'discard') {
    out.push(ir.discardStmt);
    return;
  }
  out.push([ir.exprStmtKind, value]);
}

/** A bare name as a statement: only a `tgpu['~unstable'].declare` means something there */
function identifierStatement(
  g: Generator,
  id: string,
  node: tinyest.Expression,
  out: ir.StmtNode[],
): void {
  const value = g.expression(node);
  if (isBox(value) && value.value instanceof TgpuDeclareImpl) {
    const decl = g.ctx.resolve(value.value);
    out.push([ir.useKind, decl as ir.RawDecl]);
    return;
  }
  throw new WgslForbiddenStatementError(id);
}
