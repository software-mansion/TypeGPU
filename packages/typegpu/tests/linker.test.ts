import { describe, expect } from 'vitest';
import { d, tgpu, type DeclarationRecord } from 'typegpu';
import { it } from 'typegpu-testing-utility';

function closure(roots: readonly DeclarationRecord[]): DeclarationRecord[] {
  const out: DeclarationRecord[] = [];
  const visit = (r: DeclarationRecord) => {
    if (out.includes(r)) return;
    r.deps.forEach(visit);
    out.push(r);
  };
  roots.forEach(visit);
  return out;
}

const join = (roots: readonly DeclarationRecord[]) =>
  closure(roots)
    .map((r) => r.code)
    .join('\n\n');

function sharedHelper() {
  const S = d.struct({ v: d.f32 }).$name('S');
  const H = tgpu
    .fn(
      [],
      S,
    )(() => S({ v: 1 }))
    .$name('H');
  const A = tgpu
    .fn(
      [],
      d.f32,
    )(() => H().v + 1)
    .$name('A');
  const B = tgpu
    .fn(
      [],
      d.f32,
    )(() => H().v + 2)
    .$name('B');
  return { S, H, A, B };
}

describe('tgpu.linker', () => {
  it('links each declaration once, with its direct dependencies', () => {
    const { H, A, B } = sharedHelper();
    const linker = tgpu['~unstable'].linker();

    const a = linker.describe(A);
    const b = linker.describe(B);

    expect(a.entry.name).toBe('A');
    expect(b.entry.name).toBe('B');
    expect(a.entry.deps.map((r) => r.name)).toEqual(['H']);
    expect(b.entry.deps).toEqual(a.entry.deps);
    expect(a.entry.deps[0]?.deps.map((r) => r.name)).toEqual(['S']);
    expect(join(b.roots)).toMatchInlineSnapshot(`
      "struct S {
        v: f32,
      }

      fn H() -> S {
        return S(1f);
      }

      fn B() -> f32 {
        return (H().v + 2f);
      }"
    `);

    // Non-consuming: asking again returns the same records
    expect(linker.describe(A).entry).toBe(a.entry);
    // A declaration first linked as a dependency
    const h = linker.describe(H);
    expect(h.entry).toBe(a.entry.deps[0]);
    expect(h.roots).toEqual([h.entry]);
    expect(linker.record(h.entry.id)).toBe(h.entry);
  });

  it('commits nothing when a describe fails', () => {
    const { A } = sharedHelper();
    let fail = true;
    const maybeFail = tgpu.comptime(() => {
      if (fail) throw new Error('nope');
      return 1;
    });
    const C = tgpu
      .fn(
        [],
        d.f32,
      )(() => maybeFail() + A())
      .$name('A');
    const linker = tgpu['~unstable'].linker();

    expect(() => linker.describe(C)).toThrow();
    fail = false;
    // 'A' (the hint of C) was not taken by the failed attempt
    expect(linker.describe(C).entry.name).toBe('A');
    expect(linker.describe(A).entry.name).toBe('A_1');
  });

  it('commits a nested describe first, and the outer one finds its names', () => {
    const { H } = sharedHelper();
    const linker = tgpu['~unstable'].linker();
    const inner = tgpu
      .fn(
        [],
        d.f32,
      )(() => H().v)
      .$name('inner');
    let innerName: string | undefined;
    const nested = tgpu.comptime(() => {
      innerName = linker.describe(inner).entry.name;
      return 0;
    });
    const outer = tgpu
      .fn(
        [],
        d.f32,
      )(() => H().v + inner() + nested())
      .$name('outer');

    const o = linker.describe(outer);
    expect(innerName).toBe('inner');
    expect(o.entry.deps.map((r) => r.name)).toEqual(['H', 'inner']);
    expect(join(o.roots)).toMatchInlineSnapshot(`
      "struct S {
        v: f32,
      }

      fn H() -> S {
        return S(1f);
      }

      fn inner() -> f32 {
        return H().v;
      }

      fn outer() -> f32 {
        return ((H().v + inner()) + 0f);
      }"
    `);
  });
});
