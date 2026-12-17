import { minimize, normalize, type Rules } from './canonical.ts';
import type { Entry } from './corpus.ts';
import { pairDeclarations } from './equiv.ts';
import { parse, spelling, walk, type Node } from './parser.ts';
import { required } from './required.ts';

function graph(entries: Entry[], rules?: Rules) {
  const byId = new Map<number, Node>();
  const byName = new Map<string, Node>();
  const rows = new Map<Node, Entry>();
  const edges = new Map<Node, Set<Node>>();

  for (const row of entries) {
    const { code, language } = row;
    const { id, name } = required(row.record);
    if (byId.has(id)) throw new Error('Duplicate record id ' + id);
    let node: Node;
    if (code === '' && name === null) {
      // A raw declaration consisting solely of directives has an empty body. Keep its
      // identity, request and edges. The directives themselves are in the output header.
      node = { tag: 'empty-body', start: 0, end: 0, children: [] };
    } else if (language === 'glsl') {
      node = { tag: JSON.stringify([name, code]), start: 0, end: code.length, children: [] };
    } else {
      const m = parse(code);
      const items = [...m.directives, ...m.declarations];
      if (items.length !== 1) throw new Error('Expected a single record: ' + code);
      node = required(items[0]);
      const declared = node.name && spelling(m, node.name);
      if (name !== null && name !== declared)
        throw new Error('Wrong name ' + name + ' for ' + code);
      if (declared) {
        if (byName.has(declared)) throw new Error('Duplicate declaration ' + declared);
        byName.set(declared, node);
      }
    }
    byId.set(id, node);
    rows.set(node, row);
  }
  for (const [node, row] of rows) {
    for (const n of walk(node)) {
      if (!n.tag.startsWith('free:')) continue;
      const target = byName.get(n.tag.slice(5));
      if (target) {
        n.tag = 'reference';
        n.target = target;
      }
    }
    const deps = required(row.record).deps.map((id) =>
      required(byId.get(id), 'Unknown dependency ' + id),
    );
    edges.set(node, new Set(deps));
  }
  const nodes = [...rows.keys()];
  if (rules) normalize({ source: '', declarations: nodes, directives: [] }, rules, true);
  for (const [node, row] of rows) {
    const { language } = row;
    const { request, name } = required(row.record);
    // A rename or permutation within fresh is fine. Moving a declaration
    // into an earlier or later describe changes the public result.
    node.tag = JSON.stringify([language, request, name !== null, node.tag]);
  }
  return { nodes, rows, edges };
}

function describe(row: Entry) {
  const r = required(row.record);
  return '#' + row.index + ' ' + (r.name ?? '<unnamed>') + ' deps ' + JSON.stringify(r.deps);
}

type RecordResult =
  | { category: 'equivalent'; pairs: Map<Entry, Entry> }
  | { category: 'record dependencies' | 'different records' | 'record error'; detail: string };

function compareGraph(old: Entry[], fresh: Entry[], rules?: Rules): RecordResult {
  try {
    const a = graph(old, rules),
      b = graph(fresh, rules);
    // Deps include edges with no spelling in the shader. Check them during
    // backtracking, since identical declarations can have different users.
    function consistent(pairs: ReadonlyMap<Node, Node>) {
      for (const [x, y] of pairs) {
        const left = required(a.edges.get(x)),
          right = required(b.edges.get(y));
        if (left.size !== right.size) return false;
        for (const dep of left) {
          const mapped = pairs.get(dep);
          if (mapped && !right.has(mapped)) return false;
        }
      }
      return true;
    }
    const matches = pairDeclarations(a.nodes, b.nodes, consistent);
    if (matches) {
      const pairs = new Map<Entry, Entry>();
      for (const [x, y] of matches) pairs.set(required(a.rows.get(x)), required(b.rows.get(y)));
      return { category: 'equivalent', pairs };
    }
    const syntax = pairDeclarations(a.nodes, b.nodes);
    if (syntax) {
      const lines = [];
      for (const [x, y] of syntax) {
        const left = required(a.edges.get(x)),
          right = required(b.edges.get(y));
        if (
          left.size !== right.size ||
          [...left].some((dep) => !right.has(required(syntax.get(dep))))
        ) {
          lines.push(
            describe(required(a.rows.get(x))) + ' -> ' + describe(required(b.rows.get(y))),
          );
        }
      }
      return { category: 'record dependencies', detail: lines.join('\n') };
    }
    const show = (rows: Entry[]) => rows.map((row) => describe(row) + '\n' + row.code).join('\n');
    return { category: 'different records', detail: 'old\n' + show(old) + '\nnew\n' + show(fresh) };
  } catch (error) {
    return { category: 'record error', detail: String(error) };
  }
}

export function compareRecords(old: Entry[], fresh: Entry[]) {
  return compareGraph(old, fresh);
}

export function compareCanonicalRecords(old: Entry[], fresh: Entry[], nearestEven = false) {
  const strict = compareRecords(old, fresh);
  if (strict.category === 'equivalent' || strict.category === 'record error')
    return { strict, result: strict, rules: [] };
  let remaining: RecordResult = strict;
  const proof = minimize((rules) => {
    remaining = compareGraph(old, fresh, rules);
    return remaining.category === 'equivalent' ? remaining : undefined;
  }, nearestEven);
  return { strict, result: proof?.result ?? remaining, rules: proof?.rules ?? [] };
}
