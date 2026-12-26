import { afterEach, describe, expect, it, vi } from 'vitest';
import { d, runtime } from 'typegpu';
import type { INTERNAL_GlobalExt, RuntimeMark } from '../src/shared/meta.ts';

const registry = globalThis as INTERNAL_GlobalExt;

describe('runtime()', () => {
  afterEach(() => {
    delete registry.__TYPEGPU_PRUNE_FUNCTIONS__;
    delete registry.__TYPEGPU_PRUNE_INIT__;
  });

  it('returns functions as they are', () => {
    const fn = (a: number) => a + 1;
    expect(runtime(fn)).toBe(fn);
    expect(runtime.staged(fn)).toBe(fn);
  });

  it('runs what init() is given right away', () => {
    const fn = vi.fn();
    runtime.init(fn);
    expect(fn).toHaveBeenCalledOnce();
  });

  it('marks functions while a build evaluates them, keeping what is known of them', () => {
    const [known, unknown, staged] = [() => 1, () => 2, () => 3];
    const mark = { explicit: false, location: 'lib.ts:1:1' };
    const marks = new WeakMap<object, RuntimeMark>([[known, mark]]);
    registry.__TYPEGPU_PRUNE_FUNCTIONS__ = marks;

    runtime(known);
    runtime(unknown);
    runtime.staged(staged, [d.arrayOf(d.u32)]);

    expect(marks.get(known)).toBe(mark);
    expect(mark).toStrictEqual({ explicit: true, location: 'lib.ts:1:1' });
    expect(marks.get(unknown)).toStrictEqual({ explicit: true });
    expect(marks.get(staged)).toMatchObject({ explicit: true, staged: true });
  });

  it('leaves init() to the build while it collects', () => {
    const fn = vi.fn();
    registry.__TYPEGPU_PRUNE_INIT__ = [];
    runtime.init(fn);
    expect(fn).not.toHaveBeenCalled();
    expect(registry.__TYPEGPU_PRUNE_INIT__).toStrictEqual([fn]);
  });
});
