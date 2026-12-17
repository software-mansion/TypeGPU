import { readFileSync, statSync } from 'node:fs';
import { naga, readCorpus, stats } from './corpus.ts';
import { compare } from './equiv.ts';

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
    } else if (a.language === 'glsl') {
      if (a.code === b.code) count('identical GLSL');
      else fail('changed GLSL');
    } else {
      const result = compare(a.code, b.code);
      if (result.category === 'equivalent') count(result.category);
      else fail(result.category, result.detail);
      const before = naga(a.code),
        after = naga(b.code);
      if (!before && after) fail('new Naga rejection', after);
      if (before && !after) count('now Naga valid');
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
