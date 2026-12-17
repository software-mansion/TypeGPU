## Common rules of both review-D fix tasks

`<scratch>` is
`/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-0ec59958-6e7340dc08233f12/5d18c1a3-73c3-4dd7-90ff-abf3c6f3d2e9/scratchpad/v2`.

Read first:

1. `<scratch>/final/review-d/REPORT.md`: the review. It names the line each finding comes from and what the design invites.
2. `packages/typegpu/docs/ir-generation.md` (the generator's rules, the hoisting rule included) and
   `packages/typegpu/docs/ir-v2-notes/generator-decisions.md`.
3. `packages/typegpu/docs/ir-v2-notes/reports/acceptance-brief.md`: how output is accepted against the old generator, and the
   snapshot rule.

The failing tests are on the local branch `ir-v2-review-d`. Your first step: create your branch from your checkout's HEAD and
`git -c rerere.enabled=false merge --no-ff ir-v2-review-d`. Then your tests fail and nothing else does.

**The old generator is the reference.** Its last commit is `f68ea99c7`. Where the review says "regression", the old output was
valid and the fix restores its meaning. The spelling may differ where the meaning is the same.

**Fix the cause the review names, as one rule.** Each group of findings comes from one place that decides without the
information it needs. A patch per test case leaves the next case broken. For each fix, extend the test matrix beyond the
review's test: the review lists the variants it saw (operators, destinations, operand kinds). Add those as tests.

**Do not change what else is printed.** After your change, capture the corpus and run the gate:

```
tool=packages/typegpu-testing-utility/wgsl-equiv
SHADER_CORPUS=<new empty dir> SHADER_CORPUS_CONTINUE=1 timeout 900 node_modules/.bin/vitest run \
  --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
node "$tool/compare.ts" <scratch>/corpus-3/base <your dir> --json > <your compare.json>
python3 <scratch>/acceptance/check.py <your compare.json>
```

The gate must exit 0 with no new ledger rows. A shader that changes against the old generator's baseline because of your fix
is either a repair toward the old output (good, say which) or a defect of your fix. Also diff your capture against a capture
of the head you started from, made the same way, and explain every entry that differs.

**Snapshots.** Never `-u` to make a failing test pass. If a snapshot has to change, its corpus comparison must be clean first,
then one explicit file per command, file before flag: `node_modules/.bin/vitest run path/to/file.test.ts -u`, and
`git status` after.

**Checks on your final head** (wrap test runs in `timeout`, use the binaries in `node_modules/.bin`):

- `timeout 900 node_modules/.bin/vitest run --project='!browser'`: 0 failures. One timing test
  (`wgsirFlattenState.test.ts`, "names 5,000 locals ... in linear time") can fail under load and passes alone. Say so if you
  see it and nothing else.
- `tsc --noEmit -p packages/typegpu` and, for GL changes, `-p packages/typegpu-gl`: clean.
- `oxlint` and `oxfmt --check` on the files you touched: clean.
- Naga accepts the WGSL of your new tests' outputs (`node "$tool/validate.ts"`, see the tool's README). For GLSL, the review
  used ANGLE; its harness is described in the review's report folder `<scratch>/final/review-d/` and in
  `packages/typegpu/docs/ir-v2-notes/reports/acceptance-pkg.md`.
- Bundle size: `node <scratch>/size-speed/bench/bundle-size.mjs "$PWD" --label <name>` before and after. Budget: the default
  resolve path may grow by at most 300 B brotli per bundler for your whole task. Report the four numbers (esbuild and Rolldown,
  resolve and data).

**Working rules.**

- Commit locally on your branch, one commit per finding or group. Never push. Never open a PR or an issue.
- Other tasks run in the same local repository: `ir-v2-gates` (lint, import cycles: it moves imports in `tgsl/gen/*`,
  `tgsl/forOfUtils.ts`, `core/function/*`), `ir-v2-size-2` (callable schemas become descriptors: it changes
  `core/function/createCallableSchema.ts` and may touch `callArguments.ts`), and the other review-D fix task
  (`ir-v2-fix-d-numbers` or `ir-v2-fix-d-places`). Keep your changes local to the lines the findings name. Merge `ir-v2` when
  it moves (`git -c rerere.enabled=false merge ir-v2`) and once more before you report, and run the checks on the merged head.
  A fix another task needs goes into a commit whose message starts with `SHARED:`.
- Do the work yourself. Start no subagents.

**Report**: `REPORT.md` in your report folder, short direct sentences. Per finding: the cause, the rule you implemented, the
tests you added, whether the old generator's behaviour is restored or something else was decided and why. Then: the checks
above with their results, the corpus proof, the size numbers, anything left failing with its reason, hurdles, where this
brief was wrong.
