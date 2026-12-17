# WGSL acceptance gate

Branch `ir-v2-equiv-canon`, head `a82e66616f9b1b818e69462a02e119b251072faf`. Local only. The diff from the integration base `d65f27f11` is confined to the checker. The final candidate is `ir-v2` at `501d2badfca99f79568af2d2b67a1b296d0a2083`. No snapshot or production edits, product imports or new dependencies.

## Use

Run at repository root with S from the common brief. The candidate is the unmodified capture in this report folder.

```sh
tool=packages/typegpu-testing-utility/wgsl-equiv
O="$S/equiv-canon"
timeout 600 node --stack-size=6144 "$tool/compare.ts" "$S/corpus-3/base" "$O/501d2badf" --file=packages/typegpu/tests/rawFn.test.ts
```

Omit `--file` for the whole corpus. Add `--json` for a ledger or `--strict` to fail on all strict differences. Both counts always print. A file must have entries and every key must pass, including the Naga regression check. An empty capture cannot authorize a snapshot. Check Vitest failures separately. The CLI also compares two WGSL files without Naga. The strict functions remain `compare` and `compareRecords`. Use `compareCanonical` and `compareCanonicalRecords` for the new results.

Both sides get fresh bound trees. A successful retry removes one rule at a time and rechecks the graph so incidental rewrites do not get credit. The reported rules suffice together. A record graph gets one verdict and one rule list. Counts charge every affected entry to that verdict. Records still require a single bijection preserving requests and direct dependencies. No alias expansion drops an edge. Strict grouping already ignores parentheses while preserving evaluation order. The README lists the rules, evidence and [WGSL sections](https://www.w3.org/TR/WGSL/) for each.

A concrete initializer can establish its own type. The checker recognizes suffixed and boolean literals, typed constructors, references, parameters, user function results, certain unary, index and scalar expressions and narrow built-in cases. It compares struct bindings by identity. Omitted annotations on a let or variable can default an abstract scalar. A const can keep its abstract type. Direct integer returns have a separate range-checked rule. No general propagation into arithmetic, conversions, let/var/const changes, unknown calls or expression statements.

Roots are all entries, assertions and overrides. The existing matcher follows all references from every retained declaration. It permits only a one-sided surplus of named non-root declarations in a module with entry points. Library outputs have no export manifest, so every declaration is a root. Every linker record stays public. If a caller needs extra public helpers in an entry-point module, use strict mode until the capture carries that information.

## Latest capture

Captured from a clean checkout of 501d2badf in this worktree. Switched back to the checker branch before comparing. The subsequent commits through d0059a2db changed only documentation. Used Node 26.15.1, pnpm 11.1.2 and Naga 30.0.1. The [capture log](501d2badf.log) has 4,163 passed, 601 failed, 495 failed snapshots, 228 passing and 149 failing files. Earlier captures at `356e95fa2` and `6c4c795bc` had 723 and 711 failed tests. The resolution merge d65f27f11 had 697 failed tests and the statement merge 3c45b5426 had 602. See [the earlier comparison](d65-report.md). Each used a fresh folder, continuation, four workers, no browser and no updates.

```sh
SHADER_CORPUS="$O/501d2badf" SHADER_CORPUS_CONTINUE=1 timeout 900 pnpm exec vitest run --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
timeout 300 node "$tool/validate.ts" "$O/501d2badf" > "$O/501d2badf-naga.json"
timeout 600 node --stack-size=6144 "$tool/compare.ts" "$S/corpus-3/base" "$O/501d2badf" --json > "$O/501d2badf.json"
```

Use a new folder for any repeat capture. [Final ledger](501d2badf.json) and [cause groups with keys](501d2badf-triage.json). Exit 1. Of 3,298 old and 2,626 new entries, 2,483 keys overlap. Of 223 files with entries on either side, 104 are clean. The optional nearest-even pass made no difference on the earlier resolution capture.

| Outcome over 3,441 keys | Strict | Canonical |
| --- | ---: | ---: |
| Identical | 919 | 919 |
| Equivalent | 832 | 832 |
| Equivalent by named rules | 0 | 276 |
| Annotation | 91 | 0 |
| Surplus declarations in old | 10 | 0 |
| Other module differences, including unresolved surplus in canonical | 556 | 435 |
| Entries in different record groups | 70 | 16 |
| Missing | 815 | 815 |
| Added | 143 | 143 |
| Kind or language changed | 5 | 5 |
| Total passing | 1,751 | 2,027 |

The 276 include 120 workgroup-only, 104 annotation-only, 20 default-only, 14 empty statements, six directive sets, three numeric and one direct integer return. Another eight combine annotations with empty statements (three), default (three) or workgroup size (two). Fifty-four are entries from newly matching record graphs. All 91 strict annotation cases pass. All ten surplus cases are libraries and remain different.

The missing keys include all 432 GL and 345 Three entries. Those suites failed during import with “Class extends value undefined”. Another 37 missing and all 143 added keys are under typegpu. One SDF key is missing. Two added keys use the custom example target. Five output-to-record shifts concern pipeline resolution and console logging. Missing keys alone cannot tell a thrown generator from an interrupted test.

[Naga validation](501d2badf-naga.json) accepted 2,232 of 2,624 WGSL entries and rejected 23 unsupported, 295 partial and 74 other invalid entries. On comparable keys, 85 newly pass and **six newly fail**. All six were already syntax differences. The sideEffects cases now return two pointers into local variables, return textureStore and workgroupBarrier as values, and require subgroups for subgroupElect. The last is a Naga support limit. The numeric literals case in wgslGenerator returns 120000000000 as i32. The first four and the integer case need investigation even if the test helper caused the new returns. Unmatched record groups have no trustworthy pairing for individual validation. Comparing them by index in an early experiment produced two spurious failures when a standalone declaration moved.

## What remains different

[triage.py](triage.py) groups the first reported difference per key, with Naga regressions first. Run `python3 triage.py 501d2badf` here. The following 435 module entries may contain further differences. These are triage estimates.

| First cause | Keys | Assessment |
| --- | ---: | --- |
| Constructor or cast | 10 | Includes explicit f32 conversions of constants and arithmetic operands. Verify rounding before accepting. |
| New result type or return | 171 | Often the expression test helper retaining a value. A changed function contract matters. |
| Literal type | 104 | Often an index or default integer. Context and arithmetic precision can change. |
| Phony value statement | 62 | Often repairs invalid old statements. These are not discarded known function results. |
| Local mutability or evaluation stage | 4 | May affect addressability, folding or overload selection. |
| Array inference | 24 | Concrete element type is not established independently for all arguments. |
| Stage IO order or location | 11 | Verify host layout and stage agreement. |
| Library declaration | 10 | Probably folded-only uses. No export evidence. |
| Address or indexing | 7 | Review pointer and access behavior. |
| Added extension | 8 | Device requirements change even if the source needed this extension. |
| New Naga failure | 6 | Described above. |
| Binding reassignment | 4 | Observable to hosts with fixed layouts. Check log-test, vaporrave, array and handleAliases. |
| Side-effect order | 1 | Definite order change. The struct construction test calls secondImpure before firstImpure, leaving state 1 instead of 2. This looks intentional. |
| Other | 13 | Includes explicit operand casts, folding, default initialization, pointer updates and a perlin-noise entry name change from mainCompute to mainCompute_1. Check pipeline selection. See the key list. |

The remaining 16 records form six failed groups. declarationNames has seven across three rollback groups, link has four, resolve has three and consoleLog has two. The link idempotence example assigns x and z to opposite groups. Request changes are public even where the shader body matches. The record counts identify blocked groups, rather than 16 independently proven defects.

## Historical replays and checks

- [Parser replay](parser.json) via `timeout 240 node --stack-size=6144 "$O/parser.mjs"` from the repo root. Read the original 457 pairs and joined the classifications in order. **307 portable, 150 additional nearest-even, zero left under that explicit assumption**. [Counts by overlapping cause](parser.log). The portable six numeric cases had the same mathematical value. Naga accepted all 217 assertions in the parser's numeric.wgsl with `timeout 30 naga`.
- [Raw replay](raw-verified.json) used the same compare command on `S/ir-v2-gen-raw/base` and `head`. **216 strict, 266 canonical of 278**. Of 62 blocked entries, 50 settled. Four exported-library helpers, two local evaluation-stage changes and one arithmetic suffix difference remain, plus five records from two affected graphs. No new rejection. On that replay rawFn.test.ts passed all 69 with four annotations, failed under --strict, and declare.test.ts listed four blocked keys. A nonexistent file failed. The raw and resolution ledgers matched the previous run byte for byte.
- `timeout 30 node "$tool/checks.ts"` passed 152 counted checks plus verdict and record assertions. Each rule has both directions and a nearby negative mutation. Tests include nominal identity, binding sharing, changed dependency sets, invalid graphs, the double rounding counterexample and subnormals.
- `timeout 900 node --stack-size=6144 "$tool/prove.ts" "$S/corpus/base"` and the same on corpus-3/base. [Original](corpus-verified.json) and [latest](corpus-3-verified.json). All 1,882 and 2,727 self and renamed/shuffled checks passed. Previously valid copies stayed valid. Strict detected 9,320/9,320 and 10,753/10,753. All rules together rejected 9,315 and 10,745 original mutations. The remaining five and eight were all empty deletions. The proof checks their exact rule and additionally rejects all five and eight discard insertions. Zero other misses or parse errors.
- Utility typecheck, type-aware oxlint, oxfmt check and git diff whitespace check passed. All test commands were time-limited. No browser, real device, GPU execution, GLSL compiler, full workspace typecheck or snapshot updates. This is a conservative structural checker for validated shaders. Matching malformed fragments does not prove validity.

## Hurdles

The offline install missed a Bun type tarball. Frozen installation succeeded. The branch moved several times during capture. The resolution merge added empty anonymous records and folded default spelling in the parser. I kept the record support and moved default equivalence back behind the named rule so strict behavior remains visible. A new Naga group can be a pairing artifact, so the final ledger validates paired records only. Literal conversion through JS Number would double-round 1.0899999737739563f. The optional rounding implementation uses integer ratios and a single rounding step.

## Where the brief was wrong

The original 9,320 changes include five removals of bare semicolons after logging comments. Requiring them to fail under the empty-statement rule contradicts the rule. The first unadjusted proof logs are [here](corpus-proof.json) and [here](corpus-3-proof.json). No mutation was silently removed.

WGSL [§3.5.2](https://www.w3.org/TR/WGSL/#numeric-literals) and [§15.7.6](https://www.w3.org/TR/WGSL/#floating-point-conversion) leave room for implementation choices. Equal results on Naga do not guarantee portable equality between different inexact decimals. The default gate uses exact rational equality at the same type. The separate nearest-even option reproduces the parser audit. Likewise, the raw audit knew which library helpers were internal. That information is absent from a captured standalone library.
