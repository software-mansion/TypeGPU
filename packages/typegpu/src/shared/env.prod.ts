import type * as tinyest from 'tinyest';

/**
 * Resolved through `#env` under the `production` condition. See `env.ts`.
 */
export const DEV = false;

// Tseynit is left out of production bundles, at the cost of vaguer messages.
export const stringifyNode = (_node: tinyest.AnyNode): string => '…';
export const stringifyObjectProperty = (_property: tinyest.ObjectProperty): string => '…';
