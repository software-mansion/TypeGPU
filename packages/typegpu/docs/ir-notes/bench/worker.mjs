import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const [path, name, warmup, samples] = process.argv.slice(2);
const { resolveShader } = await import(pathToFileURL(path));
const reference = resolveShader();
const functions = reference.match(/\bfn\s+/g)?.length ?? 0;
if (name === 'particles') {
  for (const token of [
    '@vertex',
    '@fragment',
    '@compute',
    'textureSample(',
    'mat4x4',
    'arrayLength(',
  ]) {
    if (!reference.includes(token)) throw Error('Missing particle shader feature ' + token);
  }
  if (functions < 10) throw Error('Too few particle functions');
} else if (functions < 250) throw Error('Missing procedural branches');
for (let i = 0; i < Number(warmup); i++) resolveShader();

const ms = new Array(Number(samples));
for (let i = 0; i < ms.length; i++) {
  const start = performance.now();
  const code = resolveShader();
  ms[i] = performance.now() - start;
  if (code.length !== reference.length) throw Error('Inconsistent WGSL length');
}
if (resolveShader() !== reference) throw Error('Non-deterministic WGSL');
const result = {
  functions,
  wgslBytes: Buffer.byteLength(reference),
  sha256: createHash('sha256').update(reference).digest('hex'),
  ms,
};
if (!process.versions.bun) {
  const { getHeapStatistics } = await import('node:v8');
  const count = 50;
  global.gc();
  const start = process.memoryUsage().heapUsed;
  let peak = start;
  const before = getHeapStatistics().total_allocated_bytes;
  for (let i = 0; i < count; i++) {
    resolveShader();
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }
  const after = getHeapStatistics().total_allocated_bytes;
  result.memory = {
    count,
    start,
    peak,
    peakAboveStart: peak - start,
    allocatedBytesPerResolve: Number.isFinite(after - before) ? (after - before) / count : null,
  };
}
console.log(JSON.stringify(result));
