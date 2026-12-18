import { describe, expect, it } from 'vitest';
import { devOnlyMessages } from '../../devOnlyMessages.ts';

const dev = 'process.env.NODE_ENV !== "production"';

describe('devOnlyMessages', () => {
  it('guards the message of a thrown error', () => {
    expect(devOnlyMessages('throw new Error(`Cannot index ${name}`);')).toBe(
      `throw new Error((${dev} ? (\`Cannot index \${name}\`) : ""));`,
    );
  });

  it('guards custom errors and the message a subclass builds', () => {
    const code = [
      'class MissingSlotValueError extends Error {',
      '  constructor(slot) { super(`Missing value for ${slot}`); }',
      '}',
      'throw new WgslTypeError("not a function");',
    ].join('\n');
    expect(devOnlyMessages(code)).toBe(
      [
        `class MissingSlotValueError extends Error {`,
        '  constructor(slot) { super((' + dev + ' ? (`Missing value for ${slot}`) : "")); }',
        '}',
        'throw new WgslTypeError((' + dev + ' ? ("not a function") : ""));',
      ].join('\n'),
    );
  });

  it('guards the message of an invariant', () => {
    expect(devOnlyMessages('invariant(layer, "expected a layer");')).toBe(
      `invariant(layer, (${dev} ? ("expected a layer") : ""));`,
    );
  });

  it('follows a message through a helper of the same module', () => {
    const code = [
      'function fail(message, at) { throw new Error(message); }',
      'fail(`Unknown kind ${kind}`, node);',
    ].join('\n');
    expect(devOnlyMessages(code)).toBe(
      [
        `function fail(message, at) { throw new Error(message); }`,
        'fail((' + dev + ' ? (`Unknown kind ${kind}`) : ""), node);',
      ].join('\n'),
    );
  });

  it('guards a message inside a message once', () => {
    expect(devOnlyMessages('throw new Error(describe(new TypeError("inner")));')).toBe(
      `throw new Error((${dev} ? (describe(new TypeError("inner"))) : ""));`,
    );
  });

  it('leaves alone what is not a message', () => {
    const code = [
      'throw new ResolutionError(err, [item]);',
      'throw new MissingSlotValueError(slot);',
      'throw new Error(message);',
      'class Point extends Base { constructor() { super("origin"); } }',
      'const list = new Array("a b c");',
    ].join('\n');
    expect(devOnlyMessages(code)).toBe(code);
  });
});
