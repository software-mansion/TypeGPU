import type * as tinyest from 'tinyest';
import * as tseynit from './tseynit.ts';

// Tseynit is only used to quote user code in error messages, so we leave it
// out of production bundles, at the cost of vaguer messages.
//
// This is the same check as `DEV` in './env.ts', but written out in place.
// Bundlers like rolldown and esbuild don't fold a constant imported from
// another module before tree-shaking, so importing `DEV` would keep tseynit in.
// The 'production bundle' test makes sure it stays out.
const omit = (): string => '…';

export const stringifyNode: (node: tinyest.AnyNode) => string =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'
    ? tseynit.stringifyNode
    : omit;

export const stringifyObjectProperty: (property: tinyest.ObjectProperty) => string =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'
    ? tseynit.stringifyObjectProperty
    : omit;
