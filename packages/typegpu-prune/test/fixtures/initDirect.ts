import { init } from '../../../typegpu/src/core/root/init.ts';
const root = await init();
console.log(root.device);
