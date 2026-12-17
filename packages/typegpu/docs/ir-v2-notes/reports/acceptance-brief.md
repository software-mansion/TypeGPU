# Acceptance of the second IR run: accept the output once

You work on TypeGPU's `ir-v2` branch. The shader generator was ported from printing strings to an intermediate
representation (IR). The port and its fix wave are merged. This is the last step: every shader the test suites produce is
compared with what the old string generator produced, every remaining difference is either fixed or accepted with a reason,
and only then are the inline snapshots of the tests updated.

`<scratch>` is
`<scratch>`.

## Read first

1. `packages/typegpu-testing-utility/wgsl-equiv/README.md`: the capture, the comparison, the canonical rules, the per-file
   verdict.
2. `packages/typegpu/docs/ir-generation.md` and `packages/typegpu/docs/ir-v2-notes/generator-decisions.md`: what the new
   generator does on purpose.
3. `packages/typegpu/docs/ir-v2-notes/journal.md`, from "The port is in" to the end: what the fix wave changed.
4. `<scratch>/acceptance/check.py` (read its docstring): the gate you have to turn green for your area.

## Material

- Baseline of the old generator: `<scratch>/corpus-3/base` (3,298 entries, captured on commit `f68ea99c7`). Never write there.
- A capture and comparison of an earlier head, to see what to expect: `<scratch>/corpus-4/259c471c8` and
  `<scratch>/corpus-4/259c471c8-compare.json`. Make your own capture of your own HEAD before you start, in a new folder
  under `<scratch>/acceptance/<your task tag>/`.
- The old generator itself, to read or to run: `git worktree` is not needed, use `git show f68ea99c7:<path>`.

## Every difference gets one of three answers

1. **Defect of the new generator.** Fix it, with a test. Meaning changed, valid WGSL became invalid, a resource got another
   group, binding or location without a reason, an entry point got another name, a dependency of a linker record is gone.
2. **Same meaning, and the tool can prove it.** Add or extend a canonical rule in `wgsl-equiv`. A rule needs a name, the
   section of the WGSL specification it rests on, a positive test, a negative control in `checks.ts`, and a run of `prove.ts`
   that still catches every mutation. Never add a rule that only matches text.
3. **A decided change.** The new output is different on purpose and the tool cannot or should not call it equivalent. It goes
   into your ledger `<scratch>/acceptance/ledger-<your task tag>.json` (format in `check.py`) under a class with one sentence
   that a user of the library would understand. Classes are few. A class that holds one row is suspicious, a class that
   holds 100 rows needs three rows checked by hand and named in the report.

Known classes from the run so far. Confirm each on your rows before you use it, and do not accept a row into a class because
its first difference looks like it. `compare.ts` reports the first difference of a module only: after accepting it, look at
the rest of that module (the two-file form of `compare.ts`, or a diff of the two sources).

- An unused expression statement (`foo;`, invalid WGSL in the old output) is printed as `_ = foo;`.
- A declaration that the old output contained and nothing reached (a helper whose only call was folded away, a resource that
  was only inspected at generation time) is omitted.
- Struct construction keeps JavaScript's evaluation order by hoisting into `let`s.
- A `let` whose address is taken becomes a `var` (the old output was invalid).
- Conversions that only a type tag allowed, and matrix products with mismatched dimensions, are rejected.
- GLSL output is produced by a new target. GLSL entries are compared byte for byte by the tool, so nearly all of them are
  reported as changed. Their acceptance is described in the GL task.

Things that look harmless and are defects until proven otherwise: a changed `@group`, `@binding` or `@location`, a changed
builtin, a changed entry-point name, a missing key, a `let` that became a `var` with no address taken, a cast that appeared or
disappeared, a literal with another value.

Numeric differences (casts around named constants, literal values and suffixes) belong to another task that is running,
`ir-v2-fix-f5`. Do not fix them and do not put them in a ledger. List the rows you skipped for that reason.

## Snapshots

When all captured shaders of one test file are clean or accepted, and the assertions that fail in that file are snapshot
assertions about shader text, update that file's inline snapshots:

```
timeout 300 node_modules/.bin/vitest run path/to/file.test.ts -u
git status --short
```

- One explicit file per command. The file path comes before `-u`. In vitest 4, `-u path` updates the whole suite.
- Read the diff of every updated file before committing it. A snapshot of an error message, a warning, a descriptor or a
  layout is not shader text: check it against the old behaviour by hand.
- A test that fails for another reason than a snapshot is not fixed by `-u`. Find out why it fails. If the test pins old
  behaviour that changed on purpose, change the assertion by hand and say so. If the new behaviour is wrong, fix the
  generator. Never delete a test, never weaken an assertion to make it pass, never mark a test as expected failure without a
  reason in the test's name or a comment.
- Commit per file or per small group of files, with the verdict in the message.

## Working rules

- Create your branch from your checkout's HEAD. Commit locally. Never push, never open a PR or an issue.
- Other tasks run in the same local repository. Merge with `git -c rerere.enabled=false merge <branch>`. Merge `ir-v2`
  when it moves, and once more before you report.
- Wrap every test run in `timeout`. Use `node_modules/.bin/vitest`, `node_modules/.bin/tsc`, `node_modules/.bin/oxfmt` and
  `node_modules/.bin/oxlint` directly: `pnpm exec` tries to reinstall the workspace in these checkouts.
- Stay inside your area's test files. A fix in generator code that another area also runs is fine and expected. Say which
  files outside your area a fix changed.
- Do the work yourself. Start no subagents.

## Done means

- `python3 <scratch>/acceptance/check.py <your compare.json> --area=<your area>` exits 0 on a fresh capture of your final HEAD.
- Naga accepts every entry it accepted at the baseline (`validate.ts`), or the row is a listed decided change.
- The unit tests of your area pass, or each remaining failure is listed with its reason and who should decide.
- `node_modules/.bin/tsc --noEmit -p packages/typegpu` shows no new error.

## Report

`<scratch>/acceptance/<your task tag>/REPORT.md`, short direct sentences:

- counts per category before and after, for your area;
- defects fixed (one line each: what was wrong, where, the test);
- canonical rules added, with their evidence;
- the ledger's classes with counts and, per class, three rows you checked by hand;
- snapshot files updated, and files you did not update with the reason;
- tests still failing, with reasons;
- a section "Changes a user can see": what a changelog entry has to say, from your area;
- hurdles, and where this brief was wrong.
