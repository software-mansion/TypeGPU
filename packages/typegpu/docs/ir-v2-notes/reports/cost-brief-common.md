# Common rules of the two `cost` tasks

## Why this task exists

TypeGPU's branch `ir-v2-small` generates shaders through an intermediate representation (IR). The maintainer is convinced
that an IR should make TypeGPU ship **less** code than `main`, whose generator builds WGSL strings directly. Today it ships
more:

| Bundle, Rolldown, production | `main` `70edd1efe` | `ir-v2-small` `749a13e1a` | Δ |
| --- | ---: | ---: | ---: |
| Typical app, minified | 277,201 | 306,010 | +28,809 |
| Typical app, brotli | 66,688 | 81,938 | +15,250 |
| Resolve one function, minified | 176,221 | 163,620 | −12,601 |
| Resolve one function, brotli | 43,333 | 48,540 | +5,207 |

The typical app is the number that matters: a root, a render pipeline, a compute pipeline, buffers, a texture, three
`'use gpu'` entry functions. The resolve entry only looks close because bundles that never touch a resource stopped
importing resource code, which has nothing to do with generation.

Five size tasks already went through the generation code part by part with byte-identical output as the rule. They found
3 kB brotli between them. Test coverage of the generation code is 92% of statements, so it is not dead code either. What is
left is this question, and it is yours:

**The branch does things `main` does not do, and does some things more strictly. How many shipped bytes does each of them
cost?** The maintainer will decide from your table which of them to keep, to make optional, or to drop. If the extra
behaviour explains the whole gap, the IR itself is at break-even. If it does not, the rest is what the IR pipeline costs.
Both numbers are wanted.

## Where things are

- `<scratch>` is a folder outside the repository.
- `<bench>` is `<scratch>/v2/size-speed/bench`.
- Your checkout is `ir-v2-small`. A checkout of `main` at `70edd1efe` with dependencies installed is at
  `<scratch>/rebase/main` (read it, do not change it).
- The history of how the branch got its behaviour is in `packages/typegpu/docs/ir-v2-notes/`: `journal.md`, `report.html`,
  and `reports/*.md` (the `fix-*`, `review-*`, `raw-*`, `typing-*` reports say which behaviour each wave added and why).
  `packages/typegpu/docs/ir.md` and `ir-generation.md` are the design.
- Per-module bytes of both app bundles: `<bench>/results/app-main70.json` and `app-small-749.json` (`app.rolldown.modules`,
  scale them so they sum to `app.rolldown.bytes`). The bundles are in `<bench>/../bundles/main70/` and `small-749/`,
  minified and plain (the plain one has `//#region <module>` markers).
- Per-function bytes of a plain bundle:
  `node <scratch>/rebase/tools/fnsizes.mjs <typescript.js> <esbuild main.js> <plain bundle> [minBytes]`. Find the two
  library paths with `node -e "console.log(require.resolve('typescript'))"` from the repository root (it resolves to the
  `tsover` build, that is fine) and `node_modules/.pnpm/esbuild@0.25.12/node_modules/esbuild/lib/main.js`. Its numbers are
  with names unmangled, about 1.65 times the minified size. Use it to find things, not to report.
- What the suite never executes: `<scratch>/cov/uncovered.txt` (from `<scratch>/cov/report/coverage-final.json`).

## How to measure one item

1. `node <bench>/appsize.mjs "$PWD" --label <yourtask>-<item>` builds `dist` with `tsc`, bundles the app with Rolldown and
   esbuild, and prints minified and brotli bytes. It takes about 20 s. `node <bench>/attr.mjs "$PWD" --label <l>` does the
   same for the resolve entry (and a data-only entry). Run them one at a time, never beside each other or beside a test run.
   Brotli moves by about ±50 B between builds of the same code.
2. Take a base measurement of your untouched checkout first, with your own label.
3. For each item, make a **throwaway patch** that takes the behaviour out the way a maintainer would if they decided to
   drop it: the code is deleted, callers take the simple path `main` takes (read `main`'s code to see what that is), and
   the bundle still builds and still resolves the app's three functions. Tests of that behaviour will fail. That is
   expected. Do not stub a function body and leave its helpers reachable, and do not delete so much that unrelated code
   falls out: the number has to be what dropping this one behaviour would save.
4. Measure, save the patch as `<report folder>/patches/<item>.patch` (`git diff > ...`), then `git checkout -- .` back to
   the base. Items are measured one at a time against the base, not stacked. At the end, stack the ones that can be
   stacked and measure the sum once, because they share helpers.
5. For each item also run, with the patch applied, only as far as it is cheap:
   `timeout 600 node_modules/.bin/vitest run --project='!browser' packages/typegpu 2>&1 | tail -5` and record how many
   tests fail. That is the size of the behaviour in tests. Skip this when the patch does not type-check well enough to run.

A new checkout may need `pnpm install --frozen-lockfile --prefer-offline`. Use the binaries in `node_modules/.bin`. Wrap
every test run in `timeout`.

## What counts as an item

- **New behaviour**: something a user can do or rely on here that fails, is wrong, or is unchecked on `main`. Say what
  `main` does in the same situation, from its code or by running it.
- **Stricter behaviour**: both branches handle the case, this one in more situations or with a better error.
- **Imitation of `main`**: code whose only job is to make output or wording come out exactly as `main`'s does (the
  comments often say so: "as in the old generator", "v1 did", "main lists"). Dropping it changes output without making it
  wrong. Say what would change.
- **Pipeline cost**: code that exists because there is an IR between the walk and the text, and that `main` has no
  counterpart for. Do not patch these out. Size them from the per-module and per-function numbers, and say what `main`
  spends on the same job (its string building, naming, declaration ordering).

Go for coverage of the bytes, largest first. An item under 300 B minified is not worth a row unless it is one of many
of the same sort, in which case group them.

## Rules

- This is measurement. **Commit nothing to the branch, push nothing, open no PR or issue.** Your patches and report go to
  your report folder under `<scratch>`.
- Do the work yourself. Start no subagents.
- Do not judge whether a behaviour is worth its bytes. Say what it is, what breaks without it, and what it costs.

## Report

`REPORT.md` in your report folder. Short direct sentences. No filler.

1. **The table.** One row per item: name, sort (new, stricter, imitation, pipeline), what it does in one sentence, what
   `main` does instead, app bundle minified Δ, app bundle brotli Δ, resolve entry brotli Δ, source lines, tests that fail
   without it, patch file. Sorted by app brotli.
2. **The sum.** The stacked measurement. Then the accounting for your part of the system: bytes on `main`, bytes here, how
   much of the difference the items explain, how much is pipeline cost, how much is unexplained.
3. **Where you think the IR could still pay.** You will have read more of this code than anyone. If you saw a place where
   the IR makes a job of `main`'s unnecessary and the branch still does it, or does one job in two places, say where, with
   the bytes you would expect. Only things you looked at closely enough to believe.
4. Hurdles, and where this brief was wrong.
