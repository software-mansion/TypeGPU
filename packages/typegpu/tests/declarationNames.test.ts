import { describe, expect } from 'vitest';
import { tgpu, d, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('declaration names', () => {
  it('does not name a declaration after a template enumerant', ({ root }) => {
    const counter = root.createMutable(d.u32).$name('read_write');
    const scale = tgpu.privateVar(d.f32).$name('rgba8unorm');

    const fn = () => {
      'use gpu';
      const write = counter.$ + 1;
      scale.$ = d.f32(write);
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read_write> read_write_1: u32;

      var<private> rgba8unorm_1: f32;

      fn fn_1() {
        let write_1 = (read_write_1 + 1u);
        rgba8unorm_1 = f32(write_1);
      }"
    `);
  });

  it('does not name an immediate after its own address space', () => {
    const level = tgpu['~unstable'].immediateVar(d.f32).$name('immediate');
    const fn = tgpu.fn([], d.f32)(() => level.$);

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "var<immediate> immediate_1: f32;

      fn fn_1() -> f32 {
        return immediate_1;
      }"
    `);
  });

  it('still accepts a template enumerant as a struct member name', () => {
    const Access = d.struct({ read: d.u32, write: d.u32 });

    expect(tgpu.resolve([Access])).toMatchInlineSnapshot(`
      "struct Access {
        read: u32,
        write: u32,
      }"
    `);
  });
});

describe('names across the requests of a linker', () => {
  it('defines direct dependencies only once', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const linker = unstable_linker();
    const first = linker.describe([], { template: 'var<private> foo: Boid;', externals: { Boid } });
    const second = linker.describe([], {
      template: 'var<private> bar: Boid;',
      externals: { Boid },
    });

    expect(first.fresh.map((r) => r.code)).toMatchInlineSnapshot(`
      [
        "struct Boid {
        pos: vec3f,
      }",
      ]
    `);
    expect(first.tail).toMatchInlineSnapshot(`"var<private> foo: Boid;"`);
    // Boid was named by the first request, so the second one adds nothing
    expect(second.fresh).toEqual([]);
    expect(second.roots).toEqual(first.roots);
    expect(second.tail).toMatchInlineSnapshot(`"var<private> bar: Boid;"`);
  });

  it('defines transitive dependencies only once', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const createBoid = tgpu.fn(
      [],
      Boid,
    )(() => {
      return Boid();
    });

    const updateBoid = tgpu.fn([d.ptrFn(Boid)])((boid) => {
      boid.$.pos.x += 1;
    });

    const linker = unstable_linker();
    const first = linker.describe([createBoid]);
    const second = linker.describe([updateBoid]);

    expect(first.fresh.map((r) => r.code).join('\n\n')).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      fn createBoid() -> Boid {
        return Boid();
      }"
    `);
    expect(second.fresh.map((r) => r.code).join('\n\n')).toMatchInlineSnapshot(`
      "fn updateBoid(boid: ptr<function, Boid>) {
        (*boid).pos.x += 1f;
      }"
    `);
    expect(linker.output([updateBoid]).code).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      fn updateBoid(boid: ptr<function, Boid>) {
        (*boid).pos.x += 1f;
      }"
    `);
  });

  it('handles name collision', () => {
    const linker = unstable_linker();
    let first: string, second: string;
    {
      const Boid = d.struct({
        pos: d.vec3f,
      });
      const createBoid = tgpu.fn(
        [],
        Boid,
      )(() => {
        return Boid();
      });
      first = linker.output(linker.describe([createBoid]).roots).code;
    }

    {
      const Boid = d.struct({
        pos: d.vec3i,
      });
      const createBoid = tgpu.fn(
        [],
        Boid,
      )(() => {
        return Boid();
      });
      second = linker.output(linker.describe([createBoid]).roots).code;
    }

    expect(first).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      fn createBoid() -> Boid {
        return Boid();
      }"
    `);
    expect(second).toMatchInlineSnapshot(`
      "struct Boid_1 {
        pos: vec3i,
      }

      fn createBoid_1() -> Boid_1 {
        return Boid_1();
      }"
    `);
  });
});
