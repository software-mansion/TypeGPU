import { it } from 'vitest';
import { d, std, tgpu, unstable_compileToJs } from 'typegpu';
import { lowerRaw } from '../../src/wgsir/parseWgsl.ts';
import { flattenWasm, instantiateWasm } from '../../src/wgsir/flattenWasm.ts';

const plain = (x: any): any =>
  x && typeof x === 'object'
    ? 'columns' in x
      ? x.columns.flatMap((c: any) => [...c])
      : Array.isArray(x)
        ? [...x].map(plain)
        : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)]))
    : x;

function close(a: any, b: any): boolean {
  if (typeof b === 'number') return typeof a === 'number' && Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(b));
  if (b && typeof b === 'object') return Object.keys(b).every((k) => close(a?.[k], b[k]));
  return a === b;
}

const rows: string[] = [];
function check(name: string, fn: any, ...argSets: unknown[][]) {
  let status: string;
  try {
    const module = lowerRaw(tgpu['~unstable'].resolveToIR([fn]));
    const root = module.roots[0];
    const exportName = Object.entries(flattenWasm(module).exports).find(([, decl]) => decl === root)?.[0];
    if (!exportName) throw new Error('root is not exported');
    const wasm = instantiateWasm(module).exports[exportName]!;
    const js = unstable_compileToJs(fn, { vectors: 'arrays' });
    const bad: string[] = [];
    for (const args of argSets) {
      const p = args.map(plain);
      const w = wasm(...p);
      const j = js(...p);
      if (!close(w, j)) bad.push(`${JSON.stringify(p)} -> wasm ${JSON.stringify(w)} js ${JSON.stringify(j)}`);
    }
    status = bad.length ? 'WRONG ' + bad.join('; ') : 'ok';
  } catch (e) {
    status = 'FAIL ' + (e as Error).message.split('\n')[0];
  }
  rows.push(`| ${name} | ${status} |`);
}

it('wasm table', () => {
  check('f32 arithmetic', tgpu.fn([d.f32, d.f32], d.f32)((x, y) => x * x * 3 - y / 2 + 1), [1, 2], [0.5, -3]);
  check('i32 wrap + std.div', tgpu.fn([d.i32, d.i32], d.i32)((a, b) => std.div(a * b, 2)), [65536, 65536], [7, -3]);
  check('u32 shifts/bits', tgpu.fn([d.u32, d.u32], d.u32)((a, b) => ((a - b) >> 1) ^ (a & b)), [1, 2], [12, 10]);
  check('i32 % (std.mod)', tgpu.fn([d.i32, d.i32], d.i32)((a, b) => std.mod(a, b)), [-7, 3], [7, 0]);
  check('vectors + swizzle', tgpu.fn([d.vec3f, d.vec3f], d.vec4f)((n, l) => {
    const diffuse = std.max(std.dot(std.normalize(n), std.normalize(l)), 0);
    return d.vec4f(d.vec3f(1, 0.5, 0.25).mul(diffuse).add(l.zyx.mul(0.1)).bgr, 1);
  }), [d.vec3f(0, 1, 0), d.vec3f(1, 1, 0)]);
  check('swizzle assignment', tgpu.fn([d.vec4f], d.vec4f)((v) => {
    const r = d.vec4f(v);
    r.xy = r.yx;
    r.z += r.w;
    return r;
  }), [d.vec4f(1, 2, 3, 4)]);
  check('bool vectors', tgpu.fn([d.vec3f], d.vec2b)((v) => d.vec2b(std.all(std.lt(v, d.vec3f(5))), std.any(std.eq(v, d.vec3f(1))))), [d.vec3f(1, 2, 3)]);
  check('mat4x4f * vec4f', tgpu.fn([d.mat4x4f, d.vec4f], d.vec4f)((m, v) => m.mul(v)), [d.mat4x4f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16), d.vec4f(1, 0, -1, 2)]);
  check('mat3x3f transpose', tgpu.fn([d.mat3x3f, d.vec3f], d.vec3f)((m, v) => std.transpose(m).mul(v).add(m.columns[1])), [d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9), d.vec3f(1, 0, 0)]);
  check('mat2x2f out', tgpu.fn([d.mat2x2f, d.mat2x2f], d.mat2x2f)((a, b) => a.mul(b)), [d.mat2x2f(1, 2, 3, 4), d.mat2x2f(0, 1, 1, 0)]);
  check('if/else + ternary', tgpu.fn([d.f32], d.i32)((x) => {
    if (x < 0) { return -1; } else if (x === 0) { return 0; }
    return x > 10 ? 2 : 1;
  }), [-3], [0], [5], [50]);
  check('switch', tgpu.fn([d.i32], d.f32)((x) => {
    let r = d.f32(0);
    switch (x) { case 1: { r = 10; break; } case 2: case 3: { r = 20; break; } default: { r = -1; } }
    return r;
  }), [1], [3], [4]);
  check('for + continue', tgpu.fn([d.u32], d.u32)((n) => {
    let acc = d.u32(0);
    for (let i = d.u32(0); i < n; i++) { if (i % 2 === 0) { continue; } acc += i; }
    return acc;
  }), [10], [101]);
  check('while + break', tgpu.fn([d.u32], d.u32)((start) => {
    let n = start; let steps = d.u32(0);
    while (n !== 1) { n = n % 2 === 0 ? n / 2 : 3 * n + 1; steps++; if (steps > 1000) { break; } }
    return steps;
  }), [27]);
  const Inner = d.struct({ v: d.vec2f, flag: d.bool });
  const Outer = d.struct({ inner: Inner, weights: d.arrayOf(d.f32, 3), id: d.u32 });
  check('nested struct in/out', tgpu.fn([Outer, d.f32], Outer)((o, dt) => Outer({
    inner: Inner({ v: o.inner.v.mul(dt), flag: !o.inner.flag }),
    weights: [o.weights[2]!, o.weights[1]!, o.weights[0]!],
    id: o.id + 1,
  })), [Outer({ inner: Inner({ v: d.vec2f(1, 2), flag: true }), weights: [1, 2, 3], id: 7 }), 0.5]);
  check('local array + dynamic index + for..of', tgpu.fn([d.i32], d.f32)((k) => {
    const values = [d.f32(1), 2, 3, 4];
    let s = d.f32(0);
    for (const x of values) { s += x; }
    return s * values[k]!;
  }), [0], [3]);
  check('array of vec return', tgpu.fn([d.f32], d.arrayOf(d.vec2f, 3))((x) => {
    const out = [d.vec2f(), d.vec2f(), d.vec2f()];
    for (let i = 0; i < 3; i++) { out[i] = d.vec2f(x * i, -x); }
    return out;
  }), [2]);
  const scale = tgpu.slot(2);
  const offset = tgpu.const(d.f32, 0.25);
  const square = (x: number) => { 'use gpu'; return x * x; };
  const lengthSq = tgpu.fn([d.vec2f], d.f32)((v) => square(v.x) + square(v.y));
  check('nested calls, slot, const', tgpu.fn([d.vec2f], d.f32)((v) => lengthSq(v) * scale.$ + offset.$), [d.vec2f(1, 2)]);
  const bump = (v: d.ref<d.v3f>) => { 'use gpu'; v.$.x += 1; v.$.z *= 2; };
  check('d.ref pointer arg', tgpu.fn([d.vec3f], d.vec3f)((a) => { const v = d.ref(d.vec3f(a)); bump(v); bump(v); return v.$; }), [d.vec3f(1, 2, 3)]);
  const counter = tgpu.privateVar(d.u32, 5);
  check('privateVar', tgpu.fn([], d.u32)(() => { counter.$ += 1; return counter.$; }), []);
  check('std math (scalar)', tgpu.fn([d.f32], d.f32)((x) => std.clamp(std.sin(x) * std.exp(x), 0, 1) + std.fract(x * 3.7) + std.mix(1, 2, std.smoothstep(0, 1, x)) + std.pow(std.abs(x), 1.5) + std.atan2(x, 2) + std.sqrt(std.abs(x) + 1) + std.sign(x) + std.step(0.5, x)), [0.3], [-1.7]);
  check('std math (vector)', tgpu.fn([d.vec3f, d.vec3f], d.vec3f)((a, b) => std.reflect(std.normalize(a), std.normalize(b)).add(std.cross(a, b)).mul(std.distance(a, b))), [d.vec3f(1, 2, 3), d.vec3f(0, 1, 0)]);
  check('f16 vectors', tgpu.fn([d.vec2h], d.vec2h)((v) => v.mul(3)), [d.vec2h(1.1, 2)]);
  check('bitcast', tgpu.fn([d.f32], d.u32)((x) => std.bitcastF32toU32(x)), [1], [-2.5]);
  const P = d.struct({ a: d.vec3f, n: d.u32 });
  const fromWgsl = tgpu.fn([P], d.f32)`(p: P) -> f32 { var s = p.a; s.y += 1.0; return s.y * f32(p.n); }`.$uses({ P });
  check('WGSL-string fn called from use gpu', tgpu.fn([d.f32], d.f32)((x) => fromWgsl(P({ a: d.vec3f(x), n: 3 })) + 1), [3]);
  check('WGSL-string fn as root', tgpu.fn([d.vec2f, d.f32], d.vec2f)`(v: vec2f, t: f32) -> vec2f { return mix(v, v.yx, smoothstep(0.0, 1.0, t)); }`, [d.vec2f(1, 3), 0.5]);
  check('unroll', tgpu.fn([], d.f32)(() => { let s = d.f32(0); for (const x of tgpu.unroll([1, 2, 3])) { s += x; } return s; }), []);
  console.log(['| Feature | WASM |', '|---|---|', ...rows].join('\n'));
});
