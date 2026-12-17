import { expect } from 'vitest';
import { d, std, tgpu, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';

const Pair = d.struct({ a: d.i32, b: d.i32 });
const state = tgpu.privateVar(d.i32);
const tick = () => {
  'use gpu';
  state.$ += 1;
  return state.$;
};

it('F01 keeps default initializer temporaries in the callee on a linker replay', () => {
  const loadPair = (p = Pair({ b: tick(), a: tick() })) => {
    'use gpu';
    return p.a;
  };
  const first = () => {
    'use gpu';
    return loadPair() + loadPair();
  };
  const second = () => {
    'use gpu';
    return loadPair();
  };
  const linker = unstable_linker();
  linker.describe([first]);
  linker.describe([second]);
  const code = linker.output([second]).code;
  expect(code.match(/fn loadPair\([^}]*}/)?.[0]).toMatch(/tick\(\)[^}]*tick\(\)/);
});

it('F02 infers helper locals independently of the caller and the cache order', () => {
  const expand = () => {
    'use gpu';
    const v = [1, 2];
    return [v[0]!, v[1]!, v[0]!];
  };
  const outer = tgpu.fn(
    [],
    d.arrayOf(d.i32, 3),
  )(() => {
    'use gpu';
    return expand();
  });
  const cached = unstable_linker();
  cached.describe([expand]);
  cached.describe([outer]);
  expect(cached.output([outer]).code).toContain('array<i32, 2>');
  expect(tgpu.resolve([outer])).toContain('array<i32, 2>');
});

it('F03 preserves a left operand read before a hoisted call writes the same global', () => {
  const main = () => {
    'use gpu';
    return state.$ + Pair({ b: tick(), a: 0 }).b;
  };
  const body = tgpu.resolve([main]).split('fn main(')[1];
  expect(body).toMatch(/\bstate\b[^}]*tick\(\)/);
});

it('F04 rejects hoisting a repeated while condition into the loop preheader', () => {
  const main = () => {
    'use gpu';
    while (Pair({ b: tick(), a: 0 }).b < 3) {
      state.$ += 1;
    }
  };
  expect(() => tgpu.resolve([main])).toThrow(/loop condition/);
});

it('F05 rejects hoisting a for condition that reads the loop index out of scope', () => {
  const main = () => {
    'use gpu';
    for (let i = 0; Pair({ b: i, a: tick() }).a < 3; i++) {
      state.$ += 1;
    }
  };
  expect(() => tgpu.resolve([main])).toThrow(/loop condition/);
});

it('F06 rejects unsupported **= instead of evaluating its index twice', () => {
  const next = () => {
    'use gpu';
    state.$ += 1;
    return state.$ - 1;
  };
  const main = () => {
    'use gpu';
    const v = d.vec2f(2, 3);
    // oxlint-disable-next-line typegpu/no-unsupported-syntax
    v[next()]! **= 2;
    return v.x;
  };
  expect(() => tgpu.resolve([main])).toThrow(/unsupported|side effects/i);
});

it('F07 preserves the side effect in a discarded copy', () => {
  const values = tgpu.privateVar(d.arrayOf(d.vec2f, 4));
  const main = () => {
    'use gpu';
    std.copy(values.$[tick()]!);
    return state.$;
  };
  expect(tgpu.resolve([main])).toMatch(/fn main\([^}]*tick\(\)/);
});

it('F08 emits a void tail call as a statement', () => {
  const touch = () => {
    'use gpu';
    state.$ += 1;
  };
  const main = () => {
    'use gpu';
    return touch();
  };
  const code = tgpu.resolve([main]);
  expect(code).toContain('touch();');
  expect(code).not.toMatch(/return\s+touch\(/);
});

it('F41 rejects a void call as a default initializer', () => {
  const touch = () => {
    'use gpu';
    state.$ += 1;
  };
  const main = (_x = touch()) => {
    'use gpu';
    state.$ = 0;
  };
  expect(() => tgpu.resolve([main])).toThrow(/default value|void/i);
});

it('F45 evaluates the callee getter once when deciding whether a local owns a copy', () => {
  let reads = 0;
  const ns = {
    get clone() {
      reads++;
      return std.copy;
    },
  };
  const source = tgpu.privateVar(d.vec2f);
  const main = () => {
    'use gpu';
    const v = ns.clone(source.$);
    v.x = 2;
    return v.x;
  };
  tgpu.resolve([main]);
  expect(reads).toBe(1);
});
