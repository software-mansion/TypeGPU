import { describe, expect, it } from 'vitest';
import { captureFixture } from './utils/capture.ts';
import { runBoth } from './utils/runBoth.ts';

describe('an app that is all runtime functions', async () => {
  const { dev, pruned } = await runBoth('runtime/host/index.ts');

  it('does the same precompiled', () => {
    expect(pruned.result).toStrictEqual(dev.result);
    expect(pruned.work).toStrictEqual(dev.work);
    expect(pruned.writes).toStrictEqual(dev.writes);
  });

  it('is captured whole, with nothing only a JS host could load', async () => {
    const { artifact } = await captureFixture('runtime/host/arrow.ts');
    const captures = (artifact.functions ?? []).flatMap((fn) => Object.values(fn.captures));
    expect(captures.filter(({ kind }) => kind === 'import')).toStrictEqual([]);
    // What a host has to provide is known before anything runs
    const globals = captures.flatMap((node) => (node.kind === 'global' ? [node.name] : []));
    expect([...new Set(globals)].toSorted()).toMatchInlineSnapshot(`
      [
        "Error",
        "Math",
        "NaN",
        "Number",
        "Object",
        "Promise",
        "String",
        "TypeError",
        "parseInt",
      ]
    `);
    expect(JSON.parse(JSON.stringify(artifact))).toStrictEqual(artifact);
  });
});
