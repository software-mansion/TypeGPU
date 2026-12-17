import * as ir from './index.ts';
import { forEachChild, mapChildren } from './meta.ts';
import { sourceOf, withSource } from './source.ts';
import { Parser, type Scope } from './parse/parser.ts';
import { isAbstract, typesEqual } from './typing.ts';

function isStatement(node: ir.Node): node is ir.RawExprNode | ir.RawStmtNode {
  return (
    typeof node === 'object' &&
    ((node[0] === ir.rawExprKind && node[1] === ir.voidType && node[2] === 'wgsl') ||
      (node[0] === ir.rawStmtKind && node[1] === 'wgsl'))
  );
}

/** Statements get their scope and terminator from their enclosing source. */
function expand(parts: ir.RawParts, imports: ir.RootNode[], out: (string | ir.Node)[] = []) {
  for (const part of parts) {
    if (typeof part === 'object' && part[0] === ir.useKind) imports.push(part[1]);
    else if (typeof part !== 'string' && isStatement(part))
      expand(part[0] === ir.rawStmtKind ? part[2] : part[3], imports, out);
    else out.push(part);
  }
  return out;
}

/**
 * Parse WGSL fragments, preserving other languages and unchanged subgraphs.
 * All caches are per invocation. Bindings and imported declarations are shared
 * by identity, while a snippet can mean different things in two lexical scopes.
 */
export function lowerRaw(
  module: ir.Module,
  scope?: Scope,
  /** Receives the declaration each replaced one was made from (a target reporting to a linker) */
  origins?: Map<ir.RootNode, ir.RootNode>,
): ir.Module {
  const copies = new Map<ir.Node, ir.Node>();
  const globals = new Map<string, () => ir.RootNode>();
  const outer: Scope = {
    get: (name) => {
      const node = globals.get(name)?.();
      if (node) return node;
      const provided = scope?.get(name);
      return provided === undefined ? undefined : visit(provided);
    },
  };
  const units = new Map<ir.RawDecl, ReturnType<typeof index>>();
  const directives = new Map(module.directives.map((d) => [d.join(' '), d]));
  const extra = new Set<ir.RootNode>();

  function parserFor(parts: ir.RawParts, local: Scope, imports: ir.RootNode[]) {
    const parser = new Parser(expand(parts, imports), local);
    parser.lowerHole = (part, at) =>
      typeof part === 'object' && part[0] === ir.rawExprKind && part[2] === 'wgsl'
        ? expression(part, at)
        : visit(part);
    return parser;
  }

  function index(raw: ir.RawDecl) {
    const imports: ir.RootNode[] = [];
    const parser = parserFor(raw[4], outer, imports);
    parser.self = raw[2];
    const { entries, directives: added } = parser.indexModule();
    for (const d of added) directives.set(d.join(' '), d);
    for (const [name, entry] of parser.globals) {
      if (globals.has(name)) parser.error('a fresh name', entry.start);
      globals.set(name, () => parser.resolve(entry));
    }
    parser.uses = () => imports.flatMap(declarations);
    return { parser, entries, imports };
  }

  // A literal name may be referenced by an earlier snippet, including a
  // sibling inside a use dependency. A generated name hint is never a binding.
  const seen = new Set<ir.Node>();
  const pending: ir.Node[] = [...module.roots];
  let raw = false;
  while (pending.length) {
    const node = pending.pop() as ir.Node;
    if (typeof node === 'number' || seen.has(node)) continue;
    seen.add(node);
    if (node[0] === ir.rawDeclKind && node[3] === 'wgsl') units.set(node, index(node));
    if (
      (node[0] === ir.rawExprKind && node[2] === 'wgsl') ||
      (node[0] === ir.rawStmtKind && node[1] === 'wgsl')
    )
      raw = true;
    forEachChild(node, (child) => pending.push(child));
  }
  if (!raw && !units.size) return module;

  function declarations(decl: ir.RootNode): ir.RootNode[] {
    // The optional scope can introduce dependencies outside the original module.
    if (decl[0] === ir.rawDeclKind && decl[3] === 'wgsl' && !units.has(decl))
      units.set(decl, index(decl));
    const unit = decl[0] === ir.rawDeclKind && units.get(decl);
    if (!unit) return [visit(decl) as ir.RootNode];
    const roots = unit.entries.map((entry) => unit.parser.resolve(entry));
    if (!roots.some((root) => root[0] === ir.fnKind)) {
      for (const dep of unit.imports.flatMap(declarations)) extra.add(dep);
    }
    if (roots.length === 1) origins?.set(roots[0] as ir.RootNode, decl);
    return roots;
  }

  function expression(node: ir.RawExprNode, local: Scope): ir.ExprNode {
    const imports: ir.RootNode[] = [];
    const parser = parserFor(node[3], local, imports);
    for (const dep of imports.flatMap(declarations)) extra.add(dep);
    const expr = parser.expression();
    parser.expect('');
    const type = visit(node[1]) as ir.TypeNode;
    if (expr[1] === ir.unresolvedType && type !== ir.voidType) {
      if (expr[0] === ir.externalValueKind) return [ir.externalValueKind, type, expr[2]];
      if (expr[0] === ir.callKind) return [ir.callKind, type, expr[2], expr[3]];
    }
    if (
      isAbstract(expr[1]) &&
      !typesEqual(expr[1], type) &&
      !isAbstract(type) &&
      type !== ir.voidType
    )
      return [ir.constructKind, type, [expr]];
    return expr;
  }

  function statements(
    parts: ir.RawParts,
    locals = new Map<string | ir.Node, ir.Node>(),
  ): ir.StmtNode[] {
    const imports: ir.RootNode[] = [];
    const parser = parserFor(parts, outer, imports);
    const body: ir.StmtNode[] = imports.flatMap(declarations).map((dep) => [ir.useKind, dep]);
    parser.scopes.push(locals);
    parser.statements(body);
    parser.expect('');
    return body;
  }

  function statement(parts: ir.RawParts): ir.StmtNode {
    const parsed = statements(parts);
    return parsed.length === 1 ? (parsed[0] as ir.StmtNode) : [ir.blockKind, parsed];
  }

  // A raw statement may declare a name used by a later raw statement in the
  // same block. Inserting a block around each snippet would hide that name.
  function lowerBlock(block: ir.BlockNode): ir.BlockNode | undefined {
    if (
      !block[1].some(
        (stmt) =>
          typeof stmt === 'object' &&
          (isStatement(stmt) || (stmt[0] === ir.exprStmtKind && isStatement(stmt[1]))),
      )
    )
      return;
    const locals = new Map<string | ir.Node, ir.Node>();
    const body: ir.StmtNode[] = [];
    for (const stmt of block[1]) {
      if (typeof stmt === 'object' && stmt[0] === ir.rawStmtKind && stmt[1] === 'wgsl')
        body.push(...statements(stmt[2], locals));
      else if (typeof stmt === 'object' && stmt[0] === ir.exprStmtKind && isStatement(stmt[1]))
        body.push(...statements([stmt[1], '\n;'], locals));
      else body.push(visit(stmt) as ir.StmtNode);
    }
    const result: ir.BlockNode = block[2]
      ? [ir.blockKind, body, block[2].map((a) => visit(a) as ir.AttributeNode)]
      : [ir.blockKind, body];
    const source = sourceOf(block);
    return source ? withSource(result, source) : result;
  }

  function replacement(node: ir.Node): ir.Node | undefined {
    if (typeof node === 'number') return node;
    switch (node[0]) {
      case ir.blockKind:
        return lowerBlock(node);
      case ir.rawDeclKind: {
        if (node[3] !== 'wgsl') break;
        const roots = declarations(node);
        if (roots.length !== 1) units.get(node)?.parser.error('one declaration in a WGSL hole');
        return roots[0];
      }
      case ir.useKind: {
        if (node[1][0] !== ir.rawDeclKind || node[1][3] !== 'wgsl') break;
        const deps = declarations(node[1]).map((d): ir.UseNode => [ir.useKind, d]);
        return deps.length === 1 ? deps[0] : [ir.blockKind, deps];
      }
      case ir.externalNameKind: {
        const decl = globals.get(node[1])?.();
        if (decl?.[0] === ir.aliasKind) return decl[1];
        if (decl?.[0] === ir.structKind || decl?.[0] === ir.fnKind) return decl;
        break;
      }
      case ir.externalValueKind: {
        const decl = globals.get(node[2])?.();
        if (decl && ir.isGlobalValueDecl(decl)) return decl;
        break;
      }
      case ir.exprStmtKind:
        if (isStatement(node[1])) return statement([node[1], '\n;']);
        break;
      case ir.rawExprKind:
        if (node[2] === 'wgsl') return expression(node, outer);
        break;
      case ir.rawStmtKind:
        if (node[1] === 'wgsl') return statement(node[2]);
    }
    return undefined;
  }

  // Deep variadic calls are common. Only crossing into raw source recurses.
  function visit(root: ir.Node): ir.Node {
    const stack: ir.Node[] = [root];
    while (stack.length) {
      const node = stack.pop() as ir.Node;
      if (copies.has(node)) continue;
      const parsed = replacement(node);
      if (parsed !== undefined) {
        copies.set(node, parsed);
        continue;
      }
      const start = stack.length;
      stack.push(node);
      forEachChild(node, (child) => {
        if (!copies.has(child)) stack.push(child);
      });
      if (stack.length === start + 1) {
        stack.pop();
        copies.set(
          node,
          mapChildren(node, (child) => copies.get(child) as ir.Node),
        );
      }
    }
    return copies.get(root) as ir.Node;
  }

  const roots = module.roots.flatMap(declarations);
  for (const [from, to] of origins ? copies : []) {
    if (from !== to && ir.isRoot(from)) origins?.set(to as ir.RootNode, from);
  }
  return {
    ...module,
    directives: [...directives.values()],
    roots: [...new Set([...extra, ...roots])],
  };
}
