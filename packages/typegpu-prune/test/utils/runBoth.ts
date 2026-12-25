import { buildFixture } from './build.ts';
import { describeGpuWork } from './compare.ts';
import { installMockGpu, type LogEntry } from './mockGpu.ts';

export interface Run {
  code: string;
  log: LogEntry[];
  /** The passes, with everything they use described by content */
  work: string[];
  /** Contents written to buffers, in order */
  writes: unknown[];
  /** Textures created and destroyed, in order */
  textures: unknown[];
  /** How many GPU objects of each kind were created, and buffers destroyed. Lazy, so their order may differ */
  created: Record<string, number>;
  /** What the app left in `globalThis.result` */
  result: unknown;
}

const COUNTED =
  /^(texture|buffer|buffer\.destroy|sampler|bindGroup|shaderModule|computePipeline|renderPipeline)$/;

function countCreated(log: LogEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { kind } of log) {
    if (COUNTED.test(kind)) {
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
  }
  return counts;
}

async function run(entry: string, precompile: boolean): Promise<Run> {
  const { path, code } = await buildFixture(entry, { precompile });
  const log = installMockGpu();
  const globals = globalThis as { result?: unknown };
  delete globals.result;
  await import(path);
  return {
    code,
    log,
    work: describeGpuWork(log),
    writes: log
      .filter(({ kind }) => kind === 'queue.writeBuffer' || kind === 'buffer.initialData')
      .map(({ desc }) => desc),
    textures: log
      .filter(({ kind }) => kind === 'texture' || kind === 'texture.destroy')
      .map(({ kind, desc }) => [kind, desc && { ...desc, label: undefined }]),
    created: countCreated(log),
    result: structuredClone(globals.result),
  };
}

/** Runs an app on full TypeGPU and precompiled, to compare what each one does */
export async function runBoth(entry: string): Promise<{ dev: Run; pruned: Run }> {
  const dev = await run(entry, false);
  const pruned = await run(entry, true);
  return { dev, pruned };
}
