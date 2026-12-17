import { readFileSync, statSync } from 'node:fs';
import { naga, readCorpus, stats, type Entry } from './corpus.ts';
import { compareCanonical } from './equiv.ts';
import { compareCanonicalRecords } from './records.ts';
import type { Rule } from './canonical.ts';

const [oldPath, newPath, ...args] = process.argv.slice(2);
if (!oldPath || !newPath) throw new Error('Expected two corpus directories or two WGSL files');
const strict = args.includes('--strict');
const nearestEven = args.includes('--nearest-even');
const json = args.includes('--json');
const file = args.find((s) => s.startsWith('--file='))?.slice(7);
if (
  args.some(
    (s) => !['--strict', '--nearest-even', '--json'].includes(s) && s !== '--file=' + file,
  ) ||
  file === ''
)
  throw new Error('Use --strict, --nearest-even, --json or --file=path/to/test.ts');

if (statSync(oldPath).isFile()) {
  if (file) throw new Error('--file requires corpus directories');
  const result = compareCanonical(
    readFileSync(oldPath, 'utf8'),
    readFileSync(newPath, 'utf8'),
    nearestEven,
  );
  console.log(json ? JSON.stringify(result) : result);
  if (strict ? result.strict.category !== 'equivalent' : result.category === 'different')
    process.exitCode = 1;
} else {
  const select = (dir: string) => {
    const all = readCorpus(dir);
    return file ? new Map([...all].filter(([, e]) => e.file === file)) : all;
  };
  const old = select(oldPath),
    fresh = select(newPath);
  if (!old.size && !fresh.size) throw new Error('No entries for ' + file);
  const rows: {
    key: string;
    strict: string;
    category: string;
    rules: Rule[];
    detail: string;
    naga: string;
  }[] = [];
  function record(
    key: string,
    before: string,
    category = before,
    rules: Rule[] = [],
    detail = '',
    a?: Entry,
    b?: Entry,
  ) {
    let validation = '';
    if (a && b && a.language === 'wgsl') {
      const was = naga(a.code),
        now = naga(b.code);
      if (!was && now) validation = 'new Naga rejection\n' + now;
      if (was && !now) validation = 'now Naga valid';
    }
    rows.push({ key, strict: before, category, rules, detail, naga: validation });
  }
  const links = new Map<string, { left: Entry[]; right: Entry[] }>();
  for (const key of new Set([...old.keys(), ...fresh.keys()])) {
    const a = old.get(key),
      b = fresh.get(key);
    if (!a || !b) {
      record(key, a ? 'missing' : 'added');
    } else if (a.kind !== b.kind || a.language !== b.language) {
      record(
        key,
        'kind or language',
        'kind or language',
        [],
        a.language + ' ' + a.kind + ' -> ' + b.language + ' ' + b.kind,
      );
    } else if (a.kind === 'record') {
      if (!a.record || !b.record || a.record.link !== b.record.link) {
        record(key, 'missing or changed linker');
        continue;
      }
      const link = JSON.stringify([a.file, a.test, a.record.link]);
      const group = links.get(link) ?? { left: [], right: [] };
      group.left.push(a);
      group.right.push(b);
      links.set(link, group);
    } else if (a.language === 'glsl') {
      record(key, a.code === b.code ? 'identical' : 'changed GLSL');
    } else if (a.code === b.code) {
      record(key, 'identical');
    } else {
      const r = compareCanonical(a.code, b.code, nearestEven);
      record(
        key,
        r.strict.category,
        r.category,
        r.rules,
        strict ? r.strict.detail : r.detail,
        a,
        b,
      );
    }
  }
  for (const { left, right } of links.values()) {
    const group = compareCanonicalRecords(left, right, nearestEven);
    const { result, rules } = group;
    for (const a of left) {
      const key = JSON.stringify([a.file, a.test, a.index]);
      if (result.category !== 'equivalent') {
        record(key, group.strict.category, result.category, [], result.detail);
        continue;
      }
      const b = result.pairs.get(a);
      if (!b) throw new Error('Unpaired record ' + key);
      const category = rules.length
        ? 'equivalent-canonical'
        : a.code === b.code && a.index === b.index
          ? 'identical'
          : 'equivalent';
      record(
        key,
        rules.length ? group.strict.category : category,
        category,
        rules,
        strict && group.strict.category !== 'equivalent' ? group.strict.detail : '',
        a,
        b,
      );
    }
  }
  const counts = (field: 'strict' | 'category' | 'naga') =>
    Object.fromEntries(
      [...Map.groupBy(rows, (row) => row[field].split('\n')[0])]
        .filter(([key]) => key)
        .map(([key, group]) => [key, group.length]),
    );
  const summary = {
    strict: counts('strict'),
    canonical: counts('category'),
    validation: counts('naga'),
  };
  const failures = rows.filter(
    (row) =>
      !['identical', 'equivalent', 'equivalent-canonical'].includes(
        strict ? row.strict : row.category,
      ) || row.naga.startsWith('new'),
  );
  const verdict = failures.length ? 'different' : 'clean';
  if (json) console.log(JSON.stringify({ summary, verdict, rows }));
  else {
    if (!file) {
      console.log('Old');
      console.table(stats(old));
      console.log('New');
      console.table(stats(fresh));
    }
    console.log(summary);
    if (!file && !strict)
      for (const r of rows)
        if (r.rules.length) console.log('equivalent-canonical', r.key, r.rules.join(', '));
    for (const r of failures) {
      const reason = [strict ? r.strict : r.category, r.naga, r.detail].filter(Boolean).join('\n');
      console.log(r.key, file ? reason.replace(/\s+/g, ' ').slice(0, 240) : reason);
    }
    console.log(file ?? 'Corpus', verdict);
  }
  if (failures.length) process.exitCode = 1;
}
