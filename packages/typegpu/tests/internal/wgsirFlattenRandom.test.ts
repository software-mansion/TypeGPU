import { describe, expect, it } from 'vitest';
import { assertValidModule } from '../../src/wgsir/meta.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { hasNaga, nagaAll } from './wgsir/naga.ts';
import { randomModule } from './wgsir/random.ts';
import { recordProblems } from './wgsir/records.ts';

// The full run (10,000+ modules) is a script, see the flattener report. This keeps a sample in CI.
const SEEDS = Array.from({ length: 200 }, (_, i) => i * 7919);

describe('random modules', () => {
  it('are valid IR and flatten deterministically', () => {
    for (const seed of SEEDS.slice(0, 50)) {
      const module = randomModule(seed);
      assertValidModule(module);
      const first = wgslTarget.flatten(module, createFlattenState()).code;
      expect(wgslTarget.flatten(randomModule(seed), createFlattenState()).code).toBe(first);
    }
  });

  it('report what each declaration needs, also for nodes functions share', () => {
    for (const seed of SEEDS) {
      const result = wgslTarget.flatten(randomModule(seed), createFlattenState());
      expect(recordProblems(result), `seed ${seed}`).toStrictEqual([]);
    }
  });

  it.skipIf(!hasNaga)(
    'print valid WGSL',
    async () => {
      const codes = SEEDS.map(
        (seed) => wgslTarget.flatten(randomModule(seed), createFlattenState()).code,
      );
      const failures = (await nagaAll(codes)).flatMap((diagnostic, i) =>
        diagnostic ? [`seed ${SEEDS[i]}: ${diagnostic}`] : [],
      );
      expect(failures).toStrictEqual([]);
    },
    60_000,
  );
});
