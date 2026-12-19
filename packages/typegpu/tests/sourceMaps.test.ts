import { beforeEach, describe, expect } from 'vitest';
import { d, ResolutionError, setGlobalErrorSourcePreference, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

const fn0 = () => {
  'use gpu';
  let a = 0;
  let b = a++;
};

const fn1 = tgpu.fn([d.vec3f])((a) => {
  'use gpu';
  let b = d.vec3f();
  b = a;
});

const fn2 = () => {
  'use gpu';
  const a = d.vec3f();
  let b = a;
};

function expectError(cb: () => void) {
  try {
    cb();
  } catch (err) {
    return err;
  }
  throw new Error('Expected callback to throw.');
}

const stripRoot = (path: string | undefined) =>
  path?.replaceAll('\\', '/').replace(/(?:[a-zA-Z]:)?\/.*\/packages\//, '<root-path>/');

describe('[filepath-and-location] source mapped errors', () => {
  // typegpu-testing-utility disables error source for all test files by default
  beforeEach(() => {
    setGlobalErrorSourcePreference('filepath-and-location');
  });

  it('includes the source in the message', () => {
    const err = expectError(() => tgpu.resolve([fn1])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn:fn1 (at <root-path>/typegpu/tests/sourceMaps.test.ts:14:3):
      'b = a' is invalid, because references cannot be assigned.
      -----
      Try 'b = vec3f(a)' to copy the value instead.
      -----"
    `);
  });

  it('includes the source as a property', () => {
    const err = expectError(() => tgpu.resolve([fn1])) as ResolutionError;

    expect(stripRoot(err.source?.file)).toMatchInlineSnapshot(
      `"<root-path>/typegpu/tests/sourceMaps.test.ts"`,
    );
    expect(err.source?.location).toMatchInlineSnapshot(`
      [
        14,
        3,
      ]
    `);
  });

  it('correctly formats message with no suggestions', () => {
    const err = expectError(() => tgpu.resolve([fn0])) as ResolutionError;
    const message = err.message.split('):\n').at(-1);

    expect(message).toMatchInlineSnapshot(
      `"'a++' is invalid because update is only allowed as a statement."`,
    );
  });

  it('correctly formats message with one suggestion', () => {
    const err = expectError(() => tgpu.resolve([fn1])) as ResolutionError;
    const message = err.message.split('):\n').at(-1);

    expect(message).toMatchInlineSnapshot(`
      "'b = a' is invalid, because references cannot be assigned.
      -----
      Try 'b = vec3f(a)' to copy the value instead.
      -----"
    `);
  });

  it('correctly formats message with multiple suggestions', () => {
    const err = expectError(() => tgpu.resolve([fn2])) as ResolutionError;
    const message = err.message.split('):\n').at(-1);

    expect(message).toMatchInlineSnapshot(`
      "'let b = a' is invalid, because references cannot be assigned to 'let' variable declarations.
      -----
      - Try 'let b = vec3f(a)' if you need to reassign 'b' later.
      - Try 'const b = a' if you won't reassign 'b' later.
      -----"
    `);
  });

  it('works when item is not provided', () => {
    const fn = (a: number) => {
      'use gpu';
      return a;
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(err.source).toBeUndefined();
    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn: Cannot resolve 'fn' directly, because parameter 'a' has no default value. Give it one ('a = undefined' if it's optional). Call it from another function, or wrap it in a shell"
    `);
  });
});

describe('other modes', () => {
  describe('[filename-and-location]', () => {
    beforeEach(() => {
      setGlobalErrorSourcePreference('filename-and-location');
    });

    it('includes the source in the message', () => {
      const err = expectError(() => tgpu.resolve([fn1])) as ResolutionError;

      expect(stripRoot(err.message)).toMatchInlineSnapshot(`
        "Resolution of the following tree failed:
        - <root>
        - fn:fn1 (at sourceMaps.test.ts:14:3):
        'b = a' is invalid, because references cannot be assigned.
        -----
        Try 'b = vec3f(a)' to copy the value instead.
        -----"
      `);
    });
  });

  describe('[filename]', () => {
    beforeEach(() => {
      setGlobalErrorSourcePreference('filename');
    });

    it('includes the source in the message', () => {
      const err = expectError(() => tgpu.resolve([fn1])) as ResolutionError;

      expect(stripRoot(err.message)).toMatchInlineSnapshot(`
        "Resolution of the following tree failed:
        - <root>
        - fn:fn1 (at sourceMaps.test.ts):
        'b = a' is invalid, because references cannot be assigned.
        -----
        Try 'b = vec3f(a)' to copy the value instead.
        -----"
      `);
    });
  });

  describe('[filepath]', () => {
    beforeEach(() => {
      setGlobalErrorSourcePreference('filepath');
    });

    it('includes the source in the message', () => {
      const err = expectError(() => tgpu.resolve([fn1])) as ResolutionError;

      expect(stripRoot(err.message)).toMatchInlineSnapshot(`
        "Resolution of the following tree failed:
        - <root>
        - fn:fn1 (at <root-path>/typegpu/tests/sourceMaps.test.ts):
        'b = a' is invalid, because references cannot be assigned.
        -----
        Try 'b = vec3f(a)' to copy the value instead.
        -----"
      `);
    });
  });
});

describe('errors that no call site marks', () => {
  beforeEach(() => {
    setGlobalErrorSourcePreference('filename-and-location');
  });

  const notGpu = (a: number) => a * 2;

  it('locates a call of a function without the directive', () => {
    const fn = () => {
      'use gpu';
      const a = 1;
      return notGpu(a);
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;
    expect(err.message).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (at sourceMaps.test.ts:193:14):
      Function 'notGpu' is not marked with the 'use gpu' directive and cannot be used in a shader"
    `);
  });

  it('locates the operand of a failed comparison inside a larger statement', () => {
    const fn = () => {
      'use gpu';
      const a = d.vec3f();
      const b = d.vec3f(1);
      const c = 2 + (a < b ? 1 : 0);
      return c;
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;
    expect(err.message).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (at sourceMaps.test.ts:211:22):
      Comparison 'a < b' requires numeric operands. Got 'vec3f' and 'vec3f'. For component-wise comparison, use 'std.lt'."
    `);
  });

  it('locates a failed argument conversion', () => {
    const takesVec = tgpu.fn(
      [d.vec3f],
      d.f32,
    )((v) => {
      'use gpu';
      return v.x;
    });
    const fn = () => {
      'use gpu';
      // @ts-expect-error a vec2f where the shell takes a vec3f
      return takesVec(d.vec2f());
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;
    expect(err.message).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn()
      - fn:takesVec (at sourceMaps.test.ts:236:14):
      Cannot convert 'vec2f()' of type 'vec2f' to any of the target types: [vec3f]"
    `);
  });

  it('keeps the position found in the called function', () => {
    const callee = () => {
      'use gpu';
      return notGpu(1);
    };
    const caller = () => {
      'use gpu';
      const a = 1;
      return a + callee();
    };

    const err = expectError(() => tgpu.resolve([caller])) as ResolutionError;
    expect(err.message).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:caller
      - fn*:caller()
      - fn*:callee() (at sourceMaps.test.ts:253:14):
      Function 'notGpu' is not marked with the 'use gpu' directive and cannot be used in a shader"
    `);
  });
});
