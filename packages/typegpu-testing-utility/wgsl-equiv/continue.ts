import { appendFileSync } from 'node:fs';
import { chai, type RunnerTestCase } from 'vitest';
import { current } from './capture.ts';

function containsShader(value: unknown, shaders: string[], seen = new Set<object>()): boolean {
  if (typeof value === 'string') {
    // Examples join modules and Three snapshots embed several declarations.
    return shaders.some(
      (code) => value.trim() === code.trim() || (/[;}]/.test(code) && value.includes(code.trim())),
    );
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(Object.getOwnPropertyDescriptors(value)).some(
    (prop) => prop.enumerable && 'value' in prop && containsShader(prop.value, shaders, seen),
  );
}

type Matcher = (this: object, ...args: unknown[]) => unknown;

chai.use(({ Assertion }, utils) => {
  for (const matcher of ['toMatchInlineSnapshot', 'toMatchSnapshot', 'toBe', 'toEqual']) {
    utils.overwriteMethod(Assertion.prototype, matcher, (original: Matcher) => {
      // Give Vitest the caller of Chai's wrapper as the inline snapshot site.
      return function __INLINE_SNAPSHOT_OFFSET_2__(this: object, ...args: unknown[]) {
        if (matcher === 'toMatchInlineSnapshot' && !utils.flag(this, 'error')) {
          utils.flag(this, 'error', new Error());
        }
        const testCase = utils.flag(this, 'vitest-test') as RunnerTestCase | undefined;
        const actual: unknown = utils.flag(this, 'object');
        const snapshot = matcher.endsWith('Snapshot');
        if (
          !testCase ||
          (!snapshot && (typeof actual !== 'string' || typeof args[0] !== 'string'))
        ) {
          return original.apply(this, args);
        }
        const { file, test, path, state } = current();
        if (
          !state.shaders.length ||
          (!containsShader(actual, state.shaders) &&
            (snapshot || !containsShader(args[0], state.shaders)))
        ) {
          return original.apply(this, args);
        }
        // Vitest keeps the error on the test. This also preserves it.fails semantics.
        const before = testCase.result?.errors?.length ?? 0;
        const soft = utils.flag(this, 'soft');
        utils.flag(this, 'soft', true);
        try {
          return original.apply(this, args);
        } finally {
          utils.flag(this, 'soft', soft);
          for (const error of testCase.result?.errors?.slice(before) ?? []) {
            appendFileSync(
              path + '.mismatches.ndjson',
              JSON.stringify({
                file,
                test,
                matcher,
                captured: state.index,
                message: error.message,
                actual: error.actual,
                expected: error.expected,
              }) + '\n',
            );
          }
        }
      };
    });
  }
});
