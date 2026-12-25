/**
 * Runs `test/fixtures/runtime/host` on `host.py`, and compares it with JS: what `main()` gives,
 * and every GPU call.
 *
 *   node packages/typegpu-prune/exploration/host/compare.ts
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { captureFixture } from '../../test/utils/capture.ts';
import { describeGpuWork } from '../../test/utils/compare.ts';
import type { LogEntry } from '../../test/utils/mockGpu.ts';
import { runBoth } from '../../test/utils/runBoth.ts';
import { asJson, tagged } from './tagged.ts';

function differences(a: unknown, b: unknown, path = 'result'): string[] {
  if (isDeepStrictEqual(a, b)) return [];
  if (typeof a === 'object' && typeof b === 'object' && a && b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const found = [...keys].flatMap((key) =>
      differences(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
      ),
    );
    if (Object.keys(a).join() !== Object.keys(b).join()) found.push(`${path}: keys or their order`);
    return found;
  }
  return [`${path}: ${JSON.stringify(a)} in JS, ${JSON.stringify(b)} in the host`];
}

// Before the run, as that leaves the globals of a mock browser behind
const { artifact } = await captureFixture('runtime/host/arrow.ts');
const file = join(mkdtempSync(join(tmpdir(), 'typegpu-prune-host-')), 'artifact.json');
writeFileSync(file, JSON.stringify(artifact));
const { dev, pruned } = await runBoth('runtime/host/index.ts');

const script = fileURLToPath(new URL('./host.py', import.meta.url));
const output = execFileSync('python3', [script, file], { encoding: 'utf8', maxBuffer: 1e8 });
const host = JSON.parse(output) as { result: unknown; log: LogEntry[] };
const writes = (log: LogEntry[]) =>
  log.filter(({ kind }) => /writeBuffer|initialData/.test(kind)).map(({ desc }) => desc);

const checks = {
  result: differences(asJson(tagged(dev.result)), host.result),
  'work, as TypeGPU does it': differences(
    describeGpuWork(asJson(dev.log)),
    describeGpuWork(asJson(host.log)),
  ),
  'contents of buffers': differences(asJson(dev.writes), writes(host.log)),
  'every call, as the pruned runtime does it': differences(asJson(pruned.log), host.log),
};
console.log(
  `${artifact.functions?.length} functions, ${artifact.cells?.length} cells, ${host.log.length} GPU calls, ${JSON.stringify(artifact).length} bytes of artifact`,
);
for (const [name, found] of Object.entries(checks)) {
  console.log(`${found.length === 0 ? 'same     ' : 'DIFFERENT'} ${name}`);
  found.slice(0, 20).forEach((item) => console.log(`            ${item.slice(0, 300)}`));
}
process.exit(Object.values(checks).every((found) => found.length === 0) ? 0 : 1);
