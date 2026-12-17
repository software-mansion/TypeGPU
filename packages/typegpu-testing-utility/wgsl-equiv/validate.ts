import { naga, readCorpus, stats } from './corpus.ts';

const entries = readCorpus(process.argv[2]!);
const rejected = new Map<string, { key: string; diagnostic: string }[]>();
for (const [key, entry] of entries) {
  if (entry.language !== 'wgsl') continue;
  const diagnostic = naga(entry.code);
  if (!diagnostic) continue;
  const reason = /error: (.*)/.exec(diagnostic)![1]!;
  const group = rejected.get(reason) ?? [];
  group.push({ key, diagnostic });
  rejected.set(reason, group);
}
console.log(
  JSON.stringify({ stats: stats(entries), rejected: Object.fromEntries(rejected) }, null, 2),
);
