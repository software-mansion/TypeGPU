# Raw WGSL and linker reconciliation

Branch `ir-v2-raw-reconcile`, head `c8347c05a5b9219349d9c9e7b3424c950c420080`, merge base for this task `9707fb1a6cd0194c22642b8ebaeeb7852ddef04e`. Three local commits. No push or snapshot update mode. The shared checklist is updated in place.

## Merge handoff

The 20 non-namespace failures are resolved. All 19 namespace calls and their tests are untouched. A three-way dry run with `ir-v2-tests-linker` at `01048976f` merged both shared files cleanly. The other branch splits the single compact-header namespace case into one random and two linked cases, marked `it.fails`. **After combining the branches, apply `raw-reconcile/after-merge.patch`** to promote those three. `git apply --check` passed on the temporary combined file. All three passed with Naga in a separate probe. See `after-merge.py`, `after-merge.log` and `merge-*.wgsl`. I did not run the combined suite or edit that branch.

## Decisions for all 20 failures

Lines refer to this head under `packages/typegpu/tests`. “Promote” means the existing positive assertion now works unchanged.

| Test | Verdict | What changed and why |
|---|---|---|
| rawFn:486 nested type snippets | Earlier error | Assert the conflicting keys Other and T. The front end compares the actual schemas before generating a type spelling. |
| rawFn:635 shared snippet constructors | Promote | Each caller binds Pair to its own schema, including through a nested snippet. |
| rawFn:651 comments across holes | Intentional | Preserve N in both comments. Comments cannot consume an external. |
| rawFn:671 argument and return aliases in snippets | Promote | Bind S as a constructor and leave both field accesses alone. |
| rawFn:695 template heads | Promote | Builtin array and ptr heads survive when the schema has that hint. |
| rawFn:708 shadowing parameters and locals | Promote | Keep value bindings and bind the actual signature type. |
| rawFn:721 array and pointer elements | Promote | Type positions bind. The call argument and comparison refer to the local. |
| rawFn:740 member access with comments | Promote | Only the constructor is substituted. |
| rawFn:762 different external struct of the same name | Earlier error | Check the Impostor conflict by key. No guess from its display name. |
| rawFn:775 parameter sharing an external key | Intentional | The parameter stays a. Drop the unused constant. The previous valid text renamed both to v for no semantic reason. |
| rawFn:859 local already using a struct suffix | Promote | Both locals retain their own spelling. |
| rawFn:867 alias in parameter, local and comment | Intentional | Bind S only in the annotation. V1's rewrite also produced valid WGSL here. Lexical scope needs no guess about names. |
| rawFn:875 split comment variant | Product fix | The header reader previously saw f32junk*/. If a snippet leaves a block comment open, use the shared tokenizer on the expansion to retain live token positions with their original external scopes. |
| rawFn:932 partial header | Promote | Match annotations by argument position, including omitted types. |
| declare:245 mixed declarations | Promote | Hoist complete leading directives only. Keep both bodies in order. |
| declare:312 later caller | Promote | The enable precedes the constant. |
| declare:340 comment and directive dependencies | Intentional | The template prefix moves first. Assert that the remaining function begins on a fresh line after every dependency. Both positions before declarations are valid. |
| declare:388 directive after standalone comment | Promote | The enable moves before the standalone comment. |
| resolve:1173 name order | Intentional | In all three cases use size and size_2. V1 allowed size_1 on a dependency. Reserving the parameter uniformly avoids guessing which name will be used inside the function. |
| tgsl/rawCodeSnippet:180 entry input | Promote | The explicit external wins. A generated spelling cannot request a builtin. |

## Other regressions that had still been marked as failures

Ten more cases now run normally. The split constructor test keeps N inside the comment. Two invalid programs get specific errors for a parameter hiding a constructor and distinct signature schemas claiming one alias. Seven directive cases check repeated enables, mixed template and dependency declarations, a commented extension list, a line break over a constant, two active directives after line comments and separate declares with comments. The line-break fixture now uses a real constant in place of a bare module-scope K. The extension list uses clip_distances because Naga 30 rejects subgroups as unimplemented. V1 deduplicated enables. The front end preserves complete text, including comments and repeats. Naga accepts that. The three folded-helper expectations remain marked because the string generator still emits the folded helper.

## Product changes

- The linker reads each template with `rawSource` before generation and renders those same parts with `resolveRaw`. Its separate declaration lexer and `isDirectiveCode` are gone. The existing GLSL declarator heuristic runs on the shared token stream. Template names are reserved transactionally. Locals exclude candidates during generation and final suffix assignment. The body becomes `tail`. The prefix joins `header` only on commit.
- `declare` caches the parsed fragment per context. Plain resolves reserve literal roots and statically reachable declaration holes, including nested paths and raw function prefixes, before allocating names. Discovery inspects data properties so it can skip getters. Rendering still resolves in source order. The linker takes declared names from the captured fragment, separate from names its dependencies introduced.
- Mixed declares and raw functions keep one record. Its optional `directives` holds the leading text. `code` contains only the body, as the existing host contract requires. A pure directive has an empty body and is still reachable through `deps`. The cumulative header includes committed prefixes for hosts using the whole link. The output declaration list skips empty bodies. Six new linker cases cover these rules, collisions, rollback, nested declarations and installation of direct dependencies.

## Checks

| Check | Result |
|---|---|
| `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'` | Merge 4,502 passed, 40 expected failures, 2 skipped, 1 todo, 24 failed. Head 4,538 passed, 30 expected failures, 2 skipped, 1 todo, 4 failed of 4,575 across 291 files. Two declarationNames, one pipeline-resolution and one resolve failure all call the removed namespace API. See baseline.log and head.log. |
| Link contracts | 91 passed, 1 existing GLSL todo across typegpu link and link.review, gl and three link.review, three installation. See contract.log. |
| `timeout 300 node packages/typegpu/tests/rawDifferential.mjs 12000 117819934` | All three runs agreed. 1,782 identical, 2,459 legacy throws, 5,987 legacy invalid, 1,772 intended valid differences. Zero unclassified failures. All 12,000 current modules matched and validated. Naga saw 21,541 total. See differential-head.log. |
| Naga 30.0.1 | Temporary Vitest setup captured all 45 successful resolve or resolveWithContext calls from the 40 selected cases. Zero rejections. Eight inline validations also cover assembled linker modules, including byte-equal outputs shared with plain resolves. Counts overlap. See check-modules.py, modules-head/tests.txt, modules-head/naga.log and naga-head.log. Earlier probes passed 43 then 45 outputs. The three merge-only modules passed separately. |
| `timeout 300 pnpm exec tsc --noEmit -p packages/typegpu` | Only 19 TS2339 errors on the removed namespace API in tests. No other errors. See tsc-head.log. |
| Type-aware oxlint with the repo config and zero-warning threshold, oxfmt --check, git diff --check 9707fb1a6 | Clean on all 15 changed files. See lint-head.log and format-head.log. Intermediate lint and type checks agreed. |

Focused iterations initially exposed three pending directive expectations and the namespace failure, then only the namespace failure. Interim full runs gave four failures, then five during the naming experiment below, then four again. The test scripts use timeouts. No browser, docs examples, GPU execution, GLSL compiler, parser round trips or timing claims.

## Default resolve cost in bytes

Copied the raw report's bundle-size.mjs and common.mjs into this folder. Ran `timeout 300 node "$R/bundle-size.mjs" . --label before` on the clean merge and repeated with `--label head` on the clean final commit. Production browser ESM, lit surface, built tinyest and TypeGPU, matching plugins, both bundles imported and shader text compared, Node 26.15.0 default Brotli quality 11. Three repeats per measurement with zero byte spread. See results/bundle-{before,interim,reduce,reserve,head}.json.

| Bundler | Minified merge | Minified head | Delta | Brotli merge | Brotli head | Delta |
|---|---:|---:|---:|---:|---:|---:|
| esbuild 0.25.12 | 303444 | 304192 | +748 | 75353 | 75610 | +257 |
| Rolldown 1.0.0-beta.45 | 179838 | 180589 | +751 | 45785 | 46031 | +246 |

Shared alias checks, property descriptor reads and enum attribute lists removed duplicated code. Compared with the first working integration at ab6b763e3, the final path is 95 / 76 minified bytes and 69 / 28 Brotli bytes smaller, including the added nested-name handling. The intermediate reduction alone removed 270 / 267 minified bytes but changed Brotli by +61 / −37. The linker's lexer itself was already tree-shaken from default resolve. The earlier raw branch has a different baseline, so these deltas use the actual merge.

## Hurdles

- The sandbox blocked the shared Git metadata and the pnpm registry. The authorized local branch and frozen install worked with the shared store. The first sandboxed pnpm dependency check failed before running Vitest. The installed workspace ran normally.
- Simply postponing raw function names until after rendering reversed serializer suffixes in a console-log snapshot. Preparing references and reserving names before allocating the function name, then rendering dependencies, preserved that order.
- A removed stale comment directly beside the other branch's new test caused an insertion conflict. Keeping that context line allowed a clean dry merge. The after-merge patch drops the comment together with the stale expected-failure markers.
- The ordinary string generator still cannot foresee a declaration hidden behind a getter, slot or arbitrary runtime callback before it executes. A complete discovery pass belongs in the IR. The header fallback covers block comments split by snippet holes, not arbitrary malformed syntax spanning fragments. The linker still uses private tokens for generated names and numbers.

## Where the brief or the plan was wrong

The merge had exactly 20 non-namespace failures, but ten further expected failures obscured fixed behavior or outdated expectations. Also, the original linker already had V28 for a simple literal collision. The new collision case combines a requested item, a nested comment, a directive and a reference in the template. The host needs directive ownership and directive-free declaration code at the same time. Keeping the prefix on the record and in the committed header satisfies both.
