import { precompile } from '@typegpu/prune';
import { createNames, createOrder, createSchemas, createState, createValues } from './lib.ts';

// Generated code goes where these are in scope
const Math = { max: () => 'wrong' };
const structuredClone = 'wrong';
class Map {
  size = 'wrong';
}
void [Math, structuredClone, Map];

export const app = precompile((root) => ({
  values: createValues(root),
  state: createState(),
  names: createNames(root),
  schemas: createSchemas(),
  order: createOrder(),
}));
