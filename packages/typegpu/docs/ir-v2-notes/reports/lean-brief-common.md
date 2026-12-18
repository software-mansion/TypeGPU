# Common rules of the `ir-v2-lean` tasks

`<scratch>` is `<scratch>`.
`<bench>` is `<scratch>/v2/size-speed/bench`. `<lean>` is `<scratch>/rebase/lean`.

## The goal

TypeGPU's branch `ir-v2-small` generates shaders through an intermediate representation (IR): the walk over a
`'use gpu'` function builds typed nodes, a flattening pass discovers, names and orders declarations, a printer writes
WGSL. The maintainer's words: "I am sure that the WGSIR architecture can lead to a simplification and reduction of actual
code that TypeGPU has and ships to the users, make it happen."

It has not happened yet. A typical app ships more code than on `main`:

| Typical app, Rolldown production | minified | brotli |
| --- | ---: | ---: |
| `main` `70edd1efe` | 277,201 | 66,688 |
| `ir-v2-small` `023dc4115` | 306,010 | 81,938 |
| the same with every behaviour `main` lacks removed (experiment, 900 tests fail) | 274,579 | 72,455 |

| Resolve entry, Rolldown production | minified | brotli |
| --- | ---: | ---: |
| `main` | 176,221 | 43,333 |
| `ir-v2-small` | 163,620 | 48,540 |

Two studies priced every behaviour the branch has and `main` lacks. Read both before anything else:
`<scratch>/rebase/small/cost-front/REPORT.md` (walk and type rules, 25 rows) and
`<scratch>/rebase/small/cost-back/REPORT.md` (raw WGSL reader, flattening, printer, context, resources, entry IO, 28
rows). Each row has a patch in the `patches/` folder beside the report that removes that behaviour. **The patches are
maps, not changes to apply**: they show exactly which lines implement a behaviour. Earlier work on size, with what was
tried and did not pay: `packages/typegpu/docs/ir-v2-notes/reports/small-*.md` and the journal section "Smaller, and the
bundle that says how far that is from enough" in `packages/typegpu/docs/ir-v2-notes/journal.md`.

What those numbers say:

- The behaviours cost about 31 kB minified, 9.5 kB brotli. Without them the IR pipeline is already 2.6 kB minified
  smaller than `main`.
- The bundle has **more code tokens** than `main`'s (133,426 against 110,200), while `main` has longer strings and
  property names, which compress well. Brotli follows the number of distinct pieces of logic. Deleting logic is what
  counts. Shortening names or messages does little.

## What you may do, in this order of preference

1. **Make one thing do the job of two.** The IR exists so that a concern can be one pass over nodes instead of a habit
   repeated at every place the walk builds something. Wherever the same decision is taken in several places (spelling a
   type, evaluating a constant expression, finding the local a write lands on, following what is reachable, ordering
   operands, checking a shape), make it one. Wherever the branch keeps a second representation of something TypeGPU
   already has (byte layout, schema to type, struct building for entry IO), use one. Each task lists its known cases.
   Find more: the studies only looked for behaviours, not for duplication.

2. **Checks and diagnostics that only matter while developing go behind `DEV`.** `packages/typegpu/src/shared/env.ts`
   exports `DEV`, false in production builds ("so that our library can omit doing unnecessary work once it's out in the
   wild"). `main` already uses it this way: `invariant` in `errors.ts` drops its message in production, `drawState.ts`
   and `dataIO.ts` skip validation. Bundlers replace `process.env.NODE_ENV`, so a branch on `DEV` and everything only it
   reaches is removed. The rule for this branch:
   - A check that **only rejects** programs (it never changes what an accepted program generates) may be `DEV`-only when
     the invalid program still fails loudly without it: a later TypeGPU error, or WGSL the browser rejects. Confirm the
     WGSL case with Naga (`naga --version` is 30.0.1 on this machine) or by quoting the WGSL rule. If without the check
     the program would become a **valid shader that does something else**, the check stays in production.
   - Code that exists only to word an error (spelling types the way the user wrote them, remembering the source text of
     an argument, choosing which of two errors is reported, listing supported overloads) may be `DEV`-only when
     production still throws at that point. The production message may be short.
   - Write it so the bundler can drop the code: a module-level function reached only from inside `if (DEV)` goes, a class
     method does not. Check the plain bundle to see that it went.
   - Every gated item goes into your report: what it checks, what happens to the invalid program in production.

3. **Implement a behaviour more cheaply.** Same accepted programs, same output, less code. The studies give each
   behaviour's current price, so you know where a rewrite can pay.

You may **not** change what a valid program generates, drop a behaviour, or make a development-mode message less
specific. If you find a behaviour that you think is not worth its bytes, price it and put it in the report under "For
the maintainer to decide". Do not remove it.

## What must hold after every commit

1. **Generated output is byte-identical.** Capture the shader corpus before your first change and after each step, and
   `diff -r`:
   ```
   tool=packages/typegpu-testing-utility/wgsl-equiv
   SHADER_CORPUS=<new empty dir> SHADER_CORPUS_CONTINUE=1 timeout 900 node_modules/.bin/vitest run \
     --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
   ```
   Ten records use random names, so `Math.random` has to be seeded for the capture:
   `packages/typegpu/docs/ir-v2-notes/reports/final-gates.md` and `size-2.md` say how.
2. **The suite, development mode.** `timeout 900 node_modules/.bin/vitest run --project='!browser'`: 5,406 passed,
   0 failed, 1 expected fail, as at the start. Messages asserted by tests stay as they are.
3. **The suite, production mode.** `NODE_ENV=production timeout 900 node_modules/.bin/vitest run --project='!browser'`
   makes `DEV` false. At `023dc4115` this gives 5,278 passed and 129 failed, all of them tests of warnings and
   development checks (`<lean>/prod-base-failures.txt` lists them, `<lean>/prod-base.json` is the full result). After
   your work, every test that fails in production mode and is not on that list must be a test that expects an error or
   a warning you moved behind `DEV`. No test that compares generated code may be among them. List the new ones in your
   report with the gate each belongs to. Do not edit tests to make this run pass.
4. `pnpm run test:types`, `pnpm run test:style` and `pnpm run test:circular-deps` clean. The IR validator
   (`wgsir/meta.ts`) runs on every generated module in tests and stays at zero rejections.
5. **Sizes.** `node <bench>/appsize.mjs "$PWD" --label <name>` (typical app, the number that counts, minified and
   brotli) and `node <bench>/bundle-size.mjs "$PWD" --label <name>` (resolve, data only, all exports). Both rebuild
   `dist`. Run them one at a time, never beside a test run. Brotli moves by about ±50 B between builds of the same
   code. `node <bench>/attr.mjs "$PWD" --label <name>` gives bytes per module and writes plain and minified bundles to
   `<bench>/../bundles/<name>/`. Per function: `node <scratch>/rebase/tools/fnsizes.mjs
   node_modules/.pnpm/tsover@6.0.2/node_modules/tsover/lib/typescript.js
   node_modules/.pnpm/esbuild@0.25.12/node_modules/esbuild/lib/main.js <plain bundle> [minBytes]`. Per kind of token:
   `node <scratch>/rebase/tools/density.mjs <typescript.js> <minified bundle>`. Per-module numbers come from the
   unminified bundle and overstate modules made of pure constants.
6. **Resolve time does not get worse.** `node <bench>/buildwl.mjs "$PWD" <name> --build`, then
   `node <bench>/inter3.mjs <label> final <name>` once at the end (README in `<bench>`). A repeatable change above 2% is
   a finding.
7. **Other consumers keep working**: the linker (`core/resolve/link.ts`), the parser (`wgsir/parse*`), the GLSL target
   (`packages/typegpu-gl`), the JavaScript target (`wgsir/js`), the validator. Their tests are in the suite.

## How to work

- Branch from `ir-v2-small` (`023dc4115`) under the name your task gives. Commit locally, one commit per step that has a
  measured effect, with the app minified and brotli numbers and the resolve brotli number in the message. Plain
  messages that say what changed. Never push. Never open or edit a PR or an issue. Do not bypass hooks.
- Measure before you design, and after every step. A step that saves less than 100 B brotli in the app and makes the
  code harder to read is reverted. A step that removes source and keeps the bundle the same is welcome: the maintainer
  counts source lines too (`main` has 32,300 non-comment lines in `packages/typegpu/src`, this branch 40,900).
- Prototype the big idea first on the smallest slice that proves the bytes.
- **Other tasks run beside you, each in its own checkout**: `ir-v2-lean-walk` (`tgsl/gen` walk files),
  `ir-v2-lean-types` (`wgsir/typing.ts`, typed calls, std signatures), `ir-v2-lean-print` (`wgsir/flatten`, kind table,
  layout, schema nodes), `ir-v2-lean-raw` (raw WGSL reader, externals), `ir-v2-lean-entry` (entry IO, resources,
  resolution context, function shells), and `ir-v2-small-sweep` (deleting unreferenced leftovers of the old generator,
  mostly under `data/` and `tgsl/`). Stay inside the files your task names. A change you need in another task's files
  goes into its own small commit whose message starts with `SHARED:` and is named in your report.
- Wrap every test run in `timeout`. Use the binaries in `node_modules/.bin`. A new checkout may need
  `pnpm install --frozen-lockfile --prefer-offline`.
- Do the work yourself. Start no subagents.

## Report

`REPORT.md` in the folder your task names. Short direct sentences.

1. What changed, so that a maintainer can judge it: what the part looked like, what it looks like now, why that is less
   code.
2. A table of steps: commit, what, app minified, app brotli, resolve brotli, source lines removed.
3. Everything moved behind `DEV`: what it checks or words, what happens to the invalid program in production, how you
   confirmed it fails loudly.
4. What you tried that did not pay, with numbers.
5. For the maintainer to decide: behaviours you would drop or weaken, each with its price and what a user would notice.
6. The checks of "What must hold", each with its result.
7. Hurdles, and where this brief was wrong.
