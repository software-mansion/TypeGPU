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
  'materialization',
  'workgroup-size',
  'entry-input-order',
  'default-case',
  'empty-statement',
  'directives',
  'discarded-call',
  'pointer-roundtrip',
  'private-zero',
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

// WGSL §§13.2–13.3.1. Entry inputs are identified by builtin or location.
// Move the whole parameter, including other attributes, and renumber every
// reference by its bound declaration. Ordinary calls are positional.
function orderEntryInputs(fn: Node) {
  if (!fn.name?.tag.startsWith('entry:')) return;
  const params = fn.children.filter((n) => n.tag === 'param');
  if (params.length < 2) return;
  const inputs = new Map<string, Node>();
  for (const param of params) {
    const attrs = param.children.filter((n) => n.tag === '@builtin' || n.tag === '@location');
    const attr = attrs[0];
    const key = attr?.children[0]?.tag;
    if (attrs.length !== 1 || attr?.children.length !== 1 || !key) return;
    if (!key.startsWith(attr.tag === '@builtin' ? 'atom:' : 'literal:') || inputs.has(key)) return;
    inputs.set(key, param);
  }
  const sorted = [...inputs.keys()].toSorted().map((key) => required(inputs.get(key)));
  fn.children.splice(fn.children.indexOf(required(params[0])), params.length, ...sorted);
  for (const [i, param] of sorted.entries()) required(param.name).tag = 'local:' + i;
  for (const n of walk(fn)) {
    if (n.tag.startsWith('local:') && n.target) n.tag = n.target.tag;
  }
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

// WGSL §§8.14–8.15. Only cancel a direct round trip on a bound pointer.
function pointerRoundtrip(n: Node, infer: ReturnType<typeof typing>['infer']) {
  if (n.tag !== 'unary:&') return;
  const ref = ungroup(required(n.children[0]));
  if (ref.tag !== 'unary:*') return;
  const ptr = ungroup(required(ref.children[0]));
  if (!ptr.target) return;
  const type = infer(ptr);
  if (type?.tag === 'generic' && type.children[0]?.tag === 'free:ptr') {
    n.tag = ptr.tag;
    n.target = ptr.target;
    n.children = [];
  }
}

// WGSL §7.3. Give uninitialized private integers their typed zero value.
function privateZero(n: Node, numbers: Map<Node, Numeric>) {
  if (n.tag !== 'var' || child(n, 'init')) return;
  const space = child(n, 'template');
  if (space?.children.length !== 1 || space.children[0]?.tag !== 'atom:private') return;
  const annotation = child(n, 'annotation');
  const scalar = annotation && typeOf(annotation)?.tag;
  if (scalar !== 'free:i32' && scalar !== 'free:u32') return;
  const text = scalar === 'free:i32' ? '0i' : '0u';
  const zero = synthetic(n, 'literal:' + text);
  numbers.set(zero, required(numeric(text)));
  n.children = n.children.filter((c) => c !== annotation);
  n.children.push(synthetic(n, 'init', [zero]));
}

function numericComponent(type?: Node) {
  if (!type) return;
  if (/^free:(i32|u32|f32)$/.test(type.tag)) return type.tag;
  const suffix = /^free:vec[234]([iuf])$/.exec(type.tag)?.[1];
  return suffix && 'free:' + suffix + '32';
}

// WGSL §§6.1, 8, 17.1. The target must be known independently of the
// operand. In particular a return type cannot decide the precision of a
// binary expression, and two abstract operands cannot justify each other.
function materialize(
  nodes: Node[],
  numbers: Map<Node, Numeric>,
  { infer, declaration }: ReturnType<typeof typing>,
) {
  function namedConversion(value: Node, target: string) {
    const source = infer(value)?.tag;
    if (source === 'AbstractFloat' && target === 'free:f32') return true;
    if (source !== 'AbstractInt' || target !== 'free:i32') return false;
    const binding = declaration(value);
    const init = binding && child(binding, 'init')?.children[0];
    const literal = init && numbers.get(ungroup(init));
    return literal?.type === 'AbstractInt' && numeric(literal.exact + 'i') !== undefined;
  }

  function operand(arg: Node, target: string | undefined) {
    if (!target || !/^free:(i32|u32|f32)$/.test(target)) return;
    const value = ungroup(arg);
    const literal = numbers.get(value);
    if (literal?.type === 'AbstractInt' || literal?.type === 'AbstractFloat') {
      let text = literal.exact;
      if (target === 'free:f32') {
        // Only exact binary32 values. A direct decimal f32 literal and a
        // rounded AbstractFloat converted to f32 can round differently.
        const [p, q = 1] = text.split('/').map(Number);
        if (
          p === undefined ||
          !Number.isSafeInteger(p) ||
          !Number.isSafeInteger(q) ||
          (BigInt(q) & (BigInt(q) - 1n)) !== 0n ||
          Math.fround(p / q) !== p / q
        )
          return;
        text = String(p / q);
      } else if (literal.type !== 'AbstractInt') return;
      const spelling = text + target[5];
      const typed = numeric(spelling);
      if (
        typed &&
        (target !== 'free:f32' ||
          typed.exact === (literal.type === 'AbstractInt' ? literal.exact + '/1' : literal.exact))
      ) {
        value.tag = 'literal:' + spelling;
        numbers.set(value, typed);
      }
    } else if (value.target && namedConversion(value, target)) {
      const ref = { ...value };
      value.tag = 'call';
      delete value.target;
      value.children = [synthetic(value, target), ref];
    }
  }

  for (const n of nodes) {
    const [a, b] = n.children;
    if (n.tag === 'index' && b) operand(b, 'free:i32');
    if (n.tag === 'fn' && typeOf(n)?.tag === 'free:f32') {
      for (const stmt of walk(n)) {
        if (stmt.tag !== 'statement:return' || !stmt.children[0]) continue;
        const expr = ungroup(stmt.children[0]);
        if (
          expr.tag === 'unary:-' &&
          expr.children[0] &&
          numbers.has(expr.children[0]) &&
          numbers.get(expr.children[0])?.exact !== '0'
        ) {
          operand(expr.children[0], 'free:f32');
        } else operand(expr, 'free:f32');
      }
    }
    if ((n.tag === 'let' || n.tag === 'var') && !child(n, 'annotation')) {
      const init = child(n, 'init')?.children[0];
      if (init && infer(init)?.tag === 'AbstractInt') operand(init, 'free:i32');
    }
    if (a && b && /^assign:[+*/%-]=$/.test(n.tag)) operand(b, numericComponent(infer(a)));
    if (a && b && /^binary:(?:[+*/%-]|[<>]=?|==|!=)$/.test(n.tag)) {
      const left = numericComponent(infer(a));
      const right = numericComponent(infer(b));
      operand(a, right);
      operand(b, left);
    }
    if (n.tag !== 'call' || !a) continue;
    const args = n.children.slice(1);
    if (a.tag === 'generic' && a.children[0]?.tag === 'free:array') {
      const element = a.children[1]?.children[0];
      for (const arg of args) operand(arg, element?.tag);
    } else if (/^free:vec[234][iuf]$/.test(a.tag)) {
      for (const arg of args) operand(arg, numericComponent(a));
    } else if (a.target?.tag === 'fn') {
      const params = a.target.children.filter((c) => c.tag === 'param');
      for (const [i, arg] of args.entries()) {
        const param = params[i];
        if (param) operand(arg, typeOf(param)?.tag);
      }
    }
  }
}

// Operates on a freshly parsed and bound graph. Record boundaries, including
// directive records, are public. Never combine or discard them.
export function normalize(m: Module, rules: Rules, records = false) {
  if (!records) {
    if (rules.has('directives')) m.directives = directives(m.directives);
    if (rules.has('empty-statement'))
      m.declarations = m.declarations.filter((d) => d.tag !== 'empty');
  }
  if (rules.has('entry-input-order')) {
    for (const fn of m.declarations) if (fn.tag === 'fn') orderEntryInputs(fn);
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
    if (rules.has('private-zero')) privateZero(n, numbers);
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
  if (rules.has('materialization')) materialize(nodes, numbers, typing(nodes, numbers));
  const { initializer, element, infer } = typing(nodes, numbers);
  for (const n of nodes) {
    if (rules.has('pointer-roundtrip')) pointerRoundtrip(n, infer);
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
