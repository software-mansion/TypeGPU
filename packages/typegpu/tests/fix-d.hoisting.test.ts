import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { compileToJs } from 'typegpu/cpu';
import { it } from 'typegpu-testing-utility';

// The capture rule of `Generator.after` (docs/ir-generation.md, "Evaluation order"), operand kind
// by operand kind: review D05, D06 and D07, and what the same rule frees (compound assignment,
// `for` initializers). Every shader is checked by Naga. Where the JavaScript target can run the
// function, the generated program has to agree with `tgpu.simulate`, which runs the source.

function expectValidWgsl(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'fix-d-'));
  try {
    const file = join(dir, 'shader.wgsl');
    writeFileSync(file, code);
    execFileSync('naga', [file], { stdio: 'pipe' });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? String(error);
    expect.fail(`Naga rejected:\n${code}\n\n${stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The body of the last function in `code` */
function lastBody(code: string): string {
  return code.slice(Math.max(0, code.lastIndexOf('\nfn ')));
}

/** WGSL of `main`, checked by Naga */
function wgslOf(main: () => unknown): string {
  const code = tgpu.resolve([main]);
  expectValidWgsl(code);
  return lastBody(code);
}

/** The generated program agrees with the source run by `tgpu.simulate` */
function expectSameAsSource(main: () => unknown) {
  expect(compileToJs(main)()).toStrictEqual(tgpu['~unstable'].simulate(main).value);
}

const Pair = d.struct({ a: d.i32, b: d.i32 });
const state = tgpu.privateVar(d.i32, 0);
const tick = () => {
  'use gpu';
  state.$ += 1;
  return state.$;
};
const idx = tgpu.privateVar(d.u32, 0);
const next = () => {
  'use gpu';
  idx.$ += 1;
  return idx.$ - 1;
};
const take = (x: number, y: number) => {
  'use gpu';
  return x * 10 + y;
};

describe('operands before a nested hoist (D05, D07)', () => {
  const counter = tgpu.workgroupVar(d.atomic(d.i32));
  const atomics = tgpu.workgroupVar(d.arrayOf(d.atomic(d.i32), 4));

  it.each([
    ['atomicAdd', std.atomicAdd],
    ['atomicSub', std.atomicSub],
    ['atomicMax', std.atomicMax],
    ['atomicExchange', std.atomicExchange],
  ] as const)('passes an atomic variable to %s by reference', (name, op) => {
    const main = () => {
      'use gpu';
      return op(counter.$, Pair({ b: tick(), a: tick() }).a);
    };
    const body = wgslOf(main);
    expect(body).toContain(`${name}(&counter, `);
    expect(body).not.toMatch(/let \w+ = counter/);
  });

  it('passes an atomic variable to atomicStore by reference', () => {
    const main = () => {
      'use gpu';
      std.atomicStore(counter.$, Pair({ b: tick(), a: tick() }).a);
    };
    expect(wgslOf(main)).toContain('atomicStore(&counter, ');
  });

  it('keeps an atomic element chosen by a variable in place, its index saved before the hoist', () => {
    const main = () => {
      'use gpu';
      return std.atomicAdd(atomics.$[idx.$]!, Pair({ b: next(), a: tick() }).a);
    };
    expect(wgslOf(main)).toMatch(
      /let (\w+) = idx;\s*let b = i32\(next\(\)\);[^}]*atomicAdd\(&atomics\[\1\], Pair\(a, b\)\.a\)/,
    );
  });

  it('keeps an atomic element chosen by a call in place, its index saved before the hoist', () => {
    const main = () => {
      'use gpu';
      return std.atomicAdd(atomics.$[next()]!, Pair({ b: tick(), a: tick() }).a);
    };
    expect(wgslOf(main)).toMatch(
      /let (\w+) = next\(\);\s*let b = tick\(\);[^}]*atomicAdd\(&atomics\[\1\], /,
    );
  });

  const bump = (p: d.ref<number>, n: number) => {
    'use gpu';
    p.$ += n;
  };

  it('passes a d.ref local as its address', () => {
    const main = () => {
      'use gpu';
      const local = d.ref(5);
      bump(local, Pair({ b: tick(), a: tick() }).a);
      return local.$;
    };
    expect(wgslOf(main)).toMatch(/let a = tick\(\);\s*bump\(&local, Pair\(a, b\)\.a\);/);
    expectSameAsSource(main);
  });

  it('passes a pointer parameter on as it is', () => {
    const forward = (p: d.ref<number>) => {
      'use gpu';
      bump(p, Pair({ b: tick(), a: tick() }).a);
    };
    const main = () => {
      'use gpu';
      const local = d.ref(5);
      forward(local);
      return local.$;
    };
    const code = tgpu.resolve([main]);
    expectValidWgsl(code);
    expect(code).toMatch(/fn forward\(p: ptr<function, i32>\) \{[^}]*bump\(p, Pair\(a, b\)\.a\);/);
    expectSameAsSource(main);
  });

  const vecs = tgpu.privateVar(d.arrayOf(d.vec2f, 4), d.arrayOf(d.vec2f, 4)());
  // In JavaScript these take a `d.ref`, so only the shader is checked. The type of a strict pointer
  // parameter asks for a `d.ref` too, hence the `as never` on a plain value.
  const setFirst = tgpu.fn([d.ptrPrivate(d.arrayOf(d.vec2f, 4)), d.i32])((p, n) => {
    'use gpu';
    p.$[0]!.x = d.f32(n);
  });
  const setX = tgpu.fn([d.ptrPrivate(d.vec2f), d.i32])((p, n) => {
    'use gpu';
    p.$.x = d.f32(n);
  });

  it('passes a whole private array to a pointer parameter as its address', () => {
    const main = () => {
      'use gpu';
      setFirst(vecs.$ as never, Pair({ b: tick(), a: tick() }).a);
      return vecs.$[0]!.x;
    };
    expect(wgslOf(main)).toMatch(/let a = tick\(\);\s*setFirst\(&vecs, Pair\(a, b\)\.a\);/);
  });

  it.each([
    ['a variable', 'idx'],
    ['a call', 'next()'],
  ])(
    'passes an element chosen by %s to a pointer parameter, its index saved before the hoist',
    (_, index) => {
      const main =
        index === 'idx'
          ? () => {
              'use gpu';
              setX(vecs.$[idx.$] as never, Pair({ b: next(), a: tick() }).a);
              return vecs.$[0]!.x + vecs.$[1]!.x * 10;
            }
          : () => {
              'use gpu';
              setX(vecs.$[next()] as never, Pair({ b: d.i32(next()), a: tick() }).a);
              return vecs.$[0]!.x + vecs.$[1]!.x * 10;
            };
      const escaped = index.replace(/[()]/g, '\\$&');
      expect(wgslOf(main)).toMatch(
        new RegExp(
          `let (\\w+) = ${escaped};\\s*let b = [^;]*next\\(\\)[^}]*setX\\(&vecs\\[\\1\\], `,
        ),
      );
    },
  );

  it('keeps textures and samplers as they are', () => {
    const layout = tgpu.bindGroupLayout({
      tex: { texture: d.texture2d(d.f32) },
      samp: { sampler: 'filtering' },
    });
    const main = () => {
      'use gpu';
      const lod = d.f32(Pair({ b: tick(), a: tick() }).a);
      return std.textureSampleLevel(layout.$.tex, layout.$.samp, d.vec2f(lod), lod).x;
    };
    const sample = () => {
      'use gpu';
      return std.textureSample(
        layout.$.tex,
        layout.$.samp,
        d.vec2f(d.f32(Pair({ b: tick(), a: tick() }).a)),
      ).x;
    };
    const load = () => {
      'use gpu';
      return std.textureLoad(layout.$.tex, d.vec2i(tick()), Pair({ b: tick(), a: tick() }).a).x;
    };
    wgslOf(main);
    expect(wgslOf(sample)).toMatch(/let a = tick\(\);\s*return textureSample\(tex, samp, /);
    expect(wgslOf(load)).toMatch(
      /let (\w+) = vec2i\(tick\(\)\);\s*let b = tick\(\);[^}]*textureLoad\(tex, \1, /,
    );
  });

  it('passes a runtime-sized storage array to a pointer parameter as its address', () => {
    const layout = tgpu.bindGroupLayout({
      data: { storage: d.arrayOf(d.u32, 0), access: 'mutable' },
    });
    const setLast = tgpu.fn([d.ptrStorage(d.arrayOf(d.u32, 0), 'read-write'), d.i32])((p, n) => {
      'use gpu';
      p.$[std.arrayLength(p.$) - 1] = d.u32(n);
    });
    const main = () => {
      'use gpu';
      setLast(layout.$.data as never, Pair({ b: tick(), a: tick() }).a);
    };
    // Naga has no `unrestricted_pointer_parameters`, which a storage pointer parameter needs
    expect(lastBody(tgpu.resolve([main]))).toMatch(
      /let a = tick\(\);\s*setLast\(&data, Pair\(a, b\)\.a\);/,
    );
  });

  it('keeps an implicit pointer as it is', () => {
    const length = (v: d.v2f, n: number) => {
      'use gpu';
      return v.x + d.f32(n);
    };
    const main = () => {
      'use gpu';
      const e = vecs.$[idx.$]!;
      return length(e, Pair({ b: tick(), a: tick() }).a);
    };
    expect(wgslOf(main)).toMatch(/let e = &vecs\[idx\];\s*let b = tick\(\);/);
    expectSameAsSource(main);
  });

  const uniformLayout = tgpu.bindGroupLayout({
    u: { uniform: Pair },
    ro: { storage: d.arrayOf(Pair, 4) },
  });
  const sumOf = (p: d.Infer<typeof Pair>, n: number) => {
    'use gpu';
    return p.a + p.b + n;
  };
  const workgroupPair = tgpu.workgroupVar(Pair);
  const privatePairs = tgpu.privateVar(d.arrayOf(Pair, 4), d.arrayOf(Pair, 4)());

  it.each([
    [
      'a function variable',
      () => {
        'use gpu';
        const p = Pair({ a: 1, b: 2 });
        p.a = 3;
        return sumOf(p, Pair({ b: tick(), a: tick() }).a);
      },
      'p',
    ],
    [
      'a private element',
      () => {
        'use gpu';
        return sumOf(privatePairs.$[1]!, Pair({ b: tick(), a: tick() }).a);
      },
      'privatePairs\\[1\\]',
    ],
    [
      'a workgroup variable',
      () => {
        'use gpu';
        return sumOf(workgroupPair.$, Pair({ b: tick(), a: tick() }).a);
      },
      'workgroupPair',
    ],
    [
      'a uniform',
      () => {
        'use gpu';
        return sumOf(uniformLayout.$.u, Pair({ b: tick(), a: tick() }).a);
      },
      'u',
    ],
    [
      'a read-only storage element',
      () => {
        'use gpu';
        return sumOf(uniformLayout.$.ro[2]!, Pair({ b: tick(), a: tick() }).a);
      },
      'ro\\[2\\]',
    ],
  ])('copies a struct read from %s before the hoist', (_, main, source) => {
    expect(wgslOf(main)).toMatch(new RegExp(`let (\\w+) = ${source};\\s*let b = tick\\(\\);`));
  });

  it('copies a whole private array read before the hoist', () => {
    const first = (arr: d.Infer<typeof privatePairs.$>, n: number) => {
      'use gpu';
      return arr[0]!.a + n;
    };
    const main = () => {
      'use gpu';
      return first(privatePairs.$, Pair({ b: tick(), a: tick() }).a);
    };
    expect(wgslOf(main)).toMatch(/let (\w+) = privatePairs;\s*let b = tick\(\);/);
    expectSameAsSource(main);
  });

  it.each([
    [
      'a private scalar',
      () => {
        'use gpu';
        return take(state.$, Pair({ b: tick(), a: tick() }).a);
      },
    ],
    [
      'a local variable',
      () => {
        'use gpu';
        let x = 4;
        x += 1;
        return take(x, Pair({ b: tick(), a: tick() }).a);
      },
    ],
    [
      'a member whose index has side effects',
      () => {
        'use gpu';
        privatePairs.$[1]!.a = 7;
        return take(privatePairs.$[next() + 1]!.a, Pair({ b: d.i32(next()), a: tick() }).a);
      },
    ],
  ])('copies %s before the hoist', (_, main) => {
    expect(wgslOf(main)).toMatch(/let operand = [^;]+;\s*let b = /);
    expectSameAsSource(main);
  });

  it('leaves values no statement can change as they are', () => {
    const helper = (k: number) => {
      'use gpu';
      const x = k + state.$;
      return take(x, Pair({ b: tick(), a: k }).a) + take(k, Pair({ b: tick(), a: tick() }).a);
    };
    const main = () => {
      'use gpu';
      return helper(3);
    };
    const code = tgpu.resolve([main]);
    expectValidWgsl(code);
    expect(code).not.toMatch(/let \w+ = [xk];/);
    expectSameAsSource(main);
  });

  it('keeps a struct literal member that no statement can change', () => {
    const main = () => {
      'use gpu';
      const x = state.$ + 5;
      return Pair({ b: x, a: tick() }).b;
    };
    expect(wgslOf(main)).toMatch(/let a = tick\(\);\s*return Pair\(a, x\)\.b;/);
    expectSameAsSource(main);
  });
});

describe('assignment targets before a hoisted right side (D06)', () => {
  const pairs = tgpu.privateVar(d.arrayOf(Pair, 4), d.arrayOf(Pair, 4)());
  const vecs = tgpu.privateVar(d.arrayOf(d.vec2f, 4), d.arrayOf(d.vec2f, 4)());

  it.each([
    [
      'a member of a local',
      () => {
        'use gpu';
        const p = Pair();
        p.a = Pair({ b: tick(), a: tick() }).b;
        return p.a;
      },
      /let a = tick\(\);\s*p\.a = Pair\(a, b\)\.b;/,
    ],
    [
      'a member of a private element',
      () => {
        'use gpu';
        pairs.$[2]!.b = Pair({ b: tick(), a: tick() }).b;
        return pairs.$[2]!.b;
      },
      /let a = tick\(\);\s*pairs\[2\]\.b = Pair\(a, b\)\.b;/,
    ],
    [
      'an element chosen by a variable the right side changes',
      () => {
        'use gpu';
        pairs.$[idx.$]!.a = Pair({ b: d.i32(next()), a: tick() }).b;
        return pairs.$[0]!.a * 10 + pairs.$[1]!.a;
      },
      /let (target\w*) = idx;\s*let b = i32\(next\(\)\);[^}]*pairs\[\1\]\.a = Pair\(a, b\)\.b;/,
    ],
    [
      'an element chosen by a call',
      () => {
        'use gpu';
        pairs.$[next()]!.a = Pair({ b: d.i32(next()), a: tick() }).b;
        return pairs.$[0]!.a * 10 + pairs.$[1]!.a;
      },
      /let (target\w*) = next\(\);\s*let b = i32\(next\(\)\);[^}]*pairs\[\1\]\.a = /,
    ],
    [
      'a whole element chosen by a call',
      () => {
        'use gpu';
        pairs.$[next()] = Pair({ b: d.i32(next()), a: tick() });
        return pairs.$[0]!.a * 10 + pairs.$[1]!.b;
      },
      /let (target\w*) = next\(\);\s*let b = i32\(next\(\)\);[^}]*pairs\[\1\] = Pair\(a, b\);/,
    ],
    [
      'a vector component of an element chosen by a call',
      () => {
        'use gpu';
        vecs.$[next()]!.y = d.f32(Pair({ b: d.i32(next()), a: tick() }).b);
        return vecs.$[0]!.y * 10 + vecs.$[1]!.y;
      },
      /let (target\w*) = next\(\);\s*let b = [^}]*vecs\[\1\]\.y = /,
    ],
    [
      'a vector component chosen by a variable',
      () => {
        'use gpu';
        const v = d.vec2f();
        v[idx.$] = d.f32(Pair({ b: d.i32(next()), a: tick() }).b);
        return v.x * 10 + v.y;
      },
      /let target\w* = idx;\s*let b = [^}]*v\[target\w*\] = /,
    ],
  ])('assigns to %s', (_, main, pattern) => {
    expect(wgslOf(main)).toMatch(pattern);
    expectSameAsSource(main);
  });

  it.each([
    [
      '+= on a member of a local',
      () => {
        'use gpu';
        const p = Pair({ a: 2, b: 3 });
        p.a += Pair({ b: tick(), a: tick() }).b;
        return p.a;
      },
      /let operand = p\.a;\s*let b = tick\(\);[^}]*p\.a = operand \+ Pair\(a, b\)\.b;/,
    ],
    [
      '-= on the private the right side changes',
      () => {
        'use gpu';
        state.$ -= Pair({ b: tick(), a: tick() }).b;
        return state.$;
      },
      /let operand = state;\s*let b = tick\(\);[^}]*state = operand - Pair\(a, b\)\.b;/,
    ],
    [
      '*= on an element chosen by a call',
      () => {
        'use gpu';
        pairs.$[0]!.a = 2;
        pairs.$[1]!.a = 3;
        pairs.$[next()]!.a *= Pair({ b: d.i32(next()) + 5, a: tick() }).b;
        return pairs.$[0]!.a * 100 + pairs.$[1]!.a;
      },
      /let (target\w*) = next\(\);\s*let operand = pairs\[\1\]\.a;\s*let b = [^}]*pairs\[\1\]\.a = operand \* /,
      // JavaScript: `pairs[0].a` (2) times `b` (1 + 5). `tgpu.simulate` evaluates the target's
      // index twice for a compound assignment and gives 2103, so the value is written out.
      1203,
    ],
    [
      '<<= on an unsigned private',
      () => {
        'use gpu';
        idx.$ = 1;
        idx.$ <<= d.u32(Pair({ b: d.i32(next()), a: tick() }).b);
        return idx.$;
      },
      /let operand = idx;\s*let b = [^}]*idx = operand << u32\(Pair\(a, b\)\.b\);/,
    ],
    [
      '+= on a vector',
      () => {
        'use gpu';
        let v = d.vec2f(1, 2);
        v.x += 1;
        v += d.vec2f(d.f32(Pair({ b: tick(), a: tick() }).b));
        return v.x * 10 + v.y;
      },
      /let operand = v;\s*let b = tick\(\);[^}]*v = operand \+ vec2f/,
    ],
    [
      '+= on a swizzle of an element chosen by a variable',
      () => {
        'use gpu';
        vecs.$[idx.$]!.yx += d.vec2f(d.f32(Pair({ b: d.i32(next()), a: tick() }).b), 1);
        return vecs.$[0]!.x * 10 + vecs.$[0]!.y + vecs.$[1]!.x * 100;
      },
      /let target_1 = &vecs\[idx\];\s*let operand = \(\*target_1\)\.yx;\s*let b = /,
    ],
  ] as [string, () => number, RegExp, number?][])('assigns with %s', (_, main, pattern, value) => {
    expect(wgslOf(main)).toMatch(pattern);
    if (value === undefined) {
      expectSameAsSource(main);
    } else {
      expect(compileToJs(main)()).toBe(value);
    }
  });

  it('keeps a compound assignment that hoists nothing', () => {
    const main = () => {
      'use gpu';
      pairs.$[next()]!.a *= 2;
    };
    expect(wgslOf(main)).toContain('pairs[next()].a *= 2i;');
  });

  it.each([
    [
      'declares',
      () => {
        'use gpu';
        let s = 0;
        for (let i = Pair({ b: tick(), a: tick() }).a; i < 6; i++) {
          s += i;
        }
        return s;
      },
      /let a = tick\(\);\s*for \(var i = Pair\(a, b\)\.a; /,
    ],
    [
      'assigns',
      () => {
        'use gpu';
        let i = 0;
        let s = 0;
        for (i = Pair({ b: tick(), a: tick() }).a; i < 6; i++) {
          s += i;
        }
        return s + i * 100;
      },
      /let a = tick\(\);\s*for \(i = Pair\(a, b\)\.a; /,
    ],
  ])('evaluates a for initializer that %s once, before the loop', (_, main, pattern) => {
    expect(wgslOf(main)).toMatch(pattern);
    expectSameAsSource(main);
  });

  it('still rejects a hoist in a for update', () => {
    const main = () => {
      'use gpu';
      let s = 0;
      for (let i = 0; i < 6; i += Pair({ b: tick(), a: tick() }).a) {
        s += i;
      }
      return s;
    };
    expect(() => tgpu.resolve([main])).toThrow(/loop condition, update/);
  });
});
