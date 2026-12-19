import { describe, expect, it } from 'vitest';
import { tgpu, d, std } from 'typegpu';
import { stripSourceMap, type Block } from 'tinyest';

describe('max', () => {
  it('acts as identity when called with one argument', () => {
    const myMax = tgpu.fn(
      [d.f32],
      d.f32,
    )((a: number) => {
      'use gpu';
      return std.max(a);
    });

    expect(myMax(6)).toBe(6);
    expect(tgpu.resolve([myMax])).toMatchInlineSnapshot(`
      "fn myMax(a: f32) -> f32 {
        return a;
      }"
    `);
  });

  it('works with two arguments', () => {
    const myMax = tgpu.fn(
      [d.f32, d.f32],
      d.f32,
    )((a, b) => {
      'use gpu';
      return std.max(a, b);
    });

    expect(myMax(1, 2)).toBe(2);
    expect(tgpu.resolve([myMax])).toMatchInlineSnapshot(`
      "fn myMax(a: f32, b: f32) -> f32 {
        return max(a, b);
      }"
    `);
  });

  it('works with multiple arguments', () => {
    const myMax = tgpu.fn(
      [d.f32, d.f32, d.f32, d.f32],
      d.f32,
    )((a, b, c, d) => {
      'use gpu';
      return std.max(a, b, c, d);
    });

    expect(myMax(2, 1, 4, 5)).toBe(5);
    expect(tgpu.resolve([myMax])).toMatchInlineSnapshot(`
      "fn myMax(a: f32, b: f32, c: f32, d: f32) -> f32 {
        return max(max(max(a, b), c), d);
      }"
    `);
  });

  it('unifies arguments', () => {
    const myMax = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const a = d.u32(9);
      const b = d.i32(1);
      const c = d.f32(4);
      return std.max(a, b, 3.3, c, 7);
    });

    expect(myMax()).toBe(9);
    expect(tgpu.resolve([myMax])).toMatchInlineSnapshot(`
      "fn myMax() -> f32 {
        const a = 9u;
        const b = 1i;
        const c = 4f;
        return max(max(max(max(f32(a), f32(b)), 3.3f), c), 7f);
      }"
    `);
  });

  it('works with vectors', () => {
    const myMax = tgpu.fn(
      [d.vec3u, d.vec3u],
      d.vec3u,
    )((a, b) => {
      'use gpu';
      return std.max(a, b);
    });

    expect(myMax(d.vec3u(1, 2, 3), d.vec3u(3, 2, 1))).toStrictEqual(d.vec3u(3, 2, 3));
    expect(tgpu.resolve([myMax])).toMatchInlineSnapshot(`
      "fn myMax(a: vec3u, b: vec3u) -> vec3u {
        return max(a, b);
      }"
    `);
  });

  it('does comptime reduction', () => {
    const myMax = tgpu.fn(
      [],
      d.u32,
    )(() => {
      'use gpu';
      return std.max(12, 33, 12333, 444);
    });

    expect(myMax()).toBe(12333);
    expect(tgpu.resolve([myMax])).toMatchInlineSnapshot(`
      "fn myMax() -> u32 {
        return 12333u;
      }"
    `);
  });

  it('works with thousands of arguments', () => {
    // A plugin-transformed function with three arguments, whose AST gets more of them below
    const template = (a: number) => {
      'use gpu';
      return std.max(a, a, a);
    };
    const meta = (globalThis as { __TYPEGPU_META__?: WeakMap<object, unknown> }).__TYPEGPU_META__;
    // oxlint-disable-next-line typescript/no-explicit-any -- the plugin's raw metadata
    const raw = meta?.get(template) as any;
    // The tests' plugin records positions in the body, which the check below has no use for
    const body = stripSourceMap(raw.ast.body)[0] as Block;
    // oxlint-disable-next-line typescript/no-explicit-any -- a return statement of a call
    const call = (body[1][0] as any)[1];
    // Identifiers are nodes of their own when positions are recorded
    const id = (name: string) => [9, name];
    expect(call).toStrictEqual([6, id('std.max'), [id('a'), id('a'), id('a')]]);

    const wide = (a: number) => a;
    meta?.set(wide, {
      ...raw,
      name: 'wide',
      ast: { ...raw.ast, body: [0, [[10, [6, 'std.max', Array<string>(3000).fill('a')]]]] },
    });
    const myMax = tgpu.fn([d.f32], d.f32)(wide);

    // max(max(max(a, a), a), ...) used to overflow the stack when flattened
    const wgsl = tgpu.resolve([myMax]);
    expect(wgsl.length).toBe(24030);
    expect(wgsl.split('max(').length - 1).toBe(2999);
    expect(wgsl.startsWith('fn wide(a: f32) -> f32 {\n  return max(max(max(')).toBe(true);
    expect(wgsl.includes('(max(max(a, a), a), a), a)')).toBe(true);
    expect(wgsl.endsWith(', a), a);\n}')).toBe(true);
  });

  it('cannot be called with invalid arguments', () => {
    // @ts-expect-error
    expect(() => std.max(1, d.vec2f())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'number, vec2f'.]`,
    );
    // @ts-expect-error
    expect(() => std.max(d.vec3f(), d.vec2f())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'vec3f, vec2f'.]`,
    );
    // @ts-expect-error
    expect(() => std.max(d.vec2f(), d.vec2u())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'vec2f, vec2u'.]`,
    );
  });
});
