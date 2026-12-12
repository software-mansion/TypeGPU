// `@babel/types` reads `process.env` while it loads, and workers have no `process`.
// Imported first by `compile.ts` so the global exists before Babel evaluates.
(globalThis as { process?: unknown }).process ??= { env: {} };
