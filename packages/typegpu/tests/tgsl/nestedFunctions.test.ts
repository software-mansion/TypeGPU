import { tgpu, d, std } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { describe, expect } from 'vitest';

const Boid = d.struct({ pos: d.vec3f, vel: d.vec3f });

describe('nested functions', () => {
  it('captures by value, or by pointer when modified', () => {
    const main = () => {
      'use gpu';
      const scale = d.vec3f(1, 2, 3);
      let steps = 0;
      const boid = Boid({ pos: d.vec3f(), vel: d.vec3f(1) });

      const slowdown = () => {
        steps += 1;
        return 1 / steps;
      };
      const advance = (dt: number) => {
        const step = boid.vel.mul(scale).mul(dt);
        boid.pos = boid.pos.add(step.mul(slowdown()));
      };

      advance(0.5);
      return boid.pos;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
        vel: vec3f,
      }

      fn slowdown(steps: ptr<function, i32>) -> f32 {
        (*steps) += 1i;
        return (1f / f32((*steps)));
      }

      fn advance(dt: f32, boid: ptr<function, Boid>, scale: vec3f, steps: ptr<function, i32>) {
        let step_1 = (((*boid).vel * scale) * dt);
        (*boid).pos = ((*boid).pos + (step_1 * slowdown(steps)));
      }

      fn main() -> vec3f {
        let scale = vec3f(1, 2, 3);
        var steps = 0;
        var boid = Boid(vec3f(), vec3f(1));
        advance(0.5f, &boid, scale, &steps);
        return boid.pos;
      }"
    `);
  });

  it('generates a function for each used signature', () => {
    const main = () => {
      'use gpu';
      const offset = 0.5;
      const shift = (value: number) => value + offset;
      return shift(d.f32(1)) + shift(d.u32(1)) + shift(d.f32(2));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn shift(value: f32) -> f32 {
        return (value + 0.5f);
      }

      fn shift_1(value: u32) -> f32 {
        return (f32(value) + 0.5f);
      }

      fn main() -> f32 {
        const offset = 0.5;
        return ((shift(1f) + shift_1(1u)) + shift(2f));
      }"
    `);
  });

  it('resolves names from where the function was defined', () => {
    const main = () => {
      'use gpu';
      const a = d.vec2u(1);
      const getA = () => a.x;
      {
        const a = d.vec2f(2);
        const sum = (other: number) => getA() + a.x + other;
        return sum(3);
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn getA(a: vec2u) -> u32 {
        return a.x;
      }

      fn sum(other: i32, a: vec2u, a_1: vec2f) -> f32 {
        return ((f32(getA(a)) + a_1.x) + f32(other));
      }

      fn main() -> f32 {
        let a = vec2u(1);
        {
          let a_1 = vec2f(2);
          return sum(3i, a, a_1);
        }
      }"
    `);
  });

  it('captures only the used entry function inputs', ({ root }) => {
    const layout = tgpu.bindGroupLayout({ albedo: { texture: d.texture2d() } });
    const sampler = root.createSampler({});

    const blur = tgpu.fn(
      [d.texture2d(), d.vec2f],
      d.vec4f,
    )((texture, uv) => {
      'use gpu';
      const tap = (offset: number) => std.textureSample(texture, sampler.$, uv.add(offset));
      return tap(0).add(tap(0.01));
    });

    const fragment = tgpu.fragmentFn({
      in: { uv: d.vec2f, position: d.builtin.position, frontFacing: d.builtin.frontFacing },
      out: d.vec4f,
    })((input) => {
      'use gpu';
      const discardLeft = () => {
        if (input.position.x < 10) std.discard();
      };
      discardLeft();
      return blur(layout.$.albedo, input.uv);
    });

    expect(tgpu.resolve([fragment])).toMatchInlineSnapshot(`
      "fn discardLeft(position: vec4f) {
        if ((position.x < 10f)) {
          discard;;
        }
      }

      @group(0) @binding(0) var sampler_1: sampler;

      fn tap(offset: i32, texture: texture_2d<f32>, uv: vec2f) -> vec4f {
        return textureSample(texture, sampler_1, (uv + f32(offset)));
      }

      fn tap_1(offset: f32, texture: texture_2d<f32>, uv: vec2f) -> vec4f {
        return textureSample(texture, sampler_1, (uv + offset));
      }

      fn blur(texture: texture_2d<f32>, uv: vec2f) -> vec4f {
        return (tap(0i, texture, uv) + tap_1(0.01f, texture, uv));
      }

      @group(1) @binding(0) var albedo: texture_2d<f32>;

      struct fragment_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: fragment_Input, @builtin(position) position: vec4f) -> @location(0) vec4f {
        discardLeft(position);
        return blur(albedo, _arg_0.uv);
      }"
    `);
  });

  it('rejects modifying a value that the same expression still uses', () => {
    const held = () => {
      'use gpu';
      const pos = d.vec3f(1);
      const move = () => {
        pos.x += 1;
        return 2;
      };
      return pos.mul(move());
    };

    const reordered = () => {
      'use gpu';
      let depth = 1;
      const descend = () => {
        depth += 1;
        return depth < 4;
      };
      return descend() ? depth : 0;
    };

    expect(() => tgpu.resolve([held])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:held
      - fn*:held(): 'pos.mul(move())' is invalid, because 'move' modifies 'pos' before the expression gets to use it.
      -----
      - Try calling 'move' in a separate statement, or using a copy of 'pos'.
      -----]
    `);
    expect(() => tgpu.resolve([reordered])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:reordered
      - fn*:reordered(): 'descend() ? depth : 0' is invalid, because 'descend' modifies 'depth' before the expression gets to use it.
      -----
      - Try calling 'descend' in a separate statement, or using a copy of 'depth'.
      -----]
    `);
  });
});
