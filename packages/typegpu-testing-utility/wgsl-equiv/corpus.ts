import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RecordInfo {
  link: number;
  request: number;
  id: number;
  name: string | null;
  deps: number[];
}

export interface Entry {
  record?: RecordInfo;
  file: string;
  test: string;
  index: number;
  kind: string;
  language: 'glsl' | 'wgsl';
  options: Record<string, unknown>;
  code: string;
}

export function readCorpus(dir: string | undefined) {
  if (!dir) throw new Error('Expected a corpus directory');
  const entries = new Map<string, Entry>();
  for (const file of globSync('**/*.jsonl', { cwd: dir }).toSorted()) {
    for (const line of readFileSync(join(dir, file), 'utf8').trimEnd().split('\n')) {
      const entry: Entry = JSON.parse(line);
      const key = JSON.stringify([entry.file, entry.test, entry.index]);
      if (entries.has(key)) throw new Error(`Duplicate key ${key}`);
      entries.set(key, entry);
    }
  }
  if (!entries.size) throw new Error(`No entries in ${dir}`);
  return entries;
}

export function stats(entries: Map<string, Entry>) {
  const groups = Map.groupBy(entries.values(), (entry) => entry.file.split('/')[1] ?? entry.file);
  groups.set('total', [...entries.values()]);
  return Object.fromEntries(
    [...groups].map(([group, rows]) => [
      group,
      {
        entries: rows.length,
        distinct: new Set(rows.map((entry) => entry.language + '\n' + entry.code)).size,
        wgsl: rows.filter((entry) => entry.language === 'wgsl').length,
        glsl: rows.filter((entry) => entry.language === 'glsl').length,
        resolve: rows.filter((entry) => entry.kind === 'resolve').length,
        pipeline: rows.filter((entry) => !['resolve', 'output', 'record'].includes(entry.kind))
          .length,
        output: rows.filter((entry) => entry.kind === 'output').length,
        record: rows.filter((entry) => entry.kind === 'record').length,
      },
    ]),
  );
}

const diagnostics = new Map<string, string>();
export function naga(code: string) {
  if (!diagnostics.has(code)) {
    const run = spawnSync('naga', ['--stdin-file-path', 'shader.wgsl'], {
      input: code,
      encoding: 'utf8',
      timeout: 15000,
    });
    if (run.error) throw run.error;
    if (run.status !== 0 && !run.stderr.includes('error:'))
      throw new Error(run.stderr || 'Naga failed');
    diagnostics.set(code, run.status === 0 ? '' : run.stderr.trim());
  }
  return diagnostics.get(code) ?? '';
}
