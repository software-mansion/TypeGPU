import { describe, expect, it } from 'vitest';
import {
  getRemoteTypeGPUUrl,
  importTypeGPU,
  importTypeGPUData,
} from '../../src/pages/benchmark/modules.ts';

// Anything that could leave the `typegpu` package path on esm.sh
const unsafe = [
  '1/../is-odd',
  '../is-odd',
  '1\\..\\is-odd',
  '1%2f..%2fis-odd',
  '%2e%2e',
  '1?x=',
  '1#x',
  '1 ',
  '1@2',
];

describe('getRemoteTypeGPUUrl', () => {
  it.each(['latest', 'next', '0.8.2', '0.9.0-alpha.1', '1.0.0-rc.2+build.5', '^0.12', '~0.12.0'])(
    'accepts npm version %s',
    (version) => {
      expect(getRemoteTypeGPUUrl({ type: 'npm', version })).toBe(
        `https://esm.sh/typegpu@${version}/?bundle=false`,
      );
      expect(getRemoteTypeGPUUrl({ type: 'npm', version }, 'data/')).toBe(
        `https://esm.sh/typegpu@${version}/data/?bundle=false`,
      );
    },
  );

  it('uses the latest release when the npm version is empty or missing', () => {
    expect(getRemoteTypeGPUUrl({ type: 'npm', version: '' })).toBe(
      'https://esm.sh/typegpu@latest/?bundle=false',
    );
    expect(getRemoteTypeGPUUrl({ type: 'npm' }, 'data/')).toBe(
      'https://esm.sh/typegpu@latest/data/?bundle=false',
    );
  });

  it.each(['3529', 'b364de3', 'B364DE3', '62d006b4c0ffee62d006b4c0ffee62d006b4c0ff'])(
    'accepts PR ref %s',
    (commit) => {
      expect(getRemoteTypeGPUUrl({ type: 'pr', commit })).toBe(
        `https://esm.sh/pr/software-mansion/TypeGPU/typegpu@${commit}/?bundle=false`,
      );
    },
  );

  it.each(unsafe)('rejects npm version %j', (version) => {
    expect(() => getRemoteTypeGPUUrl({ type: 'npm', version })).toThrow('Invalid TypeGPU version');
  });

  it.each([...unsafe, '', 'b364de', 'main', '1.2'])('rejects PR ref %j', (commit) => {
    expect(() => getRemoteTypeGPUUrl({ type: 'pr', commit })).toThrow(
      'Invalid TypeGPU PR number or commit',
    );
  });

  it('does not echo the rejected value in the error', () => {
    const text = 'Session expired, sign in again';
    expect(() => getRemoteTypeGPUUrl({ type: 'npm', version: text })).toThrow(
      'Invalid TypeGPU version in the link',
    );
    expect(() => getRemoteTypeGPUUrl({ type: 'npm', version: text })).not.toThrow(text);
    expect(() => getRemoteTypeGPUUrl({ type: 'pr', commit: text })).not.toThrow(text);
  });

  it('rejects a missing PR ref', () => {
    expect(() => getRemoteTypeGPUUrl({ type: 'pr' })).toThrow(
      'Invalid TypeGPU PR number or commit',
    );
  });
});

describe.each([
  ['importTypeGPU', importTypeGPU],
  ['importTypeGPUData', importTypeGPUData],
])('%s', (_name, importModule) => {
  it.each(unsafe)('rejects npm version %j without importing anything', async (version) => {
    await expect(importModule({ type: 'npm', version })).rejects.toThrow('Invalid TypeGPU version');
  });

  it.each(unsafe)('rejects PR ref %j without importing anything', async (commit) => {
    await expect(importModule({ type: 'pr', commit })).rejects.toThrow(
      'Invalid TypeGPU PR number or commit',
    );
  });
});
