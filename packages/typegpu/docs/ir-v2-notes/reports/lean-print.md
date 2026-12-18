> Copied from the task's scratch folder. Links to logs and scripts point at files that stayed there.

# Smaller discovery and WGSL printing

From `ir-v2-small` at `023dc4115`. Local branch `ir-v2-lean-print`. Head `ad74c1527449f6683b5b583dade44eddacb45cfc`. No shared commits.

The production app loses **2,972 minified bytes and 809 Brotli bytes**. Resolve loses **2,970 minified bytes and 802 Brotli bytes**. Source is 124 lines shorter. Both steps preserve generated text.

| Commit | Change | App min | App br | Resolve min | Resolve br | Net lines removed |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `023dc4115` | Baseline | 306,010 | 81,938 | 163,620 | 48,540 | 0 |
| `b04f3339a` | Discovery and name allocation | 305,305 | 81,730 | 162,916 | 48,379 | 90 |
| `ad74c1527` | WGSL spelling and diagnostics | 303,038 | 81,129 | 160,650 | 47,738 | 34 |

All figures above use Rolldown. Line counts are net physical lines from git diff. The measurement labels are lean-print-base, lean-print-scope and lean-print-final.

## Printer

WGSL naming and the printer now read the same vector, matrix, sampled, depth, external and storage texture names and the same atomic update list. Validation and naming use one identifier predicate. It preserves valid Unicode hints and sanitizes only invalid hints. The separate ASCII scanner and global cache are gone. The loop printer uses the normal block printer with an optional continuing clause. An empty loop still uses two lines. Const inference and list separators each make their decision once.

## What moved behind DEV

Only wording changed. TypeGPU still rejects invalid input at the same point. [Direct probes](reject.mjs) checked 25 throws in the built package in [production](invalid-prod.log) and [development](invalid-dev.log). Five invalid identifiers also returned failure in both modes.

- Type and constructor errors keep their throws for abstract scalars and components, intrinsic types, types with no spelling, unknown types, inferred zero constructors and unsupported inferred constructors.
- Literal checks still reject nonfinite values, f16 and f32 overflow and out-of-range big integers. The production printer reports Invalid WGSL node for these, type errors, unprintable holes, invalid for headers, unknown statements and non-declaration roots. Foreign raw code keeps the language mismatch message. DEV adds the reason, enclosing declaration and source label.
- Discovery still rejects unterminated raw comments and cycles. Naming still rejects locals outside functions, undiscovered and anonymous references and missing binding indices. Production uses a short reason without the declaration description.
- Disabled extensions and conflicting diagnostic severities still throw. Production names the disabled extension or reports the rule and existing severity. DEV explains the remedy or identifies the rule and both severities.
- Empty, underscore-only, whitespace-containing, double-underscore and other invalid identifiers still fail. The caller still rejects invalid properties and arguments. Only the reason text becomes generic.

The unminified Rolldown build still contains both branches with DEV bound to false. Inspection of the minified production app confirmed that the detailed messages disappear. Esbuild retained unused helper bodies for identifier and source formatting even though their callers use short messages. The esbuild app still fell from 329,979 / 90,157 to 327,261 / 89,642 B.

## Discovery

The flattener and validator used to define module declarations separately. The root predicate maintained a third list. All three now share isModuleDecl. A const_assert can be a root or a statement, so only isRoot includes it. The kind number already gives the other categories as ranges. Deriving these from the slot layouts would lose information. For example, a global const and a local let have the same slots.

One function replaces the scanner class and reuses two arrays. Each batch of children moves onto the pending stack in reverse so visitation stays in tuple order. Encountering an edge to an active declaration is the only way to close a cycle. The old second check on stack pop was redundant. Discovery reserves literal spellings as each scan completes. Naming still waits for every scan, including later raw declarations. Printing during traversal would miss these reservations and root priority.

A single allocator handles both global and function scopes. The local map starts with names that raw code spells and globals the function references. Each generated name goes in the same map. This replaces separate local sets for used and avoided names. Random suffixes and module-wide fixed names apply only to globals.

## Experiments and limits

- The discovery and allocation prototype alone measured 305,347 / 81,787 B. The first predicate consolidation measured 305,300 / 81,811 B. Moving the fixed-scope comparison out of the suffix loop fixed a lint warning and gave the committed numbers.
- The plain app still showed validator categories. The minified app already dropped the category descriptions. The compact child layouts serve both ordinary visits and copy-on-write rewrites in production.
- The CPU layout cannot replace the node layout. A packed unstruct can have a different size and alignment from its shader struct. An inferred array, a non-square matrix or an override-sized part need not have a corresponding schema. Buffer compatibility needs shader bytes even in production. The CPU roundUp also uses 32-bit bitwise operators while the node version accepts larger values.
- The WGSL target accepts parsed IR, hand-built IR and generated modules. A parser registration side effect could leave a direct target caller without the full printer. The earlier small-print experiment saved just 30 B on resolve by splitting parser cases and 35 B by separating linker records. Direct references also determine order and local name collisions.
- Naga 30.0.1 accepted 65505h and 3.402823466385289e+38f. It also accepted a shader with enable f16 and a constant chosen for a disabled feature. No WGSL check can see the earlier TypeGPU query. It rejected both out-of-range abstract integers and conflicting derivative_uniformity diagnostics. The shared pass also has non-WGSL printers and incremental callers. All checks still run. See probes/.

## For the maintainer to decide

The back-end study measured these isolated cuts on 749a13e1a. Its baseline app measured the same as this checkout. Each figure estimates the saving in isolation.

| Simpler rule | App minified saved | App Brotli saved | What changes |
| --- | ---: | ---: | --- |
| Keep the original cached struct hint | 460 | 150 | A later name on a nested schema no longer appears in output. Raw references can break. |
| Visit roots and dependencies in input order | 412 | 118 | Reordering inputs or changing the set of linked stages can reorder helpers and change suffixes. |
| Allocate every name in dependency order | 98 | 101 | A helper can take the name requested for an entry point. |

I would keep all three to preserve output.

## Other measurements

The spelling prototype measured 304,574 / 81,505 B in the app. A first pass with the printer diagnostics reached 302,963 / 81,135 B, but spreading name arrays into a top-level Set retained the full builtin list in data-only imports. The Rolldown data entry grew from 24,807 / 6,877 to 27,525 / 7,692 B. A pure factory lets bundlers drop that work. A version with generic errors for all foreign raw code reached 302,977 / 81,089 B, but the transaction test stopped before checking the next shader. Keeping the language error and previous severity in production cost 61 minified bytes. The final data entry is 24,602 / 6,871 B. The all-exports entry fell from 371,119 / 97,598 to 368,144 / 96,763 B. Esbuild data-only rose from 33,491 / 8,996 to 33,530 / 9,004 B. Its all-exports entry fell from 376,649 / 101,892 to 373,887 / 101,301 B.

## Checks

- Both steps passed the full non-browser development suite. Each had 5,406 passing, one expected failure, two skipped and one todo. See [discovery](scope-checked.log) and [printer](final.dev.log).
- Type checks, style and circular dependency checks passed at each step. The final logs are [types](final.types.log), [style](final.style.log) and [dependencies](final.circular-deps.log).
- Captured the whole corpus with Math.random seeded at 117440512 per test in rawFn and targetOptions. Both recursive diffs against the baseline are empty. All 283 files match, with 3,667 shader records and 416 describe records. See [first step](scope-checked.diff) and [head](final.diff).
- The validator stayed active during the suite. No generated module failed validation. Parser, linker, GLSL and JavaScript tests ran with the rest of the non-browser suite.
- [Identifier comparison](compare-identifiers.mjs) checked 4,456,467 cases per mode against the original. This includes each Unicode code point alone, at the beginning, after a letter and after an underscore. Validity, base spellings and reserved sets matched. Development error strings matched.
- All size measurements used the provided scripts sequentially with no tests running. Both bundlers agreed on benchmark WGSL. No source or tests outside the assigned files changed.

### Production diagnostics

The supplied baseline is 5,278 passed and 129 failed. The full [production rerun](retry.failures) finished with **5,270 passed and 137 failed**. Matching by file and full test name accounted for all 129 baseline failures. Eight additional failures check error wording. None compare generated code. The underlying rejections remain.

| Test under packages/typegpu/tests | DEV detail |
| --- | --- |
| internal/wgsirFlatten.test.ts — errors refuses a call to a raw declaration that does not spell its name | Anonymous declaration name |
| internal/wgsirFlatten.test.ts — errors refuses a missing binding index | Attribute and owner |
| internal/wgsirFlatten.test.ts — errors refuses to spell an intrinsic type, naming where it came from | Intrinsic name and source |
| internal/wgsirFlatten.test.ts — literals refuses values WGSL can not represent | Finite Math Assumption and numeric range |
| internal/wgsirFlattenState.test.ts — discovery reports a cycle | Declaration name |
| renderPipeline.test.ts — root.createRenderPipeline disallows illegal names | Double underscore reason |
| struct.test.ts — struct throws when struct prop has whitespace in name | Whitespace reason |
| tgsl/wgslGenerator.test.ts — WgslGenerator throws when struct prop is named wrongly | Empty name, invalid initial digit and double underscore reasons |

## Hurdles

The checkout needed a frozen pnpm install. The sandboxed attempt failed to resolve the registry. The approved install completed. Several suites ran under heavy load. The default five-second timeout hit the probability example and the JIT import test. The complete reruns used a 30-second per-test timeout and four to six workers. No tests or assertions were edited.

The first step's production run had the 129 baseline failures plus the 5,000-name timing assertion. All 24 tests in that file passed when run alone. This assertion compares the fastest of three timings for 20,000 and 5,000 locals. It failed under load in the final capture and [initial production run](final.failures) with 5,269 passing and 138 failing. It passed in the full production rerun and in isolation in [test](final.scaling-test.log) and [production](final.scaling-production.log). The capture still produced all records. [A separate interleaved comparison](scaling.mjs) checked identical output for 24 pairs at each size. Under load the fastest 5,000 and 20,000 runs were 2.18 and 10.95 ms at baseline and 2.53 and 11.98 ms here. Wall time varied widely. [Samples](scaling.log) include a baseline 20,000-name run of 147 ms.

## Resolve time

I ran buildwl with --build and inter3 on Node 26.15.1. The supplied reference named `final` predates the size work. I also compared the supplied `small` bundle. Its code differs from this build only in the affected modules. Both reference workloads and this branch generated [identical SHA-256 hashes](perf-outputs.log).

| Reference and run | Particles, median ms | Paired median | Procedural, median ms | Paired median |
| --- | ---: | ---: | ---: | ---: |
| [final, 12 rounds](inter3.log) | 0.400 → 0.423 | +7.2% | 16.319 → 15.109 | −9.5% |
| [final, 12 more](inter3-repeat.log) | 0.371 → 0.386 | +2.3% | 14.670 → 15.246 | +0.6% |
| [small, 24 rounds with all three versions](inter3-baseline.log) | 0.378 → 0.400 | +7.6% | 11.923 → 12.150 | +6.0% |

The particles change exceeded 2% twice against the supplied reference. These comparisons run two versions in the same process, with the reference always first. With two versions, inter3 rotates and reverses the order on the same rounds. Adding a third version in the same process put the original reference 21.9% behind small on particles. That is a much larger gap than in the other runs.

[Reversing the order](inter3-reverse.log) for 20 rounds put small behind this branch on paired medians by 3.2% for particles and 6.9% for procedural. The procedural p10 to p90 range for that paired change was −32.5% to +40.4%.

I checked particles again in [fresh Node processes](isolated.mjs). Each did 1,500 warmups and 1,800 measurements. I alternated the order for ten pairs. The [paired median change](isolated.log) against small was +0.12%. The direction changed with benchmark order. I could not establish a consistent slowdown or speedup from this branch.
