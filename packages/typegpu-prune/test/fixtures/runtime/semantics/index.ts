// oxlint-disable typescript/no-explicit-any -- the types are beside the point
// The semantics of closures that have to survive precompiling
import { d, runtime, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { halves } from './helpers.ts';
import { createCounter, defaults, makeNode, table } from './lib.ts';

const app = precompile((root) => {
  // Scopes entered twice have variables of their own
  const first = createCounter(10);
  const second = createCounter(20);

  // Functions from different calls share what they closed over
  const log: string[] = [];
  const push = runtime((text: string) => log.push(text));
  const all = runtime(() => log);

  // Cycles, between objects and between functions
  const node = makeNode('a');
  const even = runtime((n: number): boolean => (n === 0 ? true : odd(n - 1)));
  const odd = runtime((n: number): boolean => (n === 0 ? false : even(n - 1)));

  // Shadowing, and names the output uses itself
  const c = 5;
  const __f0 = 7;
  const x = 1;
  const shadow = runtime((input: number) => {
    const before = x + input;
    {
      const x = 100;
      const c2 = [1, 2].map((x) => x * c);
      return [before, x, __f0, ...c2];
    }
  });

  const weights = new Float32Array([0.5, 0.25]);
  const names = new Map([['one', { value: 1 }]]);
  const seen = new Set([3, 4]);
  const offset = d.vec3f(1, 2, 3);
  const negative = -4;

  const modern = runtime(
    async (
      { a = 1, b: { c: deep } = { c: 2 }, ...rest }: Record<string, any> = {},
      ...more: number[]
    ) => {
      const out: unknown[] = [];
      for (const [i, w] of weights.entries()) out.push(i * w);
      for (let i = 0, j = 10; i < j; i += 4, j--) out.push([i, j]);
      const missing = (rest as any).nope?.deeper.still?.(1);
      try {
        if (a) throw new Error(`boom ${a} \${} \``);
      } catch (error) {
        out.push((error as Error).message);
      } finally {
        out.push(await Promise.resolve(deep ?? 'none'));
      }
      switch (more.length) {
        case 0:
          out.push('zero');
          break;
        default:
          out.push('many');
      }
      out.push(
        missing,
        2 ** -negative,
        (-2) ** 2,
        typeof missing,
        /b(o+)m/.exec('boom')?.[1],
        10n ** 3n,
      );
      out.push(names.get('one')?.value, [...seen], offset.x + offset.z, offset.length);
      const { x, y } = d.vec2f(3);
      out.push(
        x,
        y,
        d.u32(3.7),
        !(a in {}),
        {
          get lazy() {
            return out.length;
          },
        }.lazy,
      );
      return out;
    },
  );

  // One vector, whichever function uses it
  const origin = d.vec3f(1, 2, 3);
  const move = runtime((x: number) => {
    origin.x = x;
  });
  const swizzled = runtime(() => {
    const { xy, zyx, x, r, kind } = origin;
    const copy = origin.xy;
    copy.x = 50;
    return [[...xy], [...zyx], x, r, kind, xy.kind, [...copy.yx]];
  });

  return {
    move,
    swizzled,
    first,
    second,
    push,
    all,
    node,
    even,
    shadow,
    modern,
    lookup: runtime((key: keyof typeof table) => table[key](2)),
    halves: runtime((...values: number[]) => halves(values)),
    defaults,
    buffer: root.createBuffer(d.f32),
  };
});

const gpu = app(await tgpu.init());
gpu.first.add();
gpu.first.add();
gpu.second.add();
gpu.push('a');
gpu.push('b');
gpu.move(9);
const destroyed = [gpu.buffer.destroyed];
gpu.buffer.write(1);
gpu.buffer.destroy();
destroyed.push(gpu.buffer.destroyed);
try {
  gpu.buffer.write(2);
} catch (error) {
  destroyed.push((error as Error).message.length > 0);
}

(globalThis as { result?: unknown }).result = {
  counters: [gpu.first.get(), gpu.second.get()],
  log: gpu.all(),
  cycle: [gpu.node.self === gpu.node, gpu.node.name, gpu.node.children[0]?.parent === gpu.node],
  recursion: [gpu.even(10), gpu.even(7)],
  shadow: gpu.shadow(1),
  modern: await gpu.modern(),
  modernArgs: await gpu.modern({ a: 0, b: { c: null } }, 1),
  lookup: [gpu.lookup('double'), gpu.lookup('square')],
  defaults: gpu.defaults,
  halves: gpu.halves(2, 3),
  swizzled: gpu.swizzled(),
  destroyed,
};
