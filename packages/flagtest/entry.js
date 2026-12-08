import { tgpu } from '../typegpu/dist/index.js';
const root = await tgpu.init();
console.log(root.device);
