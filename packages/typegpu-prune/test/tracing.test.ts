// How far a library gets when called with placeholders at build time, instead of being staged. Kept
// to show why it isn't enough: what fails silently is a part of the language, not of the prototype
import { createJumpFlood } from '@typegpu/sdf';
import { create } from '@typegpu/radiance-cascades';
import { d, tgpu } from 'typegpu';
import { describe, expect, it } from 'vitest';
import {
  createRecordingDevice,
  installWebGPUGlobals,
  recordOf,
} from '../src/compiler/recordingDevice.ts';
import { placeholder, UnknownValue } from './utils/placeholder.ts';

type Program = (n: number) => unknown;

describe('tracing with placeholders', () => {
  installWebGPUGlobals();
  const root = tgpu.initFromDevice({ device: createRecordingDevice() as GPUDevice });
  const trace = (program: (n: never) => unknown) => program(placeholder('n'));

  it('passes values through descriptors', () => {
    const size = trace((n: { width: number; height: number }) =>
      root.createTexture({ size: [n.width, n.height], format: 'rgba8unorm' }),
    ) as Parameters<typeof root.unwrap>[0];
    const { desc } = recordOf(root.unwrap(size as never)) as unknown as {
      desc: { size: unknown[] };
    };
    expect(desc.size.map((item) => typeof item)).toStrictEqual(['function', 'function']);
  });

  it.each<[string, Program]>([
    ['arithmetic', (n) => n / 8],
    ['Math', (n) => Math.ceil(n)],
    ['templates', (n) => `${n}`],
    ['ordering', (n) => n > 0],
    ['indexing', (n) => [1, 2][n]],
    ['bounds of loops', (n) => Array.from({ length: n })],
    ['sizes of schemas', (n) => d.arrayOf(d.f32, n)],
    ['vectors', (n) => d.vec2f(n, 1)],
  ])('stops at %s', (_, program) => {
    expect(() => trace(program)).toThrow(UnknownValue);
  });

  it.each<[string, Program, unknown]>([
    ['=== is never true', (n) => n === 0, false],
    ['nor is it undefined', (n) => n === undefined, false],
    ['! is always false', (n) => !n, false],
    ['conditions always take the first branch', (n) => (n ? 'yes' : 'no'), 'yes'],
    ['typeof is wrong', (n) => typeof n, 'function'],
    ['checks fail', (n) => Number.isInteger(n) || Array.isArray(n), false],
    ['Array(n) has one item', (n) => Array(n).length, 1],
    ['JSON leaves it out', (n) => JSON.stringify({ n }), '{}'],
  ])('is wrong without a sign of it: %s', (_, program, result) => {
    expect(trace(program)).toBe(result);
  });

  it('stops right away in both modules', () => {
    const gpu = {
      classify: () => {
        'use gpu';
        return true;
      },
      getSdf: () => {
        'use gpu';
        return 1;
      },
      getColor: () => {
        'use gpu';
        return d.vec4f();
      },
    };
    expect(() => trace((size) => createJumpFlood({ root, size, ...gpu } as never))).toThrow(
      'n.width used as a number',
    );
    const sdfResolution = { width: 1, height: 1 };
    const sdf = () => {
      'use gpu';
      return 1;
    };
    const emission = () => {
      'use gpu';
      return d.vec3f();
    };
    expect(() =>
      trace((size) => create({ root, size, sdfResolution, sdf, emission } as never)),
    ).toThrow('n.width used as a number');
  });
});
