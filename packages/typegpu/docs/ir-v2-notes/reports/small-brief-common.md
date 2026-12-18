# Common rules of the `ir-v2-small` tasks

## The goal

TypeGPU's `ir-v2` branch rewrote shader generation around an intermediate representation (IR). It is correct, accepted
against the old generator, and faster. It is also larger. The user asked for one thing: **the resolve bundle has to shrink
below `main`, by improving how the generation system works.** Trims of a few hundred bytes will not get there. The gap is
about 17 kB brotli. Each task owns one part of the system and is expected to redesign that part where a redesign is what
makes it small.

`<scratch>` is a folder outside the repository.
`<bench>` is `<scratch>/v2/size-speed/bench` (README beside the scripts).

Read first: `packages/typegpu/docs/ir.md`, `packages/typegpu/docs/ir-generation.md`, the sections "Verdict", "Typing on
nodes", "Robust and compact IR consumers" and "Results" of `packages/typegpu/docs/ir-v2-notes/report.html`, and the two size
reports `packages/typegpu/docs/ir-v2-notes/reports/size-speed.md` and `size-2.md` (what was tried, what did not help).

## The numbers

"Resolve" is a production browser bundle of an app that resolves one lit surface (`<bench>/attr.mjs` holds its source),
tree-shaken, minified. Measured with `node <bench>/bundle-size.mjs "$PWD" --label <name>` (13 s, rebuilds `dist`).

| Entry | `main` `70edd1efe` | `ir-v2` `ffe1a478d` | Gap |
| --- | ---: | ---: | ---: |
| Resolve, Rolldown, brotli | 43,333 | 60,246 | 16,913 |
| Resolve, esbuild, brotli | 73,957 | 90,589 | 16,632 |
| Resolve, Rolldown, minified | 176,221 | 214,689 | 38,468 |
| Data only, Rolldown, brotli | 13,375 | 10,590 | −2,785 |
| Data only, esbuild, brotli | 15,647 | 11,271 | −4,376 |

**The Rolldown resolve entry is the number that counts.** esbuild keeps about 42 kB minified of pipeline and root code in
this bundle on both branches, for a reason that has nothing to do with generation (`export * as default`), so its number
moves less.

Where the bytes are, minified, per group of modules (`<scratch>/rebase/small/groups-main-vs-v2.md`, per module in
`modules-main-vs-v2.md`, made with `node <bench>/attr.mjs <repo> --label <l>` and `node <bench>/groups.mjs <a> <b> resolve
[--modules]`; `attr.mjs` also writes the bundles to `<bench>/../bundles/<label>/`, minified and plain):

| Group, Rolldown minified | `main` | `ir-v2` | Δ |
| --- | ---: | ---: | ---: |
| Typing rules and conversion | 5,867 | 21,405 | +15,538 |
| WGSL printer | 0 | 9,743 | +9,743 |
| Tokenizer and raw front end | 2,813 | 11,792 | +8,979 |
| Generator walk | 46,404 | 54,881 | +8,477 |
| Flattener shared pass | 0 | 6,750 | +6,750 |
| IR spec and kind table | 0 | 5,373 | +5,373 |
| Resolution context and memo | 21,303 | 13,076 | −8,227 |
| Data schemas and IO | 36,245 | 32,902 | −3,343 |
| console.log support | 6,461 | 4,483 | −1,978 |
| Std descriptors and signatures | 13,338 | 12,367 | −971 |
| Resources | 25,743 | 26,470 | +727 |
| Everything else, errors, leftovers | 17,046 | 14,446 | −2,600 |
| Total | 175,220 | 213,688 | +38,468 |

## What must hold

1. **Generated output is byte-identical.** Capture the shader corpus before your first change and after each step, and
   `diff -r`:
   ```
   tool=packages/typegpu-testing-utility/wgsl-equiv
   SHADER_CORPUS=<new empty dir> SHADER_CORPUS_CONTINUE=1 timeout 900 node_modules/.bin/vitest run \
     --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
   ```
   Ten records use random names, so `Math.random` has to be seeded for the capture:
   `packages/typegpu/docs/ir-v2-notes/reports/final-gates.md` and `size-2.md` say how two earlier tasks did it. If a step
   changes output on purpose (different parentheses from a table-driven printer, for example), it is allowed only when every
   changed entry is equivalent by the tool's comparison (`node "$tool/compare.ts" <before> <after> --json`, canonical
   verdicts, no new Naga rejection). Say which entries and why, and prefer not to.
2. **Error messages are behaviour.** The tests assert them. A message may not get less specific to save bytes. Sharing the
   text of messages, building them from parts, or moving the construction of a message out of the hot path is fine.
3. **The suite.** `timeout 900 node_modules/.bin/vitest run --project='!browser'`: 0 failures (5,250 pass at the start).
   `tsc --noEmit -p packages/typegpu` (and `-p packages/typegpu-gl` if you touch it) clean. `pnpm run test:style` and
   `pnpm run test:circular-deps` clean. The IR validator runs on every generated module in tests and stays at zero
   rejections. It must keep working: if you move code it depends on out of the default path, it imports that code itself.
4. **No other entry grows.** The data-only entry and the all-exports entry stay or shrink. The 358 tree-shake cases
   (`apps/treeshake-test`, see `size-2.md` for how it was run) are checked once at the end of your task: say how many grew.
5. **Resolve time does not get worse.** `node <bench>/buildwl.mjs "$PWD" <name> --build`, then
   `node <bench>/inter3.mjs <label> base v1 final <name>` (the workloads `base`, `v1` and `final` exist; `final` is `ir-v2`
   before your task). Three processes on Node, one on Bun, never beside a test run of your own. A repeatable change above
   2% against `final` is a finding: fix it or justify it.
6. **Other consumers of the code you change keep working**: the linker (`core/resolve/link.ts`), the parser
   (`wgsir/parse*`), the GLSL target (`packages/typegpu-gl`), the JavaScript target (`wgsir/js`), the validator
   (`wgsir/meta.ts`). They are outside the resolve entry. They may shrink too. They may not break, and their own tests pass.

## How to work

- Branch from your checkout's HEAD under the name your task gives. Commit locally. **One commit per step that has a
  measured effect, with the four brotli numbers and the Rolldown minified resolve number in the commit message.** Never
  push. Never open or edit a PR or an issue.
- Measure before you design. `attr.mjs` gives bytes per module. For bytes per function, parse the plain Rolldown bundle
  (`<bench>/../bundles/<label>/rolldown-resolve.plain.mjs`) with a real parser. Regular expressions over JavaScript give
  wrong numbers.
- Measure after every step. Brotli moves by about ±50 B between builds of the same code. A step that saves less than
  100 B brotli and makes the code harder to read is reverted.
- Prototype the big idea first, on the smallest slice that proves the bytes, before converting everything.
- **Other tasks run in the same local repository, each in its own checkout.** `ir-v2-main` is merging the latest `main`
  into this branch (47 conflicted files, mostly in `tgsl/gen/*`, `std/*`, `data/*`, `core/function/*`, `resolutionCtx.ts`,
  `packages/typegpu-gl`). Four size tasks run beside it: `ir-v2-small-print` (kind table, flattening pass, WGSL printer),
  `ir-v2-small-typing` (type rules and typed calls), `ir-v2-small-raw` (the raw WGSL front end), `ir-v2-small-graph` (what
  a resolve bundle imports at all, resources and schemas). Stay inside the files your task names. If you need a change in
  another task's files, make it small, put it in a commit whose message starts with `SHARED:`, and name it in your report.
  When the branch `ir-v2-main` has a commit whose message starts with `GATE:`, the merge is done: merge it into your
  branch (`git -c rerere.enabled=false merge ir-v2-main`), re-run the checks, and take your final numbers on that head.
  If no `GATE:` commit exists when you finish, report on your own head and say so.
- Wrap every test run in `timeout`. Use the binaries in `node_modules/.bin`. A new checkout may need
  `pnpm install --frozen-lockfile --prefer-offline`.
- Do the work yourself. Start no subagents.

## Report

`REPORT.md` in the folder your task names, short direct sentences, no filler:

1. The design you ended with, in a way a maintainer can judge: what the part looked like, what it looks like now, why that
   is smaller, and what it costs in readability, type safety or speed.
2. A table of steps: commit, what, Rolldown minified resolve, the four brotli numbers, time.
3. What you tried that did not pay, with its numbers.
4. What more is available and what it would take.
5. The checks of "What must hold", each with its result.
6. Hurdles, and where this brief was wrong.
