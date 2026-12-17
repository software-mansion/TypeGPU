import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('generator slice', () => {
  it('resolves a function with arithmetic, a std call, a struct parameter, a local, an if and a uniform', () => {
    const Particle = d.struct({ pos: d.vec2f, speed: d.f32 });
    const Params = d.struct({ scale: d.f32 });
    const layout = tgpu.bindGroupLayout({ params: { uniform: Params } });

    const step = tgpu.fn(
      [Particle, d.i32],
      d.vec2f,
    )((p, n) => {
      'use gpu';
      let v = std.normalize(p.pos) * (p.speed + n);
      v = v * layout.$.params.scale;
      if (v.x > 1) {
        return v;
      }
      return p.pos * 2;
    });

    expect(tgpu.resolve([step])).toMatchInlineSnapshot(`
      "struct Particle {
        pos: vec2f,
        speed: f32,
      }

      struct Params {
        scale: f32,
      }

      @group(0) @binding(0) var<uniform> params: Params;

      fn step_1(p: Particle, n: i32) -> vec2f {
        var v = normalize(p.pos) * (p.speed + f32(n));
        v = v * params.scale;
        if (v.x > 1f) {
          return v;
        }
        return p.pos * 2f;
      }"
    `);
  });

  it('names the work package of a path that is not ported', () => {
    expect(() => tgpu.resolve({ template: 'fn main() {}', externals: {} })).toThrow(
      /Not ported to the IR yet \[gen-raw\]/,
    );
  });
});
