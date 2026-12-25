// oxlint-disable no-sparse-arrays, typescript/no-explicit-any, unicorn/no-new-array -- on purpose
// Things that are easy to lose when a function and what it uses are written down and read back
import { d, type TgpuRoot } from 'typegpu';
import * as prune from '@typegpu/prune';
import { runtime } from '@typegpu/prune';
import * as math from './math.ts';

// @ts-expect-error -- this repo has none, but libraries do
enum Mode {
  Fast,
  Slow = 'slow',
}

export function createValues(root: TgpuRoot) {
  const special = [-0, NaN, Infinity, , 1];
  const floats = new Float32Array([-0, NaN, -Infinity]);
  const longs = new BigInt64Array([1n, -2n]);
  const bare = Object.assign(Object.create(null) as { a?: number }, { a: 1 });
  const frozen: { a: number; back?: unknown; list: readonly number[] } = Object.freeze({
    a: 1,
    list: Object.freeze([1]),
  });
  const cycle: { me?: unknown; frozen?: unknown } = {};
  cycle.me = cycle;
  cycle.frozen = Object.freeze({ cycle });
  const { device } = root;
  const { queue, limits } = device;

  return runtime((): unknown[] => [
    Object.is(special[0], -0),
    special,
    3 in special,
    floats,
    longs,
    'toString' in bare,
    [Object.isFrozen(frozen), Object.isFrozen(frozen.list), Object.isFrozen(cycle.frozen)],
    (cycle.frozen as typeof cycle & { cycle: unknown }).cycle === cycle,
    [device === root.device, queue === device.queue, limits.maxBufferSize],
    [Mode.Fast, Mode.Slow, Mode[0]],
    [, 1, ,],
    `a\r\n`,
  ]);
}

interface Counter {
  n: number;
  add(by?: number): Counter;
}

export function createState() {
  const vector = d.vec3f(1, 2, 3);
  const counter: Counter = {
    n: 1,
    add(this: Counter, by = this.n) {
      this.n += by;
      return this;
    },
  };
  // Without a semicolon, what marks the function and what tells its variable apart meet
  // oxfmt-ignore
  let compute = () => 1
  const get = runtime(() => [vector.x, counter.n, compute()]);
  compute = () => 2;
  {
    // oxlint-disable-next-line no-var
    var hoisted = 1;
  }
  hoisted = 5;
  function named(this: void) {
    return hoisted;
  }

  return {
    get,
    set: runtime((x: number) => {
      vector.x = x;
      counter.add().add(3);
      compute = () => x;
    }),
    named: runtime(named),
    namespaced: prune.runtime((name: keyof typeof math) => math[name](3)),
    self: runtime((f: unknown) => f === get),
  };
}

export function createNames(root: TgpuRoot) {
  const object = { a: 1 };
  const T = d.arrayOf(d.f32, 2);
  return {
    c: runtime((c: number) => root.unwrap(root.createBuffer(d.arrayOf(d.f32, c))).size),
    generated: runtime((__r0 = 1, __f0 = 2, __c = 3, __s0 = 4) => [
      object.a,
      T().length,
      __r0 + __f0 + __c + __s0,
    ]),
    // The app has variables of its own by these names
    globals: runtime(() => [Math.max(1, 2), typeof structuredClone, new Map([[1, 2]]).size]),
  };
}

export function createSchemas() {
  const Particle = d.struct({ pos: d.vec2f, alive: d.u32, trail: d.arrayOf(d.f32, 2) });
  const schemas = { Particle, Offset: d.vec2f };
  const v = d.vec4f(1, 2, 3, 4);
  const attempt = (fn: () => unknown) => {
    try {
      return fn();
    } catch {
      return 'threw';
    }
  };

  return {
    Particle,
    is: runtime((other: unknown) => other === Particle && schemas.Particle === Particle),
    copies: runtime(() => {
      const first = Particle({ pos: d.vec2f(1), alive: 1.5, trail: [1, 2] });
      const second = schemas.Particle(first);
      second.pos.x = 9;
      second.trail[0] = 9;
      return [[...first.pos], first.alive, first.trail, [...second.pos], second.trail];
    }),
    defaults: runtime(() => {
      const { pos, alive, trail } = Particle();
      return [[...pos], alive, trail];
    }),
    vectors: runtime(() => {
      const w = d.vec4f(v);
      const i = d.vec2i(1);
      w.x = 0.1;
      w.yz = w.zy;
      i.x = 3.7;
      i[1] = -2.5;
      const u = d.vec2u(1, 7);
      return [
        [...w],
        [...i],
        [...w.wzy, ...w.rg, w.a],
        [...w.add(1).mul(d.vec4f(2)).sub(3).div(2)],
        [...u.sub(2), ...u.mod(4), ...u.bitShiftLeft(d.vec2u(1))],
        [String(u), u.kind, JSON.stringify(u), Array.isArray(u), u.length],
        [d.vec2b(true, false), d.vec3b(true)].map((b) => [...b, b.kind]),
        [...d.vec3h(0.1), d.f16(0.1)],
        [...schemas.Offset(4)],
        attempt(() => d.vec3f(...([1, 2] as unknown as [number, number, number]))),
        attempt(() => d.vec2f(NaN)),
      ];
    }),
    scalars: runtime(() => [
      ...[-3.1, -1, 1e10, 1e10 + 0.5].map((x) => d.u32(x)),
      d.i32(-3.9),
      d.f32(true),
      d.f32(0.1),
      d.bool(2),
      d.bool(),
      d.f32(),
    ]),
  };
}

export function createOrder() {
  let x = 1;
  runtime.init(() => {
    x = 2;
  });
  const before = x;
  return runtime(() => [before, x]);
}
