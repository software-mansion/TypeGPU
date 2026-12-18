# Raw WGSL on the resolve path

Branch `ir-v2-small-raw`, head `30734d85b`. The lit-surface app shrank by 1,892 minified bytes and 488 brotli bytes in Rolldown. The raw group shrank 1,271 bytes to 10,521. This misses 6,000 by 4,521 bytes. Both overloaded APIs keep the raw reader reachable. The public API and tests are unchanged.

## Measurements

All sizes are bytes. RD means Rolldown, ES means esbuild. Only the group and the first resolve column are minified. Times are percent change against the paired `final` round, particles / procedural. For Node I took the median of three process medians. Bun has one process per step.

| Commit | Step | RD group | RD resolve min | RD resolve br | ES resolve br | RD data br | ES data br | Node % | Bun % |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| ffe1a478d | Starting point | 11792 | 214689 | 60246 | 90589 | 10590 | 11271 | 0 / 0 | 0 / 0 |
| 1bf3a440a | Shell readers | 10948 | 213338 | 59913 | 90616 | 10590 | 11271 | −2.75 / −3.86 | −6.93 / +6.39 |
| 9651ce5fb | Bind free tokens | 10460 | 212789 | 59847 | 90643 | 10590 | 11271 | +0.30 / −0.87 | −2.32 / +5.05 |
| 30734d85b | Optional signature reader | 10521 | 212797 | 59758 | 90483 | 10590 | 11271 | +0.57 / −4.07 | −0.35 / +3.63 |

No repeatable slowdown above 2% in the requested workloads. Bun procedural was slower in the original order. Swapping the two IR builds gave +0.80% and −2.69% for procedural, +2.18% and −0.69% for particles on the final step. Step two also gave +0.87% and −5.15% on procedural after swapping. The machine was busy. Node particles ranged from −8.82% to +3.77% across final processes. I would draw no speedup conclusion.

I instrumented scratch copies of the final workloads to throw on entering rawFragment. Both ran and matched the original shader bytes (3,853 and 69,532). These workloads measure the shared path. They do not measure throughput for parsing user WGSL.

## What the bundle contains

The first measurement reproduced the brief. I parsed Rolldown's plain output with the TypeScript parser and minified its declarations with esbuild, using the same scale as groups.mjs. Estimates in bytes follow. Nested functions count towards their enclosing function.

| Source | Costs |
| --- | --- |
| rawSource | 2,868 for the lexical pass and assembly, including 382 for paths and 208 for compact headers. 608 for header snippet expansion, 429 for aliases, 454 for directives. |
| externals | 264 to merge maps, 304 to follow namespaces, 1,670 to bind raw references. Binding includes 699 for insertion, 239 to split text at free identifiers, 213 for header fields and dependencies. |
| gen/raw | 867 to parse signature types, 262 for the mismatch check, 1,494 to emit ordinary and entry functions, 199 for templates. The snippet-only expression and local binding functions already shake out. |
| Other | 568 tokenizer, 703 type names including 258 for composite types, 436 minifier, 249 tags. readHeader costs another 724 in the generator group. |

On main, externals used a regex replace callback to splice strings and rename JS objects. Here a fragment has to replay bindings through the memo, carry declaration dependencies, remember which names are fixed or free, protect shadowed names, preserve namespace trivia and supply per-module naming hints. The map merge costs about the same. Most of the growth comes from binding fragments.

## Changes

1. Each shell supplies the reader for the kind of source it accepts. Only stage factories import the code that validates and emits entry IO. Shell-less functions and auto IO use neither reader. The statement walk recognizes a declaration by a shared base class. Checking the concrete class used to retain the declaration implementation and the template reader. Shared commit 1bf3a440a touches fnCore.ts, tgpuFn.ts, tgpuComputeFn.ts, tgpuFragmentFn.ts, tgpuVertexFn.ts and tgsl/gen/statements.ts. The overload enforces a reader for a possible string implementation. The entry reader assumes the entry factories supply entryInput.
2. Free identifiers are tokens in the parts list. The binder assigns a final index on emission. This removes a parallel offset list and a second text split. A namespace lookup stops at the first resolvable value, in the same pass. Only the entry reader knows how to bind positional inputs. A for initializer and its body leave scope together. The parts union now includes tokens as well as strings and references.
3. All four entrances use rawFragment. Only ordinary function shells pass a signature reader. This adds an optional reader object and callback to the shared scan. It lets standalone resolve and stage exports drop expansion, aliases and readHeader. Binding splits nested type closers after snippet insertion. The type parser no longer tracks a pending second closer. I reverted the intermediate String.raw shortcut to keep the original handling of invalid cooked escapes.

The final Rolldown split is 4,746 rawSource, 1,939 externals, 1,948 gen/raw, 704 type names, 567 tokenizer, 435 minifier and 180 template helpers. Moving the signature helpers out of the lexical pass costs 61 bytes in the group compared to step two. In a separate Rolldown probe (solo.mjs, previous sources transpiled in the load hook), step three alone cut standalone resolve from 56,690 to 55,919 brotli and computeFn from 23,075 to 22,227. A direct callback passed to array resolve fell from 56,759 to 55,937.

## Reachability

I tried a runtime reader method with bundler load hooks against the original dist (probe.mjs). Both held on to the branch. I also measured upper bounds by disconnecting individual edges. These controls are deliberately incomplete and were never committed.

| Control | Rolldown min / br | esbuild min / br |
| --- | --- | --- |
| Original | 214689 / 60246 | 335871 / 90589 |
| Reader selected on string implementation | 214738 / 60238 | 335936 / 90769 |
| Disconnect ordinary raw functions | 211462 / 59294 | 335914 / 90612 |
| Also disconnect resolve templates | 211034 / 59079 | 335477 / 90460 |
| Also disconnect concrete declaration import | 201834 / 56033 | 335474 / 90398 |

A shell returned by tgpu.fn may be saved and called with either a callback or a string, including a nonliteral string. The tagged call is only one entry. tgpu.resolve independently dispatches on an array or an options object with a template. Both are synchronous and the inputs can be chosen at runtime. Both bundlers retain static imports in those branches. A dynamic import would require an async API. esbuild also materializes the exported namespace and reaches the other factories.

A compatible extension would add separate callback-only fn and array-only resolve exports. Callers would need to import both, or a plugin would have to prove those call shapes and rewrite them to private equivalents. Unproven calls must keep the original exports. The tokenizer still serves the minifier and printer. The layout import is Generator.bufferViewAccepts for pointer argument conversion. The signature reader constructs a buffer tuple directly. Removing it does not shake layout.

## Working prototype

I also built the unchanged lit-surface app through a scratch two-export barrel with the TypeGPU transform enabled (exports.mjs). Both bundlers emitted byte-identical WGSL in each row. The smaller barrel avoids the extra namespace retained by esbuild, so compare only within this table.

| Exports available | Rolldown min / br | esbuild min / br |
| --- | --- | --- |
| Existing fn and resolve | 212839 / 59817 | 236191 / 67406 |
| Callback fn and existing resolve | 207685 / 58213 | 231017 / 65781 |
| Callback fn and array resolve | 201643 / 56083 | 224884 / 63589 |

Only the last row drops rawFragment. It saves 3,734 brotli bytes in Rolldown. The prototype supplies a restricted implementation behind each name at build time. Shipping that substitution unconditionally would break string and template calls. No prototype code went into TypeGPU.

## Checks and hurdles

- Seeded corpus before and after each commit, 3,981 records in 272 files. All three recursive diffs are empty. The scratch capture config seeds rawFn and targetOptions at 117440512 per test.
- The unmodified differential oracle already flags 1,792 expected-text differences at the starting commit. The reserve (592) and directives (617) cases expect explicit constant types and different blank lines. Compound (583) expects different comma spacing. The same cases still fail. I instrumented a scratch copy to dump all 12,000 current outputs and Naga verdicts, seed 0x705ca1e. The dumps compare byte for byte. Zero current throws and zero current rejections. All 5,987 Naga rejections are legacy results.
- The final unseeded non-browser suite passed 5,250 tests across 405 files with no unexpected failures. The validator reported no new rejection. This includes the linker, parser, GLSL and JS suites. Earlier runs under load hit a docs example timeout and a timing assertion. No timeout or assertion was changed.
- TypeGPU tsc, style and circular dependency checks passed. No changes in typegpu-gl. Error strings are unchanged.
- All exports, minified / brotli, RD 375793 / 97837 to 375458 / 97786, ES 381382 / 101810 to 381036 / 101794. Data stayed identical in size. ES resolve minified fell from 335871 to 335505.
- Named tsdown tree-shake suite, 358 cases. 12 shrank, 345 stayed equal, std_frexp grew one byte from 37705 to 37706. Standalone resolve and resolveWithContext each lost 6,798 bytes, computeFn lost 5,250, fragmentFn 5,251, vertexFn 5,247 and fn 1,400.
- No new GATE: commit in ffe1a478d..ir-v2-main at completion. All numbers are on this branch before integration. The branches both touch fnCore.ts, tgpuFn.ts and externals.ts.
