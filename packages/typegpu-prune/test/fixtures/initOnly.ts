import { tgpu } from 'typegpu';
const root = await tgpu.init();
console.log(root.device);
