import { beforeEach, describe, expect } from 'vitest';
import { d, ResolutionError, setGlobalErrorSourcePreference, std, tgpu } from 'typegpu';
import { CAPTURE, captureSnippets, it } from 'typegpu-testing-utility';

const fail0 = () => {
  'use gpu';
  let a = 0;
  let b = a++;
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
  path?.replaceAll('\\', '/').replaceAll(/(?:[a-zA-Z]:)?\/.*\/packages\//g, '<root-path>/');

describe('[filepath-and-location] source mapped errors', () => {
  // typegpu-testing-utility disables error source for all test files by default
  beforeEach(() => {
    setGlobalErrorSourcePreference('filepath-and-location');
  });

  it('includes the source in the message', () => {
    const err = expectError(() => tgpu.resolve([fail0])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fail0
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes the source as a property', () => {
    const err = expectError(() => tgpu.resolve([fail0])) as ResolutionError;

    expect(stripRoot(err.source?.file)).toMatchInlineSnapshot(
      `"<root-path>/typegpu/tests/sourceMaps.test.ts"`,
    );
    expect(err.source?.location).toMatchInlineSnapshot(`
      [
        8,
        11,
      ]
    `);
  });

  it('correctly formats message with no suggestions', () => {
    const err = expectError(() => tgpu.resolve([fail0])) as ResolutionError;
    const message = err.message.split('):\n').at(-1);

    expect(message).toMatchInlineSnapshot(
      `"'a++' is invalid because update is only allowed as a statement."`,
    );
  });

  it('correctly formats message with one suggestion', () => {
    const fail1 = tgpu.fn([d.vec3f])((a) => {
      'use gpu';
      let b = d.vec3f();
      b = a;
    });

    const err = expectError(() => tgpu.resolve([fail1])) as ResolutionError;
    const message = err.message.split('):\n').at(-1);

    expect(message).toMatchInlineSnapshot(`
      "'b = a' is invalid, because references cannot be assigned.
      -----
      Try 'b = vec3f(a)' to copy the value instead.
      -----"
    `);
  });

  it('correctly formats message with multiple suggestions', () => {
    const fail2 = () => {
      'use gpu';
      const a = d.vec3f();
      let b = a;
    };

    const err = expectError(() => tgpu.resolve([fail2])) as ResolutionError;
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

  it('includes sources for the call history', () => {
    const shellless = () => {
      'use gpu';
      let a = 0;
      let b = a++;
    };

    const generic = tgpu.fn(() => {
      'use gpu';
      shellless();
    });

    const shelled = tgpu.fn([])(() => {
      generic();
    });

    const main = () => {
      'use gpu';
      shelled();
    };

    const err = expectError(() => tgpu.resolve([main])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:133:24)
      - fn:shelled (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:129:39)
      - fn*:generic() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:124:35)
      - fn*:shellless() (at <root-path>/typegpu/tests/sourceMaps.test.ts:121:15):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for shelled compute', ({ root }) => {
    const shelledCompute = tgpu.computeFn({ workgroupSize: [1, 1, 1] })(() => {
      fail0();
    });

    const pipeline = root.createComputePipeline({ compute: shelledCompute });

    const err = expectError(() => pipeline.dispatchWorkgroups(1)) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - computePipelineCore
      - computeFn:shelledCompute (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:153:79)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for shellless compute', ({ root }) => {
    const shelllessCompute = (x: number) => {
      'use gpu';
      fail0();
    };

    const pipeline = root.createGuardedComputePipeline(shelllessCompute);

    const err = expectError(() => pipeline.dispatchThreads(1)) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - computePipelineCore
      - computeFn:mainCompute
      - fn:shelllessCompute (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:171:45)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for shelled vertex', ({ root }) => {
    const shelledVertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      fail0();
      return { pos: d.vec4f() };
    });

    const err = expectError(() => tgpu.resolve([shelledVertex])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - vertexFn:shelledVertex (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:191:85)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for shellless vertex', ({ root }) => {
    const shelllessVertex = () => {
      'use gpu';
      fail0();
      return { $position: d.vec4f() };
    };

    const pipeline = root.createRenderPipeline({
      vertex: shelllessVertex,
      fragment: () => d.vec4f(),
    });

    const err = expectError(() => tgpu.resolve([pipeline])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - renderPipeline:pipeline
      - renderPipelineCore
      - autoVertexFn (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:208:35)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for shelled fragment', ({ root }) => {
    const shelledFragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
      fail0();
      return d.vec4f();
    });

    const err = expectError(() => tgpu.resolve([shelledFragment])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fragmentFn:shelledFragment (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:233:69)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for shellless fragment', ({ root }) => {
    const shelllessFragment = () => {
      'use gpu';
      fail0();
      return d.vec4f();
    };

    const pipeline = root.createRenderPipeline({
      vertex: () => {
        'use gpu';
        return { $position: d.vec4f() };
      },
      fragment: shelllessFragment,
    });

    const err = expectError(() => tgpu.resolve([pipeline])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - renderPipeline:pipeline
      - renderPipelineCore
      - autoFragmentFn (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:250:37)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('includes source for bound fn', () => {
    const slot = tgpu.slot(1);
    const fn = tgpu.fn([])(() => {
      const a = slot.$;
      fail0();
    });
    const bound = fn.with(slot, 2);

    const err = expectError(() => tgpu.resolve([bound])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn:fn (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:279:34)
      - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts:8:11):
      'a++' is invalid because update is only allowed as a statement."
    `);
  });

  it('maps invalid operators', () => {
    const fn = () => {
      'use gpu';
      let a = false;
      // oxlint-disable-next-line typegpu/no-unsupported-syntax
      a ||= true;
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (at <root-path>/typegpu/tests/sourceMaps.test.ts:301:7):
      The \`||=\` operator is unsupported in TypeGPU functions."
    `);
  });

  it('maps identifier not found', () => {
    const fn = () => {
      'use gpu';
      let value = 1;
      switch (value) {
        case 1:
          let temp = 3;
          break;
        case 2:
          temp = 5; // will not be found due to switch scoping
          return temp;
      }
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (at <root-path>/typegpu/tests/sourceMaps.test.ts:324:11):
      Identifier 'temp' not found."
    `);
  });

  it('falls back to function definition when source is not present', () => {
    const fn = (a: string) => {
      'use gpu';
      return a;
    };

    const main = () => {
      'use gpu';
      fn('strings are not supported as arguments');
    };

    const err = expectError(() => tgpu.resolve([main])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:346:24):
      Passed illegal value '"strings are not supported as arguments"' (strings are not supported as arguments) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first."
    `);
  });

  it('source maps std errors', () => {
    const fn = () => {
      'use gpu';
      const a = std.div(1, 0);
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:365:22):
      Value 'Infinity' (abstractFloat) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation."
    `);
  });

  it('source maps conversion errors', () => {
    const fn = () => {
      'use gpu';
      const a = d.vec4f();
      if (a) {
      }
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:382:22):
      Cannot convert 'a' of type 'vec4f' to any of the target types: [bool]"
    `);
  });

  it('source maps std errors', () => {
    const fn = () => {
      'use gpu';
      const a = std.div(1, 0);
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:379:22):
      Value 'Infinity' (abstractFloat) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation."
    `);
  });

  it('source maps conversion errors', () => {
    const fn = () => {
      'use gpu';
      const a = d.vec4f();
      if (a) {
      }
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (defined at <root-path>/typegpu/tests/sourceMaps.test.ts:396:22):
      Cannot convert 'a' of type 'vec4f' to any of the target types: [bool]"
    `);
  });

  it('reuses snippets (precondition for test below)', () => {
    const fn = () => {
      'use gpu';
      const m = false;
      const n = CAPTURE(m);
      const k = !CAPTURE(m);
    };

    const snips = captureSnippets(fn);

    expect(snips[0]).toBeDefined();
    expect(snips[0]).toBe(snips[1]);
  });

  it('links correct source for reused snippets', () => {
    const fn = () => {
      'use gpu';
      const m = d.vec3b();
      const n = m;
      const k = !m; // 'm' is a reused snippet
    };

    const err = expectError(() => tgpu.resolve([fn])) as ResolutionError;

    expect(stripRoot(err.message)).toMatchInlineSnapshot(`
      "Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn() (at <root-path>/typegpu/tests/sourceMaps.test.ts:397:18):
      Unary operator ! requires boolean operand. Got 'm' of type vec3<bool>. For component-wise negation, use 'std.not'."
    `);
  });
});

describe('other modes', () => {
  describe('[filename-and-location]', () => {
    beforeEach(() => {
      setGlobalErrorSourcePreference('filename-and-location');
    });

    it('includes the source in the message', () => {
      const err = expectError(() => tgpu.resolve([fail0])) as ResolutionError;

      expect(stripRoot(err.message)).toMatchInlineSnapshot(`
        "Resolution of the following tree failed:
        - <root>
        - fn*:fail0
        - fn*:fail0() (at sourceMaps.test.ts:8:11):
        'a++' is invalid because update is only allowed as a statement."
      `);
    });
  });

  describe('[filename]', () => {
    beforeEach(() => {
      setGlobalErrorSourcePreference('filename');
    });

    it('includes the source in the message', () => {
      const err = expectError(() => tgpu.resolve([fail0])) as ResolutionError;

      expect(stripRoot(err.message)).toMatchInlineSnapshot(`
        "Resolution of the following tree failed:
        - <root>
        - fn*:fail0
        - fn*:fail0() (at sourceMaps.test.ts):
        'a++' is invalid because update is only allowed as a statement."
      `);
    });
  });

  describe('[filepath]', () => {
    beforeEach(() => {
      setGlobalErrorSourcePreference('filepath');
    });

    it('includes the source in the message', () => {
      const err = expectError(() => tgpu.resolve([fail0])) as ResolutionError;

      expect(stripRoot(err.message)).toMatchInlineSnapshot(`
        "Resolution of the following tree failed:
        - <root>
        - fn*:fail0
        - fn*:fail0() (at <root-path>/typegpu/tests/sourceMaps.test.ts):
        'a++' is invalid because update is only allowed as a statement."
      `);
    });
  });
});
