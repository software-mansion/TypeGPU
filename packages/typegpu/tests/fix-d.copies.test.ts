import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { compileToJs } from 'typegpu/cpu';
import { it } from 'typegpu-testing-utility';

// Review D08: a copy (`std.copy(x)`, `Schema(x)`) whose address something takes is a local of its
// own, as `const c = std.copy(x)` would be. A `for ... of` aliases the elements of what it iterates,
// a pointer parameter takes the address of its argument. Before, both lost the copy and wrote
// into `x`. Every shader is checked by Naga, and the generated program has to give the value in
// __snapshots__, which `tgpu.simulate` gave by running the source before it was removed (main
// 4447a8c5e).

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

function wgslOf(main: () => unknown): string {
  const code = tgpu.resolve([main]);
  expectValidWgsl(code);
  return code.slice(Math.max(0, code.lastIndexOf('\nfn ')));
}

function expectSameAsSource(main: () => unknown) {
  expect(compileToJs(main)()).toMatchSnapshot();
}

const Cells = d.arrayOf(d.vec2f, 4);
const cells = () => Cells([d.vec2f(1, 2), d.vec2f(3, 4), d.vec2f(5, 6), d.vec2f(7, 8)]);
const Holder = d.struct({ items: Cells, n: d.u32 });

describe('for ... of over a copy (D08)', () => {
  const arr = tgpu.privateVar(Cells, cells());
  const workgroupArr = tgpu.workgroupVar(Cells);
  const holder = tgpu.privateVar(Holder, Holder({ items: cells(), n: 0 }));

  it.each([
    [
      'std.copy of a private array',
      () => {
        'use gpu';
        let s = d.f32(0);
        for (const e of std.copy(arr.$)) {
          e.x = 10;
          s += e.x + e.y;
        }
        return s + arr.$[0]!.x;
      },
    ],
    [
      'a schema copy of a private array',
      () => {
        'use gpu';
        let s = d.f32(0);
        for (const e of Cells(arr.$)) {
          e.x = 10;
          s += e.x + e.y;
        }
        return s + arr.$[0]!.x;
      },
    ],
    [
      'std.copy of a local array',
      () => {
        'use gpu';
        const local = Cells([d.vec2f(1, 2), d.vec2f(3, 4), d.vec2f(5, 6), d.vec2f(7, 8)]);
        let s = d.f32(0);
        for (const e of std.copy(local)) {
          e.y = 0;
          s += e.x + e.y;
        }
        return s + local[1]!.y;
      },
    ],
    [
      'std.copy of a struct member',
      () => {
        'use gpu';
        let s = d.f32(0);
        for (const e of std.copy(holder.$.items)) {
          e.x = 10;
          s += e.x;
        }
        return s + holder.$.items[3]!.x;
      },
    ],
    [
      'std.copy of a private array, only read',
      () => {
        'use gpu';
        let s = d.f32(0);
        for (const e of std.copy(arr.$)) {
          s += e.y;
        }
        return s;
      },
    ],
  ])('iterates a copy of its own for %s', (_, main) => {
    const body = wgslOf(main);
    expect(body).toMatch(
      /var copy = [^;]+;\s*for \(var i = 0u; i < 4u; i \+= 1u\) \{\s*let e = &copy\[i\];/,
    );
    expectSameAsSource(main);
  });

  it('iterates a copy of a workgroup array', () => {
    const main = () => {
      'use gpu';
      let s = d.f32(0);
      for (const e of std.copy(workgroupArr.$)) {
        e.x = 10;
        s += e.x;
      }
      return s + workgroupArr.$[0]!.x;
    };
    expect(wgslOf(main)).toMatch(/var copy = workgroupArr;/);
  });

  it('unrolls a copy of its own', () => {
    const main = () => {
      'use gpu';
      let s = d.f32(0);
      for (const e of tgpu.unroll(std.copy(arr.$))) {
        e.x = 10;
        s += e.x + e.y;
      }
      return s + arr.$[0]!.x;
    };
    const body = wgslOf(main);
    expect(body).toMatch(/var copy = arr;\s*copy\[0u\]\.x = 10f;/);
    expect(body).not.toMatch(/\barr\[0u\]\.x = /);
    expectSameAsSource(main);
  });

  it('reads the scalars of a copied vector without a copy of its own', () => {
    const v = tgpu.privateVar(d.vec3f, d.vec3f(1, 2, 3));
    const main = () => {
      'use gpu';
      let s = d.f32(0);
      for (const e of std.copy(v.$)) {
        s += e;
      }
      return s;
    };
    expect(wgslOf(main)).not.toContain('copy');
    expectSameAsSource(main);
  });

  it('evaluates a copy with side effects once, before the loop', () => {
    const counter = tgpu.privateVar(d.u32, 0);
    const pick = () => {
      'use gpu';
      counter.$ += 1;
      return counter.$ - 1;
    };
    const Grid = d.arrayOf(Holder, 2);
    const grid = tgpu.privateVar(
      Grid,
      Grid([Holder({ items: cells(), n: 0 }), Holder({ items: cells(), n: 1 })]),
    );
    const main = () => {
      'use gpu';
      let s = d.f32(0);
      for (const e of std.copy(grid.$[pick()]!.items)) {
        e.x = 0;
        s += e.y;
      }
      return s + d.f32(counter.$) * 100 + grid.$[0]!.items[0]!.x;
    };
    expect(wgslOf(main)).toMatch(/var copy = grid\[pick\(\)\]\.items;/);
    expectSameAsSource(main);
  });
});

describe('a copy passed for a pointer parameter (D08)', () => {
  // The type of a strict pointer parameter asks for a `d.ref`, hence the `as never` on a copy
  const arr = tgpu.privateVar(Cells, cells());
  const zeroFirst = tgpu.fn([d.ptrFn(Cells)])((p) => {
    'use gpu';
    p.$[0]!.x = 0;
  });

  it('passes the address of a copy of its own', () => {
    const main = () => {
      'use gpu';
      const local = Cells([d.vec2f(1, 2), d.vec2f(3, 4), d.vec2f(5, 6), d.vec2f(7, 8)]);
      zeroFirst(std.copy(local) as never);
      return local[0]!.x;
    };
    expect(wgslOf(main)).toMatch(/var copy = local;\s*zeroFirst\(&copy\);/);
  });

  it('passes the address of a copy of a private variable', () => {
    const main = () => {
      'use gpu';
      zeroFirst(std.copy(arr.$) as never);
      return arr.$[0]!.x;
    };
    expect(wgslOf(main)).toMatch(/var copy = arr;\s*zeroFirst\(&copy\);/);
  });

  it('rejects a copy for a pointer into another address space', () => {
    const zeroPrivate = tgpu.fn([d.ptrPrivate(Cells)])((p) => {
      'use gpu';
      p.$[0]!.x = 0;
    });
    const main = () => {
      'use gpu';
      zeroPrivate(std.copy(arr.$) as never);
      return arr.$[0]!.x;
    };
    expect(() => tgpu.resolve([main])).toThrow(/ptr<function, array<vec2f, 4>>/);
  });
});
