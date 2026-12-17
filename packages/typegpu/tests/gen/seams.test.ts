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
