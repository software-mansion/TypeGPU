// Short constructors for hand-built IR in tests
import * as ir from '../../../src/wgsir/index.ts';

export const vec2f = [ir.vec2Kind, ir.f32] as const;
export const vec3f = [ir.vec3Kind, ir.f32] as const;
export const vec4f = [ir.vec4Kind, ir.f32] as const;
export const vec2i = [ir.vec2Kind, ir.i32] as const;
export const vec3u = [ir.vec3Kind, ir.u32] as const;
export const vec2u = [ir.vec2Kind, ir.u32] as const;

export const lit = (type: ir.TypeNode, value: number | bigint | boolean): ir.LiteralNode => [
  ir.literalKind,
  type,
  value,
];
export const f = (value: number) => lit(ir.f32, value);
export const i = (value: number) => lit(ir.i32, value);
export const u = (value: number) => lit(ir.u32, value);
export const ai = (value: number | bigint) => lit(ir.abstractInt, value);
export const af = (value: number) => lit(ir.abstractFloat, value);
export const yes = lit(ir.bool, true);

export const bin = (
  type: ir.TypeNode,
  op: ir.BinaryOperator,
  lhs: ir.ExprNode,
  rhs: ir.ExprNode,
): ir.BinaryNode => [ir.binaryKind, type, op, lhs, rhs];
export const un = (type: ir.TypeNode, op: ir.UnaryOperator, operand: ir.ExprNode): ir.UnaryNode => [
  ir.unaryKind,
  type,
  op,
  operand,
];
export const call = (type: ir.TypeNode, callee: ir.Callee, args: ir.ExprNode[] = []): ir.CallNode => [
  ir.callKind,
  type,
  callee,
  args,
];
export const builtin = (type: ir.TypeNode, name: string, args: ir.ExprNode[]): ir.BuiltinCallNode => [
  ir.builtinCallKind,
  type,
  name,
  args,
];
export const construct = (type: ir.TypeNode, args: ir.ExprNode[] = []): ir.ConstructNode => [
  ir.constructKind,
  type,
  args,
];
export const member = (type: ir.TypeNode, object: ir.ExprNode, name: string): ir.MemberNode => [
  ir.memberKind,
  type,
  object,
  name,
];
export const swizzle = (type: ir.TypeNode, object: ir.ExprNode, components: string): ir.SwizzleNode => [
  ir.swizzleKind,
  type,
  object,
  components,
];
export const index = (type: ir.TypeNode, object: ir.ExprNode, at: ir.ExprNode): ir.IndexNode => [
  ir.indexKind,
  type,
  object,
  at,
];

export const param = (
  type: ir.TypeNode,
  hint: string | undefined,
  attributes: ir.AttributeNode[] = [],
): ir.ParamDecl => [ir.paramKind, type, hint, attributes];
export const letDecl = (type: ir.TypeNode, hint: string | undefined, init: ir.ExprNode): ir.LetDecl => [
  ir.letKind,
  type,
  hint,
  init,
];
export const varDecl = (
  type: ir.TypeNode,
  hint: string | undefined,
  init?: ir.ExprNode,
): ir.VarDecl => [ir.varKind, type, hint, init];
export const constDecl = (
  type: ir.TypeNode,
  hint: string | undefined,
  init: ir.ExprNode,
): ir.ConstDecl => [ir.constKind, type, hint, init];

export const block = (...statements: ir.StmtNode[]): ir.BlockNode => [ir.blockKind, statements];
export const assign = (
  op: ir.AssignmentOperator,
  lhs: ir.ExprNode,
  rhs: ir.ExprNode,
): ir.AssignNode => [ir.assignKind, op, lhs, rhs];
export const ret = (value?: ir.ExprNode): ir.ReturnNode => [ir.returnKind, value];
export const exprStmt = (e: ir.ExprNode): ir.ExprStmtNode => [ir.exprStmtKind, e];

export const fn = (
  returnType: ir.TypeNode,
  hint: string | undefined,
  params: ir.ParamDecl[],
  body: ir.StmtNode[],
  attributes: ir.AttributeNode[] = [],
  returnAttributes: ir.AttributeNode[] = [],
): ir.FnDecl => [ir.fnKind, returnType, hint, params, block(...body), attributes, returnAttributes];

export const struct = (
  hint: string | undefined,
  members: [string, ir.TypeNode, ir.AttributeNode[]?][],
): ir.StructTypeNode => [
  ir.structKind,
  hint,
  members.map(([name, type, attributes = []]) => [name, type, attributes]),
];

export const globalConst = (
  type: ir.TypeNode,
  hint: string | undefined,
  init: ir.ExprNode,
): ir.GlobalConstDecl => [ir.globalConstKind, type, hint, init];

export const privateVar = (
  type: ir.TypeNode,
  hint: string | undefined,
  init?: ir.ExprNode,
): ir.GlobalVarDecl => [ir.globalVarKind, type, hint, init, [], 'private', undefined];

export const module = (
  roots: ir.RootNode[],
  directives: ir.DirectiveNode[] = [],
  bindings?: ir.Module['bindings'],
): ir.Module => ({ roots, directives, bindings });
