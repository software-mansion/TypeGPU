import { describe, expect, it } from 'vitest';
import { type Run, runBoth } from './utils/runBoth.ts';

/** Everything an app did and got has to be the same with and without TypeGPU */
function expectSame({ dev, pruned }: { dev: Run; pruned: Run }) {
  expect(pruned.code).not.toContain('typegpu/src');
  expect(dev.work.length).toBeGreaterThan(0);
  expect(pruned.result).toStrictEqual(dev.result);
  expect(pruned.work).toStrictEqual(dev.work);
  expect(pruned.writes).toStrictEqual(dev.writes);
  expect(pruned.textures).toStrictEqual(dev.textures);
  // Pipelines with the same WGSL share its module when pruned, which TypeGPU doesn't do
  const { shaderModule: devModules, ...devCreated } = dev.created;
  const { shaderModule: prunedModules, ...prunedCreated } = pruned.created;
  expect(prunedCreated).toStrictEqual(devCreated);
  expect(prunedModules).toBeLessThanOrEqual(devModules as number);
}

describe('jump flood of @typegpu/sdf, with a size known at build time', async () => {
  const runs = await runBoth('runtime/jumpFlood/index.ts');

  it('works the same precompiled', () => {
    expect(runs.pruned.result).toStrictEqual({
      size: [100, 60],
      sameOutput: true,
      formats: ['rgba16float', 'rgba8unorm'],
    });
    expectSame(runs);
  });

  it('shares GPU pipelines between those derived with .with() at build time', () => {
    // Two modules of three pipelines, each bound a few ways
    expect(runs.pruned.created.computePipeline).toBe(6);
  });
});

describe('@typegpu/radiance-cascades, with a size known at build time', async () => {
  const runs = await runBoth('runtime/radianceCascades/index.ts');

  it('works the same precompiled', () => {
    expect(runs.pruned.result).toStrictEqual({ size: [160, 90], sameOutput: true });
    // Reaches buffers through `uniform.buffer`, as they are in TypeGPU
    expect(runs.pruned.created['buffer.destroy']).toBeGreaterThan(1);
    expectSame(runs);
  });
});

describe('jump flood of @typegpu/sdf, resized at runtime', async () => {
  const runs = await runBoth('runtime/jumpFloodResize/index.ts');

  it('works the same precompiled', () => {
    expect(runs.pruned.result).toStrictEqual({
      sizes: [
        [800, 600],
        [1, 1],
        [1023, 77],
      ],
      thumb: [16, 16],
    });
    expectSame(runs);
  });

  it('makes pipelines once for every size', () => {
    expect(runs.pruned.created.computePipeline).toBe(3);
  });
});

describe('@typegpu/radiance-cascades, with sizes and outputs from runtime', async () => {
  const runs = await runBoth('runtime/radianceCascadesResize/index.ts');

  it('works the same precompiled', () => {
    expect(runs.pruned.result).toMatchObject({
      errors: [/Size could not be inferred/, /sdfResolution must be positive/].map((message) =>
        expect.stringMatching(message),
      ),
      same: true,
    });
    expectSame(runs);
  });
});
