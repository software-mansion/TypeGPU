import { expect, it } from 'vitest';
import * as envDefault from '../../src/shared/env.ts';
import * as envDev from '../../src/shared/env.dev.ts';
import * as envProd from '../../src/shared/env.prod.ts';

// Tests resolve `#env` to `env.dev.ts`, so a missing export in
// one of the other targets would only show up in user builds.
it('exports the same names from every `#env` target', () => {
  const names = Object.keys(envDefault).toSorted();

  expect(Object.keys(envDev).toSorted()).toStrictEqual(names);
  expect(Object.keys(envProd).toSorted()).toStrictEqual(names);
});
