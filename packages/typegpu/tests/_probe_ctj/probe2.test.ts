import { it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { lowerRaw } from '../../src/wgsir/parseWgsl.ts';
import { compileJs } from '../../src/wgsir/flattenJs.ts';

function tryIt(name: string, item: any, args: unknown[], direct = true) {
  let module: any;
  try {
    module = tgpu['~unstable'].resolveToIR([item]);
  } catch (e) { console.log(`[${name}] IR FAIL ${(e as Error).message}`); return; }
  let out: any;
  try {
    out = compileJs(module, { lowerRaw });
  } catch (e) {
    let wgsl = ''; try { wgsl = tgpu.resolve([item]); } catch {}
    console.log(`[${name}] COMPILE FAIL: ${(e as Error).message}\nWGSL:\n${wgsl}`);
    return;
  }
  let r: any, dr: any;
  try { r = JSON.stringify(out.get(module.roots[0])(...args)); } catch (e) { r = 'RUNFAIL ' + (e as Error).message + '\n' + out.code; }
  try { dr = direct ? JSON.stringify(item(...args)) : '-'; } catch (e) { dr = 'DIRECTFAIL ' + (e as Error).message; }
  console.log(`[${name}] result=${r} direct=${dr}`);
}

it('probe2', () => {
  const wgslFn = tgpu.fn([d.f32], d.f32)`(x: f32) -> f32 { return x * x + 1.0; }`;
  const callsWgsl = tgpu.fn([d.f32], d.f32)((x) => wgslFn(x) * 2);
  tryIt('wgsl-string', callsWgsl, [3], false);

  const P = d.struct({ a: d.vec3f, n: d.u32 });
  const wgslStruct = tgpu.fn([P], d.f32)`(p: P) -> f32 { var s = p.a; s.y += 1.0; return s.y * f32(p.n); }`.$uses({ P });
  const callsWgslStruct = tgpu.fn([d.f32], d.f32)((x) => wgslStruct(P({ a: d.vec3f(x), n: 3 })));
  tryIt('wgsl-struct', callsWgslStruct, [3], false);

  const ptrFn = (v: d.ref<d.v3f>) => { 'use gpu'; v.$.x += 1; };
  const usesRef = tgpu.fn([d.vec3f], d.vec3f)((a) => {
    const v = d.ref(d.vec3f(a));
    ptrFn(v);
    return v.$;
  });
  tryIt('ref', usesRef, [d.vec3f(1, 2, 3)]);

  const counter = tgpu.privateVar(d.u32, 5);
  const inc = tgpu.fn([], d.u32)(() => { counter.$ += 1; return counter.$; });
  tryIt('privateVar', inc, []);

  const swz = tgpu.fn([d.vec4f], d.vec4f)((v) => {
    const r = d.vec4f(v);
    r.xy = r.yx;
    r.zw = d.vec2f(r.x);
    return r;
  });
  tryIt('swizzle assign', swz, [d.vec4f(1, 2, 3, 4)]);

  const wrap = tgpu.fn([d.u32, d.i32], d.vec2i)((a, b) => d.vec2i(d.i32(a * 4000000000), b * 2147483647));
  tryIt('int overflow', wrap, [3, 3]);

  const sel = tgpu.fn([d.f32], d.f32)((x) => (x > 0 ? x : -x) + std.select(1, 2, x > 1));
  tryIt('ternary/select', sel, [2]);

  const bc = tgpu.fn([d.f32], d.u32)((x) => std.bitcastF32toU32(x));
  tryIt('bitcast', bc, [1]);

  const Inner = d.struct({ v: d.vec2f });
  const Outer = d.struct({ inner: Inner, arr: d.arrayOf(d.f32, 3) });
  const nested = tgpu.fn([Outer], d.f32)((o) => o.inner.v.y + o.arr[2]!);
  tryIt('nested struct', nested, [Outer({ inner: Inner({ v: d.vec2f(1, 2) }), arr: [1, 2, 3] })]);

  const sw = tgpu.fn([d.i32], d.i32)((x) => {
    let r = d.i32(0);
    switch (x) {
      case 1: { r = 10; break; }
      case 2: { r = 20; break; }
      default: { r = -1; }
    }
    return r;
  });
  tryIt('switch', sw, [2]);

  const slot = tgpu.slot(4);
  const usesSlot = tgpu.fn([d.f32], d.f32)((x) => x * slot.$);
  tryIt('slot', usesSlot, [2]);

  const unrolled = tgpu.fn([], d.f32)(() => {
    let s = d.f32(0);
    for (const x of tgpu.unroll([1, 2, 3])) { s += x; }
    return s;
  });
  tryIt('unroll', unrolled, []);

  const comp = tgpu.computeFn({ workgroupSize: [1], in: { gid: d.builtin.globalInvocationId } })(({ gid }) => {
    const x = gid.x;
  });
  tryIt('computeFn', comp, [{ gid: d.vec3u(1, 2, 3) }], false);

  const layout = tgpu.bindGroupLayout({ tex: { texture: d.texture2d(d.f32) }, samp: { sampler: 'filtering' } });
  const usesTex = tgpu.fn([d.vec2f], d.vec4f)((uv) => std.textureSample(layout.$.tex, layout.$.samp, uv));
  tryIt('texture', usesTex, [d.vec2f()], false);

  const deriv = tgpu.fn([d.f32], d.f32)((x) => std.dpdx(x));
  tryIt('derivative', deriv, [1], false);

  const ulayout = tgpu.bindGroupLayout({ u: { uniform: d.f32 } });
  const usesUniform = tgpu.fn([d.f32], d.f32)((x) => x + ulayout.$.u);
  tryIt('uniform', usesUniform, [1], false);

  const matOps = tgpu.fn([d.mat3x3f, d.vec3f], d.vec3f)((m, v) => std.transpose(m).mul(v).add(m.columns[0]!));
  tryIt('mat ops', matOps, [d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9), d.vec3f(1, 0, 0)]);

  const vecCmp = tgpu.fn([d.vec3f], d.bool)((v) => std.all(std.lt(v, d.vec3f(5))) && std.any(std.eq(v, d.vec3f(1))));
  tryIt('vec bool', vecCmp, [d.vec3f(1, 2, 3)]);

  const lenx = tgpu.fn([d.vec3f], d.f32)((v) => std.length(v) + std.distance(v, d.vec3f()) + std.dot(v, v));
  tryIt('len', lenx, [d.vec3f(1, 2, 2)]);

  const arrRet = tgpu.fn([d.f32], d.arrayOf(d.f32, 3))((x) => [x, x * 2, x * 3]);
  tryIt('arr return', arrRet, [2]);

  const whileLoop = tgpu.fn([d.i32], d.i32)((n) => {
    let i = d.i32(0);
    let s = d.i32(0);
    while (i < n) { s += i; i++; if (s > 10) { break; } }
    return s;
  });
  tryIt('while', whileLoop, [10]);

  const boolArg = tgpu.fn([d.bool, d.vec2b], d.vec2b)((b, v) => d.vec2b(b && v.x, !v.y));
  tryIt('bool vec', boolArg, [true, d.vec2b(true, true)]);

  const vh = tgpu.fn([d.vec2h], d.vec2h)((v) => v.mul(3));
  tryIt('f16', vh, [d.vec2h(1.1, 2)]);

  const log = tgpu.fn([d.f32], d.f32)((x) => { console.log('x', x); return x; });
  tryIt('console.log', log, [1], false);
});
