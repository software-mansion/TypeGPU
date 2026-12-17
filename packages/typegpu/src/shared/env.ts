/// <reference types="node" />

/**
 * This can be used to branch functionality between "dev" and "prod" modes, so that our
 * library can omit doing unnecessary work once it's out in the wild.
 *
 * Import it through `#env`, never directly. The `imports` field in package.json resolves
 * `#env` to `env.dev.ts` or `env.prod.ts` when the bundler sets the `development` or
 * `production` condition (Vite, webpack, Rspack, Parcel, Rollup's node-resolve, ...).
 * This file is the fallback for everything else (Metro, esbuild, Node.js, ...).
 *
 * `true` when running in development or in tests, since tests should exercise the same
 * checks and warnings that developers see.
 *
 * Even though the value of this constant uses Node.js specific APIs, pretty much every
 * bundler replaces `process.env.NODE_ENV` with either `development` or `production`
 */
export const DEV = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
