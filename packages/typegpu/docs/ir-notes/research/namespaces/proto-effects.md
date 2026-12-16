# Prototype 3 · Deriving effects from the generated program

Branch `derive-effects-from-ir`, HEAD `a9fde9593fa233d55c1138ac86271794cd5e8377`. Base `23df8e109ca903391707867d92cb42af0233caec`. The V27 fix is separately pickable as `ab4826401dcf4be850144117bb7b3f6d0d69dd9f`. Local commits only.

**Recommendation.** Keep generation scoped. Adopt the extension slots independently. Derive resource requirements from reachable declarations during a common link-planning pass. Preserve explicit inclusion edges from generation, even for calls that disappear. A global weak cache is observably wrong with the existing JS API.

## What runs

The experimental API takes an opaque object as a generation key. Two independent namespaces can share generated nodes without sharing names or installation. Without a token, the namespace itself is the key, so independent default calls still recapture JS. The old namespace API and nesting semantics remain. No new linker or Three adapter is part of this prototype.

```ts
const generation = {};
const { namespace, resolveToIR } = tgpu['~unstable'];
const a = namespace({ generation });
const b = namespace({ generation });
const ir = resolveToIR([entry], { names: a });
const same = resolveToIR([entry], { names: b }).roots[0] === ir.roots[0];
const first = tgpu.resolve([entry], { names: a });
const second = tgpu.resolve([entry], { names: b });
```

The shell-less test verifies identity and independent naming with a collision in only one output. Use a token only for a fixed capture environment, without embedded names, host-dependent getters or observable generation callbacks. The token can be the root for a caller who can guarantee that contract. No automatic root-wide reuse.

## Verdicts

All six probes, ProbeFrame, probe transforms and transitive payload replay are gone. The remaining `#collect` saves direct generation dependencies for legacy claims and forced inclusions. `#store` stores an item or lazy result, its slot key and those edges. A lazy hit still splices in its dependencies. Facts below are collected **before lowering**, on generated nodes with identity side tables. A serialized module alone is insufficient.

| Effect | Verdict and evidence |
| --- | --- |
| Layout use | Derivable. Reverse-map the shared group attribute to its layout. Scan reachable globals, including template references and previously emitted declarations. The existing per-module allocator still reserves explicit pins first. The shared-namespace layout and nested prepass tests pass unchanged. |
| Fixed bindings and stage visibility | Derivable. Map automatic binding attributes to their resource and layout entry. Visit declarations once per incoming stage, union visibility, preserve unrestricted use if any path is stage-less. Tag entry nodes when leaving withShaderStage, since raw entry functions have no structured stage attribute. A test reaches a single helper through structured vertex and raw fragment entries, then through the emitted fragment alone. The returned layout narrows correctly. |
| Immediate | Derivable for shader use. Map the declared global to the immediate, reject a second identity at module collection. The old eager trace is lost. Two snapshots now check the same conflict text without a generation stack. A removed use no longer creates a conflict or a host requirement. |
| Log use | Reachable site metadata is derivable. Mark the generated logging callee with its ID and metadata, rebuild a fresh ID map each time. Verify IDs [1,2], [2], [1] for two outputs sharing a root and then another root. ID allocation and buffers are still generator inputs. They are baked into generated calls and serializer bindings, so a walk cannot renumber them. Dead logs can allocate or consume IDs during generation, even when no log resources are returned. |
| Explicit roots | **Not recoverable from ordinary IR references.** A folded `pair().length` drops the complete helper, including any operand one might put only on that function. A nested resolve inside a lazy can even return a primitive. Keep direct forced-root edges in the generating specialization's dependency list, walk those edges only in sessions that have inclusions, and append the required globals to module roots. No root payload sets are replayed. A reachable-function-only scheme would lose the KEEP constant in the new folded test. Existing declare, nested claim, failed-generation and lazy tests still pass. This relies on M1's generation graph. If M1 goes away, retain a small separate inclusion graph or propagate forced edges across folding. |
| Schema reads | The observable need for reachable struct name hints is derivable. The first owner of a struct node supplies its current name during the walk, including through decorated or nested types. Deleted generation counters and read-frame save/restore. Cached rename, frozen schemas and existing data tests pass. No record of discarded reads remains. Historical IR still shares mutable struct hints. |
| Claims and arbitrary host reads | Claims about what an ancestor reached are generation history and remain in this prototype. The host getter side effects described in the usage study leave no general IR evidence. Three's own integration was not changed or fixed here. An explicit host reference or owner edge would be needed. |

**Differential check.** The scratch probe `bench/contrast.ts` runs against each build's bundled library. For a cached pipeline using only the static length of a helper result, both emit the same compute function with `const n = 2;` and `const KEEP = 3u;`. Parent metadata has two layouts, a catch-all, an immediate and log resources. The prototype returns zero layouts and none of the other three. This intentionally changes what “used” means to reachable shader requirements plus explicit roots. Exact generation history cannot be reconstructed this way. See `contrast-rebind.log`.

**Why another walk.** The interface returns numbered bindings for `resolveToIR` without any flattening. A later explicit index can displace an earlier automatic one. Lowering may replace nodes, and a printer can skip already emitted subgraphs that still determine host metadata. Collecting only as the printer emits would miss all three cases. The expression walk uses an explicit stack for deep chains and honors the flattener's deferred binary operand rule, which fixed two ordering failures. Other unusual operand orders could still differ from historical generation order (unverified). A future common discovery pass can collect direct edges and requirements together, then allocate, then print.

## Cache-key experiment

**Rule.** Every input observed during generation must be immutable for the session, read through a tracked slot with equality over a stable value, or force isolation. This includes transitive reads on a hit. Unread options should not split a specialization. Printing-only inputs belong after generation. Arbitrary JS can neither be proved pure nor safely keyed by resource identity.

- V27 failed before the patch (`v27-before.log`). After an f16 prepass, an unenabled caller still returned 1f instead of 2f. The new test mutates the original extension array, resolves plain, resolves enabled again, then reuses plain. Independent boolean slots capture the checks, including validation of odd-sized buffers. Direct generation access to the extensions array was removed. Language reads now go through the existing language slot too.
- The first trial used one global rootless cache and a weak cache per WGSL root, with the shell-less repository and logger inside each. The 3,806-test run had 14 failures (`global.log`). Five exposed stale JS values in tgslFn's recapture and null comptime cases, both metadata recapture versions and comptime returning a reference. A sixth exposed a nested rootless resolve emitting the render pipeline's already claimed readA and layout again. The other eight were three removed-probe inspections, two immediate traces, two numbering order changes and the deep expression overflow. The first trial is preserved in `per-root.patch` relative to the V27 commit plus `per-root-cache.ts` for the then-untracked cache file.
- The final session cache is globally weak on the token, weak on each item and lazy within it. Move the shell-less repository with the cache or the same fn/argument signature gets a second specialization key. Keep non-logging entries usable across rootless and rooted requests. A logger slot keys placeholder vs real code. Weak per-logger partitions prevent long-lived functions and shared serializers from holding roots alive. A buffer reference reads the slot for serializer specializations too. A nested claim propagates logger dependence. The existing GC suite passes, including shell-less closures and five disposed logging roots with and without numeric serialization. This does not prove arbitrary resources used as slot values are collectible while the specializing function lives.
- Custom generator overrides get a fresh cache per request, preserving within-call deduplication and generator observations. Tested after a default prepass and checked the default cache remained intact. Repeated custom-generator outputs in one namespace can get distinct declarations. This prototype does not promise deduplication across those calls.
- **Observed unsafe opt-in case.** A lazy returns raw code from a nested `resolve({template:'seed()', ...})`. Change the captured naming scope, reserve `seed` for a constant, then reuse the token. Parent regenerates `seed_1() + seed_1()`. Prototype prints `seed_1() + seed()`, accidentally calling the constant. With an unchanged capture pointing to the first scope, both builds have this problem. See `contrast-rebind.log` and `contrast.log`. A slot for extensions cannot fix a name already embedded in opaque JS text. Carry handles to link time or isolate such callbacks. Name hints on non-struct resources can also be stale with intentional sharing (inferred).
- Part C holds for the tested declared inputs. It does not hold for arbitrary callbacks, mutable captures, renaming or host effects. No enforcement boundary yet prevents these. Rules A and B were outside this prototype. Legacy claims, delta emission, rollback and per-resolution numbering remain. This does not address sequential collisions, directive ordering or mixed-target emission.

## Source and verification

`git diff --numstat 23df8e109 HEAD` relative to packages/typegpu. Source +354/−524 (net −170), tests +183/−87, total +537/−611.

| File | Added | Removed |
| --- | ---: | ---: |
| `src/core/declare/tgpuDeclare.ts` | 1 | 2 |
| `src/core/immediate/immediateVar.ts` | 4 | 2 |
| `src/core/resolve/bindingUse.ts` | 139 | 27 |
| `src/core/resolve/generationCache.ts` | 50 | 0 |
| `src/core/resolve/moduleRoots.ts` | 0 | 9 |
| `src/core/resolve/namespace.ts` | 12 | 81 |
| `src/core/resolve/probe.ts` | 0 | 60 |
| `src/core/slot/internalSlots.ts` | 8 | 0 |
| `src/data/wgsirNode.ts` | 19 | 99 |
| `src/resolutionCtx.ts` | 102 | 188 |
| `src/std/extensions.ts` | 2 | 1 |
| `src/tgsl/consoleLog/logGenerator.ts` | 11 | 26 |
| `src/tgsl/consoleLog/types.ts` | 1 | 13 |
| `src/types.ts` | 4 | 15 |
| `src/wgsir/flattenWgsl.ts` | 1 | 1 |
| `tests/generationCache.test.ts` | 127 | 0 |
| `tests/immediates.test.ts` | 2 | 10 |
| `tests/internal/bindingUseProbe.test.ts` | 27 | 77 |
| `tests/tgsl/extensionEnabled.test.ts` | 27 | 0 |

**Tests run.** Non-browser Vitest from the root, using the requested project filter and package test directories. Core 3,811 passed in 227 files. Three 24 passed in 2 files. GL 273 passed, 2 skipped in 18 files, after allowing its headless Chromium runner outside the sandbox. GL was repeated on the final commit (gl-final.log). `pnpm run test:types` completed with the docs project's 15 hints, `pnpm run test:style` passed. Logs in this folder. No browser project, GPU hardware execution or docs example snapshot sweep was run.

**Every test edit**

- `immediates.test.ts` “registers an immediate used by cached code” and “throws when two different immediate variables are used in one shader”. Hand-edited both diagnostics. Removed the root → function → proxy → immediate stack prefixes, retained variable names and the single-immediate rule. The conflict is now diagnosed after generation.
- `internal/bindingUseProbe.test.ts` “includes stage-less uses when a utility first used by a vertex shader is reused by a regular function”, “assigns the vertex stage when the cached utility is reached inside a vertex shader”, “only gives the binding vertex visibility when nothing outside a stage uses it”. Replaced all eight private probe snapshots with actual layouts on subsequent cached requests. Utility and ordinary helper remain unrestricted, vertex main remains vertex-only. Kept all three aggregate layout expectations. Descriptions no longer refer to replay.
- `tgsl/extensionEnabled.test.ts` added “specializes a cached caller on the extensions its helper read” for V27. Existing test unchanged.
- `generationCache.test.ts` added five cases for shell-less identity across naming scopes, custom generator isolation, folded helper vs explicit root, mixed raw and structured visibility, and log maps plus buffer identity across sessions' outputs and roots.
- No WGSL snapshot was updated. No snapshot update mode used.

## Measurements

Apple M5 Pro, macOS 27.3 arm64, Node 26.15.0, Bun 1.4.5, pnpm 11.1.2. Both revisions built in this worktree while clean at their respective commits. The stock `bundle-size.mjs` ran three repetitions at each revision. All three size results matched within each build. Resolve entry, bytes:

| Bundler | Minified parent → prototype | Brotli parent → prototype | gzip parent → prototype |
| --- | ---: | ---: | ---: |
| esbuild | 329,387 → 329,541 (+154) | 82,530 → 82,730 (+200) | 98,583 → 98,817 (+234) |
| Rolldown | 199,048 → 199,211 (+163) | 52,109 → 52,159 (+50) | 60,983 → 61,132 (+149) |

The stock perf harness in scratch was changed only to save the generated unminified programs and defer execution. `bench/interleave.mjs` ran the original worker on those saved files, interleaving parent and prototype in AB, BA, AB order twice. The build-only perf JSON files have empty result arrays. Raw timings are in `bench/results/{first-interleaved-effects,interleaved-effects}.json`. `bench/summarize.mjs` pools both series, checks WGSL hashes and prints the process-median ranges in `pooled.log`. Six fresh processes per build and runtime. Particles used 1,000 warmups and 3,000 samples per process, procedural 100 and 250. Cold means a fresh strict naming and generation scope per call after JIT warmup.

| Cold workload | Parent median ms | Prototype median ms | Change | Parent / prototype range of process medians ms |
| --- | ---: | ---: | ---: | --- |
| Particles Node | 0.1782 | 0.2045 | +14.8% | 0.166–0.192 / 0.189–0.231 |
| Particles Bun | 0.1352 | 0.1431 | +5.9% | 0.125–0.148 / 0.125–0.167 |
| Procedural Node | 9.983 | 11.090 | +11.1% | 6.938–12.532 / 6.962–20.535 |
| Procedural Bun | 7.557 | 7.374 | −2.4% | 5.965–10.073 / 5.538–11.227 |

Both workloads produced identical SHA-256 across builds, engines and runs. Particles 13 functions / 4,061 bytes, procedural 255 / 118,928. Median Node allocated bytes per resolve fell from 939,869 to 762,497 on particles and changed from 16,808,117 to 16,862,496 on procedural. These are V8 cumulative allocation estimates, not retention.

**Pipeline microbenchmark.** Same production esbuild setup with `bench/pipeline.ts`, one compute pipeline using a fixed uniform and a layout, mock device, no GPU compilation. Each of six Node processes warmed up five batches then measured seven. Pooled median of the 42 batch means per build, microseconds per call. After the prepass, each prepared namespace is used for one timed first emission. Setup is outside the timer.

| Operation | Calls per batch | Parent µs | Prototype µs | Parent / prototype process median range µs |
| --- | ---: | ---: | ---: | --- |
| Fresh resolveWithContext | 2,500 | 8.939 | 10.756 | 7.75–16.71 / 9.59–12.86 |
| Warm first emission after resolveToIR | 200 | 5.053 | 4.604 | 3.55–7.50 / 4.04–6.18 |
| Shared namespace, already emitted, resolveWithContext | 15,000 | 3.119 | 3.125 | 2.43–6.81 / 2.72–3.82 |
| Shared namespace, IR only | 15,000 | 3.162 | 3.106 | 2.73–7.90 / 2.66–3.44 |

The worker checked equal cold and warmed output, empty re-emission and nonempty resources. Wall times were noisy on this shared machine. In particular, procedural Node changed direction between series (−13.7%, +40.3%). There is no persuasive warm speedup. The cleanest signal is the extra cold cost on Node particles despite fewer allocated bytes. A separate walk also makes a repeated hit proportional to the reachable IR instead of a short list of recorded resources.

## Next implementation

Build a reusable declaration discovery pass common to numbering and all printers, with ordered direct edges cached lazily. Test the allocation order of calls, indexes, assignments and templates beyond the covered binary case. Store forced roots on generated pieces that survive pruning. Give immediate conflicts a path reconstructed from the discovery stack. Make log sites symbolic until a module owner allocates IDs and buffers. Treat generation sessions as an opt-in fixed environment and reject or isolate nested name capture. Avoid global caching for ordinary JS callbacks. These follow-ups are proposals, not measured here.
