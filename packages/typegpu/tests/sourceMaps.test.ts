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
