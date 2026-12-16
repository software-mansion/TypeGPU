import { d, std, tgpu } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { resolveGlslMapKernel } from '../../src/glOptions.ts';
import { it } from '../utils/extendedTest.ts';
import { writeFileSync } from 'node:fs';

it('x', ({ gl }) => {
  const root = initWithGL({ gl });
  const out = root.createMutable(d.arrayOf(d.f32, 64));
  const other = root.createMutable(d.arrayOf(d.f32, 64));
  const counter = root.createMutable(d.arrayOf(d.atomic(d.u32), 4));
  const single = root.createMutable(d.f32);
  const S = d.struct({ a: d.f32 });
  const structs = root.createMutable(d.arrayOf(S, 64));
  const shared = tgpu.workgroupVar(d.arrayOf(d.f32, 64));
  const kernels: Record<string, (...a: any[]) => void> = {
    offset: ({ gid }) => { 'use gpu'; out.$[gid.x + 1] = 1; },
    readOther: ({ gid }) => { 'use gpu'; out.$[gid.x] = out.$[0] as number; },
    atomic: ({ gid }) => { 'use gpu'; std.atomicAdd(counter.$[0] as any, 1); out.$[gid.x] = 1; },
    barrier: ({ gid }) => { 'use gpu'; std.workgroupBarrier(); out.$[gid.x] = 1; },
    workgroup: ({ gid }) => { 'use gpu'; shared.$[0] = 1; out.$[gid.x] = shared.$[0] as number; },
    two: ({ gid }) => { 'use gpu'; out.$[gid.x] = 1; other.$[gid.x] = 2; },
    nonArray: ({ gid }) => { 'use gpu'; single.$ = d.f32(gid.x); },
    struct: ({ gid }) => { 'use gpu'; structs.$[gid.x] = S({ a: 1 }); },
    none: ({ gid }) => { 'use gpu'; const x = gid.x; },
    yIndex: ({ gid }) => { 'use gpu'; out.$[gid.y] = 1; },
  };
  const lines: string[] = [];
  for (const [name, body] of Object.entries(kernels)) {
    const main = tgpu.computeFn({ in: { gid: d.builtin.globalInvocationId }, workgroupSize: [64] })(body as any);
    try { resolveGlslMapKernel([main]); lines.push(`${name}: OK`); } catch (e) { lines.push(`${name}: ${(e as Error).message}`); }
  }
  writeFileSync('/private/tmp/claude-502/out.txt', lines.join('\n'));
});
