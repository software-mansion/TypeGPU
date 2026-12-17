import { numeric, type Numeric } from './numeric.ts';
import { walk, type Module, type Node } from './parser.ts';
import { required } from './required.ts';
import { child, sameType, synthetic, typeOf, typing, ungroup } from './types.ts';

const portable = [
  'numeric',
  'shorthand',
  'alias',
  'annotation',
  'array-constructor',
  'integer-return',
  'workgroup-size',
  'default-case',
  'empty-statement',
  'directives',
  'discarded-call',
  'unreachable',
] as const;
export type Rule = (typeof portable)[number] | 'nearest-even';
export type Rules = ReadonlySet<Rule>;

// Replay on fresh trees so a rewrite common to both inputs is not credited.
// Each retained rule is necessary with the others held fixed.
export function minimize<T>(trial: (rules: Rules) => T | undefined, nearestEven = false) {
  let rules: Rule[] = [...portable];
  let result = trial(new Set(rules));
  if (!result && nearestEven) {
    rules.push('nearest-even');
    result = trial(new Set(rules));
  }
  if (!result) return;
  for (const rule of rules) {
    const fewer = rules.filter((r) => r !== rule);
    const next = trial(new Set(fewer));
    if (next) {
      rules = fewer;
      result = next;
    }
  }
  return { rules, result };
}

function directives(nodes: Node[]) {
  // WGSL §4. Diagnostic filters keep their order and multiplicity.
  const sets = new Map<string, Node>();
  const rest = [];
  for (const n of nodes) {
    if ((n.tag !== 'enable' && n.tag !== 'requires') || !n.children.length) {
      rest.push(n);
      continue;
    }
    for (const arg of n.children) sets.set(n.tag + arg.tag, synthetic(n, n.tag, [arg]));
  }
  return [...[...sets.keys()].toSorted().map((key) => required(sets.get(key))), ...rest];
}

function shorthand(n: Node) {
  if (n.tag !== 'generic') return;
  const [head, args] = n.children;
  if (!head || !args || args.children.length !== 1) return;
  const kind = /^free:(vec[234]|mat[234]x[234])$/.exec(head.tag)?.[1];
  const scalar = /^free:(f32|f16|i32|u32)$/.exec(required(args.children[0]).tag)?.[1];
  if (!kind || !scalar || (kind.startsWith('mat') && !scalar.startsWith('f'))) return;
  n.tag = 'free:' + kind + (scalar === 'f16' ? 'h' : scalar[0]);
  n.children = [];
}

function expandAliases(n: Node, expanded: Set<Node>) {
  if (expanded.has(n)) return n;
  expanded.add(n);
  n.children = n.children.map((c): Node => {
    if (c.target?.tag !== 'alias') return expandAliases(c, expanded);
    const alias = expandAliases(c.target, expanded);
    return required(typeOf(alias));
  });
  return n;
}

function discardedCall(n: Node) {
  if (n.tag !== 'assign:=' || n.children[0]?.tag !== 'free:_') return;
  const call = ungroup(required(n.children[1]));
  const fn = call.children[0]?.target;
  if (call.tag !== 'call' || fn?.tag !== 'fn' || !typeOf(fn) || child(fn, '@must_use')) return;
  n.tag = 'expression';
  n.children = [call];
}

// Operates on a freshly parsed and bound graph. Record boundaries, including
// directive records, are public. Never combine or discard them.
export function normalize(m: Module, rules: Rules, records = false) {
  if (!records) {
    if (rules.has('directives')) m.directives = directives(m.directives);
    if (rules.has('empty-statement'))
      m.declarations = m.declarations.filter((d) => d.tag !== 'empty');
  }
  const numbers = new Map<Node, Numeric>();
  const nodes = m.declarations.flatMap((d) => [...walk(d)]);
  for (const n of nodes) {
    if (records && rules.has('directives') && (n.tag === 'enable' || n.tag === 'requires'))
      n.children = directives([n]).flatMap((d) => d.children);
    if (n.tag.startsWith('literal:')) {
      const value = numeric(n.tag.slice(8));
      if (value) numbers.set(n, value);
    }
    if (rules.has('empty-statement') && n.tag === 'block')
      n.children = n.children.filter((c) => c.tag !== 'statement:;' || c.children.length);
    if (rules.has('discarded-call')) discardedCall(n);
    if (rules.has('default-case') && (n.tag === 'case:' || n.tag === 'case')) {
      const block = required(n.children.at(-1));
      const selectors = n.children.slice(0, -1);
      const defaults = selectors.filter((c) => c.tag === 'atom:default');
      if (!selectors.length) defaults.push(synthetic(n, 'atom:default'));
      n.tag = 'case';
      n.children = [...selectors.filter((c) => c.tag !== 'atom:default'), ...defaults, block];
    }
    if (rules.has('workgroup-size') && n.tag === '@workgroup_size' && n.children.length <= 3) {
      while (n.children.length > 1) {
        const last = ungroup(required(n.children.at(-1)));
        if (!last.tag.startsWith('literal:') || numeric(last.tag.slice(8))?.exact !== '1') break;
        n.children.pop();
      }
    }
  }
  if (rules.has('alias')) {
    const expanded = new Set<Node>();
    for (const d of m.declarations) expandAliases(d, expanded);
  }
  if (rules.has('shorthand')) for (const n of nodes) shorthand(n);
  const { initializer, element } = typing(nodes, numbers);
  for (const n of nodes) {
    if (rules.has('integer-return') && n.tag === 'fn') {
      const type = typeOf(n)?.tag;
      if (type !== 'free:i32' && type !== 'free:u32') continue;
      for (const stmt of walk(n)) {
        if (stmt.tag !== 'statement:return' || !stmt.children[0]) continue;
        const expr = ungroup(stmt.children[0]);
        const value = numbers.get(expr);
        if (value?.type !== 'AbstractInt') continue;
        const suffix = type === 'free:i32' ? 'i' : 'u';
        const typed = numeric(value.exact + suffix);
        if (typed) {
          numbers.set(expr, typed);
          expr.tag += suffix;
        }
      }
    }
    if (rules.has('annotation') && n.name) {
      const annotation = child(n, 'annotation');
      const declared = annotation && typeOf(annotation);
      const inferred = declared && initializer(n);
      if (declared && inferred && sameType(declared, inferred))
        n.children = n.children.filter((c) => c !== annotation);
    }
    if (rules.has('array-constructor') && n.tag === 'call') {
      const [head, ...args] = n.children;
      if (head?.tag !== 'generic' || head.children[0]?.tag !== 'free:array') continue;
      const params = required(head.children[1]).children;
      const [t, len] = params;
      if (
        !t ||
        !len ||
        params.length !== 2 ||
        numbers.get(ungroup(len))?.exact !== String(args.length)
      )
        continue;
      const inferred = element(args);
      if (inferred && sameType(t, inferred)) n.children = [required(head.children[0]), ...args];
    }
  }
  for (const [n, value] of numbers) {
    const float = value.type === 'AbstractFloat' || value.type.startsWith('f');
    if (float && rules.has('nearest-even')) n.tag = 'rounded:' + value.type + ':' + value.nearest;
    else if (rules.has('numeric')) n.tag = 'number:' + value.type + ':' + value.exact;
  }
}
