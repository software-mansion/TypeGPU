# Acceptance corpus and WGSL equivalence

Branch `ir-v2-corpus`, head `e11c4cc294bf9ac8bf818e7ec20336ab811914b3`, based on `7036dcd12`. The worktree is clean. All code is in `packages/typegpu-testing-utility/wgsl-equiv`. There are no production edits, checker imports from TypeGPU, snapshot updates or new dependencies.

## Use it

Set S to the scratch folder from the common brief. Run from the repo root on a checkout containing these commits, with Node 24+ and Naga 30.0.1. Use a fresh output directory for each capture.

```sh
tool=packages/typegpu-testing-utility/wgsl-equiv
SHADER_CORPUS="$S/corpus/new" timeout 900 pnpm exec vitest run --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4
timeout 600 node "$tool/compare.ts" "$S/corpus/base" "$S/corpus/new"
timeout 300 node "$tool/validate.ts" "$S/corpus/new" > "$S/corpus/new-naga.json"
timeout 600 node "$tool/prove.ts" "$S/corpus/base"
timeout 30 node "$tool/checks.ts"
```

The folder command prints two package tables, category counts and failures by test key. A mismatch fails the command. This includes explicit versus inferred annotations and declarations present only in old or new that no matched declaration uses. A new Naga rejection also fails independently. GLSL gets an exact byte comparison. For two WGSL files use `timeout 30 node "$tool/compare.ts" a.wgsl b.wgsl` for syntax only.

Capture uses an opt-in Vitest config. It extends the existing package configs and injects hooks in Vite. It records successful public resolves once, including calls made through the shorthand, one entry per WebGPU mock descriptor and one per WebGL shader upload. A combined vertex and fragment module stays together. The key is the repo-relative source test path, full Vitest name and zero-based call index. Options include template or array, naming, minification, extensions, config presence, generator and GL stage where available. Raw mock descriptors can lack root options. Metadata helps diagnose changes. Options are not part of the equivalence decision.

## Corpus

The two final runs each passed 4,274 tests with 2 skipped across 344 files, including all 64 docs example test files. The ordinary and capture Vitest file lists agreed after removing project labels. Two earlier clean runs produced the same bytes. `diff -qr base final2` found no differences in 204 JSONL files. No duplicate keys or calls lacking a test name. Counts came from those JSON lines. Distinct means exact language and source, deduplicated across all keys for the total.

| Package | Entries | Distinct | WGSL | GLSL | Resolve | Pipeline |
|---|---:|---:|---:|---:|---:|---:|
| typegpu | 1420 | 1101 | 1420 | 0 | 1230 | 190 |
| typegpu-docs | 262 | 226 | 262 | 0 | 27 | 235 |
| typegpu-gl | 420 | 188 | 12 | 408 | 339 | 81 |
| typegpu-algorithm | 112 | 57 | 112 | 0 | 9 | 103 |
| typegpu-three | 78 | 44 | 68 | 10 | 78 | 0 |
| typegpu-sdf | 4 | 4 | 4 | 0 | 4 | 0 |
| typegpu-radiance-cascades | 3 | 3 | 3 | 0 | 3 | 0 |
| typegpu-react | 1 | 1 | 1 | 0 | 0 | 1 |
| Total | 2300 | 1621 | 1882 | 418 | 1690 | 610 |

There are 1,438 distinct WGSL sources and 183 distinct GLSL sources. The pipeline count includes 529 WebGPU modules and 81 WebGL uploads. The full baseline is in `base/`. `base.log` and `final2.log` contain the final Vitest results.

## Naga

`naga.json` contains every rejected key, reason and full compiler diagnostic. Naga read source on stdin with a fixed WGSL filename. Exact repeats share a validation result. It accepted 1,603 entries covering 1,256 distinct sources. It rejected 279 entries covering 182 distinct sources. There were 205 rejected entries in typegpu, 58 in typegpu-three and 16 in the docs.

- 21 unsupported candidates. These cover subgroup extension support, subgroupElect and the buffer / bufferView proposals.
- 117 partial candidates. These include Three.js analysis fragments, namespace continuations, bare templates and bodyless function stubs.
- 141 other invalid outputs. For example, 61 diagnostics expected assignment or increment/decrement at a semicolon. Other failures include type errors, invalid writes, missing extensions, unused results and invalid bindings.

These are triage groups based on the first diagnostic and fixture, not proof of intent or of a generator bug. Some deliberately invalid test inputs land in the last group. The raw diagnostics are authoritative.

## Checker and proof

The parser handles nested comments, template lists versus operators, scoped locals, module forward references, attributes, types, expressions and statements. It preserves source spans. It numbers locals within each declaration and resolves module references after parsing. The comparator interns structural signatures across both modules, keeps directives in order and pairs every declaration. Matching enforces a one-to-one mapping of references. A second comparison can isolate omitted annotations while still comparing any types explicit on both sides. Parsing is permissive for fragments. It is not a WGSL validator.

- `proof.json` records 1,882 self matches and 1,882 matches after reversing module declarations and renaming every bound identifier except member and entry names. Directives stay first. Naga accepted all 1,603 transformed copies whose originals it accepted. No corpus WGSL entry failed to parse.
- Each distinct Naga-valid original supplied up to three mutations per kind. The checker caught 9,320 of 9,320, or 100%. This included 883 operand swaps, 2,548 literal changes, 2,560 dropped statements, 866 binding changes and 2,463 type changes. Zero misses and zero parse errors. The mutations test syntax sensitivity. A mutant can be ill-typed.
- All 42 focused checks passed. They include shadowing, for-loop scope, nested templates, logical and shift operators, switch cases, directives, sharing, member and builtin names, annotation-only changes, extra declarations and a parse error.
- `compare.log` shows 1,882 equivalent WGSL entries and 418 identical GLSL entries, exit 0. `sample.log` shows the intentionally changed fixture, exit 1. It exercised changed syntax, new validation failures, annotation differences, extra declarations, missing keys, parse errors and sharing differences.
- `pnpm exec tsc --noEmit -p packages/typegpu-testing-utility`, type-aware oxlint with zero warnings on the utility, oxfmt check and git diff whitespace check passed. Repository formatting excludes Markdown. No browser/GPU runs, built-package tests, full monorepo type/style run, GLSL compiler check, or run on a future IR generator. This is coverage of the captured grammar and focused cases, not a proof over all WGSL.

## Hurdles

- The fresh worktree lacked node_modules. Offline installation lacked a locked package, so I installed from the frozen lockfile. The two-file pilot passed 107 tests. The first full run exposed a mock call with no descriptor used to obtain an expected value. I fixed the hook to ignore that call. The pilot corpus was identical to the subsequent clean runs.
- The first parser pass covered every Naga-valid entry. Seventeen invalid entries needed explicit holes for missing operands and handling for a missing body followed by another attributed declaration. Those stay distinguishable from ordinary syntax.
- An early lint check flagged non-null assertions and array mutation helpers. The final code uses checked access and non-mutating array methods.
- Hooks rely on specific source sites. They fail on an unmatched replacement in a loaded instrumented file. A renamed file can require changing the config. Old snapshot assertions can halt a test before its later calls. Investigate missing keys before drawing conclusions.

## Where the brief or the plan was wrong

Structural hashes alone lose sharing. With two identical private globals, writing one twice and writing each once can produce exactly the same hash multiset. The checker also verifies the correspondence of every reference. Separate validation is necessary because several tests emit pieces of a larger program. A blanket Naga gate on the original corpus would reject 279 entries immediately. No claim is made about semantic equivalence of arbitrary fragments or GLSL.
