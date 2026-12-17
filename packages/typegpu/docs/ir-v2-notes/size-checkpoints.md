# Size checkpoints of the v2 run

Minified / brotli bytes. Method: `bundle-size.mjs` in this folder (production browser ESM, tree shaking, esbuild 0.25.12 and Rolldown 1.0.0-beta.45, brotli quality 11, three identical repeats).

| Checkpoint | Commit | esbuild resolve | Rolldown resolve | esbuild data | Rolldown data | esbuild all | Rolldown all |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Base: spec merged, string generator | `5e8bcafb6` | 309,208 / 74,062 | 178,526 / 44,018 | 61,195 / 15,876 | 58,839 / 14,838 | 341,329 / 80,572 | 336,859 / 77,546 |
| End of the string-generator phase: linker, namespaces removed, std as data, raw front end | `9953161ec` | 304,192 / 75,610 | 180,589 / 46,031 | 60,619 / 15,957 | 58,222 / 14,968 | 346,976 / 87,151 | 342,267 / 83,748 |
| Contract commit of the generator port (step 5), incomplete: one slice on the IR, everything else throws. Built with `tsc` emitting despite type errors | `0cdc4a98f` | 277,540 / 71,533 | 131,382 / 36,090 | 66,610 / 17,779 | 64,074 / 16,732 | 330,283 / 85,093 | 324,945 / 81,560 |
| Port, eight packages in (measured by the `std-ops` agent on its head, which had all of them except the last `gen-expr` and `gl` work) | `3761b31b9` | 328,005 / 87,282 | 200,654 / 56,241 | 56,646 / 15,358 | 54,342 / 14,404 | not measured | not measured |
| Size task: pure annotations on std factory calls (esbuild ignores `__NO_SIDE_EFFECTS__` across files), after merging `ir-v2` at `73ed06f85`; `gen-expr` not merged | `2c166bfee` | 319,408 / 85,772 | 199,438 / 55,965 | 56,791 / 15,458 | 54,487 / 14,437 | 364,531 / 96,940 | 359,451 / 93,284 |
| Last string generator, measured again by the size task with the same script | `f68ea99c7` | 304,406 / 75,917 | 180,811 / 46,173 | 60,785 / 16,068 | 58,390 / 15,048 | not measured | not measured |
| v1 (`ir-linker`), measured by the size task with the same script | `23b827333` | 329,222 / 82,513 | 198,113 / 51,803 | not measured | not measured | not measured | not measured |
| All ten packages, two trims (pure annotations on std and schema factory calls) | `2c166bfee` | 319,408 / 85,772 | 199,438 / 55,965 | 56,791 / 15,458 | 54,487 / 14,437 | not measured | not measured |
| After the fix wave (F1 to F4, typing integration at `0df0d38c1`), before acceptance and the second size task | `0c8a692be` | 330,682 / 88,971 | 209,767 / 58,678 | 63,683 / 17,307 | 60,969 / 16,191 | 376,273 / 100,311 | 370,830 / 96,522 |

The fix wave cost 3.2 kB (esbuild) and 2.7 kB (Rolldown) brotli on the default resolve path, and 1.8 kB on the data-only entry, which is now larger than with the string generator (16,068 / 15,048). No fix task had a byte budget.
