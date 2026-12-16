import { expect } from 'vitest';
import { tgpu, d } from 'typegpu';
import { lowerWgsl } from 'typegpu/~internal';
import { glOptions } from '@typegpu/gl';
import { test } from './utils/extendedTest.ts';

test('lowered global vectors retain their inferred integer or float basis', () => {
  const code = tgpu.resolve({
    template: 'const a = vec2(1,2); const b = vec2(1.5,2.5);',
    externals: {},
    unstable_target: { ...glOptions().unstable_target, lowerRaw: lowerWgsl },
  });
  expect(code).toContain('const ivec2 a = ivec2(1, 2);');
  expect(code).toContain('const vec2 b = vec2(1.5, 2.5);');
});

test('constant with a scalar value', () => {
  const FOO = tgpu.const(d.f32, 123.5);

  function main() {
    'use gpu';
    return FOO.$;
  }

  expect(tgpu.resolve([main], glOptions())).toMatchInlineSnapshot(`
    "const float FOO = 123.5;

    float main() {
      return FOO;
    }"
  `);
});

test('constant with an array value', () => {
  const FOO = tgpu.const(d.arrayOf(d.f32), [0.5, 0.2, 1.6]);

  function main() {
    'use gpu';
    const arr = FOO.$;
    return arr[0];
  }

  expect(tgpu.resolve([main], glOptions())).toMatchInlineSnapshot(`
    "const float FOO[3] = float[3](0.5, 0.2, 1.6);

    float main() {
      float arr[3] = FOO;
      return arr[0];
    }"
  `);
});
