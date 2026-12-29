import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import { abstractFloat, abstractInt, ptrTypeFor, snip } from 'typegpu/~internal';

describe('ptrTypeFor', () => {
  it('derives the address space and access mode from the origin', () => {
    expect(String(ptrTypeFor(snip('a', d.f32, 'function')))).toBe('ptr<function, f32, read-write>');
    expect(String(ptrTypeFor(snip('a', d.vec3f, 'private')))).toBe(
      'ptr<private, vec3f, read-write>',
    );
    expect(String(ptrTypeFor(snip('a', d.u32, 'workgroup')))).toBe(
      'ptr<workgroup, u32, read-write>',
    );
    expect(String(ptrTypeFor(snip('a', d.u32, 'readonly')))).toBe('ptr<storage, u32, read>');
    expect(String(ptrTypeFor(snip('a', d.u32, 'mutable')))).toBe('ptr<storage, u32, read-write>');
    expect(String(ptrTypeFor(snip('a', d.u32, 'uniform')))).toBe('ptr<uniform, u32, read>');
  });

  it('creates explicit pointers', () => {
    expect(ptrTypeFor(snip('a', d.f32, 'function')).implicit).toBe(false);
  });

  it('concretizes abstract inner types', () => {
    expect(ptrTypeFor(snip('a', abstractFloat, 'function')).inner).toBe(d.f32);
    expect(ptrTypeFor(snip('a', abstractInt, 'function')).inner).toBe(d.i32);
  });

  it('throws for origins that are not addressable', () => {
    expect(() => ptrTypeFor(snip('a', d.f32, 'runtime'))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invariant failed: Creating pointer type from origin runtime]`,
    );
    expect(() => ptrTypeFor(snip('a', d.f32, 'constant'))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invariant failed: Creating pointer type from origin constant]`,
    );
  });
});
