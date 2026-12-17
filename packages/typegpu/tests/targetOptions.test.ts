import { expect, vi } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { wgslTarget } from '../src/wgsir/flatten/wgsl.ts';

it('uses the requested target with a fresh state on each resolve', () => {
  const target = { ...wgslTarget, flatten: vi.fn(wgslTarget.flatten) };
  const add = tgpu.fn([d.f32, d.f32], d.f32)((a, b) => a + b);
  const expected = tgpu.resolve([add]);
  for (let i = 0; i < 2; i++) {
    expect(tgpu.resolve([add], { unstable_target: target })).toBe(expected);
  }
  expect(target.flatten).toHaveBeenCalledTimes(2);
  expect(target.flatten.mock.calls[0]?.[1]).not.toBe(target.flatten.mock.calls[1]?.[1]);
});

it('uses the root target for each pipeline', ({ device }) => {
  const target = { ...wgslTarget, flatten: vi.fn(wgslTarget.flatten) };
  const root = tgpu.initFromDevice({ device, unstable_target: target });
  expect(root['~unstable'].target).toBe(target);
  const main = tgpu.computeFn({ workgroupSize: [1] })(() => {});
  for (let i = 0; i < 2; i++) {
    root.unwrap(root.createComputePipeline({ compute: main }));
  }
  expect(target.flatten).toHaveBeenCalledTimes(2);
  expect(target.flatten.mock.calls[0]?.[1]).not.toBe(target.flatten.mock.calls[1]?.[1]);
});

it('randomizes global names without separating a reference from its declaration', () => {
  const Point = d.struct({ x: d.f32 }).$name('Point');
  const get = tgpu
    .fn(
      [Point],
      d.f32,
    )((p) => p.x)
    .$name('get');
  const code = tgpu.resolve([get], { names: 'random' });
  expect(code).toMatch(/struct (Point_\d+)[\s\S]*fn get_\d+\(p: \1\)/);
});
