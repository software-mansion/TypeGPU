import { naga, readCorpus, stats, type Entry } from './corpus.ts';

// Keep the raw diagnostic for every occurrence. These are triage buckets,
// not a determination that a failing module was intended to be invalid.
function bucket(entry: Entry, reason: string) {
  if (
    reason.includes('not yet supported') ||
    reason.includes('subgroupElect') ||
    (/identifier: .buffer.|found "<"/.test(reason) && /bufferView|wgslBuffer/.test(entry.file))
  )
    return 'unsupported';
  if (
    entry.file.includes('/typegpu-three/') ||
    entry.options.names === 'namespace' ||
    entry.file.endsWith('/disco.test.ts') ||
    reason.startsWith('expected global item') ||
    reason.startsWith('expected `{`')
  )
    return 'partial';
  return 'invalid';
}
const entries = readCorpus(process.argv[2]);
const rejected = {
  unsupported: [] as Failure[],
  partial: [] as Failure[],
  invalid: [] as Failure[],
};
interface Failure {
  file: string;
  test: string;
  index: number;
  reason: string;
  diagnostic: string;
}
for (const entry of entries.values()) {
  if (entry.language !== 'wgsl') continue;
  const diagnostic = naga(entry.code);
  if (!diagnostic) continue;
  const reason = /error: (.*)/.exec(diagnostic)?.[1] ?? diagnostic;
  const { file, test, index } = entry;
  rejected[bucket(entry, reason)].push({ file, test, index, reason, diagnostic });
}
const counts = Object.fromEntries(
  Object.entries(rejected).map(([group, rows]) => [group, rows.length]),
);
console.log(JSON.stringify({ stats: stats(entries), counts, rejected }, null, 2));
