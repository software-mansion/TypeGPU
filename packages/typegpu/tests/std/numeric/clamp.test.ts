import { describe, expect, it } from 'vitest';
import { tgpu, d, std } from 'typegpu';

describe('clamp', () => {
  it('clamps scalars', () => {
    expect(std.clamp(5, 0, 1)).toBe(1);
    expect(std.clamp(-5, 0, 1)).toBe(0);
    expect(std.clamp(0.5, 0, 1)).toBe(0.5);
  });

  it('clamps vectors component-wise', () => {
    expect(std.clamp(d.vec2f(5, -5), d.vec2f(0), d.vec2f(1))).toStrictEqual(d.vec2f(1, 0));
  });

  it('throws on invalid arguments', () => {
    // @ts-expect-error
    expect(() => std.clamp(d.vec2f(), d.vec3f(), d.vec3f())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'vec2f, vec3f'.]`,
    );
  });

  it('throws a readable error when called with too few arguments', () => {
    // @ts-expect-error
    expect(() => std.clamp()).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'clamp' requires 3 arguments, but none were provided.]`,
    );

    // @ts-expect-error
    expect(() => std.clamp(1)).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'clamp' requires 3 arguments, but 1 was provided.]`,
    );

    // @ts-expect-error
    expect(() => std.clamp(1, 0)).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'clamp' requires 3 arguments, but 2 were provided.]`,
    );
  });

  it('throws a readable error when resolved with too few compile-time arguments', () => {
    const noArgs = () => {
      'use gpu';
      // @ts-expect-error
      const a = std.clamp();
    };

    expect(() => tgpu.resolve([noArgs])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:noArgs
      - fn*:noArgs()
      - fn:clamp: 'clamp' requires 3 arguments, but none were provided.]
    `);

    const oneArg = () => {
      'use gpu';
      // @ts-expect-error
      const a = std.clamp(1);
    };

    expect(() => tgpu.resolve([oneArg])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:oneArg
      - fn*:oneArg()
      - fn:clamp: 'clamp' requires 3 arguments, but 1 was provided.]
    `);

    const twoArgs = () => {
      'use gpu';
      // @ts-expect-error
      const a = std.clamp(1, 0);
    };

    expect(() => tgpu.resolve([twoArgs])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:twoArgs
      - fn*:twoArgs()
      - fn:clamp: 'clamp' requires 3 arguments, but 2 were provided.]
    `);
  });

  it('throws a readable error when resolved with too few runtime arguments', () => {
    const oneArg = tgpu.fn([d.f32])((x) => {
      'use gpu';
      // @ts-expect-error
      const a = std.clamp(x);
    });

    expect(() => tgpu.resolve([oneArg])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:oneArg
      - fn:clamp: 'clamp' requires 3 arguments, but 1 was provided.]
    `);

    const twoArgs = tgpu.fn([d.f32])((x) => {
      'use gpu';
      // @ts-expect-error
      const a = std.clamp(x, 0);
    });

    expect(() => tgpu.resolve([twoArgs])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:twoArgs
      - fn:clamp: 'clamp' requires 3 arguments, but 2 were provided.]
    `);
  });
});

describe('saturate', () => {
  it('saturates vectors component-wise', () => {
    expect(std.saturate(d.vec3f(-0.5, 0.25, 1.5))).toStrictEqual(d.vec3f(0, 0.25, 1));
  });
});
