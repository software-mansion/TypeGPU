# IR validation in Vitest

Local branch `ir-v2-validator`, head `dded999b0`. Base `9680ae819` includes the documentation update since checkout. Nothing pushed.

## Coverage and fixes

Each Vitest project registers the setup file from `typegpu-testing-utility/config`. Source tests use `packages/typegpu/tests/validateModule.ts`. It imports just the hook and validator. Built tests use `packages/typegpu-testing-utility/src/validateModule.ts` through the package alias. Importing the whole internal API during source setup preloaded the schema layout cache before its mock was installed. Direct imports fixed that.

A temporary wrapper counted calls and rethrew every error, including errors inside expected-throw tests. The final audit (`audit3.jsonl`) registered once in each of 395 files. These include 262 TypeGPU files, 69 other package files and 64 docs examples. 240 files generated 2,864 modules, including 223 from the examples. By target there were 2,406 WGSL, 343 GLSL, 113 JS and 2 custom. Zero rejections. The separate browser benchmark and GPU project also have setup files. They were outside the requested run.

The earlier list was stale. None of its rejections remained. The first audit found three rejections of one kind in Three.js. Both vertex varying tests (WebGPU and WebGL) and the storage write test hit “only a variable, or a part of one, can be assigned”. The validator treated every raw expression as a value. The generator kept the host's origin only in function scope, so a finished module could not distinguish a reference from a value. An alias could also get a function pointer for storage memory.

Raw references now keep their declared address space and access mode through local binding. The validator checks the pair and uses it for assignments and address-taking. Values and read-only references still reject writes. The generator uses the same information for pointer types. Added validator and generator regressions. No exceptions or snapshot updates.

All 48 C1 outcomes matched with the setup file empty and enabled (`off.json`, `on.json`). F37 and F43 passed in both. `fnCore.ts` rejects zero workgroup dimensions. `propertyOf` in `tgsl/gen/functions.ts` rejects `z` on a two-component vector before emitting a swizzle.

## Production bundles

`bundle-size.mjs` ran three repetitions per revision. The preload in `save-bundles.mjs` copied the emitted bytes before cleanup. All runs had identical sizes per revision. No matches in any of the twelve files for `Invalid IR`, `assertValidModule`, `is not in scope here`, `a swizzle can only be assigned`, `a workgroup size is at least`, the raw reference diagnostic or the assignment diagnostic.

| Bundler | Entry | Minified before | After | Brotli before | After | Brotli change |
|---|---|---:|---:|---:|---:|---:|
| esbuild | resolve | 334496 | 334582 | 89930 | 89963 | +33 |
| esbuild | data | 64543 | 64543 | 17596 | 17596 | 0 |
| esbuild | all | 380045 | 380131 | 101307 | 101323 | +16 |
| Rolldown | resolve | 213454 | 213498 | 59702 | 59701 | -1 |
| Rolldown | data | 61802 | 61802 | 16448 | 16448 | 0 |
| Rolldown | all | 374522 | 374608 | 97193 | 97299 | +106 |

The resolve path stays within the 100-byte Brotli budget. It includes the raw reference metadata, pointer typing and updated tuple layout.

## Checks and hurdles

- The final corpus capture passed all 395 files. `compare.ts` exited 1 as expected for differences from the old generator. `check.py --list` exited **0**. 1,238 identical, 900 equivalent, 416 canonical, 744 already accepted and 301 added. Zero unexplained. No ledger changes. See `compare-final.json` and `check-final.log`.
- A separate byte check against the prior IR capture at `corpus-4/82d2c5f59` found 3,489 matching keys. The only ten text differences were randomized name suffixes. See `bytes-final.log`.
- TypeGPU type checking and lint and format checks on all 28 changed TypeScript files passed. The testing utility's separate type check still reports pre-existing TS7053 at `wgsl-equiv/types.ts:154` (indexing `false | Node[]`). The separate gates branch has the fix.
- This checkout already had the requested branch but no dependencies. The locked install required access outside the sandbox. The baseline suite included the docs examples. Vitest counted 5,160 passed plus an expected failure (C1 F12), two skips and a todo.
- High load produced intermittent JIT probe and probability example timeouts, including before edits. The flattener's wall-clock ratio test also failed intermittently in the first capture and an overlapping timing run. It measures flattening hand-built modules. All passed on rerun with no changes to tests or timeouts.

## Test time

Three consecutive runs of `timeout 900 node_modules/.bin/vitest run --project='!browser'` per revision, without a concurrent comparison.

| Revision | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| Before, warm1–3.log | 24.41 s | 41.15 s | 28.09 s | 28.09 s |
| After, timed1–3.log | 33.44 s | 24.17 s | 24.92 s | 24.92 s |

The median fell 3.17 s. The variation is too large to infer a speedup or isolate a small cost. The first after run failed only the flattener timing ratio. The next two passed all 395 files with 5,162 passes, one expected failure, two skips and one todo. An earlier set overlapping comparison took 37.93, 37.54 and 34.88 s.

Final merge of `ir-v2` at `9680ae819` was already up to date. The working tree is clean.
