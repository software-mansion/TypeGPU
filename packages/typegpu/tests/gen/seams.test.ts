import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

// Cases where one package's rule met another package's facts: return rules against expression
// origins, expected types against declarations, binding effects against pruning.

describe('return rules', () => {
  const Boid = d.struct({ pos: d.vec3f });

  it('allows returning a struct copy of an argument from a typed function', () => {
    const copyBoid = tgpu.fn(
      [Boid],
      Boid,
    )((a) => {
      'use gpu';
      return Boid(a);
    });
    expect(tgpu.resolve([copyBoid])).toContain('fn copyBoid(a: Boid) -> Boid');
  });

  it('rejects returning an alias of external memory without a shell', () => {
    const buffer = tgpu.privateVar(Boid);
    const read = () => {
      'use gpu';
      const alias = buffer.$;
      return alias;
    };
    expect(() => tgpu.resolve([read])).toThrow(/cannot return references/);
  });

  it('rejects returning a stored d.ref', () => {
    const read = () => {
      'use gpu';
      const value = d.ref(0);
      return value;
    };
    expect(() => tgpu.resolve([read])).toThrow(/Cannot return 'value' because it is a d.ref/);
  });

  it('emits a returned void builtin call as a statement', () => {
    const main = () => {
      'use gpu';
      return std.workgroupBarrier();
    };
    const code = tgpu.resolve([main]);
    expect(code).toContain('workgroupBarrier();');
    expect(code).not.toContain('return workgroupBarrier');
  });
});

describe('conditional expressions', () => {
  it('allows a vector constructor copy of a mutated local (sdgHexagon2d)', () => {
    const gradient = tgpu.fn(
      [d.vec2f],
      d.vec2f,
    )((point) => {
      'use gpu';
      const p = std.abs(point);
      p.x -= 1;
      return point.x < 0 ? d.vec2f(0) : d.vec2f(p);
    });
    expect(tgpu.resolve([gradient])).toContain('return select(p, vec2f(), point.x < 0f);');
  });

  it('still rejects a reference to a local without a copy', () => {
    const pick = tgpu.fn(
      [d.vec2f],
      d.vec2f,
    )((point) => {
      'use gpu';
      const p = std.abs(point);
      p.x -= 1;
      return point.x < 0 ? d.vec2f(0) : p;
    });
    expect(() => tgpu.resolve([pick])).toThrow(/Ternary operator/);
  });
});

describe('bindings of pruned resources', () => {
  it('numbers only the resources reachable after an array expression is folded', ({ root }) => {
    const u1 = root.createUniform(d.u32);
    const u2 = root.createUniform(d.u32);
    const u3 = root.createUniform(d.u32);
    const main = () => {
      'use gpu';
      return [u1.$, u2.$][1]! + u3.$;
    };
    const code = tgpu.resolve([main]);
    expect(code).not.toContain('u1');
    expect(code).toContain('@group(0) @binding(0) var<uniform> u2: u32;');
    expect(code).toContain('@group(0) @binding(1) var<uniform> u3: u32;');
  });

  it('leaves out a bind group layout used only in a folded expression', ({ root }) => {
    const layout = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
    const fixed = root.createUniform(d.u32);
    const main = () => {
      'use gpu';
      return [layout.$.a, fixed.$][1];
    };
    const { code, usedBindGroupLayouts } = tgpu.resolveWithContext([main]);
    expect(usedBindGroupLayouts).not.toContain(layout);
    expect(usedBindGroupLayouts).toHaveLength(1);
    expect(code).not.toContain('var<uniform> a');
    expect(code).toContain('@group(0) @binding(0) var<uniform> fixed: u32;');
  });
});

describe('swizzle assignment to values that cannot be written', () => {
  const vecs = tgpu.const(d.arrayOf(d.vec2f, 2), [d.vec2f(), d.vec2f()]);

  it('calls a constant indexed at runtime immutable', () => {
    const fn = tgpu.fn([d.i32])((i) => {
      vecs.$[i]!.xy = d.vec2f(1, 2);
    });

    expect(() => tgpu.resolve([fn])).toThrow(/because the left side is immutable\./);
  });

  it('calls a constant indexed with a constant a constant', () => {
    const fn = () => {
      'use gpu';
      const i = 0;
      vecs.$[i]!.xy = d.vec2f(1, 2);
    };

    expect(() => tgpu.resolve([fn])).toThrow(/because the left side is a constant\./);
  });

  it('calls a vector constructed at runtime not a reference', () => {
    const fn = tgpu.fn([d.f32])((x) => {
      d.vec2f(x).xy = d.vec2f(1, 2);
    });

    expect(() => tgpu.resolve([fn])).toThrow(
      /because the left side is not a reference to an existing value\./,
    );
  });

  it('rejects an invalid swizzle used as an index', () => {
    const fn = () => {
      'use gpu';
      const vec = d.vec4f();
      vec['xy += 1; // ' as unknown as 1] += 1;
    };

    expect(() => tgpu.resolve([fn])).toThrow(/The swizzle 'xy \+= 1; \/\/ ' is invalid\./);
  });
});
