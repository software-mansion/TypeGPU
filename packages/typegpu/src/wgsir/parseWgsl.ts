import * as ir from './index.ts';
import { anonymous } from './parse/lexer.ts';
import { Parser, type Scope } from './parse/parser.ts';
import type { FlattenState } from './target.ts';

export type { Scope } from './parse/parser.ts';

/** Parse a translation unit. Every source declaration becomes a root, in source order. */
export function parseWgsl(source: string | ir.RawParts, options?: { scope?: Scope }): ir.Module {
  return new Parser(source, options?.scope).module();
}

/**
 * Which supplied names would be looked up outside this WGSL translation unit?
 * Local bindings, member names and comments don't count. An external can
 * shadow a predeclared name such as sin. No external values are evaluated.
 */
export function findWgslExternals(source: string, candidates: Iterable<string>): Set<string> {
  const names = new Set(candidates);
  const used = new Set<string>();
  new Parser(source, {
    get(name) {
      if (names.has(name)) used.add(name);
      return undefined;
    },
  }).module();
  return used;
}

/** Parse one declaration. Use parseWgsl for a snippet containing several declarations. */
export function parseRawDecl(node: ir.RawDecl, scope?: Scope): ir.GlobalDecl {
  const parser = new Parser(node[3], scope);
  const module = parser.module();
  if (module.roots.length !== 1 || module.enables.length) parser.error('one declaration');
  return module.roots[0] as ir.GlobalDecl;
}

export function parseRawExpr(node: ir.RawExprNode, scope?: Scope): ir.Expr {
  return new Parser(node[2], scope).rawExpression(node[1]);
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
 * For targets that need a fully structured module. The resolve template must
 * be a WGSL translation unit. Use lowerRaw for arbitrary text templates.
 *
 * @example
 * tgpu.resolve([fn], { unstable_target: { ...wgslTarget, lowerRaw: lowerWgsl } })
 */
export function lowerWgsl(module: ir.Module, state?: FlattenState): ir.Module {
  if (!module.template) return lowerRaw(module, state);
  const fragment: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, module.template];
  return lowerRaw({ ...module, roots: [...module.roots, fragment], template: undefined }, state);
}

interface Fragment {
  roots: readonly ir.GlobalDecl[];
  scope: Scope;
}

// A namespace deduplicates declarations by identity. Reuse an earlier copy
// only once the target has actually emitted it, never after a failed parse.
type Copies = WeakMap<object, { node: object; fragment: Fragment | undefined }>;
let namespaces: WeakMap<FlattenState, Copies> | undefined;

/** Copy the graph, parsing raw nodes but retaining the text of arbitrary templates. */
export function lowerRaw(module: ir.Module, state?: FlattenState): ir.Module {
  let emitted = state && namespaces?.get(state);
  if (state && !emitted) {
    emitted = new WeakMap();
    (namespaces ??= new WeakMap()).set(state, emitted);
  }
  const copies = new Map<object, unknown>();
  const redirects = new Map<unknown, unknown>();
  const enables = [...module.enables];
  const fragments = new Map<object, Fragment>();

  function declarations(dep: ir.GlobalDecl): readonly ir.GlobalDecl[] {
    const decl = visit(dep) as ir.GlobalDecl | undefined;
    return fragments.get(dep)?.roots ?? (decl ? [decl] : []);
  }

  function parts(input: ir.RawParts, scope?: Map<string, ir.Node>, inDecl = false): ir.RawParts {
    const result: (ir.Node | string)[] = [];
    for (const part of input) {
      if (anonymous(part) || (typeof part === 'object' && part[0] === ir.useKind)) {
        const dep = part[0] === ir.useKind ? part[1] : part;
        for (const d of declarations(dep)) result.push([ir.useKind, d]);
        const fragment = fragments.get(dep);
        if (scope && fragment) for (const [name, node] of fragment.scope) scope.set(name, node);
      } else if (inDecl && typeof part === 'object' && part[0] === ir.rawExprKind) {
        // Defer parsing until the enclosing function's parameters and locals are in scope.
        result.push([ir.rawExprKind, visit(part[1]) as ir.TypeNode, parts(part[2], scope, true)]);
      } else result.push(visit(part) as ir.Node | string);
    }
    return result;
  }

  function visit(value: unknown): unknown {
    if (!Array.isArray(value)) return value;
    if (copies.has(value)) return copies.get(value);
    const previous = emitted?.get(value);
    if (previous && state?.names.has(previous.node)) {
      if (previous.fragment) fragments.set(value, previous.fragment);
      return previous.node;
    }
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
        const source = parts(node[3], scope, true);
        copy[3] = source;
        let unit: ir.Module;
        try {
          const parser = new Parser(source, scope);
          parser.lowerExpressions = true;
          unit = parser.module();
          if (unit.roots.length !== 1 && node[3].includes(node)) parser.error('a declaration');
        } catch (error) {
          if (error instanceof SyntaxError && node[2]) {
            throw new SyntaxError(`In '${node[2]}': ${error.message}`, { cause: error });
          }
          throw error;
        }
        enables.push(...unit.enables);
        if (anonymous(node)) {
          // A declaration fragment exposes both its own identifiers and those
          // of any nested fragments. Never use a generated name hint as a key.
          for (const d of unit.roots) {
            const name = d[0] === ir.structKind ? d[1] : d[2];
            if (typeof name === 'string') scope.set(name, d);
          }
          fragments.set(node, { roots: unit.roots, scope });
        }
        if (!unit.roots.length) {
          copies.set(value, undefined);
          return undefined;
        }
        parsed = unit.roots[0] as ir.GlobalDecl;
        break;
      }
      case ir.useKind: {
        const deps = declarations(value[1]);
        if (deps.length === 1) copy.push(ir.useKind, deps[0]);
        else
          copy.push(
            ir.blockKind,
            deps.map((d) => [ir.useKind, d]),
          );
        return copy;
      }
      case ir.rawExprKind: {
        const scope = new Map<string, ir.Node>();
        const parser = new Parser(parts(value[2], scope), scope);
        // A void snippet can be a comment used as an expression statement.
        parsed =
          value[1] === ir.voidType && !parser.text
            ? ir.blankLineStmt
            : parser.rawExpression(visit(value[1]) as ir.TypeNode);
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

  const roots = module.roots.flatMap(declarations);
  const template = module.template && parts(module.template);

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
  if (emitted) {
    for (const [original, copy] of copies) {
      if (
        Array.isArray(copy) &&
        typeof copy[0] === 'number' &&
        (copy[0] === ir.structKind || copy[0] >= ir.globalVarKind)
      ) {
        emitted.set(original, { node: copy, fragment: fragments.get(original) });
      }
    }
  }
  const lowered: ir.Module =
    template === undefined ? { roots, enables } : { roots, enables, template };
  if (!module.bindings) return lowered;
  // The copies of attributes need their indices too
  const bindings = new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>();
  for (const [attrib, index] of module.bindings) {
    bindings.set((copies.get(attrib) as typeof attrib | undefined) ?? attrib, index);
  }
  return { ...lowered, bindings };
}
