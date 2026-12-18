> Copied from the task's scratch folder. Links to logs and scripts point at files that stayed there.

# Type rules and typed calls

The diagnostic formatter had a second set of WGSL rules for scalars, shorthand suffixes, dimensions, textures and atomics. It now asks the existing WGSL printer for a zero constructor and removes the parentheses, as `describeType` already did. The hint context and expression fallback live in `typeName.ts`, so checking a number in `value.ts` does not import itself through `describe.ts`. Unspellable types and development-only exceptions keep their own names.

Production calls use the same overload selection. They skip reformatting failures, manufacturing an unknown operand for a string and building a list of supported types. Every rejection stays in TypeGPU. No browser validation is required to preserve a rejection.

Binary operators now declare their name, operator, signature and CPU function. One factory supplies arity, effect flags and the IR node. Bitcast uses the existing builtin descriptor. The two shifts, division and remainder, and min and max each share their common logic. Seventeen unary float functions share one component-wise implementation. GPU-only numeric builtins use overload types and a common missing-CPU message instead of dummy functions and repeated strings.

## Measurements

Rolldown production, bytes. Source lines removed are deletions minus additions.

| Commit | Change | App min | App Brotli | Resolve min | Resolve Brotli | Lines removed |
|---|---|---:|---:|---:|---:|---:|
| 023dc4115 | Baseline | 306,010 | 81,938 | 163,620 | 48,540 | 0 |
| 481fbbb2b | Share WGSL spelling and gate error detail | 304,095 | 81,441 | 161,590 | 48,054 | 5 |
| be16c2117 | Share operator and numeric builtin definitions | 301,857 | 81,295 | 159,465 | 47,978 | 329 |
| | **Saved** | **4,153** | **643** | **4,155** | **562** | **334** |

Data alone went from 24,807 / 6,877 B to 24,096 / 6,900 B. The 23 B Brotli increase is within the stated noise band. All exports went from 371,119 / 97,598 B to 363,876 / 96,866 B. The benchmark labels are `lean-types-base`, `lean-types-diagnostics` and `lean-types-families`.

## What remains after the behavior experiments

I used the front study's stack and its function weights. [Calculation](weights.py) and [output](weights.log) use each module's share of the app, then each function's share of the module. These are estimates. Rolldown's plain output still contains branches removed by minification.

- Of 13,222 B in the stack group, `typing.ts` is 6,860 B. Operator, constructor and std signatures take about 2,624 B. Scalar ranking, conversion and unification take 1,860 B. Access and pointer queries take 1,034 B. Type equality and count evaluation take 583 B. The rest covers categories, dimensions and defaults.
- `callArguments.ts` is 3,230 B. Conversion including struct and literal casts accounts for 1,645 B. Call dispatch and operand types take 827 B. Known values and CPU folds take 758 B.
- The other 3,132 B cover lowering (1,815), reflection (720), std signatures (415) and family lookup (182).
- Main's 5,585 B group counts only `tgsl/conversion.ts`. Main already had ranking, casts and unification there, `makeBinarySignature` in operators, CPU folds in `dualImpl` and syntax in individual std functions. The new group also answers questions the schema and snippet used to answer directly. A node has no JS schema, origin, concrete text or boxed CPU value. The generator reconstructs a schema for reflection, checks nominal identity and expression counts, follows pointer/address-space information and builds typed intermediate nodes for expansions. A comparison of the two conversion modules alone charges work moved from the walk and math modules as new work.
- `typesEqual` cannot recover a JS schema. Two structurally equal arrays can come from different producers. `knownValue` can unwrap a JS box, including an actual undefined value. `foldOnCpu` must use converted literals, reject bigint folds and round at the chosen precision. Both already share `literalValue`.

## Development-only details

- Schema names in conversion messages use `struct:` and `arrayOf` in development. Abstract composites, unnamed structs, symbolic counts and nested pointer spellings receive special formatting there. Production uses the WGSL hint formatter and its fallback. The conversion and type mismatch checks still throw.
- Incorrect fixed, bounded and variadic arity still throws `WgslTypeError` before conversion or folding. Production skips the expected range and pluralization.
- Strings in typed calls go directly to `ResolutionCtx.toNode` in production. `constructKnown` cannot turn a string into a shader value, so this throws before overload selection. Development tries the signature with an unknown operand first.
- Arithmetic and negation propagate the typing rule's exception in production. Restricted signatures and float reductions propagate the original `SignatureError`. Bitcasts and dot products keep an explicit short mismatch error. Detailed operand names and supported type lists stay in development.
- The plain app declares `DEV = false` but retains dead branches, even for existing conversion warnings. I checked the minified production app as well. The arithmetic wrapper, negation wording, no-common-type explanation and schema-style array template disappear. The scalar constructor's independent supported-type list stays.

### Production assertions affected by each gate

Paths start under `packages/typegpu/tests`. The [final list of 36 tests](prod4.compare.log), [first comparison](compare.log) and [second comparison](families.compare.log) come from matching Vitest JSON by file and test name after normalizing worktree prefixes. I inspected the failing assertions. All 36 are checks of thrown errors, including inline error snapshots.

| Gate | Tests | Count |
|---|---|---:|
| Arity wording | `gen/stdOps` invalid arities before folding, `tgsl/wgslGenerator` initializing translate4 | 2 |
| String error priority | `std/numeric/atan2` unknown arguments, `std/numeric/div` unsupported scalar and unknown argument next to a vector | 3 |
| Operator wording | `std/numeric/div` and `mod` different vector types, `tgsl/wgslGenerator` unsigned vector passed to std.neg | 3 |
| Restricted overloads | `std/derivative` integer vectors for dpdx, dpdy, fwidth and the Coarse and Fine versions of each | 9 |
| Restricted overloads | `std/numeric/atan2` no common type, different widths and unsupported arguments, `firstLeadingBit` float vectors, `intdiv` vectors and `inverseSqrt` integer vectors | 6 |
| Reduction, dot and bitcast wording | `std/numeric/distance` no common type, `std/numeric/dot` different vector types and `std/bitcast` unsupported signatures | 3 |
| Struct and array spelling | `tgsl/binaryLogicalOps` runtime && and \|\| non-boolean operands, nonnumeric relational operands and nonconvertible short-circuit RHS, `tgsl/conversion` missing property | 5 |
| Struct and array spelling | `tgsl/typeInference` both array literal length cases, `tgsl/wgslGenerator` incorrect function initialization, array in vec4f and nonconvertible if condition | 5 |

## Experiments left out

The [Rolldown probes](probe.mjs) replaced one emitted module at a time for the same app input. The [control](probe.log) reproduced 304,095 / 81,441 B at 481fbbb2b.

- [Returning stage and integer together](stage.js) gave 303,998 / 81,448 B. The shared switch saved 97 minified bytes and grew Brotli by 7 B. It allocated a pair at every visit. Stage queries can stop at a const declaration. Integer evaluation must follow initializers, respect its recursion limit and stop at non-integer types. The app asks for stage only for shifts. Combining them did extra work on both paths.
- Reading the known array or pointer child directly in schema recovery gave 304,092 / 81,425 B. A 3 B minified difference does not justify a separate change to the shared traversal.
- Omitting the special array and struct constructor error path gave 304,007 / 81,424 B. It cost only 17 B Brotli to preserve the existing rejection location and message. The other shape checks stay because the CPU may fold a call before a browser sees it.
- The first descriptor prototype shared binary operators, shifts, division, extrema and bitcast only. It gave 302,739 / 81,498 B in the app and 160,331 / 48,031 B for resolve. It removed 111 net lines but grew app Brotli by 57 B over the first commit. Moving binary descriptors beside `builtin` and factoring the numeric families made the full step smaller in both measures.

## For the maintainer to decide

I recommend keeping the remaining checks and conversions. The front study puts the entire arity behavior at 160 B Brotli, including wording already trimmed here. Without the check a JS implementation can ignore extra arguments. Removing all constructor checks and casts saved 266 B but changed subvector conversions. Removing named-number materialization saved 91 B but changed signedness and wrapping. The 291 B for operators includes matrix result inference and update lowering. These are isolated upper bounds from the behavior study and cannot be added to the measured savings. Abstract aggregate defaults (132 B), extra folds and rounding (113 B) and exact large decimal tokens (92 B) all affect valid output. All valid program behavior stays in place.

## Checks

- Seeded captures at the base and both commits each passed 5,406 tests with one expected failure. Both recursive diffs against the base were empty. The 283 files contain 3,667 shader records and 416 descriptions. The seed ran before each test in the two files that generate random names. No repository tests changed.
- The [final development run](families.dev4.log) passed all 415 files with four workers. It had 5,406 passes, one expected failure, two skips and one todo. The unbounded run hit timing limits in the probability example at both steps and the 5,000-name scaling check at the second. The first example passed alone. Both passed in the full four-worker run with unchanged thresholds.
- Production at 481fbbb2b had 5,239 passes and 168 failures. The 129 baseline failures remained. Besides the 36 diagnostic assertions above, two lazy eval probes and the name scaling test failed on timing. All three passed on [focused rerun](diagnostics.timing.log). At be16c2117 the first full run had 5,240 passes and 167 failures. The same two lazy eval probes passed on [focused rerun](families.timing.log). The fallback writer warning also checked by that file is a baseline failure.
- The [full four-worker production rerun](prod4.compare.log) passed 5,242 tests and failed 165. All 129 baseline failures remained. Exactly the 36 additional assertions above failed. No generated-code comparison failed.
- Types, style and circular dependency checks passed at each commit. The non-browser suites include the linker, parser, GLSL and JavaScript targets. No IR validator rejections surfaced.
- Additional comparisons against the base matched [1,000 development type names](verify.log) and [887 CPU results, exceptions and names](cpu.log).
- The size tools rebuilt sequentially with no concurrent tests in this checkout. See the [app log](families.appsize.log) and [bundle log](families.bundle-size.log).
- [Resolve timing](families.inter3.log) used 12 interleaved rounds against the supplied `final` build. Particles went from 0.401 to 0.381 ms with a paired median of −5.1%. Procedural went from 17.242 to 15.214 ms with a paired median of −1.9%. No slowdown appeared in either paired median. The procedural paired 10th and 90th percentiles were −56.9% and +76.1%, too noisy to claim a speedup. I also compared the [two workload shaders](wl.outputs.log) directly. Both were identical.

## Hurdles and corrections

- The checkout needed a frozen install with registry access. The lockfile stayed unchanged.
- Reflection lives in `std/reflection.ts`. I left it unchanged. No shared commit was needed.
- The plain bundle retains unreachable branches. The minified bundle shows which of them actually ship.
- Rejecting a call in the browser only works if it reaches WGSL. A CPU fold can consume the bad call or ignore extra operands. I kept checks before folding, including arity, shape, operator type and range checks. All 36 additional production assertions still received exceptions from TypeGPU.
- The two descriptor fields that worked well were the binary operator and the builtin name. I left expansions with conditional evaluation in the lowerer. Matrix transforms reorder operands, fixed array lengths may discard them, and integer powers can repeat them. They need the existing side effect checks. Variadic builtins infer a new type at each step.
- Concurrent work on the machine made timing checks erratic. Reruns used the original test thresholds.
