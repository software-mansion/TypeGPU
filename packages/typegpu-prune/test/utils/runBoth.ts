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
  /** What the app left in `globalThis.result` */
  result: unknown;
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
    result: structuredClone(globals.result),
  };
}

/** Runs an app on full TypeGPU and precompiled, to compare what each one does */
export async function runBoth(entry: string): Promise<{ dev: Run; pruned: Run }> {
  const dev = await run(entry, false);
  const pruned = await run(entry, true);
  return { dev, pruned };
}
