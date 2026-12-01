// oxlint-disable typescript/no-explicit-any, typescript/no-non-null-assertion -- exploratory measurement script
/**
 * Attributes the minified bytes of a scenario's rolldown bundle to source files (via sourcemap).
 * Usage: node analyze.ts <scenario> [topN] [--json out.json]
 */
import { rolldown } from '../../node_modules/.pnpm/rolldown@1.2.14/node_modules/rolldown/dist/index.mjs';
import {
  TraceMap,
  eachMapping,
} from '../../node_modules/.pnpm/@jridgewell+trace-mapping@0.3.31/node_modules/@jridgewell/trace-mapping/dist/trace-mapping.mjs';
import rolldownPlugin from 'unplugin-typegpu/rolldown';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';

const name = process.argv[2] ?? 'buffersOnly';
const top = Number(process.argv[3] ?? 40);
const jsonIdx = process.argv.indexOf('--json');
const bundle = await rolldown({
  input: fileURLToPath(new URL(`./scenarios/${name}.ts`, import.meta.url)),
  plugins: [rolldownPlugin()],
  resolve: {
    alias: {
      tinyest: fileURLToPath(new URL('../../packages/tinyest/dist/index.js', import.meta.url)),
    },
  },
  platform: 'neutral',
});
const { output } = await bundle.generate({ minify: true, sourcemap: true, format: 'esm' });
const chunk = output[0] as any;
const code: string = chunk.code;
const map = new TraceMap(chunk.map.toString());
// line start offsets
const lineStarts = [0];
for (let i = 0; i < code.length; i++) if (code[i] === '\n') lineStarts.push(i + 1);
const segs: { off: number; src: string | null }[] = [];
eachMapping(map, (m: any) => {
  segs.push({ off: lineStarts[m.generatedLine - 1] + m.generatedColumn, src: m.source });
});
segs.sort((a, b) => a.off - b.off);
const bytes = new Map<string, number>();
for (let i = 0; i < segs.length; i++) {
  const end = i + 1 < segs.length ? segs[i + 1]!.off : code.length;
  const src = (segs[i]!.src ?? '(none)')
    .replace(/.*packages\/typegpu\/(dist|src)\//, '')
    .replace(/.*node_modules\/\.pnpm\/([^/]+)\/.*/, '$1');
  bytes.set(src, (bytes.get(src) ?? 0) + end - segs[i]!.off);
}
const rows = [...bytes].sort((a, b) => b[1] - a[1]);
console.log(`total ${code.length}`);
for (const [k, v] of rows.slice(0, top)) console.log(String(v).padStart(7), k);
if (jsonIdx > 0)
  fs.writeFileSync(process.argv[jsonIdx + 1]!, JSON.stringify(Object.fromEntries(rows), null, 1));
