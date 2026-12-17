# Shader acceptance corpus for the generator port

Branch `ir-v2-corpus-2` at `487a4e9ae461e3146b1d901bd349d58f1af60bc8`, based on `6e1535876`. This includes the linker, the regression pack and step 6 on the string generator. All changes are in `packages/typegpu-testing-utility/wgsl-equiv`. No production code, existing tests, snapshots or dependencies changed. The worktree is clean. The branch is local.

**Use [base/](base/) as the reference.** Both captures are byte-identical. [DELTA.md](DELTA.md) explains every changed shader key against the original baseline. [UNSTABLE.md](UNSTABLE.md) lists all 24 cases containing the removed namespace API. Their replacements can add shaders.

## Commands for the port

From the repository root, set S as in the common brief and use a new candidate directory. I used Node 26.15.0, pnpm 11.1.2, Vitest 4.1.12 and Naga 30.0.1. The direct Cargo binary and the mise shim both report Naga 30.0.1.

```sh
tool=packages/typegpu-testing-utility/wgsl-equiv
D="$S/corpus-2"
candidate="$D/candidate"
SHADER_CORPUS="$candidate" SHADER_CORPUS_CONTINUE=1 timeout 900 pnpm exec vitest run \
  --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
```

Check Vitest's report, then run these separately even when Vitest exits 1.

```sh
timeout 600 node --stack-size=6144 "$tool/compare.ts" "$D/base" "$candidate"
timeout 300 node "$tool/validate.ts" "$candidate" > "$D/candidate-naga.json"
timeout 30 node "$tool/checks.ts"
timeout 600 node --stack-size=6144 "$tool/prove.ts" "$candidate"
```

Keep the same tests, names and call order. If the namespace port has landed, first capture the revised tests on the string generator and account for their new keys. Use that capture for comparisons of the same suite. Do not ignore a whole file to silence a moved test.

Compare exits 1 for extra or missing keys, changed kind or language, syntax changes, dependency changes and new Naga failures on matched shaders. Explicit versus inferred types and extra unused declarations are reported. GLSL remains byte-exact. WGSL permits renaming bound identifiers, reordering declarations, regrouping without changing the tree, comments and spacing. Entry points, members, free names, literals, bindings and reference sharing stay significant. Inspect [naga.json](naga.json) for known rejections. Validate the candidate separately to see diagnostics even for added keys or unmatched record groups.

## Instrumented sites

The opt-in Vite config wraps four sites under packages. The ordinary config loads none.

| File | Boundary |
|---|---|
| typegpu/src/tgpu.ts | Public resolve and resolveWithContext exports. Internal forwarding from the shorthand stays unwrapped. |
| typegpu/src/indexNamedExports.ts | Public unstable_link and unstable_linker exports. Observe returned describe, output, one-shot records and the first successful combined code read. Observe the supplied generator factory only when the linker calls it. Also understand target and unstable_target. |
| typegpu-testing-utility/src/extendedIt.ts | Mock createShaderModule descriptors. A combined vertex and fragment shader stays together. |
| typegpu-gl/src/tgpuRootWebGL.ts | gl.shaderSource, with the upload stage. |

No generator, pipeline implementation, resolutionCtx, tgsl or core/resolve source site is patched. Private GLSL stage metadata and root options absent from a device descriptor are no longer recorded. The Vite transform fails if a loaded site stops matching. A file move still warrants a count check.

The JSONL key is test file, full Vitest name and zero-based shader index. Record metadata carries the linker number, request in completion order, local record ID, nullable name and direct dependency IDs. IDs are assigned by object identity. Each fresh record is one entry. A one-shot link supplies its initial records, too. Every successful output is captured even if its caller only reads layouts. Reading combined code eagerly would throw in tests with mutually incompatible projections, so that value is observed lazily.

The checker parses each WGSL record separately and binds free references against declarations on that linker. It seeks a single bijection preserving syntax, sharing, request membership and dependency sets. Dependencies include edges with no textual reference. Ambiguous identical declarations can require backtracking. The checker distinguishes changed edges from changed declarations and rejects duplicate IDs, dangling edges and incorrect named declarations. It accepts a single directive as a record because two Three fixtures return one. Options and the two NDJSON sidecars are diagnostic.

**Continuation is opt-in.** The extra Vitest setup file makes toMatchInlineSnapshot, toMatchSnapshot and string toBe and toEqual soft when the value contains a captured shader from this test. It handles joined modules and snapshots with nested data. It writes the actual, expected, matcher, test and count so far to *.mismatches.ndjson. Vitest still owns the failure, so it.fails keeps working. Other assertions, exceptions and transformed substrings can still stop a test. No test result is waived. Inspect missing calls. The *.describes.ndjson files list every successful describe, even empty ones.

## Baseline and repeat

[base.log](base.log), [repeat.log](repeat.log), [strict.log](strict.log) and [normal.log](normal.log) have the same 352 files and 4,615 cases. All four runs ended with 4,556 passed, 52 expected failures, 2 skipped, 1 todo and 4 failures at the removed namespace call. The normal run used the default config with the same project filter, worker limit and snapshot setting. The strict capture omitted continuation. Continuation logged eight toBe mismatches in expected failures. It recovered a second resolve in the template directive hoisting test.

`diff -qr base repeat` exited 0. [base.sha256](base.sha256) and [repeat.sha256](repeat.sha256) list all 225 files in relative-path order. Both manifests hash to `eeef7ef1f99fca9c9cac87aac5b1d7d572369d77000360caa6fb0119e9f28f16`. There are 211 JSONL files, 11 describe logs and 3 mismatch logs. [stats.py](stats.py) checked unique keys, test attribution and all 308 describe lists against their records. Thirty-four were empty. The others returned 466 records. One-shot links contributed 175 more. There are 172 catalogues with records and 475 dependency edges.

| Package | Entries | Distinct | WGSL | GLSL | Resolve | Upload | Output | Record |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| typegpu | 1,857 | 1,377 | 1,857 | 0 | 1,323 | 192 | 64 | 278 |
| typegpu-docs | 281 | 245 | 281 | 0 | 21 | 235 | 6 | 19 |
| typegpu-gl | 432 | 198 | 12 | 420 | 341 | 81 | 2 | 8 |
| typegpu-three | 345 | 85 | 194 | 151 | 9 | 0 | 0 | 336 |
| typegpu-algorithm | 112 | 57 | 112 | 0 | 9 | 103 | 0 | 0 |
| typegpu-sdf | 4 | 4 | 4 | 0 | 4 | 0 | 0 | 0 |
| typegpu-radiance-cascades | 3 | 3 | 3 | 0 | 3 | 0 | 0 | 0 |
| typegpu-react | 1 | 1 | 1 | 0 | 0 | 1 | 0 | 0 |
| Total | 3,035 | 1,962 | 2,464 | 571 | 1,710 | 612 | 72 | 641 |

The rows cover 1,680 test cases. Distinct means exact language and source across keys, 1,744 WGSL and 218 GLSL. Uploads comprise 531 WebGPU modules and 81 WebGL uploads. [compare.log](compare.log) exits 0 with 1,982 equivalent WGSL modules or fragments, 482 equivalent WGSL records, 412 identical GLSL modules or uploads and 159 identical GLSL records.

## Original baseline

[original.log](original.log) exits 1 as expected. Of 2,300 old entries, 1,787 WGSL and 408 GLSL matched. At 65 indices the kind changed. Six WGSL strings differed, 34 old keys disappeared and 769 were added. [ledger.py](ledger.py) generated [DELTA.md](DELTA.md) and [delta.ndjson](delta.ndjson) from the union of keys. It found 1,391 completely unchanged rows and 804 with only diagnostic options changed.

- Disco accounts for 12 changed kinds and 19 additions. The one-shot link supplies 19 declarations. Its six projections match the subsequent mock uploads. The last five each prepend the 1,299 bytes omitted by the old namespace.
- Three accounts for 52 changed kinds, all six changed strings, 18 missing and 4 added keys in typegpu-node. The four calls per stage replace five. External Three identifiers were also renumbered. The apparent new Naga rejection is a shifted incomplete analysis fragment. New installation coverage adds another 275 records.
- Namespace migrations account for 1 changed kind, 16 missing and 22 added keys. The visibility checks add 17. New linker and integration tests add 327. New regression tests add 104, plus the single recovered call.
- Removing the two new kinds and renumbering within each test matches all 2,321 after-linker entries exactly by language, kind and source. Only the recovered call remains. This checks that changing the hooks lost no previously captured shaders.

## Naga

[validate.ts output](naga.json) gives each rejected key and full diagnostic. Naga read each distinct WGSL string on stdin as shader.wgsl. It accepted 1,982 entries covering 1,453 distinct strings and rejected 482 covering 291. **All 70 WGSL output modules passed.** The other two outputs are GLSL.

| First-diagnostic group | typegpu | docs | Three | Total |
|---|---:|---:|---:|---:|
| Unsupported candidates | 17 | 6 | 0 | 23 |
| Partial candidates | 173 | 8 | 116 | 297 |
| Other invalid outputs | 162 | 0 | 0 | 162 |
| Total | 352 | 14 | 116 | 482 |

Unsupported includes 12 subgroup cases, 10 buffer proposal cases and Naga's recursion limit on the nested max. Of the partial candidates, 247 are individual records tested without the declarations they depend on. Other failures include stubs, analysis fragments, negative fixtures and invalid directives. These groups are for triage. The equal totals for WGSL records and rejections are a coincidence. Of 482 WGSL records, 235 passed standalone.

## Checks and limitations

- The first eight-file pilot passed 110 with 1 todo. The [continuation fixture](assert-fixture.ts) deliberately fails. With continuation, all six calls in the main case and both in the expected failure ran. Without it only the first in each ran. Unrelated comparisons, an unsupported matcher and a shader from a previous test stayed hard. [assert2.log](assert2.log) and [no-continue.log](no-continue.log) both exit 1. No snapshot was updated.
- Trial capture, self-compare and proof agreed with the two final runs. The final [proof](proof.json) passed 2,464 self comparisons and 2,464 renamed and shuffled copies, with every previously valid copy accepted by Naga. It caught 10,240 of 10,240 mutations with zero parse errors.
- [record-proof.mjs](record-proof.mjs) remapped IDs, renamed 420 declarations, moved 412 records within requests and reversed dependency order. [All 641 matched](record-positive.log). Removing each edge individually caught 475 of 475. Changing each record individually caught 641 of 641. The [negative CLI run](record-negative.log) exited 1 for a missing WGSL dependency set and a GLSL text change.
- All 62 focused checks passed. The utility typecheck, type-aware oxlint with zero warnings, oxfmt check and git diff whitespace check passed. A temporary observer in the lint path once produced an unused-variable warning. It is absent from the final worktree. No browser, real device, GLSL compiler, built-package run, monorepo type or style run, or future IR generator was tested.

## Hurdles

Offline installation lacked a locked package. Frozen installation succeeded. Wrapping inline snapshot matchers initially made Vitest see the same source location for two assertions. The setup now supplies the original caller location using Vitest's stack offset convention. Recheck this on a Vitest upgrade. The first namespace probe pointed to a .ts config instead of .mts. The corrected probe observed errors before expected-failure inversion across seven files. A separate rawFn run confirmed the earlier type error.

Two analysis stores were missing an operand. Nine invalid directive lookalikes were absent from the original corpus. The parser now distinguishes an absent assignment value and retains malformed directive tokens through the semicolon. The 2,999 nested max calls exceeded Node's usual stack. The documented stack size passed the proof. Naga still has its own recursion limit.

## Where the brief or the plan was wrong

The 19 namespace calls are source sites. They expand to 24 cases. Four fail outright and 19 expected failures reach the missing API. A further expected failure stops on a Pair return type mismatch before reaching that API. None produced a shader entry. [UNSTABLE.md](UNSTABLE.md) lists the exact cases. I left them untouched.

The original comparison also includes the new acceptance pack. Its additions cannot all be explained by namespace migration. The old comparator's one apparent new rejection compares different calls at the same index. The test-specific ledger and the intermediate comparison separate these effects.
