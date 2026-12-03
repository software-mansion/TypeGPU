// Benchmarks reading a schema's IR node under the `'~wgsir'` string key vs a symbol key.
// The shader generator is a copy of `apps/resolution-time/procedural.ts`, and `__snipHook` is
// injected into `snip()` by `build.ts`, see `README.md`.
import { tgpu, d, std, type TgpuComptime } from 'typegpu';
import { nodeOf } from '../../../../packages/typegpu/src/wgsir/index.ts';
import { __snipHook } from '../../../../packages/typegpu/src/data/snippet.ts';

interface ProcGenConfig {
  mainBranching: number;
  branching: number;
  maxDepth: number;
  recurseProb: number;
  seed: number;
  samples?: number;
}

// default config
const SAMPLES = 50;
const config: ProcGenConfig & { samples: number } = {
  mainBranching: 2,
  branching: 2,
  maxDepth: 3,
  recurseProb: 0.77,
  seed: 0.1882 * 2 ** 32,
  samples: SAMPLES,
};

// simple stateful PRNG
// https://stackoverflow.com/questions/521295/seeding-the-random-number-generator-in-javascript
function splitmix32(seed: number) {
  return function (): number {
    seed |= 0;
    seed = (seed + 0x9e3779b9) | 0;
    let t = seed ^ (seed >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t = t ^ (t >>> 15);
    t = Math.imul(t, 0x735a2d97);
    return ((t = t ^ (t >>> 15)) >>> 0) / 4294967296;
  };
}

let rand = splitmix32(config.seed);

const state = tgpu.lazy(() => ({
  stackDepth: 0,
}));

const instructions: TgpuComptime<() => () => void>[] = [];
const LEAF_COUNT = 4;

const choice = tgpu.comptime((): number => {
  if (state.$.stackDepth == config.maxDepth - 1 || rand() > config.recurseProb) {
    state.$.stackDepth++;
    return Math.floor(rand() * LEAF_COUNT);
  }

  state.$.stackDepth++;
  return LEAF_COUNT + Math.floor(rand() * (instructions.length - LEAF_COUNT));
});

const popDepth = tgpu.comptime(() => {
  state.$.stackDepth--;
});

const range = tgpu.comptime((count: number) => {
  return Array.from({ length: count }, (_, i) => i);
});

const timeAccessor = tgpu.accessor(d.f32, 0);
const colorAccessor = tgpu.accessor(d.vec3f, d.vec3f(1, 0.5, 0.2));

const phaseSlot = tgpu.slot(d.vec2f(0.0, 1.57));
const tintSlot = tgpu.slot(d.vec3f(0.2, 0.8, 0.4));

const dataLayout = tgpu.bindGroupLayout({
  offset: { uniform: d.vec2f },
  scale: { uniform: d.f32 },
});

const Cell = d.struct({
  col: d.vec3f,
});

const cellsLayout = tgpu.bindGroupLayout({
  grid: { storage: d.arrayOf(d.arrayOf(Cell, 7), 7) },
});

const baseFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      let v = d.vec2f(0.5, 0.5);
      v += 0.1;

      popDepth();
    })
    .$name('baseFn');
});

const blendFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      const base = d.vec3f(0.2, 0.4, 0.8);
      const target = colorAccessor.$;
      const t = std.fract(timeAccessor.$);
      const blended = std.mix(base, target, t);
      const _luma = std.dot(blended, d.vec3f(0.299, 0.587, 0.114));

      popDepth();
    })
    .$name('blendFn');
});

const thresholdFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      const tint = tintSlot.$;
      const v = tint.xy;
      const len = std.length(v);
      const edge = std.smoothstep(0.2, 0.8, len);
      const _result = d.vec3f(tint.x * edge, tint.y * edge, tint.z);

      popDepth();
    })
    .$name('thresholdFn');
});

const filterFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      const xy = d.vec2u(7, 8);

      let _result = d.vec3f();
      for (const dy of tgpu.unroll([-1, 0, 1])) {
        for (const dx of tgpu.unroll([-1, 0, 1])) {
          // oxlint-disable-next-line typescript-eslint(no-non-null-assertion)
          _result += cellsLayout.$.grid[xy.x + dx]![xy.y + dy]!.col;
        }
      }

      popDepth();
    })
    .$name('filterFn');
});

const waveFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      let v = d.vec2f(0.3, 0.7);
      v = d.vec2f(std.sin(v.x * Math.PI), std.cos(v.y * Math.PI));
      const _energy = std.dot(v, v);

      for (const _i of tgpu.unroll(range(config.branching))) {
        // @ts-expect-error trust me
        instructions[choice()]()();
      }

      popDepth();
    })
    .$name('waveFn');
});

const accFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      const offset = dataLayout.$.offset;
      const scale = dataLayout.$.scale;
      let acc = d.vec2f();
      acc = d.vec2f(acc.x + offset.x * scale, acc.y + offset.y * scale);

      for (const _i of tgpu.unroll(range(config.branching))) {
        // @ts-expect-error trust me
        instructions[choice()]()();
      }

      popDepth();
    })
    .$name('accFn');
});

const rotateFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      const phase = phaseSlot.$;
      const angle = phase.x + timeAccessor.$ * phase.y;
      let v = d.vec2f(1, 0);
      const c = std.cos(angle);
      const s = std.sin(angle);
      v = d.vec2f(v.x * c - v.y * s, v.x * s + v.y * c);

      for (const _i of tgpu.unroll(range(config.branching))) {
        // @ts-expect-error trust me
        instructions[choice()]()();
      }

      popDepth();
    })
    .$name('rotateFn');
});

const spiralFn = tgpu.comptime(() => {
  return tgpu
    .fn(() => {
      'use gpu';

      const t = timeAccessor.$;
      const center = dataLayout.$.offset;
      const radius = 0.5 * std.sin(t * 2.0);
      const angle = t * Math.PI;
      const pos = d.vec2f(center.x + radius * std.cos(angle), center.y + radius * std.sin(angle));
      const _dist = std.length(pos);

      for (const _i of tgpu.unroll(range(config.branching))) {
        // @ts-expect-error trust me
        instructions[choice()]()();
      }

      popDepth();
    })
    .$name('spiralFn');
});

// leaves first, then recursive
instructions.push(baseFn, blendFn, thresholdFn, filterFn, waveFn, accFn, rotateFn, spiralFn);

const main = () => {
  'use gpu';

  for (const _i of tgpu.unroll(range(config.mainBranching))) {
    // @ts-expect-error trust me
    instructions[choice()]()();
  }
};

function resolveOnce(depth: number, seed: number) {
  Object.assign(config, { mainBranching: 2, branching: 2, maxDepth: depth, recurseProb: 1, seed });
  rand = splitmix32(seed);
  return tgpu.resolve([main]);
}

const now = () => performance.now();
function median(xs: number[]) {
  return xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? Number.NaN;
}

type Tuple = readonly [number, ...unknown[]];

export function benchResolve() {
  // warmup
  for (let i = 0; i < 30; i++) resolveOnce(5, 1234 + i);
  const times: number[] = [];
  let lookups = 0;
  for (let i = 0; i < 60; i++) {
    __snipHook.count = 0;
    const t0 = now();
    resolveOnce(5, 1234);
    times.push(now() - t0);
    lookups = __snipHook.count;
  }
  return { resolveMsMedian: median(times), lookupsPerResolve: lookups };
}

function collectTrace() {
  __snipHook.trace = [];
  resolveOnce(5, 1234);
  const trace = __snipHook.trace;
  __snipHook.trace = null;
  return trace;
}

export function benchTrace() {
  // Real dataTypes, in the order the generator produced them, after a few real resolves
  for (let i = 0; i < 10; i++) resolveOnce(5, 99 + i);
  const trace = collectTrace();
  const kinds = new Map<string, number>();
  for (const t of trace) {
    const k =
      typeof t === 'object' || typeof t === 'function'
        ? String((t as { type?: unknown }).type)
        : typeof t;
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  let acc = 0;
  const run = (reps: number) => {
    let a = 0;
    for (let r = 0; r < reps; r++) {
      for (let i = 0; i < trace.length; i++) {
        const n = nodeOf(trace[i]);
        a += typeof n === 'number' ? n : n === undefined ? 0 : (n as Tuple)[0];
      }
    }
    acc += a;
  };
  run(2000);
  const samples: number[] = [];
  const REPS = 2000;
  for (let s = 0; s < 15; s++) {
    const t0 = now();
    run(REPS);
    samples.push(((now() - t0) * 1e6) / (REPS * trace.length));
  }
  return {
    nsPerLookup: median(samples),
    traceLength: trace.length,
    kinds: Object.fromEntries(kinds),
    acc,
  };
}

export function benchMono() {
  const Boid = d.struct({ pos: d.vec3f, vel: d.vec3f });
  const vec3f = d.vec3f;
  nodeOf(Boid);
  let acc = 0;
  const runVec = (n: number) => {
    let a = 0;
    for (let i = 0; i < n; i++) a += (nodeOf(vec3f) as Tuple)[0];
    acc += a;
  };
  const runStruct = (n: number) => {
    let a = 0;
    for (let i = 0; i < n; i++) a += (nodeOf(Boid) as Tuple)[0];
    acc += a;
  };
  runVec(1e6);
  runStruct(1e6);
  const N = 2e7;
  const v: number[] = [],
    s: number[] = [];
  for (let k = 0; k < 9; k++) {
    let t0 = now();
    runVec(N);
    v.push(((now() - t0) * 1e6) / N);
    t0 = now();
    runStruct(N);
    s.push(((now() - t0) * 1e6) / N);
  }
  return { nsVec3fMono: median(v), nsStructMono: median(s), acc };
}

export function benchCold() {
  // Schema creation + first (lazy, caching) lookup, e.g. defining a bunch of structs
  const samples: number[] = [];
  let acc = 0;
  for (let k = 0; k < 15; k++) {
    const t0 = now();
    for (let i = 0; i < 2000; i++) {
      const Inner = d.struct({ a: d.vec3f, b: d.f32 }).$name('Inner');
      const Outer = d
        .struct({ x: Inner, y: d.arrayOf(Inner, 4), z: d.align(16, d.vec2f) })
        .$name('Outer');
      acc += (nodeOf(Outer) as Tuple)[0] + (nodeOf(Outer) as Tuple)[0];
    }
    samples.push(((now() - t0) * 1e3) / 2000);
  }
  return { usPerStructPair: median(samples), acc };
}
