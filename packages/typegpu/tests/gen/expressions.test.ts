import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

// Expressions through shells (`tgpu.fn` with declared types), independent of shell-less functions

describe('expressions', () => {
  it('generates logical and unary operators, index access and known vectors', () => {
    const Particle = d.struct({ pos: d.vec2f, alive: d.bool });
    const offsets = [d.vec2f(1, 2), d.vec2f(3, 4)];
    const zero = d.vec3f();

    const step = tgpu.fn(
      [Particle, d.i32, d.u32],
      d.f32,
    )((p, n, m) => {
      'use gpu';
      let arr = [1, 2, 3];
      let a = arr[n]! + arr[1]!;
      if ((!p.alive && n > 1) || -n < 0) {
        a = -a;
      }
      let v = p.pos[1] + offsets[1]!.x + zero.z;
      let w = ~m & 3;
      // oxlint-disable-next-line no-constant-binary-expression -- exercise folding the known operand in generated WGSL
      return (true && p.alive ? v : 2) + a + w + p.pos.yx[0];
    });

    expect(tgpu.resolve([step])).toMatchInlineSnapshot(`
      "struct Particle {
        pos: vec2f,
        alive: bool,
      }

      fn step_1(p: Particle, n: i32, m: u32) -> f32 {
        let arr = array<i32, 3>(1i, 2i, 3i);
        var a = arr[n] + arr[1];
        if ((!p.alive && n > 1i) || -n < 0i) {
          a = -a;
        }
        let v = p.pos.y + 3f + 0f;
        let w = ~m & 3u;
        return select(2f, v, p.alive) + f32(a) + f32(w) + p.pos.yx.x;
      }"
    `);
  });
});
