import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { generateModule } from '../src/resolutionCtx.ts';
import { assertValidModule } from '../src/wgsir/meta.ts';

// Found when the generator first met the type-checking validator. `callTyped` concretizes the
// result type of every call and operator, but leaves abstract operands abstract. WGSL gives an
// operator on abstract operands an abstract type, so the type at index 1 doesn't match the
// printed code: `const b = a | 2;` prints as a const-expression of AbstractInt while the IR
// says i32. Converting the operands as well would change the printed spelling (`2i`), keeping
// the result abstract breaks the GLSL target, which relies on concrete result types to insert
// `float(...)`. Owner: expressions.
describe('abstract operands of a typed call', () => {
  it('give an abstract result', () => {
    const fn = () => {
      'use gpu';
      const a = 1;
      const b = a | 2;
      return ~5 + b;
    };
    const { module } = generateModule([fn], {});
    expect(() => assertValidModule(module)).not.toThrow();
  });

  it('give an abstract result inside a shell', () => {
    const fn = tgpu.fn(
      [],
      d.i32,
    )(() => {
      'use gpu';
      return ~5;
    });
    const { module } = generateModule([fn], {});
    expect(() => assertValidModule(module)).not.toThrow();
  });
});
