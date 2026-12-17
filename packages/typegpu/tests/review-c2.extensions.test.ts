import { expect } from 'vitest';
import { d, std, tgpu, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { compileToJs } from 'typegpu/cpu';

it('checks f16 whether the first use precedes or follows the branch', () => {
  const before = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    const offset = std.extensionEnabled('f16') ? 1 : 2;
    return d.f32(d.f16(x)) + offset;
  });
  const after = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    const half = d.f16(x);
    const offset = std.extensionEnabled('f16') ? 1 : 2;
    return d.f32(half) + offset;
  });
  for (const fn of [before, after]) {
    expect(() => tgpu.resolve([fn])).toThrow(/extensionEnabled\('f16'\).*enableExtensions/);
    const code = tgpu.resolve([fn], { enableExtensions: ['f16'] });
    expect(code.match(/enable f16;/g)).toHaveLength(1);
    expect(code).toMatch(/offset = 1/);
    // The JS target can evaluate half precision without enabling a WGSL feature.
    expect(compileToJs(fn)(3)).toBe(5);
  }
});

it('checks subgroups whether the first use precedes or follows the branch', () => {
  const before = tgpu.fn(
    [d.u32],
    d.u32,
  )((x) => {
    'use gpu';
    const offset = std.extensionEnabled('subgroups') ? 1 : 2;
    return std.subgroupAdd(x) + offset;
  });
  const after = tgpu.fn(
    [d.u32],
    d.u32,
  )((x) => {
    'use gpu';
    const sum = std.subgroupAdd(x);
    const offset = std.extensionEnabled('subgroups') ? 1 : 2;
    return sum + offset;
  });
  for (const fn of [before, after]) {
    expect(() => tgpu.resolve([fn])).toThrow(/extensionEnabled\('subgroups'\).*enableExtensions/);
    const code = tgpu.resolve([fn], { enableExtensions: ['subgroups'] });
    expect(code.match(/enable subgroups;/g)).toHaveLength(1);
    expect(code).toMatch(/offset = 1/);
  }
});

it('checks negative queries against explicit raw directives and inferred enables per output', () => {
  const probe = tgpu.fn([], d.u32)(() => (std.extensionEnabled('f16') ? 1 : 2));
  const half = d.struct({ value: d.f16 });
  const raw = tgpu['~unstable'].declare('enable f16;');
  const linker = unstable_linker();
  linker.describe([probe]);
  linker.describe([half, raw]);
  expect(linker.output([probe]).code).toContain('return 2u;');
  expect(linker.output([half]).code).toContain('enable f16;');
  expect(() => linker.output([probe, half])).toThrow(/extensionEnabled/);
  expect(() => linker.output([raw, probe])).toThrow(/extensionEnabled/);
  expect(() => tgpu.resolve([probe, raw])).toThrow(/extensionEnabled/);
  expect(() => tgpu.resolve([half, probe])).toThrow(/extensionEnabled/);
  expect(tgpu.resolve([probe, half], { enableExtensions: ['f16'] })).toContain('return 1u;');
});
