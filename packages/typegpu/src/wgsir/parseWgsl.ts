import * as ir from './index.ts';
import { anonymous } from './parse/lexer.ts';
import { Parser, type Scope } from './parse/parser.ts';
import { convert } from './parse/types.ts';

export type { Scope } from './parse/parser.ts';

/** Parse a translation unit. Every source declaration becomes a root, in source order. */
export function parseWgsl(source: string | ir.RawParts, options?: { scope?: Scope }): ir.Module {
  return new Parser(source, options?.scope).module();
}

/** Parse one declaration. Use parseWgsl for a snippet containing several declarations. */
export function parseRawDecl(node: ir.RawDecl, scope?: Scope): ir.GlobalDecl {
  const parser = new Parser(node[3], scope);
  const module = parser.module();
  if (module.roots.length !== 1 || module.enables.length) parser.error('one declaration');
  return module.roots[0] as ir.GlobalDecl;
}

export function parseRawExpr(node: ir.RawExprNode, scope?: Scope): ir.Expr {
  const parser = new Parser(node[2], scope);
  const expression = parser.expression();
  parser.expect('');
  if (
    expression[1] === ir.voidType &&
    node[1] !== ir.voidType &&
    (expression[0] === ir.externalValueKind || expression[0] === ir.callKind)
  ) {
    return expression[0] === ir.externalValueKind
      ? [ir.externalValueKind, node[1], expression[2]]
      : [ir.callKind, node[1], expression[2], expression[3]];
  }
  return convert(expression, node[1]);
}

/** A sequence of statements is returned as a block. */
export function parseRawStmt(node: ir.RawStmtNode, scope?: Scope): ir.Stmt {
  const parser = new Parser(node[1], scope);
  parser.scopes.push(new Map());
  const out: ir.Stmt[] = [];
  for (const dep of parser.uses) out.push([ir.useKind, dep]);
  parser.statements(out);
  parser.expect('');
  return out.length === 1 ? (out[0] as ir.Stmt) : [ir.blockKind, out];
}

/**
 * Copy the graph, parsing raw nodes in dependency order. A module template
 * can be an arbitrary fragment, so retain its text and lower its holes.
 * Name hints need not be unique. Only holes bind across raw snippet boundaries.
 */
export function lowerRaw(module: ir.Module): ir.Module {
  const copies = new Map<unknown, unknown>();
  const redirects = new Map<unknown, unknown>();
  const enables = [...module.enables];
  const extra = new Map<ir.GlobalDecl, readonly ir.GlobalDecl[]>();
  const fragments = new Map<ir.GlobalDecl, readonly ir.GlobalDecl[]>();

  function parts(input: ir.RawParts, scope?: Map<string, ir.Node>): ir.RawParts {
    const result: (ir.Node | string)[] = [];
    for (const part of input) {
      if (anonymous(part) || (typeof part === 'object' && part[0] === ir.useKind)) {
        const dep = part[0] === ir.useKind ? part[1] : part;
        const decl = visit(dep) as ir.GlobalDecl | undefined;
        // A tgpu.declare fragment spells out its own identifiers. These are
        // the only dependency names that can be looked up as literal text.
        if (scope) {
          for (const d of fragments.get(dep) ?? []) {
            const name = d[0] === ir.structKind ? d[1] : d[2];
            if (typeof name === 'string') scope.set(name, d);
          }
        }
        if (decl) result.push([ir.useKind, decl]);
      } else result.push(visit(part) as ir.Node | string);
    }
    return result;
  }

  function visit(value: unknown): unknown {
    if (!Array.isArray(value)) return value;
    if (copies.has(value)) return copies.get(value);
    // Publish a shell before visiting operands. In particular a raw function
    // contains itself at the position of its name.
    const copy: unknown[] = [];
    copies.set(value, copy);
    let parsed: ir.Node;
    switch (value[0]) {
      case ir.rawDeclKind: {
        const node = value as unknown as ir.RawDecl;
        copy.push(ir.rawDeclKind, visit(node[1]), node[2], [copy]);
        const scope = new Map<string, ir.Node>();
        const source = parts(node[3], scope);
        copy[3] = source;
        const parser = new Parser(source, scope);
        const unit = parser.module();
        enables.push(...unit.enables);
        if (anonymous(node)) fragments.set(node, unit.roots);
        if (unit.roots.length !== 1 && node[3].includes(node)) {
          parser.error('a declaration');
        }
        if (!unit.roots.length) {
          copies.set(value, undefined);
          return undefined;
        }
        parsed = unit.roots[0] as ir.GlobalDecl;
        if (unit.roots.length > 1) extra.set(parsed, unit.roots.slice(1));
        break;
      }
      case ir.useKind: {
        const decl = visit(value[1]) as ir.GlobalDecl | undefined;
        if (decl) copy.push(ir.useKind, decl);
        else copy.push(ir.blockKind, []);
        return copy;
      }
      case ir.rawExprKind: {
        const scope = new Map<string, ir.Node>();
        parsed = parseRawExpr(
          [ir.rawExprKind, visit(value[1]) as ir.TypeNode, parts(value[2], scope)],
          scope,
        );
        break;
      }
      case ir.rawStmtKind: {
        const scope = new Map<string, ir.Node>();
        parsed = parseRawStmt([ir.rawStmtKind, parts(value[1], scope)], scope);
        break;
      }
      default:
        for (const child of value) copy.push(visit(child));
        return copy;
    }
    copies.set(value, parsed);
    redirects.set(copy, parsed);
    return parsed;
  }

  const roots: ir.GlobalDecl[] = [];
  for (const root of module.roots) {
    const decl = visit(root) as ir.GlobalDecl | undefined;
    if (!decl) continue;
    roots.push(decl);
    const rest = extra.get(decl);
    if (rest) {
      roots.push(...rest);
      extra.delete(decl);
    }
  }
  const template = module.template && parts(module.template);
  for (const rest of extra.values()) roots.push(...rest);

  // Back edges in mutually recursive declarations may still point at an
  // unfinished shell. Patch just the copies, never the input graph.
  const seen = new Set<unknown>();
  function patch(value: unknown) {
    if (!Array.isArray(value) || seen.has(value)) return;
    seen.add(value);
    for (let i = 0; i < value.length; i++) {
      if (redirects.has(value[i])) value[i] = redirects.get(value[i]);
      patch(value[i]);
    }
  }
  patch(roots);
  patch(template);
  return template === undefined ? { roots, enables } : { roots, enables, template };
}
