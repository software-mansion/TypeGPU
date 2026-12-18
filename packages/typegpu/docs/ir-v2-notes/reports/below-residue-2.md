> Copied from the task's scratch folder. Links to logs, bundles and scripts point at files that stayed there.

# Shader bundle residue, round two

The app saves **1,723 minified bytes and 403 Brotli bytes** from `24c8c0c91`. Resolve saves 1,680 and 516. With the optional message pass the same changes save 1,585 and 494 in the app, 1,448 and 402 in resolve. The message pass itself is absent from the branch.

Without the pass the app is 5,183 Brotli bytes above `main`. With it the app is 2,069 below. The package uses the same public APIs and import paths throughout.

## Steps

Each size is minified / Brotli bytes from the Rolldown production build. The last column is deleted lines minus added lines. Negative means net growth. Labels in the benchmark output have the prefix `residue2-`.

| Commit | Change | App | App with pass | Resolve | Resolve with pass | Net lines removed |
|---|---|---:|---:|---:|---:|---:|
| 70edd1efe | main reference | 277201 / 66688 | — | 176221 / 43333 | — | |
| ecac35125 | previous merge, base | 267248 / 72482 | 241590 / 65269 | 147623 / 44810 | 132615 / 40172 | |
| 24c8c0c91 | merged starting point, m3 | 265897 / 72274 | 240455 / 65113 | 147284 / 44793 | 132223 / 40064 | |
| d175cca14 | text / wording-msg | 264776 / 72052 | 239401 / 64857 | 146183 / 44491 | 131281 / 39830 | 45 |
| c71c5c0c8 | overloads | 264533 / 71991 | 239158 / 64718 | 145963 / 44385 | 131061 / 39703 | −1 |
| 49818abe9 | walk | 264174 / 71871 | 238870 / 64619 | 145604 / 44277 | 130775 / 39662 | 17 |

1. Share formatting of resolution and execution traces inside `super`. Preserve the original trace, cause, named shader functions, truncation and error subclasses. The ESNext build uses native error inheritance. It no longer resets the prototype of each instance. Three private subclasses inherit the constructor. The two for-of errors now have factories so their literals occur inside the error constructors. Comparison and array descriptions live in the error argument. Mark the compact production source printer pure so discarded descriptions of initializers disappear too.
2. Build the `select` and `dot` candidate lists in pure initializers. An app importing comparisons or `sin` had been constructing them even after dropping both operations. Move the arithmetic diagnostic guard to where the signature families are selected. This removes the identity wrapper and the extra division candidates. Shorten the CPU diagnostic for an unimplemented builtin.
3. Build IR case clauses directly while validating fallthrough and grouping empty cases. The input bodies are fresh arrays from `statementsOf`. Remove a terminal break in place. A constant switch already has one selected default body. Emit it as a block if no break can escape. Remove the intermediate object list, its second traversal and the redundant pruning flag. Construct the set of duplicate selectors only in development. Keep the read-only pointer lookup inside the original guard. Defer the assignment reason and share its immutable-value text.

## Development diagnostics

The production guards change wording only. No rejection moved. A directly resolved shell-less function missing a required argument still throws at the missing parameter. An illegal shell-less argument still throws after construction fails, naming its index and function. An array containing a shared reference still throws `WgslTypeError` at the memory check. These three sites omit source rendering and repair suggestions in production. A numeric builtin without a CPU implementation still throws `MissingCpuImplError` with the operation name. The issue URL and request to file an issue are development-only.

The other guards only move work already used by development checks. Development still tracks sources and records duplicate selectors. Production still has the same read-only pointer and selector behavior as the merge. The optional pass can suppress text separately. In the [bundled error checks](errors.log), all twelve class identities survived in each build. Both trace classes kept their causes and arrays for lengths 0, 1, 20, 21 and 32. Without the pass their messages matched the baseline. With the pass the trace messages were empty.

All 14 additional production failures below assert the wording of a thrown or caught error. See the [actual received errors](production-details.log) and [list of names](new-failures.txt).

| Test | Source location | Assertion |
|---|---|---|
| array throws when using argument refs in arrays | typegpu/tests/array.test.ts:445 | `toThrowErrorMatchingInlineSnapshot` |
| array throws when using refs in arrays | typegpu/tests/array.test.ts:430 | `toThrowErrorMatchingInlineSnapshot` |
| shell-less functions refuse to resolve directly with a required parameter | typegpu/tests/gen/functions.test.ts:240 | `toThrow` |
| frexp gets inferred correctly | typegpu/tests/std/numeric/frexp.test.ts:29 | `expect(err).toMatchInlineSnapshot` |
| modf gets inferred correctly | typegpu/tests/std/numeric/modf.test.ts:28 | `expect(err).toMatchInlineSnapshot` |
| shellless throws a descriptive error when a sampler argument is not dereferenced | typegpu/tests/tgsl/shellless.test.ts:507 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws a descriptive error when a slot argument is not dereferenced | typegpu/tests/tgsl/shellless.test.ts:487 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws a descriptive error when a texture argument is used | typegpu/tests/tgsl/shellless.test.ts:467 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws a descriptive error when a texture view argument is not dereferenced | typegpu/tests/tgsl/shellless.test.ts:533 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws a descriptive error when an accessor argument is not dereferenced | typegpu/tests/tgsl/shellless.test.ts:553 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws a descriptive error when an invalid argument is used | typegpu/tests/tgsl/shellless.test.ts:442 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws error when resolving function that expects arguments | typegpu/tests/tgsl/shellless.test.ts:313 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws error when resolving function with destructured parameters | typegpu/tests/tgsl/shellless.test.ts:340 | `toThrowErrorMatchingInlineSnapshot` |
| shellless throws error when resolving function with only optional parameters | typegpu/tests/tgsl/shellless.test.ts:327 | `toThrowErrorMatchingInlineSnapshot` |


The pass build drops the trace formatter and the bare source lookups in initializer checks. Its mapped error module falls from 1,206 to 637 minified bytes. The arithmetic family module falls from 209 to 157 bytes. The 118-byte brief source printer and the 443-byte type formatter remain reachable.

## Accounting

The source maps cover the final minified output. The mapped app equals the benchmark byte for byte. The module lists show referrers. The function lists include retained functions, closures, classes and tables over 300 bytes with sample callers. Inclusive spans can overlap. The plain lists use the supplied function estimator before final minification.

| Build | Modules | App | Resolve | Plain app |
|---|---|---|---|---|
| m3 | [Inventory](m3/modules.md) | [Functions](m3/app-functions.md) | [Functions](m3/resolve-functions.md) | [Estimates](m3/plain-functions.md) |
| m3-msg | [Inventory](m3-msg/modules.md) | [Functions](m3-msg/app-functions.md) | [Functions](m3-msg/resolve-functions.md) | [Estimates](m3-msg/plain-functions.md) |
| walk | [Inventory](walk/modules.md) | [Functions](walk/app-functions.md) | [Functions](walk/resolve-functions.md) | [Estimates](walk/plain-functions.md) |
| walk-msg | [Inventory](walk-msg/modules.md) | [Functions](walk-msg/app-functions.md) | [Functions](walk-msg/resolve-functions.md) | [Estimates](walk-msg/plain-functions.md) |

For each feature I removed its mapped spans, recompressed at Brotli quality 11 and scaled the differences to sum to the real total. These are estimates. An actual rebuild gives the marginal saving. [App grouping](walk/app-groups.txt) and [resolve grouping](walk/resolve-groups.txt) give the membership. Loops in `statements` count toward the walk. The separate loop row covers the for-of and template modules. Raw deltas before scaling appear in each build's `app-features.md` and `resolve-features.md`.

### App by feature

Each cell gives minified / attributed Brotli bytes. Usage describes the three-entry app.

| Feature | Used | Base | Base with pass | Head | Head with pass |
|---|---|---:|---:|---:|---:|
| Entry and runtime | yes | 5312 / 1477 | 5312 / 1499 | 5312 / 1511 | 5312 / 1419 |
| Console and log reflection | no | 6473 / 2010 | 6104 / 1969 | 6472 / 2026 | 6105 / 2024 |
| JS source in diagnostics | no | 142 / 85 | 118 / 79 | 142 / 103 | 118 / 31 |
| Schema navigation proxies | no | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| JS loops and templates | no | 2178 / 650 | 1925 / 636 | 2202 / 707 | 1773 / 516 |
| Raw source, externals and tokenizer | partly | 8030 / 3085 | 7467 / 2913 | 8030 / 3015 | 7467 / 2872 |
| Names and reserved words | yes | 5271 / 1788 | 5271 / 1751 | 5271 / 1735 | 5271 / 1771 |
| WGSL printing and discovery | partly | 13812 / 4624 | 13596 / 4631 | 13810 / 4670 | 13598 / 4555 |
| Typing and conversion | partly | 16035 / 4962 | 14553 / 4469 | 15994 / 4979 | 14462 / 4461 |
| IR and traversal | partly | 2968 / 968 | 2945 / 879 | 2973 / 929 | 2956 / 916 |
| Automatic IO | no | 2669 / 682 | 2543 / 697 | 2669 / 749 | 2543 / 637 |
| Stage shells and IO | partly | 5330 / 1691 | 5147 / 1666 | 5326 / 1668 | 5151 / 1600 |
| Binding, effects and context | partly | 12246 / 3599 | 11187 / 3238 | 12246 / 3612 | 11187 / 3314 |
| Shader walk and lowering | partly | 49274 / 14550 | 40057 / 11761 | 48168 / 14250 | 39457 / 11664 |
| Math and standard library | partly | 9444 / 2899 | 8394 / 2525 | 9253 / 2819 | 8203 / 2399 |
| Matrices | no | 5562 / 1085 | 5497 / 979 | 5562 / 1057 | 5497 / 978 |
| Half precision arithmetic | no | 709 / 361 | 709 / 348 | 709 / 315 | 709 / 358 |
| Buffer codecs and patches | partly | 20629 / 4437 | 19819 / 4283 | 20629 / 4420 | 19819 / 4340 |
| Layouts and vertex formats | partly | 5356 / 1395 | 5226 / 1335 | 5356 / 1377 | 5226 / 1300 |
| Data schemas and vectors | partly | 19471 / 3967 | 17678 / 3503 | 19471 / 4003 | 17678 / 3540 |
| Texture uploads, clears and mipmaps | no | 6027 / 1950 | 5576 / 1766 | 6027 / 1895 | 5576 / 1807 |
| Textures and samplers | partly | 12835 / 2709 | 10824 / 2422 | 12835 / 2793 | 10824 / 2448 |
| Queries, timing and immediates | no | 4606 / 1154 | 3850 / 948 | 4606 / 1157 | 3850 / 904 |
| Buffers and bind groups | partly | 12336 / 2819 | 10404 / 2383 | 12336 / 2820 | 10404 / 2286 |
| Root, pipelines and passes | partly | 32400 / 7509 | 30654 / 6969 | 32400 / 7543 | 30654 / 7111 |
| Errors, logging and shared utilities | partly | 6782 / 1818 | 5599 / 1464 | 6375 / 1718 | 5030 / 1368 |
| Total | | 265897 / 72274 | 240455 / 65113 | 264174 / 71871 | 238870 / 64619 |

### Resolve by feature

| Feature | Base | Base with pass | Head | Head with pass |
|---|---:|---:|---:|---:|
| Entry and runtime | 2781 / 867 | 2779 / 760 | 2781 / 754 | 2781 / 789 |
| Console and log reflection | 130 / 120 | 130 / 39 | 130 / 43 | 130 / 64 |
| JS source in diagnostics | 142 / 139 | 118 / -37 | 142 / 51 | 118 / 54 |
| Schema navigation proxies | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| JS loops and templates | 2177 / 709 | 1924 / 608 | 2201 / 624 | 1772 / 518 |
| Raw source, externals and tokenizer | 12652 / 4554 | 11795 / 4356 | 12652 / 4719 | 11799 / 4292 |
| Names and reserved words | 5271 / 1845 | 5271 / 1740 | 5271 / 1757 | 5271 / 1780 |
| WGSL printing and discovery | 13777 / 4610 | 13563 / 4642 | 13777 / 4690 | 13562 / 4583 |
| Typing and conversion | 15778 / 4773 | 14330 / 4443 | 15726 / 4895 | 14244 / 4360 |
| IR and traversal | 2904 / 1024 | 2884 / 975 | 2912 / 960 | 2892 / 885 |
| Automatic IO | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Stage shells and IO | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Binding, effects and context | 12108 / 3644 | 11211 / 3346 | 12108 / 3785 | 11211 / 3375 |
| Shader walk and lowering | 49897 / 14254 | 40760 / 12096 | 48792 / 14625 | 40163 / 11735 |
| Math and standard library | 9324 / 2791 | 8325 / 2581 | 9156 / 2727 | 8157 / 2431 |
| Matrices | 315 / 211 | 315 / 116 | 315 / 39 | 315 / 146 |
| Half precision arithmetic | 632 / 438 | 632 / 283 | 632 / 273 | 632 / 334 |
| Buffer codecs and patches | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Layouts and vertex formats | 563 / 229 | 563 / 163 | 563 / 159 | 563 / 236 |
| Data schemas and vectors | 12902 / 2758 | 12297 / 2510 | 12902 / 2802 | 12297 / 2564 |
| Texture uploads, clears and mipmaps | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Textures and samplers | 264 / 151 | 264 / 73 | 264 / -54 | 264 / 56 |
| Queries, timing and immediates | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Buffers and bind groups | 186 / 127 | 186 / 112 | 186 / -11 | 186 / 115 |
| Root, pipelines and passes | 397 / 128 | 397 / 56 | 397 / 46 | 397 / 164 |
| Errors, logging and shared utilities | 5084 / 1421 | 4479 / 1202 | 4697 / 1393 | 4021 / 1181 |
| Total | 147284 / 44793 | 132223 / 40064 | 145604 / 44277 | 130775 / 39662 |

## What keeps code alive

* The generator receives arbitrary Tinyest trees. A switch, template literal or loop has no separate import to register a handler. The app enters both dispatchers. The optional unroller and range-loop implementation are already absent. So are the linker implementation, parser, validator logic, JavaScript and GLSL targets. Generic child iteration still uses IR metadata.
* A captured JavaScript Math function resolves through `mathToStd`. CPU folding can call the implementation. Operators also need vector and matrix arithmetic. The shader app has no explicit comptime call, but schemas such as `arrayOf` use the same callable protocol. Taking a reference for a pointer parameter reaches `refCall` even without a direct import of `d.ref`.
* Entry shells accept WGSL strings, tagged templates and JS through the same factory. The root's guarded callback also builds raw code. The printer handles parsed and generated nodes through one target. Raw name discovery, lexical comment boundaries and minification share the tokenizer. The return value of flattening exposes inferred dependencies, including for non-linker callers.
* Slot bindings also hold stage and language. The stage-specific transform and replay paths serve ordinary pipeline generation. Binding collection discards folded-away uses before numbering. Dropping it would change layouts. `collect` has just one linker caller but would need access to the private frame. Moving it alone saved 51 minified bytes.
* `Generator` is exported through `typegpu/~internal`. Its `describe` method still names the innermost `d.ref` trace entry. Shell-less specialization strings expose parameter type names. These are observable even when the pass strips the outer message. The Tinyest source weak map, argument-source stack, immutability table, conversion warnings and comparison hints have already disappeared in production. The separate location map for IR nodes also supports metadata copying. Raw metadata has to be decoded even when its coordinate map is discarded.

## What did not pay and what the maintainer can decide

I used Rolldown load hooks against saved builds. A knockout can break valid programs. Numbers are ceilings under each control and overlap. Every row below is **app bytes saved** as minified / Brotli. A negative number means growth. Brotli movement around 50 bytes is noise.

| Control | Knockout or substitution | Regular | With pass |
|---|---|---:|---:|
| [m3](shader.log) | Loop and switch handlers | 5266 / 1432 | 4488 / 1358 |
| [m3](shader.log) | Logical, conditional and template expressions plus null and string literals | 1530 / 428 | 1262 / 375 |
| [m3](shader.log) | WGSL expr, stmt and type | 5257 / 1680 | 5257 / 1660 |
| [m3](shader.log) | Raw printing and line comment check | 529 / 76 | 529 / 140 |
| [m3](shader.log) | Fold, materialization and struct cast helpers | 1249 / 235 | 1054 / 236 |
| [m3](shader.log) | Slot and probe operations | 676 / 132 | 676 / 214 |
| [m3](shader.log) | Pure source and operand descriptions | 0 / 0 | 192 / 53 |
| [m3](shader.log) | Only convert the local loop message constants into calls | -24 / 28 | 194 / 238 |
| [m3](shader.log) | Drop prototype resets | 544 / 82 | 544 / 81 |
| [m3](shader.log) | Remove the describe method | 89 / 57 | 90 / 104 |
| [m3](shader.log) | Stub type, expression, value and source diagnostic printers | 674 / 147 | 653 / 133 |
| [text](rank.log) | Pure overload tables and direct production signatures | 149 / 96 | 149 / 80 |
| [text](rank.log) | Same and the shorter CPU error | 244 / 54 | 244 / 136 |
| [text](rank.log) | Inline the numeric Tinyest tags | 859 / 221 | 842 / 285 |
| [text](rank.log) | Bypass mapped body decoding | 318 / 71 | 316 / 49 |
| [walk](finextra.log) | Remove JS Math mapping | 1925 / 592 | 1884 / 596 |
| [walk](finextra.log) | Remove generator schema, comptime, view and construction fields | 2826 / 813 | 2246 / 697 |
| [walk](finextra.log) | Raw entry handling | 6157 / 2104 | 5865 / 1999 |
| [walk](finextra.log) | GPU log generator class body | 5060 / 1495 | 4809 / 1459 |
| [walk](finextra.log) | Comptime schema call implementation | 368 / 45 | 161 / 24 |
| [walk](finextra.log) | Switch handling alone | 1642 / 467 | 1295 / 364 |
| [overloads](more.log) | Return each statement handler result directly | 1 / 4 | 1 / -46 |
| [overloads](more.log) | Build IR clauses directly | 219 / 45 | 223 / 54 |
| [overloads](more.log) | Also fold fallthrough validation and pruned-block emission into grouping | 273 / 165 | 275 / 72 |
| [walk](final-lanes.log) | Both generator dispatch bodies, including used branches | 29180 / 8170 | 23129 / 6455 |
| [walk](final-lanes.log) | Loop and switch printing | 489 / 226 | 489 / 123 |
| [walk](final-lanes.log) | Schema signatures | 713 / 132 | 613 / 176 |
| [walk](final-lanes.log) | Builtin and extension discovery cases | 452 / 124 | 452 / 130 |
| [walk](final-lanes.log) | Collect method only | 51 / 65 | 51 / -33 |
| [walk](final-lanes.log) | Collect and nested memo conflict handling | 174 / -15 | 174 / -3 |
| [walk](final-lanes.log) | Reachable binding collection | 617 / 141 | 617 / 57 |
| [walk](final-lanes.log) | Track no inferred struct dependencies | 211 / 53 | 211 / 57 |

* The grammar probes remove working syntax. Making it opt-in would require an API for selecting a grammar or a build-time proof about every incoming shader. The printer knockout includes ordinary expressions. It is an upper bound on the whole dispatcher. The more limited printer probe removes switch, loop, for, while and break-if cases.
* Removing raw entries would require a new stage interface and a typed implementation of guarded compute. GPU console calls need no import of a logging feature. Moving generation behind an explicit registration would change existing programs. The console probe leaves CPU drainage in place.
* The Math knockout would require users to spell the std operations. The linker experiment removes collection and reentrant memo conflict handling. A separate context policy costs more indirection for a small ceiling. Removing inferred dependency metadata changes what custom target consumers receive.
* Inlining Tinyest tag numbers would require a coordinated representation or build change. Duplicating the catalogue in TypeGPU risks mismatches with the installed compiler. Bypassing metadata decoding would misread mapped ASTs. Both remain intact.
* The larger maintainer choice is the optional pass itself. At this head it saves 25,304 / 7,252 app bytes and 14,829 / 4,615 resolve bytes. Users would lose the guarded production messages. Keeping causes, traces and error identities does not recover the missing text.

## Checks and hurdles

| Step | Files identical to base2 | Development passed / failed | Production passed / failed | New production failures vs m3 | Types, style, cycles |
|---|---:|---:|---:|---:|---|
| [text](text.run) | 283 / 283 | 5405 / 0 | 5074 / 332 | 12 | clean |
| [overloads](overloads.run) | 283 / 283 | 5405 / 0 | 5072 / 334 | 14 | clean |
| [walk](walk.run) | 283 / 283 | 5405 / 0 | 5072 / 334 | 14 | clean |

All three runs used the non-browser suite. Each development run includes one expected failure, two skipped tests and one todo. The merged suite has one fewer pass than the original first-round brief. The production comparison uses the 320 failures from the merged head. All 320 remain, with zero new shader text failures. The linker, parser, validator, GLSL and JavaScript tests ran with the suite. No tests were edited.

The ordinary data-only bundle moved from 23891 / 6859 to 23783 / 6815 and all exports from 344658 / 92251 to 342742 / 91887. With the optional pass data moved from 22272 / 6314 to 22164 / 6272 and all exports from 307900 / 82529 to 306213 / 82162. The esbuild app moved from 314377 / 86898 to 313191 / 86853, or 284234 / 78575 to 283513 / 78630 with the pass. The latter is 55 extra compressed bytes in esbuild despite fewer source bytes. The headline budget uses Rolldown.

[Interleaved Node timing](inter3.log) against the supplied `final` reference gave paired medians of −8.3% for particles and +3.3% for procedural. The latter ranged from −8.3% to +63.0% at p10 and p90. An [18-round repeat](repeat.log) including the merge gave −7.7% and −5.2% for this head against the same reference. A [direct 18-round comparison](pair.log) to the saved distribution of `24c8c0c91` measured +0.9% and +1.2% paired medians. No slowdown above 2% repeated. The harness imports multiple copies of the package, which triggers the duplicate-version warning.

Both [workload outputs](wl-output.log) also matched the starting merge byte for byte, 3853 bytes for particles and 69590 for procedural.


The first extraction accidentally returned before formatting a missing parameter. Four development assertions caught it. The corrected build passed. Lint identified three now-redundant internal constructors. I rebuilt the postprocessed column after removing them. The original `text-msg` output predates the cleanup. The corrected measurement is `wording-msg`. During the text capture the 5,000-local timing check was noisy. The standalone development suite and subsequent corpus run passed it.

I advanced the branch to the newer local merge before committing. The initial matrix experiment is excluded after the scope change. [Runtime handoff](MATRIX.md) has its own patch and measurements on the earlier base. No runtime changes are part of this branch.
