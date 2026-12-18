# Common rules of the `ir-v2-below` tasks

`<scratch>` is the scratch folder of the session that ran these tasks.
`<below>` is `<scratch>/below`. `<bench>` is `<scratch>/v2/size-speed/bench`. `<lean>` is `<scratch>/rebase/lean`.
`<main>` is `<scratch>/rebase/main`: a built checkout of `main` (`70edd1efe`), read-only, for comparing source.

## The goal

TypeGPU's branch `ir-v2-small` generates shaders through an intermediate representation (IR): the walk over a
`'use gpu'` function builds typed nodes (`packages/typegpu/src/tgsl/gen/*`), a flattening pass discovers, names and
orders declarations (`src/wgsir/flatten/shared.ts`), a printer writes WGSL (`src/wgsir/flatten/wgsl.ts`). Type rules
are in `src/wgsir/typing.ts`, typed calls in `src/core/function/callArguments.ts`, the raw WGSL reader in
`src/core/resolve/rawSource.ts`, `externals.ts` and `src/tgsl/gen/raw.ts`, entry IO in `src/tgsl/gen/entry.ts`, the
context in `src/resolutionCtx.ts`.

The maintainer's words: "I am sure that the WGSIR architecture can lead to a simplification and reduction of actual
code that TypeGPU has and ships to the users, make it happen", and now: "keep pushing until we go below main's bundle
size". It is not there:

| Rolldown production, bytes | App minified | App brotli | Resolve minified | Resolve brotli |
| --- | ---: | ---: | ---: | ---: |
| `main` `70edd1efe` | 277,201 | 66,688 | 176,221 | 43,333 |
| `ir-v2-small` `fe2c9d06f` (your start) | 286,273 | 77,072 | 152,727 | 46,261 |

The app is a typical one (root, a render and a compute pipeline, buffers, a texture, three `'use gpu'` entry
functions, no WGSL strings); it is the number that counts. Brotli follows the count of distinct pieces of logic, not
bytes: `main`'s bundle has 110,200 code tokens, this branch's 125,817.

Read first, all under `packages/typegpu/docs/ir-v2-notes/`: the last two sections of `journal.md` ("What each
behaviour costs, and where the rest is" and "The lean tasks: what one round of 'no decision needed' is worth"),
`reports/cost-front.md` and `reports/cost-back.md` (every behaviour this branch has and `main` lacks, with its price
and a patch that maps its lines), and `reports/lean-*.md` plus `reports/sweep.md` (what the last round did, what it
tried that did not pay). Do not repeat what those reports say failed unless you have a new angle.

Module-by-module comparison with `main` for the app bundle: `<below>/modules-main-vs-head.txt` (columns: bytes in
`main`, bytes here, difference; then the same for brotli attributed by leaving the module out). It comes from the
unminified bundle and **overstates** modules that hold unused pure constants, so confirm anything it suggests in the
minified bundle.

## What you may do

1. **Make one thing do the job of two**, anywhere in the package. There are no lanes this time: every file is in
   scope. The last round worked in lanes and could not merge duplicates that crossed them.
2. **Remove what a bundle carries and cannot use.** Code kept alive only by a call the bundler cannot prove pure, a
   class method no caller of a typical app reaches, a table whose entries are only read in development, a module-level
   constant built eagerly.
3. **Implement a behaviour more cheaply.** Same accepted programs, same output, less code.
4. **Checks and diagnostics that only matter while developing go behind `DEV`** (`src/shared/env.ts`), under the rule
   of the last round: a check that only rejects may be `DEV`-only when the invalid program still fails loudly without
   it (a later TypeGPU error, or WGSL that Naga 30.0.1 rejects; confirm it). If without the check the program would
   become a valid shader that does something else, the check stays. Code that only words an error may be `DEV`-only
   when production still throws at that point.

You may **not** change what a valid program generates, drop a behaviour, change a public API or type, or make a
development-mode message less specific. Something you think is not worth its bytes goes into the report under "For the
maintainer to decide", priced.

Another task removes four behaviours in parallel (`refersToLocalConst` and `inferredFromPeer`; `$writesArgument`,
`markMutated`, `rootIdentifier` in `calls.ts`, `isNamedPlace` in `forOfUtils.ts`; `structNamesOf`, `schemaReadProbe`,
`Module.structNames`; `Module.namePriority`). Do not touch those lines. A second structural task runs beside you with
a different brief; keep each commit small and focused so that merges are easy.

## What must hold after every commit

1. **Generated output is byte-identical.** Baseline capture: `<lean>/print/before` (283 files). From the root of your
   checkout: `sh <below>/capture.sh <your folder>/<name>` (seeds `Math.random`, writes the corpus and `<name>.log`,
   cleans up), then `diff -r <lean>/print/before <your folder>/<name>` must print nothing.
2. **The suite, development mode.** `timeout 900 node_modules/.bin/vitest run --project='!browser'`: 5,406 passed,
   0 failed, 1 expected fail. Messages asserted by tests stay as they are. One test is timing-sensitive under load
   (`tests/internal/wgsirFlattenState.test.ts`, "names 5,000 locals ..."): rerun it alone before calling it a failure.
3. **The suite, production mode.** `NODE_ENV=production timeout 900 node_modules/.bin/vitest run --project='!browser'`
   makes `DEV` false. Known failures: `<lean>/prod-base-failures.txt` (129) plus `<lean>/integ/prod-new.txt` (115).
   Every other test that fails must expect an error or a warning you moved behind `DEV`. No test that compares
   generated code may be among them. List the new ones in your report. Do not edit tests to make this run pass.
4. `pnpm run test:types`, `pnpm run test:style`, `pnpm run test:circular-deps` clean.
5. **Sizes.** `node <bench>/appsize.mjs "$PWD" --label <name>` and `node <bench>/bundle-size.mjs "$PWD" --label
   <name>` (resolve, data only, all exports). Both rebuild `dist`: run them one at a time, never beside a test run.
   Brotli moves by about ±50 B between builds of the same code. Bundles land in `<bench>/../bundles/<name>/`
   (`rolldown-app.mjs` minified, `rolldown-app.plain.mjs` unminified with `//#region` markers per module).
   Per function: `node <scratch>/rebase/tools/fnsizes.mjs <ts> <esbuild> <plain bundle> [minBytes]` with
   `<ts>` = `$PWD/node_modules/.pnpm/tsover@6.0.2/node_modules/tsover/lib/typescript.js` and `<esbuild>` =
   `$PWD/node_modules/.pnpm/esbuild@0.25.12/node_modules/esbuild/lib/main.js` (absolute paths are required).
   Per module with brotli attribution: `node <below>/loo.mjs <esbuild> <plain bundle> out.json`, then
   `node <below>/cmp.mjs <below>/loo-main.json out.json 100`. Per kind of token:
   `node <scratch>/rebase/tools/density.mjs <ts> <minified bundle>`.
6. **Resolve time does not get worse.** `node <bench>/buildwl.mjs "$PWD" <name> --build`, then
   `node <bench>/inter3.mjs <label> final <name>` once at the end (README in `<bench>`). A repeatable change above 2% is
   a finding.
7. **Other consumers keep working**: the linker (`core/resolve/link.ts`), the parser (`wgsir/parse*`), the GLSL target
   (`packages/typegpu-gl`), the JavaScript target (`wgsir/js`), the IR validator (`wgsir/meta.ts`). Their tests are in
   the suite.

## How to work

- You are in a fresh checkout of `ir-v2-small`. Create the branch your task names. A new checkout may need
  `pnpm install --frozen-lockfile --prefer-offline`.
- Measure before you design, and after every step. One commit per step with a measured effect, with app minified /
  brotli and resolve brotli in the message. A step that saves less than 60 B brotli in the app and makes the code
  harder to read is reverted. A step that removes source and keeps the bundle the same is welcome.
- Rank candidates by measured brotli before building anything large: prototype on the smallest slice that proves the
  bytes (deleting the code in a scratch copy and bundling is a valid way to get an upper bound).
- Never push. Never open or edit a PR or an issue. Do not bypass hooks. Wrap every test run in `timeout`. Use the
  binaries in `node_modules/.bin`. Do the work yourself, start no subagents.
- Do not write local absolute paths (anything under a home or temporary directory) into files you commit.

## Report

`REPORT.md` in the folder your task names. Short direct sentences.

1. What changed, so that a maintainer can judge it.
2. A table of steps: commit, what, app minified, app brotli, resolve brotli, source lines removed.
3. Everything moved behind `DEV`: what it checks or words, what happens to the invalid program in production, how you
   confirmed it fails loudly.
4. What you tried that did not pay, with numbers.
5. For the maintainer to decide: each with its price and what a user would notice.
6. The checks of "What must hold", each with its result.
7. Hurdles, and where this brief was wrong.

Your final message must end with: the branch name, its head commit, and the app and resolve sizes.
