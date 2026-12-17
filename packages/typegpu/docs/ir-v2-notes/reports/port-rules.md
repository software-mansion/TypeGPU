# Generator port: how the ten packages work together

You are one of ten agents porting TypeGPU's generation to the IR, each with one work package. Read in this order:

1. `S/BRIEF.md` (background and rules for every agent of this run).
2. `S/GENERATOR.md` (the thirteen design decisions).
3. `packages/typegpu/docs/ir-generation.md` in your worktree (the contract in code) and `packages/typegpu/docs/ir.md` (the IR).
4. `S/generator/REPORT.md` (what the contract commit built, and its changes to the decisions).
5. `S/generator/WORKPACKAGES.md`: "Rules for everyone", "Order", **your package**, and "How to check a package".

`S = <scratch>`

Your worktree starts on `ir-v2` after the contract was merged (`c7238c12d` or later). The branch is red on purpose: 501 type errors and about 1,420 failing tests, all behind `NotPortedError` tags. The port is finished when all ten packages are merged, type errors are zero, and the corpus comparison against `S/corpus-3/base` is clean.

## Branches and picking up each other's work

- Your branch is `ir-v2-gen-<tag>` where `<tag>` is your package's tag (`gen-fn`, `gen-expr`, `gen-stmt`, `gen-raw`, `resources`, `resolution`, `std-ops`, `std-rest`, `gl`, `packages`). Create it first. Commit small steps often. Do not push.
- All worktrees share one git repository, so every agent's branch is a local ref you can read. **When you need another package's work, merge its branch into yours**: `git merge ir-v2-gen-fn`. Do this whenever a dependency has landed something you need, and before you finish. Also merge `ir-v2` from time to time: fixes to the IR foundation (flattener, typing, validator, parser) land there.
- Because others merge your branch, **every commit you make must type-check no worse in your own files than the commit before, and must link as strict ESM**. Do not commit a half-edited file that throws at import.
- When a milestone that others wait for works, make a commit whose message starts with `GATE:` and says what now works (for example `GATE: shell-less functions infer return types`). Others look for it with `git log --oneline ir-v2-gen-fn | grep GATE`.
- **Merge with the conflict cache off:** `git -c rerere.enabled=false merge <branch>`. `rerere` is enabled on this machine and its cache is shared by all worktrees, so a resolution another agent recorded can be applied to your merge without a conflict marker and drop your code. After every merge, read `git diff HEAD~1 -- <your files>` once.
- Merge conflicts: the owner of a file wins. If you had to change a file you do not own, keep it to a few lines, list it in your report under "Changes outside my files" with the reason, and expect the owner's version to win later.
- If another package's unported path blocks one of your tests, do not port it for them. Write your own test in the style of `packages/typegpu/tests/gen/slice.test.ts` that avoids the path, note the blocked test in your report, and move on. Merge their branch later and re-run.
- If you need a change to a contract file (`tgsl/gen/value.ts`, `facts.ts`, `generator.ts`, `ResolutionCtx` in `types.ts`, `core/resolve/effects.ts`), make the smallest change, commit it alone with a message starting with `CONTRACT:`, and describe it in your report.

## What the port must not bring back

These were v1's main costs. A reviewer will look for them.

- No wrapper object around every expression. A value is a node or a `Box`.
- No string of shader code built during generation, no identifier invented, no list of declarations kept anywhere but the module.
- No formatting flag or extra node to reproduce an old spelling. Output may differ from the snapshots in names, order, parentheses and blank lines. Meaning may not.
- No typing on schemas where `wgsir/typing.ts` has the rule. If a rule is missing there, add it there (owner: `std-ops`; others note it and add the minimal rule with a `CONTRACT:` commit).
- No state outside `ctx`. A new effect is a row in `core/resolve/effects.ts` and in the doc.
- No hand-written recursion over node children. Walks use `forEachChild` / `mapChildren` from `wgsir/meta.ts`. Printers are the exception.

## Acceptance for a test file

1. It runs without `NotPortedError`.
2. Capture the corpus for your test files and compare with the baseline (commands in `WORKPACKAGES.md`; add test file paths to the capture command to restrict it). Every entry is `equivalent` or identical, and Naga accepts what it accepted before. A difference that is a real improvement or a decided change (struct construction order, decision 11) is listed in your report with the reason.
3. Only then update that file's inline snapshots: one file at a time, file before flag (`pnpm exec vitest run path/to/file.test.ts -u`), `git status` after.
4. An `it.fails` from v1's regression pack that your work fixes flips to `it` in the same commit.

A test that asserts on removed internals (snippets, the old generator class) is rewritten to assert on nodes, or deleted with a line in the report saying what covered it instead.

## Report

`S/<your branch name>/REPORT.md` (for example `S/ir-v2-gen-fn/REPORT.md`), as described in `S/BRIEF.md`, plus:

- **Counts:** type errors in your files before and after; your test files passing before and after; corpus entries compared and their categories; lines added and removed in your files (`git diff --stat c7238c12d -- <your paths>`), and how many of the removed lines dealt with types or schemas during generation.
- **Changes outside my files**, **Blocked by another package**, **Left undone** (each with file and reason).
- **Hurdles** and **Where the contract, the decisions or the work package was wrong**. Say it plainly. This run exists to find that out.

Final message: at most 25 lines, starting with branch and head.
