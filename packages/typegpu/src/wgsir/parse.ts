import * as ir from './index.ts';
import { Parser, type Scope } from './parse/parser.ts';

export type { Scope } from './parse/parser.ts';

/** Parse a translation unit. Every source declaration becomes a root, in source order. */
export function parseWgsl(source: string, scope?: Scope): ir.Module {
  return new Parser(source, scope).module();
}

export function parseFunction(source: string, scope?: Scope): ir.FnDecl {
  const parser = new Parser(source, scope);
  const { directives, roots } = parser.module();
  const fn = roots[0];
  if (directives.length || roots.length !== 1 || fn?.[0] !== ir.fnKind)
    return parser.error('one function');
  return fn;
}

export interface Signature {
  readonly params: readonly ir.ParamDecl[];
  readonly returnType: ir.TypeNode;
}

/** Parse a braced function body. Parameter uses point to the supplied declarations. */
export function parseFunctionBody(
  source: string,
  signature: Signature,
  scope?: Scope,
): ir.BlockNode {
  const parser = new Parser(source, scope);
  const params = new Map<string | ir.Node, ir.Node>();
  for (const param of signature.params)
    if (param[2] !== undefined) parser.bind(param[2], param, params);
  const body = parser.functionBody(params, signature.returnType);
  parser.expect('');
  return body;
}

export function parseExpression(source: string, scope?: Scope): ir.ExprNode {
  const parser = new Parser(source, scope);
  const result = parser.expression();
  parser.expect('');
  return result;
}
