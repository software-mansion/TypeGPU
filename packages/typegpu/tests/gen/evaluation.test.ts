import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { dualImpl } from '../../src/core/function/dualImpl.ts';
import { unaryIdentitySignature } from '../../src/std/signatures.ts';
import { generateModule } from '../../src/resolutionCtx.ts';

const Pair = d.struct({ a: d.i32, b: d.i32 });
const state = tgpu.privateVar(d.i32);
const tick = () => {
  'use gpu';
  state.$ += 1;
  return state.$;
};

it('generates the same function nodes cold and through every caller in either order', () => {
  const expand = (p = Pair({ b: tick(), a: tick() })) => {
    'use gpu';
    const pair = [p.b, p.a];
    return [pair[0]!, pair[1]!, pair[0]!];
  };
  const typed = tgpu.fn(
    [],
    d.arrayOf(d.i32, 3),
  )(() => {
    'use gpu';
    return expand();
  });
  const conditional = () => {
    'use gpu';
    return state.$ > 0 && expand()[0]! > 0;
  };
  const functions = [tick, expand, typed, conditional];
  const cold = functions.map((fn) => generateModule([fn], {}).module.roots[0]);
  for (const callers of [
    [typed, conditional],
    [conditional, typed],
  ]) {
    for (const helpers of [
      [tick, expand],
      [expand, tick],
    ]) {
      for (const order of [
        [...helpers, ...callers],
        [...callers, ...helpers],
      ]) {
        const { roots } = generateModule(order, {}).module;
        expect(roots).toStrictEqual(order.map((fn) => cold[functions.indexOf(fn)]));
      }
    }
  }
});

it('captures reads in outer arguments and enclosing fields before nested hoists', () => {
  const sum = (a: number, b: number) => {
    'use gpu';
    return a + b;
  };
  const main = () => {
    'use gpu';
    return sum(state.$, Pair({ a: state.$, b: Pair({ b: tick(), a: 0 }).b }).a);
  };
  expect(tgpu.resolve([main])).toMatch(/fn main\([^}]*state[^}]*state[^}]*tick\(\)/);
});

it('rejects hoisting in loop updates and conditional operands', () => {
  const update = () => {
    'use gpu';
    for (let i = 0; i < 10; i = Pair({ b: tick(), a: i }).b) {
      state.$ += 1;
    }
  };
  const logical = () => {
    'use gpu';
    return state.$ > 0 && Pair({ b: tick(), a: 0 }).b > 1;
  };
  const branch = () => {
    'use gpu';
    return state.$ > 0 ? Pair({ b: tick(), a: 0 }).b : 0;
  };
  for (const fn of [update, logical, branch]) {
    expect(() => tgpu.resolve([fn])).toThrow(/loop condition|conditional branch/);
  }
});

it('keeps projected copies independent from their source through bindings and conversions', () => {
  const Data = d.struct({ v: d.vec2f, rows: d.arrayOf(d.vec2f, 2) });
  const source = tgpu.privateVar(Data);
  const main = () => {
    'use gpu';
    const v = std.copy(source.$).v;
    v.x = 2;
    const row = std.copy(source.$.rows)[0]!;
    row.y = 3;
    let next = d.vec2f();
    next = std.copy(source.$).v;
    const array = [std.copy(source.$.v)];
    return v.x + row.y + next.x + array[0]!.x;
  };
  const code = tgpu.resolve([main]);
  expect(code).toContain('var v = source.v;');
  expect(code).toMatch(/var row = source.rows\[0[ui]?\];/);
  expect(code).not.toContain('&source');
});

it('does not import a caller’s builtin effect classification into a cached function', () => {
  const descriptor = (sideEffects: boolean) =>
    dualImpl<(n: number) => number>({
      name: 'probe',
      normalImpl: 'GPU only',
      codegenImpl: 'abs',
      signature: unaryIdentitySignature,
      sideEffects,
    });
  const pure = descriptor(false);
  const impure = descriptor(true);
  const helper = () => {
    'use gpu';
    return Pair({ b: pure(state.$), a: 0 }).b;
  };
  const caller = () => {
    'use gpu';
    return impure(state.$) + helper();
  };
  const cold = generateModule([helper], {}).module.roots[0];
  expect(generateModule([caller, helper], {}).module.roots[1]).toStrictEqual(cold);
  expect(generateModule([helper, caller], {}).module.roots[0]).toStrictEqual(cold);
});

it('sequences an infix method receiver before an argument that needs a temporary', () => {
  const values = tgpu.privateVar(d.arrayOf(d.vec2i, 4));
  const main = () => {
    'use gpu';
    return values.$[tick()]!.add(d.vec2i(Pair({ b: tick(), a: 0 }).b));
  };
  expect(tgpu.resolve([main])).toMatch(/fn main\([^}]*values\[tick\(\)\][^}]*tick\(\)/);
});

it('evaluates a swizzle address and overlapping right side once, in order', () => {
  const values = tgpu.privateVar(d.arrayOf(d.vec2i, 4));
  const main = () => {
    'use gpu';
    values.$[tick()]!.yx = values.$[tick()]!.xy;
  };
  const body = tgpu.resolve([main]).split('fn main(')[1];
  expect(body?.match(/tick\(\)/g)).toHaveLength(2);
  expect(body).toMatch(/&values\[tick\(\)\][^}]*values\[tick\(\)\]\.xy[^}]*\.y = [^}]*\.x = /);
});
