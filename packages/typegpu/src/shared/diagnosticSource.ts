import { NodeTypeCatalog as NODE } from 'tinyest';
import { DEV } from './env.ts';
import * as source from './tseynit.ts';

// Rolldown needs the local production check to drop the recursive printer before
// it inlines DEV. The full printer stays available through typegpu/~internal.
const showSource = process.env.NODE_ENV !== 'production' && DEV;

export const stringifyNode: typeof source.stringifyNode = showSource
  ? source.stringifyNode
  : /* @__NO_SIDE_EFFECTS__ */ (node) => {
      if (typeof node === 'string' || typeof node === 'boolean') return String(node);
      if (node[0] === NODE.identifier || node[0] === NODE.numericLiteral) return node[1];
      return '...';
    };

export const stringifyObjectProperty: typeof source.stringifyObjectProperty = showSource
  ? source.stringifyObjectProperty
  : ([key, , computed]) => (computed ? '[...]' : key);
