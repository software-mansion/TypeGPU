# Task `ir-v2-small-sweep`: delete what the IR generator left unreferenced

Branch `ir-v2-small-sweep` from your checkout's HEAD (`ir-v2-small`). Report folder
`<scratch>/rebase/small/sweep/`
(`<scratch>` below is the `scratchpad` folder in that path).

## Why

TypeGPU's shader generation was rewritten around an intermediate representation on this branch. The old generator built
WGSL strings from "snippets". About 800 commits by many hands later, pieces of the old design are still in
`packages/typegpu/src` with nothing using them. The maintainer wants the branch to hold less code than `main`. It holds
40,900 lines of non-comment source against `main`'s 32,300. This task removes what is provably unused. It changes no
behaviour and it will not change bundle sizes much, because bundlers already drop unreferenced code. It is about the
source a maintainer has to read.

## What to find

Work from a real reference analysis, not from grep. Use the TypeScript compiler API or language service over every
`tsconfig` in the repository (packages, apps, the docs app's examples and tests), so that a use anywhere counts.

1. **Unreferenced declarations** in `packages/typegpu/src`: functions, classes, constants, types, interfaces, enum
   members, class members, object properties of internal tables, parameters that every caller leaves out and every
   implementation ignores, exports that nothing imports, whole modules that nothing imports.
   - Public API is whatever is reachable from the package's entry points (`package.json` `exports`, `src/index.ts`,
     `src/data/index.ts`, `src/std/index.ts`, and the others listed there), including through `tgpu['~unstable']` and the
     `$internal` surfaces other packages of this repository use. **Public API stays**, used or not.
   - Start with what the test suite never executes: `<scratch>/cov/uncovered.txt` lists unexecuted functions per file
     (made from `<scratch>/cov/report/coverage-final.json`, V8 coverage of the whole suite). Known suspects, unverified:
     most of `data/snippet.ts` beyond the `Origin` type, `createPtrFromOrigin` and `explicitFrom` in `data/ptr.ts`,
     `derefSnippet` in `data/ref.ts`, `tgsl/makeDereferenceable.ts`, `tgsl/stringifySnippet.ts`,
     `tgsl/makeResolvable.ts`, `tgsl/generationHelpers.ts`, `isNaturallyEphemeral` and friends in `data/wgslTypes.ts`,
     `getAttributesString` in `data/attributes.ts`, leftovers in `types.ts` (`getOwnSnippet` and what is around it are
     used, check the rest).
   - After each round of deletions, run the analysis again: deleting one thing unreferences the next.
2. **Referenced only by tests.** Do not delete these. List them in the report with the test files, and say for each
   whether the test tests behaviour a user can reach another way (then the declaration is a leftover and the test could
   go through the public path) or whether it is a development tool by design (the IR validator in `wgsir/meta.ts`, the
   equivalence tooling). Two tables.
3. **Names that still describe the old design** where the thing itself is used: say so in the report, do not rename.

Leave `packages/typegpu/docs` alone. Leave other packages alone except to read them.

## What must hold after every commit

- `pnpm run test:types` clean (it type-checks every package and app).
- `timeout 900 node_modules/.bin/vitest run --project='!browser'`: 5,406 passed, 0 failed, as at the start.
- `pnpm run test:style` and `pnpm run test:circular-deps` clean.
- The public type surface is unchanged: build the package before and after (`pnpm run --filter typegpu build`) and
  compare the exported names of every `dist/*.d.ts` entry. Say how you compared.
- No bundle grows: `node <scratch>/v2/size-speed/bench/appsize.mjs "$PWD" --label sweep-<n>` (typical app) and
  `node <scratch>/v2/size-speed/bench/bundle-size.mjs "$PWD" --label sweep-<n>` (resolve, data, all exports) before and
  at the end. Run them one at a time and never beside a test run.

A new checkout may need `pnpm install --frozen-lockfile --prefer-offline`. Use the binaries in `node_modules/.bin`. Wrap
every test run in `timeout`.

## How to work

- Commit locally, one commit per coherent group ("Remove the snippet helpers nothing calls"), plain messages. Never push.
  Never open or edit a PR or an issue. Do the work yourself, start no subagents.
- When in doubt whether something is public or reached dynamically (symbols, string keys, `Reflect`, the unplugin's
  generated code, `globalThis.__TYPEGPU_*`), keep it and list it under "kept, not sure".

## Report

`REPORT.md` in the report folder, short direct sentences:

1. Lines of non-comment source in `packages/typegpu/src` before and after, and the count per commit.
2. What was removed, grouped, one line each.
3. The two tables of test-only declarations.
4. Kept, not sure.
5. The checks above, each with its result.
6. Hurdles.

Your final message: the numbers of point 1, the head commit, and the report's absolute path.
