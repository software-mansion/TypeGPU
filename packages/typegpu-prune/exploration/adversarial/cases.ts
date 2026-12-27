/**
 * Apps made to behave differently once precompiled. Each has a library function, `create(root)`,
 * run at build time, and what the app does with its result. `run.ts` compares what both return.
 */

export interface Case {
  name: string;
  /** Module with `create(root)`. TypeGPU and `runtime` are imported already */
  lib: string;
  /** Body of an async function with `gpu`, `root`, `app` and `lib`. Its result is compared */
  use: string;
  /** Replaces the module with the `precompile()` call */
  app?: string;
  /** Other modules, by their name */
  files?: Record<string, string>;
}

const c = (name: string, lib: string, use: string, more: Partial<Case> = {}): Case => ({
  name,
  lib,
  use,
  ...more,
});

export const cases: Case[] = [
  // Values that are only known at runtime
  c(
    'Date.now() in the arrow',
    `export const create = (root) => { const t = Date.now(); return { t: runtime(() => t) }; }`,
    `return gpu.t()`,
  ),
  c(
    'new Date() in the arrow',
    `export const create = (root) => { const y = new Date().getTime(); return { t: runtime(() => y) }; }`,
    `return gpu.t()`,
  ),
  c(
    'Math.random() in the arrow',
    `export const create = (root) => { const t = Math.random(); return { t: runtime(() => t) }; }`,
    `return gpu.t()`,
  ),
  c(
    'performance.now() in the arrow',
    `export const create = (root) => { const t = performance.now(); return { t: runtime(() => t) }; }`,
    `return gpu.t()`,
  ),
  c(
    'crypto.getRandomValues() in the arrow',
    `export const create = (root) => { const [t] = crypto.getRandomValues(new Uint32Array(1)); return { t: runtime(() => t) }; }`,
    `return gpu.t()`,
  ),
  c(
    'Math.random() at the top of a module',
    `const seed = Math.random(); export const create = (root) => ({ t: runtime(() => seed) })`,
    `return gpu.t()`,
  ),
  c(
    'Date.now() and Math.random() in a runtime function',
    `export const create = (root) => ({ t: runtime(() => [Date.now(), Math.random()]) })`,
    `return gpu.t()`,
  ),
  c(
    'navigator.language in the arrow',
    `export const create = (root) => { const l = navigator.language; return { l: runtime(() => l) }; }`,
    `return gpu.l()`,
  ),
  c(
    'navigator.maxTouchPoints in the arrow',
    `export const create = (root) => { const touch = navigator.maxTouchPoints > 0; return { l: runtime(() => touch) }; }`,
    `return gpu.l()`,
  ),
  c(
    'devicePixelRatio in the arrow',
    `export const create = (root) => { const r = devicePixelRatio; return { r: runtime(() => r) }; }`,
    `return gpu.r()`,
  ),
  c(
    'globalThis.devicePixelRatio ?? 1 in the arrow',
    `export const create = (root) => { const r = globalThis.devicePixelRatio ?? 1; return { r: runtime(() => r) }; }`,
    `return gpu.r()`,
  ),
  c(
    'typeof window in the arrow',
    `export const create = (root) => { const browser = typeof window !== 'undefined'; return { r: runtime(() => browser) }; }`,
    `return gpu.r()`,
  ),
  c(
    'typeof window in a runtime function',
    `export const create = (root) => ({ r: runtime(() => typeof window !== 'undefined') })`,
    `return gpu.r()`,
  ),
  c(
    'root.device.limits in the arrow',
    `export const create = (root) => { const max = root.device.limits.maxBufferSize; return { max: runtime(() => max) }; }`,
    `return gpu.max()`,
  ),
  c(
    'root.device.limits kept as an object',
    `export const create = (root) => { const { limits } = root.device; return { max: runtime(() => limits.maxBufferSize) }; }`,
    `return gpu.max()`,
  ),
  c(
    'root.device.limits in a runtime function',
    `export const create = (root) => ({ max: runtime(() => root.device.limits.maxBufferSize) })`,
    `return gpu.max()`,
  ),
  c(
    'root.enabledFeatures in the arrow',
    `export const create = (root) => { const f16 = root.enabledFeatures.has('shader-f16'); return { f16: runtime(() => f16) }; }`,
    `return gpu.f16()`,
  ),
  c(
    'root.enabledFeatures in a runtime function',
    `export const create = (root) => ({ f16: runtime(() => root.enabledFeatures.has('shader-f16')) })`,
    `return gpu.f16()`,
  ),
  c(
    'const { device } = root in the arrow',
    `export const create = (root) => { const { device } = root; const { queue } = device; return { q: runtime(() => [device === root.device, typeof queue.submit]) }; }`,
    `return gpu.q()`,
  ),
  c(
    'const { device } = root in a runtime function',
    `export const create = (root) => ({ q: runtime(() => { const { device } = root; return typeof device.createBuffer; }) })`,
    `return gpu.q()`,
  ),

  // State
  c(
    'a variable changed after the function was made',
    `export const create = (root) => { let x = 1; const get = runtime(() => x); x = 2; const box = { v: 1 }; const getBox = runtime(() => box.v); box.v = 2; return { get, getBox }; }`,
    `return [gpu.get(), gpu.getBox()]`,
  ),
  c(
    'an object shared by functions and the result',
    `export const create = (root) => { const state = { n: 0 }; return { state, add: runtime(() => ++state.n), get: runtime(() => state.n) }; }`,
    `gpu.add(); gpu.state.n += 10; gpu.add(); return [gpu.get(), gpu.state.n]`,
  ),
  c(
    'a vector shared by functions',
    `export const create = (root) => { const v = d.vec3f(1, 2, 3); return { set: runtime((x) => { v.x = x; }), get: runtime(() => v.x) }; }`,
    `gpu.set(5); return gpu.get()`,
  ),
  c(
    'a vector within objects',
    `export const create = (root) => { const v = d.vec3f(1, 2, 3); const a = { v }; const b = { v }; return { same: runtime(() => a.v === b.v) }; }`,
    `return gpu.same()`,
  ),
  c(
    'typed arrays that share memory',
    `export const create = (root) => { const f = new Float32Array(2); const u = new Uint32Array(f.buffer); return { bits: runtime((x) => { f[0] = x; return u[0]; }) }; }`,
    `return gpu.bits(1)`,
  ),
  c(
    'a runtime function called during precompile()',
    `export const create = (root) => { let n = 0; const add = runtime(() => ++n); add(); add(); return { add }; }`,
    `return gpu.add()`,
  ),
  c(
    'runtime.init() changes what the arrow reads',
    `export const create = (root) => { let x = 1; runtime.init(() => { x = 2; }); const y = x; return { get: runtime(() => [x, y]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'runtime.init() within a runtime function',
    `export const create = (root) => { let x = 1; return { get: runtime(() => { runtime.init(() => { x = 2; }); return x; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'two roots',
    `export const create = (root) => { let n = 0; return { add: runtime(() => ++n) }; }`,
    `const other = app(await tgpu.init()); gpu.add(); gpu.add(); return [gpu.add(), other.add()]`,
  ),
  c(
    'two roots, a variable of the module',
    `let n = 0; export const create = (root) => ({ add: runtime(() => ++n) })`,
    `const other = app(await tgpu.init()); gpu.add(); gpu.add(); return [gpu.add(), other.add()]`,
  ),
  c(
    'the same factory called twice',
    `export const create = (root) => { let n = 0; return { add: runtime(() => ++n) }; }`,
    `gpu.add(); return [app(root) === gpu, app(root).add()]`,
  ),
  c(
    'a library used by two precompile() calls',
    `let n = 0; export const create = (root) => ({ add: runtime(() => ++n) })`,
    `return [gpu.a.add(), gpu.b.add()]`,
    {
      app: `import { create } from './lib.ts';
const first = precompile((root) => create(root)); const second = precompile((root) => create(root));
export const app = (root) => ({ a: first(root), b: second(root) });`,
    },
  ),
  c(
    'an object of a module, also used by the app',
    `export const settings = { n: 1 }; export const create = (root) => ({ get: runtime(() => settings.n) })`,
    `lib.settings.n = 5; return gpu.get()`,
  ),
  c(
    'state of a module that stays imported',
    `import { add, list } from './registry.ts'; export const create = (root) => { add('built'); return { list: runtime(() => list()) }; }`,
    `return gpu.list()`,
    {
      files: {
        'registry.ts': `const items: string[] = []; export function add(x: string) { items.push(x); } export function list() { return [...items]; }`,
      },
    },
  ),
  c(
    'const in a loop',
    `export const create = (root) => { const fns = []; for (const x of [1, 2, 3]) fns.push(runtime(() => x)); return { fns }; }`,
    `return gpu.fns.map((f) => f())`,
  ),
  c(
    'let in the head of a loop',
    `export const create = (root) => { const fns = []; for (let i = 0; i < 3; i++) fns.push(runtime(() => i)); return { fns }; }`,
    `return gpu.fns.map((f) => f())`,
  ),
  c(
    'let in the body of a loop',
    `export const create = (root) => { const fns = []; for (const x of [1, 2]) { let n = x; fns.push(runtime(() => ++n), runtime(() => n)); } return { fns }; }`,
    `return gpu.fns.map((f) => f())`,
  ),
  c(
    'a var in a block',
    `export const create = (root) => { { var x = 1; } x = 5; return { get: runtime(() => x) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a parameter that changes',
    `export function create(root, n = 1) { n += 1; return { add: runtime(() => ++n) }; }`,
    `return gpu.add()`,
  ),
  c(
    'an async arrow',
    `export const create = async (root) => { let n = await Promise.resolve(3); return { add: runtime(async () => { await null; return ++n; }) }; }`,
    `return [await gpu.add(), await gpu.add()]`,
  ),

  // Values
  c(
    '-0, NaN and Infinity',
    `export const create = (root) => { const values = [-0, NaN, Infinity, -Infinity]; const z = -0; return { values, get: runtime(() => [1 / z, values]) }; }`,
    `return [1 / gpu.values[0], gpu.get()]`,
  ),
  c(
    '-0, NaN and Infinity in typed arrays',
    `export const create = (root) => { const v = new Float32Array([-0, NaN, Infinity]); return { get: runtime(() => [1 / v[0], v[1], v[2]]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'BigInt typed arrays',
    `export const create = (root) => { const v = new BigInt64Array([1n, -2n]); return { get: runtime(() => v[0] + v[1]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'arrays with holes',
    `export const create = (root) => { const v = [1, , 3]; return { get: runtime(() => [1 in v, Object.keys(v).length, v.length, Object.keys([, 1, ,]).length, [, 1, ,].length]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'arrays with properties',
    `export const create = (root) => { const v = Object.assign([1], { extra: 2 }); return { get: runtime(() => v.extra) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a getter in the result',
    `export const create = (root) => { let n = 0; return { get n() { return n; }, add: runtime(() => ++n) }; }`,
    `gpu.add(); return gpu.n`,
  ),
  c(
    'a getter among other members, with a setter',
    `export const create = (root) => { let n = 1; return { a: 1, get n() { return n * this.a; }, set n(v) { n = v; }, z: 2, keys: runtime(function () { return Object.keys(this); }) }; }`,
    `gpu.n = 5; gpu.a = 2; return [gpu.n, gpu.keys(), Object.keys(gpu)]`,
  ),
  c(
    'a getter in a captured object',
    `export const create = (root) => { let n = 0; const o = { get n() { return n; } }; return { read: runtime(() => o.n), add: runtime(() => ++n) }; }`,
    `gpu.add(); return gpu.read()`,
  ),
  c(
    'a getter in an object made by a runtime function',
    `export const create = (root) => { let n = 0; return { make: runtime(() => ({ get n() { return n; }, add() { return ++n; } })) }; }`,
    `const o = gpu.make(); o.add(); return o.n`,
  ),
  c(
    'symbols as keys',
    `const KEY = Symbol.for('key'); export const create = (root) => { const o = { [KEY]: 1, a: 2 }; return { get: runtime(() => [o.a, o[Symbol.for('key')]]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a captured symbol',
    `const KEY = Symbol('key'); export const create = (root) => ({ get: runtime(() => typeof KEY) })`,
    `return gpu.get()`,
  ),
  c(
    'properties that are not enumerable',
    `export const create = (root) => { const o = Object.defineProperty({ a: 1 }, 'hidden', { value: 2 }); return { get: runtime(() => o.hidden) }; }`,
    `return gpu.get()`,
  ),
  c(
    'frozen objects',
    `export const create = (root) => { const o = Object.freeze({ a: 1 }); return { set: runtime(() => { try { o.a = 2; } catch { return 'threw'; } return o.a; }), frozen: runtime(() => Object.isFrozen(o)) }; }`,
    `return [gpu.set(), gpu.frozen()]`,
  ),
  c(
    'objects without a prototype',
    `export const create = (root) => { const o = Object.assign(Object.create(null), { a: 1 }); return { get: runtime(() => ['toString' in o, o.a]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'an own __proto__ key',
    `export const create = (root) => { const o = JSON.parse('{"__proto__": 1, "a": 2}'); return { get: runtime(() => Object.keys(o)) }; }`,
    `return gpu.get()`,
  ),
  c(
    'instances of a class',
    `class Counter { n = 1; add() { return ++this.n; } } export const create = (root) => { const counter = new Counter(); return { add: runtime(() => counter.add()) }; }`,
    `return gpu.add()`,
  ),
  c(
    'a function made by a class',
    `class Counter { n = 1; add = runtime(() => ++this.n); } export const create = (root) => ({ add: new Counter().add })`,
    `return gpu.add()`,
  ),
  c(
    'a subclass of Array',
    `class List extends Array { last() { return this[this.length - 1]; } } export const create = (root) => { const list = List.from([1, 2]); return { last: runtime(() => list.last()), is: runtime(() => list instanceof Array && list.constructor.name) }; }`,
    `return gpu.is()`,
  ),
  c(
    'Date, RegExp and Map',
    `export const create = (root) => { const when = new Date(0); return { get: runtime(() => when.getTime()) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a WeakMap',
    `export const create = (root) => { const cache = new WeakMap(); return { get: runtime((k) => { cache.set(k, 1); return cache.get(k); }) }; }`,
    `return gpu.get({})`,
  ),
  c(
    'instanceof with a class of the module',
    `class Foo {} export const create = (root) => ({ is: runtime((x) => x instanceof Foo) })`,
    `return gpu.is({})`,
  ),
  c(
    'instanceof with an imported class',
    `import { Foo } from './foo.ts'; export const create = (root) => ({ is: runtime((x) => [x instanceof Foo, new Foo() instanceof Foo]) })`,
    `return gpu.is(new (await import('./foo.ts')).Foo())`,
    { files: { 'foo.ts': `export class Foo {}` } },
  ),
  c(
    'an enum',
    `enum Mode { A, B = 'b' } export const create = (root) => ({ get: runtime((x) => [Mode.A, Mode.B, Mode[0]]) })`,
    `return gpu.get()`,
  ),
  c(
    'an enum in a runtime function',
    `export const create = (root) => ({ get: runtime(() => { enum Mode { A = 4 } return Mode.A; }) })`,
    `return gpu.get()`,
  ),

  // Functions
  c(
    'functions with properties',
    `export const create = (root) => { const f = Object.assign(runtime(() => 1), { version: 3 }); return { f }; }`,
    `return [gpu.f(), gpu.f.version]`,
  ),
  c(
    'this of a method',
    `export const create = (root) => ({ n: 3, get: runtime(function () { return this.n; }) })`,
    `return gpu.get()`,
  ),
  c(
    'this around an arrow',
    `export const create = function (root) { return build.call({ n: 3 }); }; function build() { return { get: runtime(() => this.n) }; }`,
    `return gpu.get()`,
  ),
  c(
    'arguments around an arrow',
    `export const create = (root) => build(1, 2); function build() { return { get: runtime(() => arguments.length) }; }`,
    `return gpu.get()`,
  ),
  c(
    'arguments of a function',
    `export const create = (root) => ({ get: runtime(function () { return arguments.length; }) })`,
    `return gpu.get(1, 2, 3)`,
  ),
  c(
    'defaults that refer to captures',
    `export const create = (root) => { const x = 2; const o = { y: 3 }; return { get: runtime((a = x, { b = o.y } = {}, c = a + b) => [a, b, c]) }; }`,
    `return [gpu.get(), gpu.get(5, { b: 6 })]`,
  ),
  c(
    'a default whose name is declared in the body',
    `export const create = (root) => { const x = 2; return { get: runtime((a = x) => { const x = 10; return a + x; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'runtime() of a function that has a name',
    `export const create = (root) => { function get() { return 4; } return { get: runtime(get) }; }`,
    `return gpu.get()`,
  ),
  c(
    'runtime() of an imported function',
    `import { get } from './get.ts'; export const create = (root) => ({ get: runtime(get) })`,
    `return gpu.get()`,
    { files: { 'get.ts': `export const get = () => 4;` } },
  ),
  c(
    'runtime through a namespace import',
    `import * as typegpu from 'typegpu'; export const create = (root) => ({ get: typegpu.runtime(() => 4) })`,
    `return gpu.get()`,
  ),
  c(
    'eval()',
    `export const create = (root) => { const secret = 4; return { get: runtime(() => eval('typeof secret')) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a whole module as an object',
    `import * as math from './math.ts'; export const create = (root) => ({ get: runtime((name) => math[name](3)) })`,
    `return gpu.get('double')`,
    { files: { 'math.ts': `export const double = (x: number) => x * 2;` } },
  ),
  c(
    'methods of a captured object',
    `export const create = (root) => { const o = { double(x) { return x * 2; } }; return { get: runtime(() => o.double(2)) }; }`,
    `return gpu.get()`,
  ),

  // Names
  c(
    'a parameter named c',
    `export const create = (root) => ({ size: runtime((c) => root.createBuffer(d.arrayOf(d.f32, c)).dataType !== undefined) })`,
    `return gpu.size(4)`,
  ),
  c(
    'variables named as the generated ones',
    `export const create = (root) => { const o = { a: 1 }; let n = 5; const f = () => 6; return { bump: runtime(() => n++), get: runtime((__r0, __v0 = 1, __f0 = 1, __f1 = 1, __f2 = 1) => [o.a, n, f()]) }; }`,
    `return gpu.get({ a: 100 })`,
  ),
  c(
    'the app has a variable named as a global the library uses',
    `export const create = (root) => ({ get: runtime(() => [Math.max(1, 2), typeof structuredClone]) })`,
    `return gpu.get()`,
    {
      app: `import { create } from './lib.ts'; const Math = { max: () => 'wrong' }; const structuredClone = 1; void [Math, structuredClone];
export const app = precompile((root) => create(root));`,
    },
  ),
  c(
    'the app has a variable named Map',
    `export const create = (root) => { const m = new Map([['a', 1]]); return { get: runtime(() => m.get('a')) }; }`,
    `return gpu.get()`,
    {
      app: `import { create } from './lib.ts'; class Map { get() { return 'wrong'; } } void Map;
export const app = precompile((root) => create(root));`,
    },
  ),
  c(
    'carriage returns in templates',
    `export const create = (root) => ({ get: runtime(() => \`a\\r\\nb\`.length) })`,
    `return gpu.get()`,
  ),

  // TypeGPU's values
  c(
    'swizzles',
    `export const create = (root) => { const v = d.vec4f(1, 2, 3, 4); return { get: runtime(() => [...v.zyx, v.xy.length, v.r]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'operators of vectors',
    `export const create = (root) => { const v = d.vec2f(1, 2); return { get: runtime(() => [...v.add(d.vec2f(1)).mul(2)]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'vectors convert what they are assigned',
    `export const create = (root) => { const v = d.vec2f(1, 2); const i = d.vec2i(1); return { get: runtime(() => { v.x = 0.1; i.x = 3.7; i[1] = 2.5; return [...v, ...i]; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'vectors made of too few values',
    `export const create = (root) => ({ get: runtime(() => { try { return [...d.vec3f(1, 2)]; } catch { return 'threw'; } }) })`,
    `return gpu.get()`,
  ),
  c(
    'vectors as text',
    `export const create = (root) => ({ get: runtime(() => { const v = d.vec2f(1, 2); return [String(v), v.kind, JSON.stringify(v), Object.keys(v)]; }) })`,
    `return gpu.get()`,
  ),
  c(
    'NaN in a vector',
    `export const create = (root) => { const v = new Float32Array([NaN]); return { get: runtime(() => { try { return [...d.vec2f(v[0], 1)]; } catch { return 'threw'; } }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'scalars convert as in TypeGPU',
    `export const create = (root) => ({ get: runtime(() => [d.u32(-3.1), d.u32(-1), d.u32(1e10), d.u32(1e10 + 0.5), d.i32(-3.9), d.f32(true), d.f32(0.1), d.bool(2), d.bool()]) })`,
    `return gpu.get()`,
  ),
  c(
    'half floats',
    `export const create = (root) => ({ get: runtime(() => [d.f16(0.1), ...d.vec2h(0.1)]) })`,
    `return gpu.get()`,
  ),
  c(
    'calling a struct copies',
    `export const create = (root) => { const T = d.struct({ p: d.vec2f, n: d.u32 }); return { get: runtime(() => { const a = T({ p: d.vec2f(1), n: 1.5 }); const b = T(a); b.p.x = 9; b.n = 4; return [a.p.x, a.n, b.p.x, b.n]; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'calling a struct with nothing',
    `export const create = (root) => { const T = d.struct({ p: d.vec2f, n: d.u32 }); return { get: runtime(() => { const { p, n } = T(); return [...p, n]; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'calling an array schema',
    `export const create = (root) => { const T = d.arrayOf(d.f32, 3); return { get: runtime(() => { const a = T(); const b = T([1, 2, 3]); return [a.length, a[0], b]; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'fields of a schema',
    `export const create = (root) => { const T = d.arrayOf(d.f32, 3); return { get: runtime(() => [T.elementCount, T.type]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'schemas compared',
    `export const create = (root) => { const T = d.struct({ a: d.f32 }); return { T, is: runtime((X) => X === T) }; }`,
    `return gpu.is(gpu.T)`,
  ),
  c(
    'a schema within an object',
    `export const create = (root) => { const schemas = { T: d.vec2f }; return { get: runtime(() => [...schemas.T(1)]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'matrices',
    `export const create = (root) => { const m = d.mat4x4f.identity(); return { get: runtime(() => m.columns[0].x) }; }`,
    `return gpu.get()`,
  ),
  c(
    'vectors of booleans',
    `export const create = (root) => { const v = d.vec2b(true, false); return { get: runtime(() => [v.x, v.y]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'buffers written in the arrow',
    `export const create = (root) => { const b = root.createBuffer(d.vec2f, d.vec2f(1, 2)); b.write(d.vec2f(3, 4)); return { b, unwrap: runtime(() => root.unwrap(b).size) }; }`,
    `return gpu.unwrap()`,
  ),
  c(
    'root.createComputePipeline through a variable',
    `export const create = (root) => ({ get: runtime(() => { const r = root; return typeof r.createComputePipeline; }) })`,
    `return gpu.get()`,
  ),
  c(
    'members buffers lack once pruned',
    `export const create = (root) => { const b = root.createBuffer(d.f32); return { get: runtime(() => [typeof b.patch, b.resourceType, b.usableAsUniform]) }; }`,
    `return gpu.get()`,
  ),

  // Code as it comes, and combinations
  c(
    'minified code',
    `export { create } from './dist.js';`,
    `return [gpu.a(), gpu.b(1, 2), gpu.a(), gpu.c.d()]`,
    {
      files: {
        'dist.js': `import{runtime as e}from"typegpu";let t=e=>e*2;function n(r){let i=0,a=()=>i++,o={s:3,d(){return t(this.s)}};return{a:e(a),b:e((...e)=>(i+=e.length,i)),c:e((()=>o)),r}}export const create=t=>{const{a:r,b:i,c:a}=n(1);return{a:r,b:i,c:{d:e(()=>a().d())}}};`,
      },
    },
  ),
  c(
    'no semicolons',
    `export const create = (root) => {
  let f = () => 1
  let o = { m() { return f() } }
  const g = runtime(() => f() + o.m())
  f = () => 10
  o = { m() { return 5 } }
  return { g, set: runtime((x) => { f = () => x }) }
}`,
    `const before = gpu.g(); gpu.set(7); return [before, gpu.g()]`,
  ),
  c(
    'functions as keys, and compared',
    `export const create = (root) => { const a = runtime(() => 1); const b = runtime(() => 2); const names = new Map([[a, 'a'], [b, 'b']]); return { a, again: a, b, name: runtime((f) => names.get(f)) }; }`,
    `return [gpu.a === gpu.again, gpu.name(gpu.a), gpu.name(gpu.b)]`,
  ),
  c(
    'cycles through functions, maps and frozen objects',
    `export const create = (root) => { const node = { name: 'n' }; node.child = Object.freeze({ parent: node, me: runtime(() => node.child) }); const m = new Map([['node', node]]); node.list = [node.child, , node]; return { node, get: runtime(() => m.get('node') === node) }; }`,
    `const { node } = gpu; return [node.child.me() === node.child, node.child.parent === node, Object.isFrozen(node.child), gpu.get(), 1 in node.list, node.list[2] === node]`,
  ),
  c(
    'a map that contains itself',
    `export const create = (root) => { const m = new Map(); m.set('me', m); return { get: runtime(() => m.get('me') === m) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a parameter taken apart, that changes',
    `const make = ({ n, ...rest }, [k] = [1]) => { n += k; return { add: runtime(() => (n += k)), rest: runtime(() => rest) }; }; export const create = (root) => make({ n: 1, z: 2 })`,
    `gpu.add(); return [gpu.add(), gpu.rest()]`,
  ),
  c(
    'a function that calls itself by its own name',
    `export const create = (root) => ({ sum: runtime(function sum(n) { return n ? n + sum(n - 1) : 0; }) })`,
    `return gpu.sum(4)`,
  ),
  c(
    'methods with a state',
    `export const create = (root) => { const o = { n: 1, add(by = this.n) { this.n += by; return this; } }; return { add: runtime(() => o.add().add(3).n), get: runtime(() => o.n) }; }`,
    `gpu.add(); return [gpu.add(), gpu.get()]`,
  ),
  c(
    'a method replaced by a spread',
    `import { other } from './other.ts'; export const create = (root) => { const o = { run() { return 'own'; }, ...other }; return { run: runtime(() => o.run()) }; }`,
    `return gpu.run()`,
    { files: { 'other.ts': `export const other = { run: () => 'other' };` } },
  ),
  c(
    'text with everything in it',
    `export const create = (root) => { const s = '\\u2028\\ud800 </script> \${a} \\\\ \` "\\''; return { get: runtime(() => [s, '\\u2028\\ud800 </script> \${a} \\\\ \` "\\'', \`\\u2028\\ud800 \\\${a} \\\\ \\\`\`]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'schemas from typegpu/data',
    `import { vec2f, struct } from 'typegpu/data'; import * as data from 'typegpu/data'; export const create = (root) => { const { vec3f } = data; const T = struct({ v: vec2f }); return { get: runtime(() => [...vec2f(1), ...vec3f(2), ...data.vec4f(3), ...T().v, data.sizeOf(T)]) }; }`,
    `return gpu.get()`,
  ),
  c(
    'tgpu in a runtime function',
    `export const create = (root) => ({ get: runtime(() => typeof tgpu.bindGroupLayout({ a: { uniform: d.f32 } })) })`,
    `return gpu.get()`,
  ),
  c(
    'an object of a module, changed at runtime',
    `const cache = new Map(); export const create = (root) => ({ get: runtime((k) => { if (!cache.has(k)) cache.set(k, cache.size); return cache.get(k); }) })`,
    `const other = app(await tgpu.init()); gpu.get('a'); return [gpu.get('b'), other.get('b')]`,
  ),
  c(
    'a label',
    `export const create = (root) => ({ get: runtime(() => { outer: for (const a of [1, 2]) { for (const b of [1, 2]) { if (b === 2) continue outer; } } return 1; }) })`,
    `return gpu.get()`,
  ),
  c(
    'import.meta',
    `export const create = (root) => ({ get: runtime(() => typeof import.meta.url) })`,
    `return gpu.get()`,
  ),
  c(
    'runtime.init() in the order given, each once',
    `export const create = (root) => { const log = []; runtime.init(() => log.push('a')); log.push('arrow'); runtime.init(() => log.push('b')); return { log: runtime(() => log) }; }`,
    `app(root); return gpu.log()`,
  ),
  c(
    'a value changed by a swizzle of itself',
    `export const create = (root) => { const v = d.vec3f(1, 2, 3); return { get: runtime(() => { v.xy = v.yx; v.zx = d.vec2f(7, 8); const copy = v.xyz; copy.x = 0; return [...v]; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'array methods of vectors',
    `export const create = (root) => { const v = d.vec3f(1, 2, 3); return { get: runtime(() => { const [a, ...rest] = v; return [a, rest, v.indexOf(2), v.reduce((x, y) => x + y), [...v.map((x) => x * 2)], [...v.entries()], v.join('-'), Array.isArray(v), Math.max(...v)]; }) }; }`,
    `return gpu.get()`,
  ),
  c(
    'operators of integer vectors',
    `export const create = (root) => { const a = d.vec2u(1, 7); const b = d.vec2i(-7, 7); return { get: runtime(() => [a.sub(2), a.mul(d.vec2u(3)), a.div(2), a.mod(4), b.div(2), b.mod(4), a.bitShiftLeft(d.vec2u(2)), b.mul(1.5)].map((v) => [...v])) }; }`,
    `return gpu.get()`,
  ),
  c(
    'a buffer of structs written at runtime',
    `export const create = (root) => { const T = d.struct({ p: d.vec3f, n: d.arrayOf(d.u32, 2) }); return { make: runtime((n) => { const b = root.createBuffer(d.arrayOf(T, n)); b.write(Array.from({ length: n }, (_, i) => T({ p: d.vec3f(i), n: [i, 2] }))); return root.unwrap(b).size; }) }; }`,
    `return gpu.make(3)`,
  ),
];
