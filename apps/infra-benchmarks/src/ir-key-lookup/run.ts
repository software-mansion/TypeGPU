// Runs every (runtime, bench, variant) combination in a fresh process, interleaving variants
// and rotating their order every round, then prints the median of each metric.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROUNDS = Number(process.env.ROUNDS ?? 8);
const RUNTIMES = (process.env.RUNTIMES ?? 'node,bun').split(',');
const VARIANTS = ['str', 'sym', 'symconst'];
const METRICS: Record<string, string[]> = {
  benchResolve: ['resolveMsMedian'],
  benchTrace: ['nsPerLookup'],
  benchMono: ['nsVec3fMono', 'nsStructMono'],
  benchCold: ['usPerStructPair'],
};

const runOne = join(import.meta.dirname, 'runOne.mjs');
const samples = new Map<string, number[]>();

for (let round = 0; round < ROUNDS; round++) {
  const variants = VARIANTS.map((_, i) => VARIANTS[(i + round) % VARIANTS.length] as string);
  for (const runtime of RUNTIMES) {
    for (const bench of Object.keys(METRICS)) {
      for (const variant of variants) {
        const result = JSON.parse(
          execFileSync(runtime, [runOne, variant, bench], { encoding: 'utf8' }),
        );
        for (const metric of METRICS[bench] ?? []) {
          const key = `${runtime}|${metric}|${variant}`;
          samples.set(key, [...(samples.get(key) ?? []), result[metric]]);
        }
      }
    }
  }
  console.error(`round ${round + 1}/${ROUNDS} done`);
}

const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;

for (const runtime of RUNTIMES) {
  console.log(`\n${runtime}`);
  for (const metric of Object.values(METRICS).flat()) {
    const cells = VARIANTS.map((variant) => {
      const xs = samples.get(`${runtime}|${metric}|${variant}`) ?? [];
      return `${variant} ${median(xs).toFixed(3)} [${Math.min(...xs).toFixed(3)}-${Math.max(...xs).toFixed(3)}]`;
    });
    console.log(`  ${metric.padEnd(16)} ${cells.join('  |  ')}`);
  }
}
