/**
 * Import these through `#env`, never directly. The `imports` field in package.json resolves
 * `#env` to `env.dev.ts` or `env.prod.ts` when the bundler sets the `development` or
 * `production` condition (Vite, webpack, Rspack, Parcel, Rollup's node-resolve, ...).
 * This file is the fallback for everything else (Metro, esbuild, Node.js, ...), and picks
 * between the two based on `process.env.NODE_ENV`.
 *
 * It only re-exports, so that `DEV` stays in a module of its own. esbuild only inlines
 * a constant from another module if that module holds nothing but constants, and without
 * inlining, it keeps every `if (DEV)` branch in production bundles.
 */
export { DEV } from './nodeEnv.ts';
export { stringifyNode, stringifyObjectProperty } from './nodeEnvStringify.ts';
