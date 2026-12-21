/// <reference types="node" />

import type * as tinyest from 'tinyest';
import * as tseynit from './tseynit.ts';

/**
 * Quotes user code in error messages, for the `#env` fallback (see `env.ts`).
 * Tseynit is left out of production bundles, at the cost of vaguer messages.
 *
 * The condition is written out in place instead of reusing `DEV`. Bundlers like
 * rolldown and esbuild don't fold a constant from another module before tree-shaking,
 * so `DEV ? ... : ...` would keep tseynit in.
 * The 'production bundle' test makes sure it stays out.
 */
export const stringifyNode: (node: tinyest.AnyNode) => string =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'
    ? tseynit.stringifyNode
    : omitCode;

export const stringifyObjectProperty: (property: tinyest.ObjectProperty) => string =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'
    ? tseynit.stringifyObjectProperty
    : omitCode;

function omitCode(): string {
  return '…';
}
