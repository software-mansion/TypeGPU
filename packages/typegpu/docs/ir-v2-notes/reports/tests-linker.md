# Regression tests after the linker merge

Local branch `ir-v2-tests-linker` at `01048976fd8ffee68a2992a9254d4a659286985e`, based on `9d93b63b9`. Commits `252526610` and `01048976f` change seven test files. No product edits or project pushes. Updated [the checklist](../tests/CHECKLIST.md) in place.

## Five defects reproduced through the linker

Seven linked cases remain marked `it.fails`. I ran them as ordinary tests and read the errors in [unmarked.log](unmarked.log). The first two failures below can change shader behavior silently. Some defects are inherited from the generator.

| Defect | Evidence from the failing tests |
|---|---|
| Vertex cache ignores the fragment's varying assignment | With custom locations first, the second pipeline has vertex a/b at 1/0 and fragment a/b at 0/1. Reversing the request order reverses the mismatch. Equal assignments reuse one vertex record correctly. |
| A helper described without a root loses logging in a later pipeline | The pipeline contains the fallback comment and has no log metadata. The first run checked the comment first. The unmarked run checked the missing metadata first. |
| Compact WGSL header validation compares a literal with a linker token | A raw function returning Pair fails with WGSL type Pair and JS type U+E000, a token index, U+E001. This also happens with the name free. The same compact header works in the existing strict resolve test at rawFn.test.ts:589. The separate random-name resolve fails on Pair_1 versus Pair. |
| A cached specialization hides recursion | After the false specialization returns 1, describing the true specialization ends in “Maximum call stack size exceeded” instead of the recursion diagnostic. |
| A live linker retains a shell-less closure | After 20 GC attempts the function remains reachable. ShelllessRepository.cache is a strong Map. The layout is a required part of the output and is intentionally kept. Both variants that release linkers and roots pass. |

## Disposition of all 19 call sites

Original lines are from the merge. New lines are test registrations under packages/typegpu/tests. The 19 calls served 24 cases. Four cases were removed. The raw header test now runs three independent cases, adding two. The remaining 22 cases comprise 14 ordinary passes, seven linked expected failures and one independent random-name expected failure.

| Original file and line | Outcome |
|---|---|
| pipeline-resolution 147 | Expected failure at 152, custom location first. Checks both stages of each complete pipeline. |
| pipeline-resolution 194 | Expected failure at 152, custom location second. |
| pipeline-resolution 238 | Pass at 177. Checks record identity, vertex count and empty fresh on replay. |
| rawFn 624 | Expected failures at 625 for free and taken names. Isolated the earlier random-name failure at 615 so it cannot hide the linked cases. |
| declarationNames 186 | Pass at 177. A late f16 error rolls back both the reader and its constant. |
| declarationNames 209 | Passes at 227 and 231 for a reached dependency and a retry. Removed two duplicates covered by link.test.ts “keeps group numbers when a later entry reaches a new layout first (V24)” and “commits the numbers of a nested describe first”. |
| declarationNames 274 | Pass at 235. Nested and outer outputs agree on the automatic binding. The outer catch-all contains both bindings. |
| declarationNames 300 | Pass at 261. A nested template names a sibling. The caller alone brings its uniform back after failure. |
| declarationNames 327 | Passes at 282 for comptime and lazy. Each retry includes the folded helper and the pasted call. |
| resolve 478 | Pass at 478. A nested template commits the constant first. The outer module includes the constant once. |
| resolve 509 | Deleted the partial output expecting colliding groups. Correct behavior covered by “keeps both bindings distinct when a nested request reuses a reached dependency”. |
| resolve 554 | Deleted the partial output expecting colliding automatic bindings. Covered by “keeps automatic bindings distinct across a nested request”. |
| resolve 589 | Pass at 498. A folded call disappears. A nested template still brings the helper and its constant into both outputs. |
| resolve 627 | Pass at 527. Inner log ID 1, combined IDs 1 and 2, replay ID 1 with the same buffer. |
| resolve 658 | Pass at 556. Rejects another root and checks same-root lazy replay after the rejection. |
| tgslFn 1026 | Expected failure at 1025. Exercises recursion after caching a different slot value. |
| garbageCollection 132 | Expected failure at 131. Tests the closure independently from the layout the linker must retain. |
| garbageCollection 153 | Passes at 150. A shared logging entry outlives five roots and their log buffers, with and without a serialized number. |
| tgsl/consoleLog 343 | Expected failure at 330. Rootless helper followed by a logging pipeline. |

## Checks

All Vitest runs used timeout. The full command was `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'`.

| Full suite | Passed | Expected failures | Failed | Skipped | Todo | Total |
|---|---:|---:|---:|---:|---:|---:|
| [Merged baseline](before.log) | 4,477 | 52 | 4 | 2 | 1 | 4,536 |
| [Intermediate](after.log) | 4,490 | 40 | 1 | 2 | 1 | 4,534 |
| [Final](final.log) | 4,491 | 40 | 0 | 2 | 1 | 4,534 |

All 288 files passed on the final run. All four baseline failures were missing namespace calls. A bulk edit also marked a neighboring passing recursion control. The intermediate suite caught this and I restored the original plain test before the final run.

- Focused Vitest runs used timeout 600 and the non-browser project. [First run](first.log) had three passes and six real failures. [Free-name control](raw.log) also failed. [Declaration names](names.log) passed 13/13. [Nesting](nested.log) passed 6/6.
- Temporarily removed `it.fails` in the seven files, ran them and restored the markers. [201 passed and 21 failed](unmarked.json). I reviewed each error. None involved the removed API. Fourteen were standalone generator cases. The final suite treated the same 21 as expected failures in those files.
- `timeout 300 pnpm exec tsc --noEmit -p packages/typegpu` passed, including the final rerun. Type-aware oxlint with zero warnings allowed and unused disable reporting passed on all seven files. `pnpm exec oxfmt --check` passed on all seven. `git diff --check 9d93b63b9 HEAD` passed.
- A search for namespace calls in package tests found zero. Verified all 56 current test references in the affected checklist files, including the linker references, against registration lines, titles and status. Preserved v1 pending references.
- No snapshot update mode. No browser, individual examples, built-output, attestation, GPU, performance, separate shader compiler or repository-wide style runs.

## Hurdles

The worktree lacked dependencies. The offline frozen install lacked the @types/bun archive. A frozen install succeeded. The raw test originally failed on random naming before it reached the removed API. Splitting it revealed the token mismatch even without a name collision. A first checklist validation attempt did not recognize an async test title. The corrected check passed before writing.

## Where the brief or plan was wrong

The count is accurate for call sites. Several calls served parameterized cases. One linker accepts one root and fixes its extensions on creation. A cross-root replay must reject the second root. A retry after missing f16 must drop the invalid item. A live linker must retain the layouts it reports. Requiring collection of a committed layout would conflict with complete output. A nested description adds dependencies, so projecting the outer pipeline also includes the nested log site.

