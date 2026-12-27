import { describe, expect, it } from 'vitest';
import type * as App from './fixtures/surfaceApp.ts';
import { buildFixture } from './utils/build.ts';
import { installMockGpu } from './utils/mockGpu.ts';

async function run(precompile: boolean) {
  const { path, code } = await buildFixture('surfaceApp.ts', { precompile });
  const log = installMockGpu();
  const app = (await import(path)) as typeof App;
  return { app, code, log };
}

describe('the result of a precompiled arrow', async () => {
  const dev = await run(false);
  const pruned = await run(true);

  it('is made of the same schemas', () => {
    const schemas = ({ app }: typeof dev) => ({
      ...Object.fromEntries(
        Object.entries(app.result.schemas).map(([key, schema]) => [key, app.describe(schema)]),
      ),
      ...Object.fromEntries(
        Object.entries(app.result.arrays).map(([key, array]) => [key, app.describe(array(5))]),
      ),
      vertices: app.describe(app.result.packedVertices.schemaForCount(5)),
    });
    expect(schemas(pruned)).toStrictEqual(schemas(dev));
  });

  it('creates the same GPU objects, with the same labels and contents', () => {
    expect(dev.log.map(({ kind }) => kind)).toContain('bindGroup');
    expect(pruned.log).toStrictEqual(dev.log);
  });

  it('keeps plain data', () => {
    const { count, big, nothing, table } = pruned.app.result;
    expect({ count, big, nothing, table }).toStrictEqual({
      count: 3,
      big: 2n,
      nothing: undefined,
      table: new Float32Array([0.5, 1]),
    });
  });

  it('is made once for each root', () => {
    expect(pruned.app.again).toBe(pruned.app.result);
  });
});
