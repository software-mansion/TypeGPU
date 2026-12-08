import { d, tgpu } from 'typegpu';
const root = await tgpu.init();
const buf = root.createBuffer(d.arrayOf(d.f32, 4)).$usage('storage');
buf.write([1, 2, 3, 4]);
console.log(await buf.read());
