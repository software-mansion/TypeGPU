import { it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { lowerRaw } from '../../src/wgsir/parseWgsl.ts';
import { compileJs } from '../../src/wgsir/flattenJs.ts';

function tryIt(name: string, item: any, args: unknown[]) {
  try {
    const module = tgpu['~unstable'].resolveToIR([item]);
    let out: any;
    try {
      out = compileJs(module, { lowerRaw });
    } catch (e) {
      console.log(`[${name}] COMPILE FAIL: ${(e as Error).message}\nWGSL:\n${tgpu.resolve([item])}`);
      return;
    }
    const keys = Object.keys(out.functions);
    const f = out.get(module.roots[0]);
    console.log(`[${name}] OK exports=${keys} result=${JSON.stringify(f(...args))} direct=${JSON.stringify(item(...args))}`);
  } catch (e) {
    console.log(`[${name}] FAIL: ${(e as Error).stack}`);
  }
}

it('probe', () => {
  const add = tgpu.fn([d.f32, d.f32], d.f32)((a, b) => a + b);
  tryIt('fn add', add, [1, 2]);

  const shellless = (a: number, b: number) => {
    'use gpu';
    return a * b + 1;
  };
  const wrap = tgpu.fn([d.f32], d.f32)((x) => shellless(x, 2) + add(x, 1));
  tryIt('nested', wrap, [3]);

  const intDiv = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => a / b);
  tryIt('intDiv', intDiv, [7, 2]);

  const vecs = tgpu.fn([d.vec3f, d.vec3f], d.vec3f)((a, b) => std.normalize(std.cross(a, b)).zyx.mul(2));
  tryIt('vecs', vecs, [d.vec3f(1, 0, 0), d.vec3f(0, 1, 0)]);

  const Boid = d.struct({ pos: d.vec2f, vel: d.vec2f });
  const step = tgpu.fn([Boid, d.f32], Boid)((b, dt) => Boid({ pos: b.pos.add(b.vel.mul(dt)), vel: b.vel }));
  tryIt('struct', step, [Boid({ pos: d.vec2f(1, 2), vel: d.vec2f(1, 1) }), 0.5]);

  const K = tgpu.const(d.f32, 3);
  const useConst = tgpu.fn([d.f32], d.f32)((x) => x * K.$);
  tryIt('const', useConst, [2]);

  const wgslFn = tgpu.fn([d.f32], d.f32)`(x: f32) -> f32 { return x * x + 1.0; }`;
  const callsWgsl = tgpu.fn([d.f32], d.f32)((x) => wgslFn(x) * 2);
  tryIt('wgsl-string', callsWgsl, [3]);

  const loop = tgpu.fn([d.u32], d.u32)((n) => {
    let acc = d.u32(0);
    for (let i = d.u32(0); i < n; i++) {
      if (i % 2 === 0) { continue; }
      acc += i;
    }
    return acc;
  });
  tryIt('loop', loop, [10]);

  const arr = tgpu.fn([], d.f32)(() => {
    const a = [d.f32(1), 2, 3];
    let s = d.f32(0);
    for (const x of a) { s += x; }
    return s;
  });
  tryIt('arr', arr, []);

  const mat = tgpu.fn([d.mat2x2f, d.vec2f], d.vec2f)((m, v) => m.mul(v));
  tryIt('mat', mat, [d.mat2x2f(1, 2, 3, 4), d.vec2f(1, 1)]);

  const mathy = tgpu.fn([d.f32], d.f32)((x) => std.clamp(std.sin(x) * std.exp(x), 0, 1) + std.fract(x) + std.mix(1, 2, 0.5));
  tryIt('std math', mathy, [0.3]);
});
