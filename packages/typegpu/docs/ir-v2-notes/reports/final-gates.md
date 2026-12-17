# Repository gates

`ir-v2-gates` at `bdc52d8fc8bb0224e4a23a951b205afd6830acfd`. Four local fixes from `9680ae819`. Merged `ir-v2` through `ccbef0f46`. This includes the validator and the review notes. The size branch and the review-D failing tests are still separate.

| Command | Result |
| --- | --- |
| `pnpm run test:types` | Passed across the workspace, including docs |
| `pnpm run test:style` | Passed both lint runs with zero warnings and both format checks |
| `pnpm run test:unit-and-attest` | 395 files passed, 5,162 passed, 1 expected failure, 2 skipped, 1 todo |
| `pnpm run test:built-unit-and-attest` | 339 files passed, 4,212 passed, 1 expected failure, 4 skipped, 1 todo. No duplicate library warnings |
| `pnpm run test:circular-deps` | Passed with zero import cycles |

The checkout needed an offline frozen install. Under load the probability docs example intermittently exceeded its five-second timeout on both source and built runs. It passed alone in 636 ms. Both suites passed individually at default concurrency before the validator merge. I used `VITEST_MAX_WORKERS=4 timeout 900 pnpm test` on the merged code. All five commands passed. No timeouts or assertions changed. The validator added two source tests and one built test.

## Changes

- `341cadeb5` fixes the WGSL tool's pointer inference. A failed guard produced `false` where the next line expected an optional array. It now produces `undefined`. The 228 focused checks and the verdict and record assertions pass.
- `84d39a144` clears the 25 warnings. It removes dead imports, redundant casts, an unused helper and the unreferenced router stub. It preserves the vertex-first sort and the intentional constant-folding test. The JavaScript compiler and execution tests explain why they use `new Function`. Three JSON ledgers needed formatting. Their parsed contents are unchanged.
- `089d56ec9` keeps the pre-port package aliases and the existing `tests/internal` exclusion. The TypeGPU project now resolves relative imports into its source tree to the matching compiled files in built mode. No tests moved or gained exclusions.
- `8bfc1c02f` separates binding visibility, the generic-function guard, schema concretization and copy handling. The generator dispatches for-of directly. Origin checks are shared. After the other seven cycles were gone, removing the numeric dependency exposed a direct `construct → callArguments → construct` cycle through `copyOf`. The schema change alone would leave it. The new copy module breaks both paths without dynamic imports or registration.

## Built failures

At `f68ea99c7`, the Vitest aliases covered package imports. The port's return inspector also imported private source modules by relative path. The failing log has 20 duplicate-version warnings. A temporary built test showed unequal `$gpuCallable` symbols. Reading a function's raw metadata through the helper left the built copy without metadata, and the built copy could not read a name set by the helper. The symbols are allocated per module and each copy has its own WeakMaps. The same probe passed all identity and name checks after the fix. No missing dist export surfaced. The testing utility already imported `typegpu/~internal` through the package aliases.

## Bundle bytes

The supplied benchmark ran three times per clean head. Each run gave the same sizes. The JSON files are `size-speed/bench/results/bundle-gates-{before,verified}.json` under the v2 scratch directory.

| Entry | Minified before → after | Brotli before → after | gzip before → after |
| --- | ---: | ---: | ---: |
| esbuild resolve | 334,496 → 334,298 | 89,930 → 90,055 | 107,001 → 107,195 |
| Rolldown resolve | 213,454 → 213,207 | 59,702 → 59,583 | 70,365 → 70,446 |
| esbuild data | 64,543 → 64,521 | 17,596 → 17,591 | 20,413 → 20,406 |
| Rolldown data | 61,802 → 61,774 | 16,448 → 16,476 | 19,084 → 19,081 |

Minified resolve fell by 198 and 247 bytes. With Brotli, esbuild grew by 125 bytes and Rolldown fell by 119 bytes. With gzip, resolve grew by 194 and 81 bytes. Before the validator merge both resolve bundles had also shrunk with Brotli (89,885 and 59,572 bytes at `8bfc1c02f`, label `gates-after`).

## Shader output

Both unseeded captures passed on the starting commit and on the four fixes before the validator merge. The brief's command leaves `Math.random()` unseeded. The direct diff found ten records out of 3,903 with different numeric suffixes, all using `names: 'random'` in `rawFn.test.ts` and `targetOptions.test.ts`.

I reran the full captures on the starting, pre-merge and final commits with the same temporary setup file added to the corpus config. It seeds Math.random at 117440512 before each test in those two files and restores it afterwards. No generator code or capture output was rewritten. All three runs passed. `diff -r seed-before seed-merged` returned 0 across 265 files, with 3,489 shader records and 414 describe records. SHA-256 over sorted relative paths and contents, each NUL-terminated, was `668c7bd4cbee1913d498162c2816b048cd024123ea369b6e75aa9a610c287d6c` on both.

Logs, both pairs of captures, seed setup and the hash script are in `/private/tmp/ir-v2-gates-fe9e90ce`. The temporary setup is outside the branch.
