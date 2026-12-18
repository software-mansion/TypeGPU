# Generator diagnostics in production

Without the optional message pass, the app is **405 B** below main in Brotli and resolve is **486 B** below. Relative to the merged head the savings are 4,564 / 1,418 B for the app and 4,134 / 1,421 B for resolve (minified / Brotli).

## Change

67 message sites in 36 files keep their original conditions, error classes and log calls. Production keeps the failure and its identifying text. Development adds suggestions, links, lists of alternatives, explanations, repeated expressions and expanded type or value descriptions. Two failures throw the short error before computing the detailed text. These are the raw WGSL signature mismatch and the mixed-root resource list. No change to public types, tests or build configuration.

[Site table](below-residue-3-sites.md) gives every file, line, production and development message and isolated minified and Brotli bytes saved for each bundle. The TypeScript check in `messages.cjs` compared both branches in the formatted files against the original development expression and the intended short expression. It checked the decoded text, including newlines and spaces, and compared the interpolated expressions after formatting. All 67 matched.

## Steps

| Commit | Change | App min | App Brotli | Resolve min | Resolve Brotli | Source lines removed |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 70edd1efe | main | 277,201 | 66,688 | 176,221 | 43,333 | — |
| 9b4bf1c72 | merged reference, rebuilt | 240,262 | 67,701 | 145,289 | 44,268 | — |
| 9d5efe07f | gate diagnostic detail | 235,698 | 66,283 | 141,155 | 42,847 | 81 removed, 175 added (+94 net) |

## What remains in production

Every rejection still throws at the original failed condition. No invalid program relies on a later check or a WGSL validator. The raw mismatch still identifies its parameter or return type. Reference and statement errors retain the offending code and failure. The write error uses the same shared reason in both callers. Type errors omit long alternatives, operand lists and suggested casts. The resolution stack and wrapped error classes stay intact.

Seven live logging sites carry shorter messages. Uniform overflow still names the stage, count and limit. Compute and render still warn that a performance callback cannot be used, with the webgpu-feature-missing code. The cause involving timestamp-query is in development. Callback errors still log the original exception. Omitted externals keep the path. Log overflow keeps the excess count. Duplicate versions keep both version numbers. The storage-buffer warning only reports the stage, count and limit, so it stays intact. Existing development-only warnings are unchanged.

## Measurements and rejected probes

The frozen baseline dist, source maps and ranked literal list identified the long tails. I excluded the shader source strings near the top of the list. The initial isolated probes below substitute transpiled sources into the baseline Rolldown build. Savings are positive. Brotli can move in either direction for a single substitution.

| Early probe | App min saved | App Brotli saved | Resolve min saved | Resolve Brotli saved |
| --- | ---: | ---: | ---: | ---: |
| Walk, repair blocks and links | 2,162 | 610 | 2,161 | 718 |
| Operators and operand lists | 586 | 150 | 586 | 251 |
| Function and resolution errors | 443 | 73 | 792 | 315 |
| First five log sites | 447 | 122 | 137 | 89 |
| App-only entry, resource and log errors | 268 | 94 | 0 | 0 |

Together these reached 66,535 / 43,068 B Brotli. Adding two minifier suffixes and two resource usage suggestions only reached 66,475 / 43,059. I kept the usage suggestions in development and left the minification context intact. The final set also moves the two live timestamp explanations, shellless argument explanations, repeated values and type dumps into development. Shortening two more errors for non-callables and default parameters saved 68 minified bytes in each bundle but increased Brotli by 37 and 78 B. I kept their full text. A duplicate return-type message in the entry walk was already unreachable in production and saved zero bytes, so I removed that edit.

The final source-mapped app matches the harness bundle byte for byte. The before/after prose counts from strings.mjs are 19,707 to 15,812 B in the app and 12,390 to 9,228 B in resolve. The minified bundles lost the detailed strings, including the repair blocks, links and suggestions. The layout error also lost JSON serialization. Imported DEV folded at the selected sites without a second check or the optional message pass.

## For the maintainer to decide

The requested margin is met. I stopped here. The cost is shorter production diagnostics, with every affected message and its isolated baseline savings listed in [the site table](below-residue-3-sites.md). The two callback warnings lose the specific missing feature in production. Their code and warning still fire. The optional pass remains a separate decision and was not used for any number in this report.

## Checks

- Seeded capture against the baseline capture matched all 283 files byte for byte. The recursive diff is empty.
- Development Vitest passed 5,405 tests across 415 files with one expected failure, two skipped and one todo. This matches the merged checkout. The common brief's earlier pass count is one higher.
- Production Vitest passed 4,935 tests. The 471 failures include all 379 known failures from m5 and 92 new wording assertions. The new cases comprise 65 error snapshots, 16 other throw assertions, nine warning snapshots and two console-error argument checks. No generated-code comparison failed among the new cases. The failure list, the assertion locations and the observed messages are in the task's scratch folder.
- Type checks, style and circular dependency checks passed. Git diff whitespace check passed. The non-browser suite includes the linker, parser, GLSL, JavaScript and validator tests.
- The official size scripts ran serially. Data-only went from 23,468 / 6,724 to 23,180 / 6,598 B and all exports from 325,123 / 89,478 to 320,206 / 88,168 B.
- Resolve timing used buildwl and inter3. The required 12-round run against the benchmark's `final` reference gave paired medians of −10.9% particles and +4.5% procedural. An 18-round three-build repeat against that same reference gave −3.8% and −2.1%. I also built the starting revision from its frozen dist and compared paired medians directly.

### Timing relative to 9b4bf1c72

Each row shows the change relative to the merged head, computed from the 18 paired round medians. Positive means slower.

| Build order passed to inter3 | Particles | Procedural |
| --- | ---: | ---: |
| Reference, merged, change | +0.64% | +1.48% |
| Change, reference, merged | -0.87% | -0.50% |
| Merged, change | +2.94% | +14.40% |
| Change, merged | -1.35% | -5.26% |

The two-build harness rotates then reverses the order on odd rounds, which puts the first variant first every time. Swapping the arguments reversed the sign. Both three-build runs rotate the actual execution order and stayed within 1.5% of the merged build for both workloads. No repeatable regression over 2%.

## Hurdles

The production JSON reporter records a mismatch without the received snapshot text. I reran the affected tests with an additional reporter and matched every received diagnostic to its shortened template. Two files share the same test title for forbidden string injection. Matching both file and test name separated the known raw-function failure from the new TGSL diagnostic. The two callback warnings have identical text in the original code and were distinguished by pipeline.
