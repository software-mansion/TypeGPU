// oxlint-disable typescript/no-explicit-any, no-sparse-arrays, eqeqeq, no-self-compare, no-fallthrough, default-case, no-unsafe-finally -- semantics are the point
// An app that is all runtime functions, for hosts in other languages to run as a whole
import { d, type TgpuRoot } from 'typegpu';
import { runtime } from '@typegpu/prune';
import { createBlur } from '../blur/lib.ts';
import { createCounter, makeNode, table } from '../semantics/lib.ts';

export default (root: TgpuRoot) => {
  const blur = createBlur({ root, radius: 20 });
  const first = createCounter(10);
  const second = createCounter(20);
  const node = makeNode('a');

  const Particle = d.struct({ pos: d.vec3f, id: d.u32, trail: d.arrayOf(d.vec2f, 2) });
  const particles = root.createBuffer(d.arrayOf(Particle, 2), [
    { pos: d.vec3f(1, 2, 3), id: 7, trail: [d.vec2f(1), d.vec2f(2)] },
    { pos: d.vec3f(4, 5, 6), id: 8, trail: [d.vec2f(3), d.vec2f(4)] },
  ]);
  const weights = new Float32Array([-0, 0.25, NaN]);
  const names = new Map<unknown, unknown>([
    ['one', { value: 1 }],
    [2, [1, 2]],
  ]);
  const order: string[] = [];

  const gpu = runtime(() => {
    const raw = (size: number) => root.device.createBuffer({ size, usage: 0x80 | 0x8 });
    blur.setStrength(0.5);
    const small = blur.forSize(100);
    const large = blur.forSize(1000);
    const results = [
      small.run(raw(400), raw(400)),
      large.run(raw(4000), raw(4000)),
      small.run(raw(400), raw(400)),
    ];
    small.destroy();

    const p = Particle({ pos: d.vec3f(0.1), id: 1.9, trail: [d.vec2f(), d.vec2f(1, 2)] });
    p.pos.x += 1;
    p.pos.yz = p.pos.add(1).zx;
    particles.write([p, Particle()]);
    const many = root.createBuffer(d.arrayOf(Particle, results.length));
    many.write(results.map((n) => Particle({ ...p, id: n })));
    return { results, stats: blur.stats, size: d.sizeOf(Particle), pos: [...p.pos], id: p.id };
  });

  const closures = runtime(() => {
    first.add();
    first.add();
    second.add();
    const fns: (() => number)[] = [];
    for (let i = 0; i < 3; i++) {
      fns.push(() => i++);
    }
    const [f0, f1] = fns as [() => number, () => number];
    return {
      counters: [first.get(), second.get()],
      loop: [f0(), f0(), f1()],
      cycle: node.self === node && node.children[0]?.parent === node,
      lookup: (['double', 'square'] as const).map((key) => table[key](3)),
    };
  });

  const values = runtime(() => {
    const u = undefined as any;
    const numbers = [0.1 + 0.2, 1e21, 1e-7, 123456789012345680000, -0, 1 / -0, 0 / 0, 5e-324, 100];
    const truthy = [0, -0, NaN, '', null, u, [], {}, '0', 1n, 0n].map((x) => (x ? 1 : 0));
    const list: any[] = [3, 1, 10, u, 2];
    list[7] = 'x';
    const object: any = { b: 1, 2: 'two', a: u, 1: 'one' };
    delete object.b;
    object.c ??= 3;
    object.c ||= 4;
    object.a &&= 5;
    const { c, z = c + 1, ...rest } = object;
    const [x, , y = 'default', ...others] = 'a\u{1f600}'.split('').concat('q') as string[];
    return {
      text: numbers.map((n) => `${n}`),
      truthy,
      math: [-7 % 3, 7 % -3, -7 / 2, 2 ** 10, 2 ** -1, 1 / 0, Math.round(-2.5), Math.round(2.5)],
      bits: [-1 >>> 0, 1 << 31, (2 ** 32) | 0, -5 >> 1, ~5.7, 5 & 3, 5 ^ 3, NaN | 0],
      minmax: [Math.max(), Math.min(1, NaN), Math.hypot(3, 4), Math.sign(-3), Math.trunc(-1.5)],
      loose: [
        null == u,
        null == (0 as any),
        '1' == (1 as any),
        Number('a') == Number('b'),
        ([1] as any) == 1,
      ],
      add: [
        '1' + 1,
        1 + (null as any),
        1 + u,
        [] + ({} as any),
        [1, [2, 3]] + '',
        true + (1 as any),
      ],
      types: [typeof u, typeof null, typeof 1n, typeof (() => 1), typeof [], typeof ''],
      compare: ['10' < '9', '10' < (9 as any), (null as any) >= 0, u >= (0 as any)],
      parse: [Number(''), Number(' 12 '), Number('1x'), Number(null), +true, parseInt('12px', 10)],
      list: [list.length, 5 in list, Object.keys(list).length, list.slice(0, 5).sort()],
      sorted: list.slice(0, 3).sort((a, b) => a - b),
      found: [list.indexOf(u), list.includes(u), [NaN].includes(NaN), [NaN].indexOf(NaN)],
      reduced: list.reduce((sum: string, item) => sum + String(item), ''),
      keys: Object.keys(object),
      rest,
      z,
      taken: [x, y, others],
      emoji: ['\u{1f600}'.length, [...'\u{1f600}'].length, '\u{1f600}'.charCodeAt(1)],
      weights: [...weights].map((w) => Object.is(w, -0) || w),
      names: [names.size, [...names.keys()], (names.get(2) as number[]).length, names.has('2')],
      big: String(2n ** 70n + 1n),
      fixed: [(1.005).toFixed(2), (255).toString(16), (1234.5).toFixed(0)],
      optional: [u?.a.b.c(), u?.[0], object.nope?.(), (names.get('one') as any)?.value],
    };
  });

  const control = runtime(() => {
    const log: unknown[] = [];
    const attempt = (n: number) => {
      try {
        log.push(`try ${n}`);
        if (n === 1) throw new Error('one');
        if (n === 2) return 'returned';
        (undefined as any).nope;
      } catch (error) {
        log.push(error instanceof TypeError ? 'type error' : (error as Error).message);
        return 'caught';
      } finally {
        log.push('finally');
      }
      return 'end';
    };
    log.push(attempt(1), attempt(2), attempt(3));
    for (const n of [0, 1, 2, 3]) {
      if (n === 1) continue;
      switch (n) {
        case 0:
          log.push('zero');
        case 5:
          log.push('fell');
          break;
        default:
          log.push(n);
      }
      if (n === 2) break;
    }
    let i = 0;
    do {
      i += 2;
    } while (i < 5);
    for (const key in { a: 1, b: 2 }) log.push(key);
    const self = {
      n: 1,
      get double() {
        return (this as { n: number }).n * 2;
      },
      add(this: any, by = this.n) {
        this.n += by;
        return this;
      },
    };
    log.push(i, self.add().add(3).double, hoisted());
    function hoisted() {
      return 'hoisted';
    }
    return log;
  });

  const asynchronous = runtime(async () => {
    const step = async (name: string, fail = false) => {
      order.push(`${name} start`);
      await null;
      order.push(`${name} end`);
      if (fail) throw new Error(name);
      return name;
    };
    const all = Promise.all([step('a'), step('b')]);
    order.push('sync');
    const results = await all;
    let caught = '';
    try {
      await step('c', true);
    } catch (error) {
      caught = (error as Error).message;
    }
    const chained = await Promise.resolve(1)
      .then((n) => step(`d${n}`))
      .finally(() => order.push('finally'));
    // How many jobs a promise takes is seen by whatever else is waiting
    const race: string[] = [];
    const after = async (name: string, promise: unknown) => {
      await promise;
      race.push(name);
    };
    const ticks = async () => {
      for (let i = 0; i < 8; i++) {
        await null;
        race.push(`tick ${i}`);
      }
    };
    await Promise.all([
      after('returned promise', (async () => Promise.resolve(1))()),
      after('value', 1),
      after(
        'then',
        Promise.resolve(1).then(() => Promise.resolve(2)),
      ),
      ticks(),
    ]);
    return [results, caught, chained, order, race];
  });

  return {
    main: runtime(async () => ({
      gpu: gpu(),
      closures: closures(),
      values: values(),
      control: control(),
      asynchronous: await asynchronous(),
    })),
  };
};
