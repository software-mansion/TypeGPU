# Task: resolve time regressed during the fix wave. Find where and win it back.

You work on TypeGPU's `ir-v2` branch, where the shader generator was ported to an intermediate representation (IR). The port
made `tgpu.resolve` much faster than the old string generator. Then came a wave of fixes and an acceptance phase, and nobody
measured time again. I measured today: about a third of the gain on a large module is gone and most of it on a small one.

`<scratch>` is
`/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-0ec59958-6e7340dc08233f12/5d18c1a3-73c3-4dd7-90ff-abf3c6f3d2e9/scratchpad/v2`.
The benchmark tools are in `<scratch>/size-speed/bench` (README beside them; the report of the task that wrote them is
`packages/typegpu/docs/ir-v2-notes/reports/size-speed.md`).

## The measurement

Interleaved timing of several builds in one Node process (`node <bench>/inter3.mjs <label> base v1 head0 pre`, medians, with
the paired change against `base`):

| Build | Particles (13 functions) | Procedural (255 functions) | Allocated per procedural resolve |
| --- | --- | --- | --- |
| `base`: the string generator, `f68ea99c7` | 0.287 ms | 11.28 ms | 26.4 MB |
| `v1`: the first IR port, `23b827333` | 0.172 ms (−39%) | 6.82 ms (−39%) | 15.4 MB |
| `head0`: this port after its ten packages, before the fix wave | 0.193 ms (−32%) | 6.27 ms (−44%) | 15.8 MB |
| `pre`: `ir-v2` at `e8c1bee0d`, today | 0.257 ms (−11%) | 7.42 ms (−33%) | 21.6 MB |

`wl/<name>/{particles,procedural}.mjs` are the workload bundles. Build one for a checkout with
`node <bench>/buildwl.mjs <repo> <name> --build` (it rebuilds `dist` in that checkout). `base`, `v1`, `head0` and `pre` exist.
`head0` was built from the commit the size-speed report names as its starting head.

A CPU profile of `pre` (`node <bench>/prof.mjs run pre procedural`, then `agg`), against the saved profile of `head0`
(`<bench>/results/prof-head0-procedural.txt`), by module, share of sampled time:

- `tgsl/gen/moduleResources.js`: not in the top 25 before, 6.2% now. It holds `reachableResources`, a walk over the finished
  roots that a fix task added so that binding numbers follow what the module reaches.
- `tgsl/gen/generator.js`: 2.3% before, 7.3% now (hoisting rule, operand capture, and since today a range check of every
  expression result).
- `wgsir/meta.js` (the generic child walker): 3.1% before, 4.2% now.
- The group "Resources": 3.0% before, 8.7% now.
- Allocation: 15.8 MB before, 21.6 MB now per resolve of 255 functions.

These are pointers. Verify them. Bisecting with `buildwl.mjs` on a few commits between the size-speed report's head and
today's is cheap (a build takes about 15 s, a timing about a minute).

## What to do

1. **Attribute.** A table of the commits or groups of commits that cost time, in ms and percent on both workloads and in
   allocated bytes, on Node. Check the two largest also on Bun (`bun <bench>/inter3.mjs ...`).
2. **Win it back** without changing what is generated. Ideas to test, in the order I would try them:
   - `reachableResources` walks every node of every root on every resolve. What it needs is which resource nodes each root
     reaches. The flattener's discovery already walks every root once. Generation knows, per function, which effects it
     recorded. One of them can answer the question without a second walk, or the walk can be cached per function node (nodes
     are immutable and functions are memoized).
   - Work in the generator that runs for every expression and almost never finds anything (a check per result, a capture
     list per operand): do it lazily, only when a later operand actually hoists, or only for the node kinds it can apply to.
   - Closures and arrays allocated per expression in `Generator.after`, `ordered`, `inMemberOrder`, `withDestination`.
   - Anything else the profile shows. `<bench>/phases.mjs` splits a resolve into generation, discovery, naming and printing.
3. **Target:** `procedural` and `particles` within 5% of `head0` on Node, allocation within 10%. If a part of the regression
   is the price of a correctness rule and cannot be had cheaper, say which rule and what it costs.

## What must hold

- **Output is byte-identical.** Capture the corpus before and after and `diff -r`:
  ```
  tool=packages/typegpu-testing-utility/wgsl-equiv
  SHADER_CORPUS=<new empty dir> SHADER_CORPUS_CONTINUE=1 timeout 900 node_modules/.bin/vitest run \
    --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
  ```
  Ten records use random names (`names: 'random'` in `rawFn.test.ts` and `targetOptions.test.ts`). Two earlier tasks seeded
  `Math.random` for those to make captures repeatable: `packages/typegpu/docs/ir-v2-notes/reports/final-gates.md` and
  `size-2.md` say how.
- The unit suite: `timeout 900 node_modules/.bin/vitest run --project='!browser'`. On `e8c1bee0d` exactly seven tests fail,
  all in files named `review-d.*.test.ts` (hoisting, copies, JS, GL). Another task is fixing them. The failing set must be
  the same seven or fewer, by name.
- `tsc --noEmit -p packages/typegpu` clean, `pnpm run test:style` and `pnpm run test:circular-deps` clean (run the scripts'
  command lines from the root `package.json` if `pnpm run` misbehaves in your checkout).
- Bundle size (`node <bench>/bundle-size.mjs "$PWD" --label <name>`): the default resolve path grows by at most 150 B brotli
  per bundler, the data entry by 0. Smaller is welcome.
- The IR validator runs on every module in tests. It must still see every module.

## Working rules

- Branch `ir-v2-speed-2` from your checkout's HEAD. Commit locally, one commit per change that has a measured effect, with the
  numbers in the commit message. Never push. Never open a PR or an issue.
- One other task runs in the same local repository: `ir-v2-fix-d-places`. It changes `Generator.after` and operand capture in
  `tgsl/gen/generator.ts`, `tgsl/gen/statements.ts`, `tgsl/forOfUtils.ts` and `wgsir/passes/pointers.ts`. **Start with
  `moduleResources` and the per-expression checks, and leave the hoisting code for last.** When `ir-v2` moves, merge it
  (`git -c rerere.enabled=false merge ir-v2`), and merge once more before you report. Measure again on the merged head.
- Measure on a quiet machine as far as you can: run timings one at a time, never beside a test run of your own. Other tasks
  load the machine. The paired percentage against `base` in one process is what counts, repeat it three times.
- Wrap test runs in `timeout`. Use the binaries in `node_modules/.bin`.
- Do the work yourself. Start no subagents.

## Report

`<scratch>/final/speed-2/REPORT.md`, short direct sentences: the attribution table, each change with its measured effect on
both workloads and on allocation, final numbers of `base`, `v1`, `head0` and your head on Node and on Bun (three runs each),
the proof that output did not change, the checks above, the size numbers, what is left and why, and what a time budget per
task should have been.
