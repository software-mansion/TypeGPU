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
  const { template, ...rest } = module;
  const fragment: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, template];
  return lower({ ...rest, roots: [...module.roots, fragment] }, state, fragment);
}

interface Fragment {
  roots: readonly ir.GlobalDecl[];
  enables: readonly string[];
  scope: ReadonlyMap<string, ir.GlobalDecl>;
}

// A namespace deduplicates declarations by identity. Reuse an earlier copy
// only once the target has actually emitted it, never after a failed parse.
type Copies = WeakMap<
  object,
  | { node: object | undefined; fragment: Fragment | undefined }
  | { original: ir.GlobalDecl; key: object }
>;
let namespaces: WeakMap<FlattenState, Copies> | undefined;

function createNamespaceCopies(state: FlattenState): Copies {
  const entries: Copies = new WeakMap();
  (namespaces ??= new WeakMap()).set(state, entries);
  state.claimSource = (decl) => {
    const entry = entries.get(decl);
    return entry && 'original' in entry ? entry : undefined;
  };
  // Consult committed names lazily so resolveToIR and failed flattenings
  // cannot suppress a later emission when switching targets.
  state.aliasName = (decl) => {
    const entry = entries.get(decl);
    if (!entry) return;
    if ('original' in entry) {
      const name = state.names.get(entry.original);
      if (name !== '') return name;
      // An anonymous fragment spelled its declarations' names literally.
      const id = decl[0] === ir.structKind ? decl[1] : decl[2];
      return typeof id === 'string' ? id : '';
    }
    if (!entry.fragment) return entry.node && state.names.get(entry.node);
    if (entry.fragment.enables.some((extension) => !state.enabled?.has(extension))) return;
    return entry.fragment.roots.every((root) => state.names.has(root)) ? '' : undefined;
  };
  return entries;
}

/** Lower raw nodes, retaining structured subgraphs and the text of arbitrary templates. */
export function lowerRaw(module: ir.Module, state?: FlattenState): ir.Module {
  return lower(module, state);
}

function lower(module: ir.Module, state?: FlattenState, templateDecl?: ir.RawDecl): ir.Module {
  const cached = state && namespaces?.get(state);
  const copies = new Map<unknown[], unknown>();
  const redirects = new Map<unknown, unknown>();
  const enables = [...module.enables];
  const fragments = new Map<object, Fragment>();
  let changed = false;

  function declarations(dep: ir.GlobalDecl): readonly ir.GlobalDecl[] {
    const decl = visit(dep) as ir.GlobalDecl | undefined;
    return fragments.get(dep)?.roots ?? (decl ? [decl] : []);
  }

  function parts(
    input: ir.RawParts,
    scope?: Map<string, ir.GlobalDecl>,
    inDecl = false,
  ): ir.RawParts {
    const result: (ir.Node | string)[] = [];
    for (const part of input) {
      if (anonymous(part) || (typeof part === 'object' && part[0] === ir.useKind)) {
        const dep = part[0] === ir.useKind ? part[1] : part;
        for (const d of declarations(dep)) result.push([ir.useKind, d]);
        const fragment = fragments.get(dep);
        if (scope && fragment) for (const [name, node] of fragment.scope) scope.set(name, node);
      } else if (
        scope &&
        typeof part === 'object' &&
        part[0] === ir.rawExprKind &&
        part[1] === ir.voidType
      ) {
        // A nested statement gets its semicolon and lexical scope from the caller.
        result.push(...parts(part[2], scope, inDecl));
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
    // Walk structured operands iteratively. A single variadic min/max can
    // generate thousands of nested calls. Keep the original tuple whenever
    // all its children survived, including declaration and binding identities.
    const stack: unknown[][] = [];
    start(value, stack);
    while (stack.length) {
      const input = stack[stack.length - 1] as unknown[];
      const output = copies.get(input) as unknown[];
      if (output.length === input.length) {
        stack.pop();
        const deps = input[0] === ir.useKind && fragments.get(input[1] as object)?.roots;
        if (deps && deps.length !== 1) {
          copies.set(input, [ir.blockKind, deps.map((d) => [ir.useKind, d])]);
        } else if (output.every((child, i) => child === input[i])) copies.set(input, input);
        continue;
      }
      const child = input[output.length];
      if (!Array.isArray(child)) output.push(child);
      else if (copies.has(child)) output.push(copies.get(child));
      else start(child, stack);
    }
    return copies.get(value);
  }

  function start(value: unknown[], stack: unknown[][]) {
    const previous = cached?.get(value);
    if (previous && 'node' in previous && (!previous.node || state?.names.has(previous.node))) {
      if (previous.fragment) {
        fragments.set(value, previous.fragment);
        enables.push(...previous.fragment.enables);
      }
      changed = true;
      copies.set(value, previous.node);
      return;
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
        const scope = new Map<string, ir.GlobalDecl>();
        const source = parts(node[3], scope, true);
        copy[3] = source;
        let unit: ir.Module;
        try {
          const parser = new Parser(source, scope);
          parser.lowerExpressions = true;
          unit = parser.module();
          if (unit.roots.length !== 1 && node[3].includes(node)) parser.error('a declaration');
          if (anonymous(node)) {
            // Add only literal declarations to the scope inherited from nested
            // fragments. A generated dependency's name hint isn't a binding.
            for (const [name, entry] of parser.globals) {
              if (typeof name === 'string') scope.set(name, parser.resolve(entry));
            }
            fragments.set(node, { roots: unit.roots, scope, enables: unit.enables });
          }
        } catch (error) {
          if (error instanceof SyntaxError && node[2]) {
            throw new SyntaxError(`In '${node[2]}': ${error.message}`, { cause: error });
          }
          throw error;
        }
        enables.push(...unit.enables);
        if (!unit.roots.length) {
          changed = true;
          copies.set(value, undefined);
          return;
        }
        parsed = unit.roots[0] as ir.GlobalDecl;
        break;
      }
      case ir.rawExprKind: {
        const scope = new Map<string, ir.GlobalDecl>();
        const source = parts(value[2] as ir.RawParts, scope);
        if (value[1] === ir.voidType) {
          // The expression-statement printer would supply the terminator.
          parsed = parseRawStmt([ir.rawStmtKind, [...source, '\n;']], scope);
          if (typeof parsed === 'object' && parsed[0] === ir.blockKind && !parsed[1].length)
            parsed = ir.blankLineStmt;
        } else parsed = new Parser(source, scope).rawExpression(visit(value[1]) as ir.TypeNode);
        break;
      }
      case ir.rawStmtKind: {
        const scope = new Map<string, ir.GlobalDecl>();
        parsed = parseRawStmt([ir.rawStmtKind, parts(value[1] as ir.RawParts, scope)], scope);
        break;
      }
      default:
        stack.push(value);
        return;
    }
    changed = true;
    copies.set(value, parsed);
    redirects.set(copy, parsed);
  }

  const roots = module.roots.flatMap(declarations);
  const template = module.template && parts(module.template);
  if (!changed && !template) return module;

  // Back edges in mutually recursive declarations may still point at an
  // unfinished shell. Patch just the copies, never the input graph.
  if (redirects.size) {
    const seen = new Set<unknown>();
    const stack: unknown[] = [roots, template];
    while (stack.length) {
      const value = stack.pop();
      if (!Array.isArray(value) || copies.has(value) || seen.has(value)) continue;
      seen.add(value);
      for (let i = 0; i < value.length; i++) {
        if (redirects.has(value[i])) value[i] = redirects.get(value[i]);
        if (Array.isArray(value[i])) stack.push(value[i]);
      }
    }
  }
  if (state) {
    const entries = cached ?? createNamespaceCopies(state);
    for (const [original, copy] of copies) {
      if (copy === undefined) {
        entries.set(original, { node: undefined, fragment: fragments.get(original) });
        continue;
      }
      if (
        original !== copy &&
        Array.isArray(copy) &&
        typeof original[0] === 'number' &&
        (original[0] === ir.structKind || original[0] >= ir.globalVarKind)
      ) {
        const fragment = fragments.get(original);
        const previous = fragment && entries.get(original);
        const oldRoots = previous && 'fragment' in previous ? previous.fragment?.roots : undefined;
        entries.set(original, { node: copy, fragment });
        for (const [i, root] of (fragment?.roots ?? [copy]).entries()) {
          // A fragment can also list dependencies already owned by another declaration.
          if (entries.has(root)) continue;
          // A fresh lowering must find the same reservation, even when a fragment
          // expands into several globals with distinct names.
          const prior = oldRoots?.[i];
          const source = prior && state.claimSource?.(prior);
          entries.set(
            root,
            source ?? {
              original: original as unknown as ir.GlobalDecl,
              key: fragment ? {} : original,
            },
          );
        }
      }
    }
  }
  // Cached fragments skip parsing. Collect their literal names too, since this
  // module or a later one in the same output can refer to them in raw text.
  let fixedNames: Map<ir.GlobalDecl, string> | undefined;
  if (state || template) {
    for (const [node, fragment] of fragments) {
      if (node === templateDecl) continue;
      for (const [name, decl] of fragment.scope) (fixedNames ??= new Map()).set(decl, name);
    }
  }
  const result = {
    ...module,
    roots,
    enables,
    ...(template && { template }),
    ...(fixedNames && { fixedNames }),
  };
  if (state && (fixedNames || enables.length > module.enables.length)) {
    (state.lowered ??= new WeakMap()).set(result, {
      fixedNames,
      optionCount: module.enables.length,
    });
  }
  return result;
}
