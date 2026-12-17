import { required } from './required.ts';
import { naga, readCorpus } from './corpus.ts';
import { compare } from './equiv.ts';
import { parse, spelling, walk, type Module, type Node } from './parser.ts';

function renameAndShuffle(m: Module) {
  const names = new Map<Node, string>();
  let prefix = 'equivName';
  while (m.source.includes(prefix)) prefix += 'x';
  function name(n: Node) {
    if (!names.has(n)) names.set(n, prefix + names.size);
    return required(names.get(n));
  }
  function rewrite(decl: Node) {
    let code = spelling(m, decl);
    for (const n of [...walk(decl)].toReversed()) {
      const binder = n.tag === 'reference' ? required(n.target).name : (n.target ?? n);
      if (!binder || !(binder.tag === 'global' || binder.tag.startsWith('local:'))) continue;
      code = code.slice(0, n.start - decl.start) + name(binder) + code.slice(n.end - decl.start);
    }
    return code;
  }
  // WGSL declarations may use forward references. Directives stay first.
  return [...m.directives, ...m.declarations.toReversed()].map(rewrite).join('\n');
}

function* mutations(m: Module) {
  const counts = new Map<string, number>();
  function* edit(kind: string, n: Node, replacement: string) {
    const count = counts.get(kind) ?? 0;
    if (count < 3 && replacement !== spelling(m, n)) {
      counts.set(kind, count + 1);
      yield { kind, code: m.source.slice(0, n.start) + replacement + m.source.slice(n.end) };
    }
  }
  for (const decl of m.declarations) {
    for (const n of walk(decl)) {
      const [x, y] = n.children;
      if (x && y && /^binary:(?:-|\/|%|<<|>>|<=?|>=?)$/.test(n.tag)) {
        const lhs = spelling(m, x),
          rhs = spelling(m, y);
        if (lhs !== rhs)
          yield* edit('operands', n, '(' + rhs + ') ' + n.tag.slice(7) + ' (' + lhs + ')');
      }
      if (n.tag.startsWith('literal:')) {
        const text = spelling(m, n);
        const suffix = text.match(/[iufh]$/)?.[0] ?? '';
        const value = Number(text.slice(0, text.length - suffix.length));
        const decimal = !suffix && /[.eE]/.test(text);
        yield* edit('literal', n, (value === 1 ? '2' : '1') + (decimal ? '.0' : suffix));
      }
      if (n.tag.startsWith('statement')) yield* edit('statement', n, '');
      if (n.tag === '@binding' && x) yield* edit('binding', x, spelling(m, x) === '7' ? '8' : '7');
      if (n.tag === 'type') yield* edit('type', n, spelling(m, n) === 'f32' ? 'u32' : 'f32');
    }
  }
}

const entries = readCorpus(process.argv[2]);
const seen = new Set<string>();
const failures: unknown[] = [];
const caught: Record<string, number> = {};
let self = 0,
  shuffled = 0,
  valid = 0,
  attempted = 0;
for (const [key, e] of entries) {
  if (e.language !== 'wgsl') continue;
  const { code } = e;
  const identity = compare(code, code);
  if (identity.category !== 'equivalent') {
    failures.push({ key, identity });
    continue;
  }
  self++;
  const m = parse(code);
  const copy = renameAndShuffle(m);
  const result = compare(code, copy);
  const accepted = !naga(code);
  if (accepted) valid++;
  const diagnostic = accepted && naga(copy);
  if (result.category !== 'equivalent' || diagnostic) failures.push({ key, result, diagnostic });
  else shuffled++;
  if (!accepted || seen.has(code)) continue;
  seen.add(code);
  for (const mutation of mutations(m)) {
    attempted++;
    const change = compare(code, mutation.code);
    if (change.category === 'equivalent' || change.category === 'parse error') {
      failures.push({ key, mutation, change });
    } else caught[mutation.kind] = (caught[mutation.kind] ?? 0) + 1;
  }
}
console.log(
  JSON.stringify(
    { self, shuffled, valid, distinctValid: seen.size, attempted, caught, failures },
    null,
    2,
  ),
);
if (failures.length || attempted < 2000) process.exitCode = 1;
