# Task: give up four behaviours that only reproduce `main`'s text

`<scratch>` is the scratch folder of the session that ran these tasks.
`<below>` is `<scratch>/below`. `<bench>` is `<scratch>/v2/size-speed/bench`. `<lean>` is `<scratch>/rebase/lean`.
Your folder for logs, captures and the report is `<below>/imitation/` (create it).

## Context

TypeGPU's branch `ir-v2-small` generates shaders through an intermediate representation: the walk over a `'use gpu'`
function builds typed nodes (`packages/typegpu/src/tgsl/gen/*`), a flattening pass discovers, names and orders
declarations (`src/wgsir/flatten/shared.ts`), a printer writes WGSL (`src/wgsir/flatten/wgsl.ts`). The branch must ship
less code than `main`, and it does not yet: a typical app is 286,273 B minified / 77,072 B brotli here against
277,201 / 66,688 on `main`.

Four behaviours exist only so that the generated text matches what `main`'s old string generator printed. The
maintainer decided: "Give up the four behaviors that only reproduce main's exact text". Each has a patch that removed it
for a size measurement at an older commit. **The patches are maps**: they show which lines implement the behaviour.
They will not apply cleanly; the code moved since. Remove each behaviour completely, including code, types, fields,
symbols, comments and tests' helper code that only it used.

| Behaviour | What it does | Patch (under `packages/typegpu/docs/ir-v2-notes/reports/cost-patches/`) |
| --- | --- | --- |
| Late struct names | Revisits nested schemas to pick up names assigned after their type nodes were cached (`structNamesOf`, `schemaReadProbe`, `Module.structNames`) | `back/late.patch` |
| Root name priority | Allocates requested root names ahead of discovered helpers (`Module.namePriority`) | `back/priority.patch` |
| Local `const` and cast spelling | A local initialised from a local `const` is written as `let` (`refersToLocalConst`); an abstract integer argument keeps its unsuffixed spelling when a peer fixes its type (`inferredFromPeer`) | `front/spelling.patch` |
| Conservative `var` promotion | An iterable named in a `for...of` header, and the first argument of `d.ref(x)` / `tgpu.unroll(x)`, are marked as written by scanning the syntax, even if only read (`$writesArgument`, `markMutated`/`rootIdentifier` in `calls.ts`, `isNamedPlace` in `forOfUtils.ts`) | `front/promotions.patch` |

Details and prices: `packages/typegpu/docs/ir-v2-notes/reports/cost-front.md` (rows "Local const and cast spelling",
"Conservative var promotion") and `cost-back.md` (rows "Late struct names", "Root name priority").

Two cautions:

- `d.ref(x)` and `tgpu.unroll(x)`: promotion that the IR itself requires must stay. If code takes the address of a
  local or writes through it, the local still becomes a `var` through the node-based path (`FnScope.markWritten` and
  friends). Only the syntax-scanning extra goes. If removing it makes a shader invalid (Naga rejects it, or a `let` has
  its address taken), that case is not "imitation": keep the minimum needed, node-based if possible, and say so in the
  report.
- Late struct names: after the removal, a struct named after its type node was cached keeps the earlier name. If a
  cheaper correct mechanism falls out naturally (for example the setter updating the cached node), measure it and
  describe it in the report under "For the maintainer", but do not build it unless it is smaller than what you removed
  by a wide margin and keeps every existing test's text.

Also look for knock-on removals: fields, probes, parameters, helper functions and whole branches that only existed to
serve these four. Follow each one to its last reader.

## What must hold

1. **Generated output stays equivalent.** The text will change; the shaders must not.
   - The baseline capture at the starting commit is `<lean>/print/before` (283 files; it is byte-identical to a capture
     of the current head).
   - Capture after each behaviour: from the root of your checkout, `sh <below>/capture.sh <below>/imitation/<name>`.
     It seeds `Math.random`, writes the corpus and `<name>.log`, and cleans up after itself.
   - Compare: `timeout 600 node --stack-size=6144 packages/typegpu-testing-utility/wgsl-equiv/compare.ts
     <lean>/print/before <below>/imitation/<name>` (read `packages/typegpu-testing-utility/wgsl-equiv/README.md`
     first). Every entry must be identical, equivalent, or equivalent under canonical rules, and no entry may gain a
     Naga rejection (`validate.ts`, Naga 30.0.1 is installed). List in the report which rules were needed and how many
     entries changed per behaviour. If the comparison calls an entry different, look at it: either the tool lacks a
     rule (explain why the two texts are the same shader, quote both), or you broke something.
   - GLSL output (`packages/typegpu-gl`) is compared byte for byte by the tool; a changed GLSL text needs the same
     argument by hand.
2. **Snapshots.** Tests that assert generated text will fail. Update them **one explicit test file at a time**
   (`timeout 600 node_modules/.bin/vitest run path/to/file.test.ts -u`), only after the comparison for that file is
   clean (`compare.ts ... --file=<repo-relative path>`), and read the snapshot diff of every file before you commit
   it: only the expected kind of change may appear (a different struct or function name, `const` where there was
   `let`, an explicit conversion or suffix where a bare literal stood, `let` where there was `var`). Tests whose only
   purpose was to pin one of the four behaviours are rewritten to pin the new output, or deleted if nothing remains
   to test; list them.
3. **The suite**, development mode: `timeout 900 node_modules/.bin/vitest run --project='!browser'` ends with 0 failed
   (5,406 passed, 1 expected fail before your work; the count may change by the tests you delete).
4. **The suite, production mode**: `NODE_ENV=production timeout 900 node_modules/.bin/vitest run --project='!browser'`.
   Known failures: `<lean>/prod-base-failures.txt` (129) plus `<lean>/integ/prod-new.txt` (115). No test outside those
   two lists may fail.
5. `pnpm run test:types`, `pnpm run test:style`, `pnpm run test:circular-deps` clean.
6. **Sizes**, before and after each behaviour: `node <bench>/appsize.mjs "$PWD" --label imit-<name>` (typical app; the
   number that counts) and `node <bench>/bundle-size.mjs "$PWD" --label imit-<name>` (resolve, data, all exports).
   Both rebuild `dist`; run them one at a time and never beside a test run. Brotli moves by about ±50 B between builds
   of the same code. Starting point: app 286,273 min / 77,072 br; resolve 152,727 min / 46,261 br.
7. Other consumers keep working: the linker (`core/resolve/link.ts`), the parser (`wgsir/parse*`), the GLSL target,
   the JavaScript target (`wgsir/js`), the IR validator (`wgsir/meta.ts`). Their tests are in the suite. Apps and docs
   under `apps/` that show generated WGSL in snapshots are part of the suite too.

## How to work

- You are in a fresh checkout of `ir-v2-small`. Create the branch `ir-v2-below-imitation` there. A new checkout may
  need `pnpm install --frozen-lockfile --prefer-offline`.
- One commit per behaviour (code and its snapshots together), with app minified / brotli and resolve brotli in the
  message. Plain messages. Never push. Never open or edit a PR or an issue. Do not bypass hooks.
- Wrap every test run in `timeout`. Use the binaries in `node_modules/.bin`.
- Do the work yourself. Start no subagents.
- Do not write local absolute paths (anything under a home or temporary directory) into files you commit.

## Report

`<below>/imitation/REPORT.md`, short direct sentences: per behaviour what was removed (files, lines), what a user sees
change (one before/after example each), how many corpus entries changed and under which rules they compare equal, the
size before and after, tests rewritten or deleted, knock-on removals; then the results of every check above; then
hurdles and anything in this brief that was wrong.

Your final message must end with: the branch name, its head commit, and the app and resolve sizes.
