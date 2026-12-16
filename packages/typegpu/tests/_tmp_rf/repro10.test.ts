import { it } from 'vitest';
import tgpu, { d } from '../../src/index.js';

it('repro10', () => {
  const A = tgpu.const(d.f32, 1).$name('A');
  const reader = tgpu.fn([d.ptrStorage(d.buffer(6))], d.f32)((p) => {
    'use gpu';
    return A.$;
  }).$name('reader');
  const names = tgpu['~unstable'].namespace();
  try { tgpu.resolve([reader], { names }); } catch (e) { console.log('ERR', (e as Error).message.slice(0, 300)); }
  console.log(tgpu.resolve([reader], { names, enableExtensions: ['f16'] }));
});
