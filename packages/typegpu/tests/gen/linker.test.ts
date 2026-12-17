import { expect } from 'vitest';
import { d, tgpu, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';

it('discards the entire request when a target throws after flattening', () => {
  let fail = true;
  const linker = unstable_linker({
    unstable_target: {
      languageKey: 'wgsl',
      flatten(module, state) {
        const result = wgslTarget.flatten(module, state);
        if (fail) throw new Error('after printing');
        return result;
      },
    },
  });
  const a = tgpu.bindGroupLayout({ value: { uniform: d.f16 } });
  const b = tgpu.bindGroupLayout({ value: { uniform: d.f32 } });
  expect(() => linker.describe([a])).toThrow('after printing');
  expect(linker.records).toEqual([]);
  expect(linker.usedBindGroupLayouts).toEqual([]);
  expect(linker.header).toBe('');
  fail = false;
  expect(linker.describe([b]).entry?.name).toBe('value');
  expect(linker.describe([a]).entry?.name).toBe('value_1');
  expect(linker.usedBindGroupLayouts).toEqual([b, a]);
  expect(linker.header).toBe('enable f16;\n');
});

it('retains the identity of referenced records when the target emits only new declarations', () => {
  const linker = unstable_linker({ reservedNames: ['Point'] });
  const Point = d.struct({ x: d.f32 }).$name('Point');
  const fn = tgpu.fn([Point], d.f32)((p) => p.x);
  const first = linker.describe([d.arrayOf(Point, 4)]);
  expect(first.entry?.name).toBe('Point_1');
  const second = linker.describe([fn]);
  expect(second.fresh).toEqual([second.entry]);
  expect(second.entry?.deps[0]).toBe(first.entry);
  expect(linker.describe([fn]).fresh).toEqual([]);
  expect(linker.output([fn]).declarations).toEqual([first.entry, second.entry]);
});
