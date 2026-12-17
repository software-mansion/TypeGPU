import { readFileSync, statSync } from 'node:fs';
import { naga, readCorpus, stats, type Entry } from './corpus.ts';
import { compare, type Result } from './equiv.ts';
import { compareRecords } from './records.ts';

const [oldPath, newPath] = process.argv.slice(2);
if (!oldPath || !newPath) throw new Error('Expected two corpus directories or two WGSL files');
if (statSync(oldPath).isFile()) {
  const result = compare(readFileSync(oldPath, 'utf8'), readFileSync(newPath, 'utf8'));
  console.log(result.category, result.detail ?? '');
  if (result.category !== 'equivalent') process.exitCode = 1;
} else {
  const old = readCorpus(oldPath),
    fresh = readCorpus(newPath);
  const counts = new Map<string, number>();
  const failures: string[] = [];
  function count(category: string) {
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  function validate(key: string, a: Entry, b: Entry) {
    const before = naga(a.code),
      after = naga(b.code);
    if (!before && after) {
      count('new Naga rejection');
      failures.push('new Naga rejection ' + key + '\n' + after);
    }
    if (before && !after) count('now Naga valid');
  }
  const links = new Map<string, { left: Entry[]; right: Entry[] }>();
  for (const key of new Set([...old.keys(), ...fresh.keys()])) {
    const a = old.get(key),
      b = fresh.get(key);
    function fail(category: string, detail = '') {
      count(category);
      failures.push(category + ' ' + key + '\n' + detail);
    }
    if (!a || !b) {
      fail(a ? 'missing' : 'added');
    } else if (a.kind !== b.kind || a.language !== b.language) {
      fail('kind or language', a.language + ' ' + a.kind + ' -> ' + b.language + ' ' + b.kind);
    } else if (a.kind === 'record') {
      if (!a.record || !b.record || a.record.link !== b.record.link) {
        fail('missing or changed linker');
        continue;
      }
      const link = JSON.stringify([a.file, a.test, a.record.link]);
      const group = links.get(link) ?? { left: [], right: [] };
      group.left.push(a);
      group.right.push(b);
      links.set(link, group);
    } else if (a.language === 'glsl') {
      if (a.code === b.code) count('identical GLSL');
      else fail('changed GLSL');
    } else {
      const result: Result =
        a.code === b.code ? { category: 'equivalent' } : compare(a.code, b.code);
      if (result.category === 'equivalent') count(result.category);
      else fail(result.category, result.detail);
      validate(key, a, b);
    }
  }
  for (const [link, { left, right }] of links) {
    const result = compareRecords(left, right);
    if (result.category !== 'equivalent') {
      count(result.category);
      failures.push(result.category + ' (file, test, link) ' + link + '\n' + result.detail);
      continue;
    }
    for (const [a, b] of result.pairs) {
      count(a.language === 'glsl' ? 'identical GLSL record' : 'equivalent WGSL record');
      if (a.language === 'wgsl') validate(JSON.stringify([b.file, b.test, b.index]), a, b);
    }
  }
  console.log('Old');
  console.table(stats(old));
  console.log('New');
  console.table(stats(fresh));
  console.log(Object.fromEntries(counts));
  for (const failure of failures) console.log(failure);
  if (failures.length) process.exitCode = 1;
}
