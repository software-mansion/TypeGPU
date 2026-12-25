import { describe, expect, it } from 'vitest';
import { runBoth } from './utils/runBoth.ts';

describe.each([
  ['runtime/scan/index.ts'],
  ['runtime/scanStatic/index.ts'],
  ['runtime/sort/index.ts'],
  ['runtime/sortStatic/index.ts'],
  ['runtime/perlinStatic/index.ts'],
  ['runtime/perlinDynamic/index.ts'],
])('%s', async (entry) => {
  const { dev, pruned } = await runBoth(entry);

  it('drops TypeGPU from the bundle', () => {
    expect(pruned.code).not.toContain('typegpu/src');
  });

  it('gives the same result', () => {
    expect(pruned.result).toBeDefined();
    expect(pruned.result).toStrictEqual(dev.result);
  });

  it('does the same GPU work', () => {
    expect(pruned.work.length).toBeGreaterThan(0);
    expect(pruned.work).toStrictEqual(dev.work);
    expect(pruned.writes).toStrictEqual(dev.writes);
  });

  it('creates as many GPU pipelines', () => {
    const pipelines = (run: typeof dev) =>
      run.log.filter(({ kind }) => /^(compute|render)Pipeline$/.test(kind)).length;
    expect(pipelines(pruned)).toBe(pipelines(dev));
  });
});
