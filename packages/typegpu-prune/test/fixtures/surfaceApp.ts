import { tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { serializeDataSchema } from 'typegpu/~internal';
import { createSurface } from './surface.ts';

const surface = precompile((root) => createSurface(root));
const root = await tgpu.init();

export const result = surface(root);
export const again = surface(root);
export const describe = serializeDataSchema;

root.unwrap(result.layout);
root.unwrap(result.group);
root.unwrap(result.indices);
result.scale.write(3);
