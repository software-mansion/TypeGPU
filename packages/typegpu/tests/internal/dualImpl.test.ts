import { describe, expect, it } from 'vitest';
import { dualImpl, MissingCpuImplError } from '../../src/core/function/dualImpl.ts';
import { snip } from '../../src/data/snippet.ts';
import { getName } from '../../src/shared/meta.ts';
import { binaryOp } from '../../src/tgsl/irBuilders.ts';
import { tgpu, d } from '../../src/index.js';

describe('dualImpl', () => {
  it('names functions created by dualImpl', () => {
    const dual = dualImpl({
      normalImpl: () => {},
      signature: () => ({ argTypes: [], returnType: d.Void }),
      codegenImpl: 'code',
      name: 'myDualImpl',
      sideEffects: false,
    });
    expect(getName(dual)).toBe('myDualImpl');
  });

  it('inlines results when possible', () => {
    const dual = dualImpl({
      normalImpl: (a: number) => a + 3,
      signature: (snippet) => ({ argTypes: [snippet], returnType: snippet }),
      codegenImpl: (ctx, [snippet], returnType) =>
        binaryOp(ctx, snippet, '+', snip(3, d.abstractInt, 'constant'), returnType),
      name: 'myDualImpl',
      sideEffects: false,
    });

    const myFn = tgpu.fn([])(() => {
      const a = dual(2);
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() {
        const a = 5;
      }"
    `);
  });

  it('throws on missing cpuImpl in cpu mode', () => {
    const dual = dualImpl<(a: number) => number>({
      normalImpl: 'Not implemented yet.',
      signature: (snippet) => ({ argTypes: [snippet], returnType: snippet }),
      codegenImpl: 'fallback',
      name: 'myDualImpl',
      sideEffects: false,
    });

    expect(() => dual(2)).toThrowErrorMatchingInlineSnapshot(
      '[MissingCpuImplError: Not implemented yet.]',
    );
  });

  it('fallbacks to codegenImpl on missing cpuImpl', () => {
    const f = (a: number) => {
      throw new MissingCpuImplError('Not implemented yet.');
    };

    const dual = dualImpl<typeof f>({
      normalImpl: 'Not implemented yet.',
      signature: (snippet) => ({ argTypes: [snippet], returnType: snippet }),
      codegenImpl: 'fallback',
      name: 'myDualImpl',
      sideEffects: false,
    });

    const myFn = tgpu.fn([])(() => {
      const a = dual(2);
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() {
        let a = fallback(2);
      }"
    `);
  });

  it('fallbacks to codegenImpl on error', () => {
    const dual = dualImpl({
      normalImpl: (a: number) => {
        throw new MissingCpuImplError('Not implemented yet.');
      },
      signature: (snippet) => ({ argTypes: [snippet], returnType: snippet }),
      codegenImpl: 'fallback',
      name: 'myDualImpl',
      sideEffects: false,
    });

    const myFn = tgpu.fn([])(() => {
      const a = dual(2);
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() {
        let a = fallback(2);
      }"
    `);
  });

  it('rethrows errors other than NotImplementedError', () => {
    const dual = dualImpl({
      normalImpl: (a: number) => {
        if (a === 0) throw new Error('Division by zero');
        return 1 / a;
      },
      signature: (snippet) => ({ argTypes: [snippet], returnType: snippet }),
      codegenImpl: (ctx, [snippet], returnType) =>
        binaryOp(ctx, snip(1, d.abstractInt, 'constant'), '/', snippet, returnType),
      name: 'myDualImpl',
      sideEffects: false,
    });

    const myFn = tgpu.fn([])(() => {
      const a = dual(0);
    });

    expect(() => tgpu.resolve([myFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:myFn
      - fn:myDualImpl: Division by zero]
    `);
  });
});
