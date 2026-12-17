import { minimize, normalize, type Rule } from './canonical.ts';
import { ungroup } from './types.ts';
import { required } from './required.ts';
import { parse, spelling, type Module, type Node } from './parser.ts';

export interface Result {
  category:
    | 'equivalent'
    | 'annotation'
    | 'unreachable in old'
    | 'unreachable in new'
    | 'different'
    | 'parse error';
  detail?: string;
}

// Intern full signatures across both modules. This gives each distinct tree a
// small ID without accepting hash collisions or expanding shared subgraphs.
function signatures(relax: boolean) {
  const ids = new Map<string, number>();
  const cache = new Map<Node, number>();
  const visiting = new Set<Node>();
  function id(n: Node): number {
    n = ungroup(n);
    const cached = cache.get(n);
    if (cached !== undefined) return cached;
    if (visiting.has(n)) throw new Error('Recursive declaration at ' + n.start);
    visiting.add(n);
    const parts = n.children.filter((child) => !relax || child.tag !== 'annotation').map(id);
    if (n.tag === 'reference') parts.push(id(required(n.target)));
    const key = JSON.stringify([n.tag, ...parts]);
    const value = ids.get(key) ?? ids.size;
    ids.set(key, value);
    cache.set(n, value);
    visiting.delete(n);
    return value;
  }
  return id;
}

function entry(n: Node) {
  return n.name?.tag.startsWith('entry:');
}

function match(
  left: Pick<Module, 'declarations'>,
  right: Pick<Module, 'declarations'>,
  id: (n: Node) => number,
  relax: boolean,
  conflict?: (a: Node, b: Node) => void,
  consistent?: (pairs: ReadonlyMap<Node, Node>) => boolean,
) {
  const candidates = Map.groupBy(right.declarations, id);
  const forward = new Map<Node, Node>();
  const used = new Set<Node>();
  const trail: Node[] = [];

  // Equal hashes alone would allow a mutable global to split into two
  // identical globals. Every reference must preserve one shared bijection.
  function pair(a: Node, b: Node): boolean {
    if (forward.has(a)) return forward.get(a) === b;
    if (used.has(b) || id(a) !== id(b)) return false;
    forward.set(a, b);
    used.add(b);
    trail.push(a);
    if (align(a, b)) return true;
    conflict?.(a, b);
    return false;
  }
  function align(a: Node, b: Node): boolean {
    a = ungroup(a);
    b = ungroup(b);
    if (a.tag !== b.tag) return false;
    if (a.tag === 'reference') return pair(required(a.target), required(b.target));
    let i = 0,
      j = 0;
    while (i < a.children.length || j < b.children.length) {
      const x = a.children[i],
        y = b.children[j];
      if (relax && x?.tag !== y?.tag) {
        if (x?.tag === 'annotation') {
          i++;
          continue;
        }
        if (y?.tag === 'annotation') {
          j++;
          continue;
        }
      }
      if (!x || !y || !align(x, y)) return false;
      i++;
      j++;
    }
    return true;
  }
  const groups = Map.groupBy(left.declarations, id);
  for (const [key, values] of groups) {
    if (values.length > (candidates.get(key)?.length ?? 0)) return;
  }
  const queue = left.declarations.toSorted(
    (a, b) =>
      required(candidates.get(id(a))).length - required(candidates.get(id(b))).length ||
      b.end - b.start - (a.end - a.start),
  );
  function search(i: number): boolean {
    while (i < queue.length && forward.has(required(queue[i]))) i++;
    if (i === queue.length)
      return right.declarations.every((d) => used.has(d) || (d.name && !entry(d)));
    const a = required(queue[i]);
    for (const b of required(candidates.get(id(a)))) {
      if (used.has(b)) continue;
      const checkpoint = trail.length;
      if (pair(a, b) && (!consistent || consistent(forward)) && search(i + 1)) return true;
      while (trail.length > checkpoint) {
        const undo = required(trail.pop());
        used.delete(required(forward.get(undo)));
        forward.delete(undo);
      }
    }
    return false;
  }
  if (search(0)) return { pairs: forward, extras: right.declarations.filter((d) => !used.has(d)) };
}

export function pairDeclarations(
  left: Node[],
  right: Node[],
  consistent?: (pairs: ReadonlyMap<Node, Node>) => boolean,
) {
  if (left.length !== right.length) return;
  return match(
    { declarations: left },
    { declarations: right },
    signatures(false),
    false,
    undefined,
    consistent,
  )?.pairs;
}

function label(m: Module, n: Node) {
  return n.name ? n.tag + ' ' + spelling(m, n.name) : n.tag;
}

function report(a: Module, b: Module, id: (n: Node) => number, conflict?: [Node, Node]) {
  const changed = (xs: Node[], ys: Node[]) => {
    const pool = Map.groupBy(ys, id);
    return xs.filter((x) => !pool.get(id(x))?.pop());
  };
  const old = changed(a.declarations, b.declarations);
  const fresh = changed(b.declarations, a.declarations);
  function show(x?: Node, y?: Node) {
    return (
      '\n  old  ' +
      (x ? spelling(a, x) : '<absent>') +
      '\n  new  ' +
      (y ? spelling(b, y) : '<absent>')
    );
  }
  function first(x: Node, y: Node): string {
    x = ungroup(x);
    y = ungroup(y);
    if (x.tag !== y.tag) return show(x, y);
    if (x.tag === 'reference' && x.target && y.target) {
      return (
        '\n  via ' + label(a, x.target) + ' / ' + label(b, y.target) + first(x.target, y.target)
      );
    }
    for (let i = 0; i < Math.max(x.children.length, y.children.length); i++) {
      const l = x.children[i],
        r = y.children[i];
      if (!l || !r) return show(l, r);
      if (id(l) !== id(r)) {
        if (l.tag !== r.tag && [l.tag, r.tag].includes('annotation')) return show(x, y);
        if (
          (x.tag.startsWith('binary:') || x.tag.startsWith('@') || x.tag.startsWith('assign:')) &&
          l.children.length === 0 &&
          !l.target?.name
        )
          return show(x, y);
        return first(l, r);
      }
    }
    return show(x, y);
  }
  if (!old.length && !fresh.length && conflict) {
    const [x, y] = conflict;
    return 'Declaration sharing differs in ' + label(a, x) + ' / ' + label(b, y) + show(x, y);
  }
  if (!old.length && !fresh.length) {
    return (
      'Declaration sharing differs' +
      show(
        a.declarations.find(entry) ?? a.declarations[0],
        b.declarations.find(entry) ?? b.declarations[0],
      )
    );
  }
  const x = old[0];
  const y =
    fresh.find((d) => x && label(a, x) === label(b, d)) ??
    fresh.find((d) => d.tag === x?.tag) ??
    fresh[0];
  if (!x || !y) return 'Declaration count differs' + show(x, y);
  return label(a, x) + ' / ' + label(b, y) + first(x, y);
}

function compareParsed(a: Module, b: Module, unreachable = false): Result {
  const id = signatures(false);
  for (let i = 0; i < Math.max(a.directives.length, b.directives.length); i++) {
    const x = a.directives[i],
      y = b.directives[i];
    if (!x || !y || id(x) !== id(y))
      return {
        category: 'different',
        detail:
          'Directive\n  old  ' +
          (x ? spelling(a, x) : '<absent>') +
          '\n  new  ' +
          (y ? spelling(b, y) : '<absent>'),
      };
  }
  const reversed = a.declarations.length > b.declarations.length;
  const [small, large] = reversed ? [b, a] : [a, b];
  let conflict: [Node, Node] | undefined;
  const matches = match(small, large, id, false, (x, y) => {
    conflict ??= reversed ? [y, x] : [x, y];
  });
  if (matches) {
    const { extras } = matches;
    // The bijection already follows every reference transitively. Surplus
    // declarations therefore have no users in the matched graph. A library
    // has no manifest of exports, so all of its declarations are roots.
    if (
      !extras.length ||
      (unreachable && small.declarations.some(entry) && extras.every((d) => d.tag !== 'override'))
    )
      return { category: 'equivalent' };
    return {
      category: reversed ? 'unreachable in old' : 'unreachable in new',
      detail: extras.map((d) => label(large, d) + '\n  ' + spelling(large, d)).join('\n'),
    };
  }
  const detail = report(a, b, id, conflict);
  if (
    small.declarations.length === large.declarations.length &&
    match(a, b, signatures(true), true)
  ) {
    return { category: 'annotation', detail };
  }
  return { category: 'different', detail };
}

export function compare(oldCode: string, newCode: string): Result {
  let side = 'old';
  try {
    const old = parse(oldCode);
    side = 'new';
    const fresh = parse(newCode);
    side = 'graph';
    return compareParsed(old, fresh);
  } catch (error) {
    return { category: 'parse error', detail: side + ' ' + String(error) };
  }
}

export interface Verdict {
  category: 'identical' | 'equivalent' | 'equivalent-canonical' | 'different';
  strict: Result;
  rules: Rule[];
  detail?: string;
}

export function compareCanonical(oldCode: string, newCode: string, nearestEven = false): Verdict {
  const strict = compare(oldCode, newCode);
  if (strict.category === 'equivalent')
    return { category: oldCode === newCode ? 'identical' : 'equivalent', strict, rules: [] };
  if (strict.category === 'parse error')
    return { category: 'different', strict, rules: [], detail: required(strict.detail) };
  let remaining = strict;
  const proof = minimize((rules) => {
    const a = parse(oldCode),
      b = parse(newCode);
    try {
      normalize(a, rules);
      normalize(b, rules);
      remaining = compareParsed(a, b, rules.has('unreachable'));
    } catch (error) {
      // Strict comparison can stop at a directive mismatch before it visits
      // an invalid declaration graph. Never grant a proof for such a graph.
      remaining = { category: 'parse error', detail: 'graph ' + String(error) };
    }
    return remaining.category === 'equivalent' || undefined;
  }, nearestEven);
  if (proof) return { category: 'equivalent-canonical', strict, rules: proof.rules };
  return {
    category: 'different',
    strict,
    rules: [],
    detail: remaining.category + ' ' + remaining.detail,
  };
}
