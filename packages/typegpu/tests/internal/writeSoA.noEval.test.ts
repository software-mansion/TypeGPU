import { afterAll, beforeAll } from 'vitest';
import { setGlobalJITPreference } from 'typegpu';
import { writeSoACases } from '../writeSoACases.ts';

beforeAll(() => {
  setGlobalJITPreference('disabled');
});

afterAll(() => {
  setGlobalJITPreference('auto');
});

writeSoACases('without eval');
