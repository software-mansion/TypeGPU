# Orchestrator journal

## 01:53-02:10 Orientation and contract
- The scaffold only covered types and attributes. Everything else (expressions, statements, declarations, modules, references) had to be designed before any work could be split.
- Hurdle: the change is cross-cutting. `ResolvedSnippet.value: string` is the currency of the whole codebase (168 `stitch` templates, 57 `ctx.resolve(` sites, 10 `addDeclaration`, 30 `makeUniqueIdentifier`). A big-bang switch means nothing runs until the flattener, the generator and the resolution context are all ported.
  - Mitigation: `stitch` now builds raw nodes (text with IR holes) instead of strings, so std keeps working unconverted while the core is ported, and can be converted one function at a time afterwards.
- Hurdle: IR nodes are plain tuples/numbers, so "is this snippet code or a comptime JS value" can't be answered by looking at the value (a comptime JS array `[1500, 258, 3]` looks like a node). The old code used `typeof value === 'string'`.
  - Considered: branded array subclass, symbol brand on nodes, WeakSet of nodes, wrapping nodes in a class, objects instead of tuples, range checks on value[0]. Picked: a `resolved` flag on the snippet (`rsnip` vs `snip`). No extra allocation, O(1), unambiguous.
- Hurdle: snapshots. ~1200 inline snapshots plus 64 example test files assert on exact WGSL, including generated names (`foo_1`). Names used to be handed out during resolution, interleaved with local naming. Moving naming to the flattener changes the order unless the flattener walks the IR in the same order resolution used to.
  - Decision: the WGSL flattener is a demand-driven DFS from the roots (names a global when first referenced, emits it before continuing). This reproduces the old order AND removes the need for a declaration list in the IR (a module is just roots).
- Decision: every expression node carries its type at index 1; value declarations too, so a reference (the declaration node itself) answers `typeOf` the same way. Cost measured by the shape research: ~5% heap. Benefit: GLSL/JS/WASM targets need no type inference.
- Decision: let-vs-var by flipping the node kind in place (replaces `#VAR_n#` placeholders + regex), bind group indices by patching a shared `[groupKind, -1]` node (replaces `#CATCHALL#` placeholders + replaceAll over the whole shader).
- Stress: parallelizing a refactor whose pieces can't be tested until all of them exist. Wrote a contract doc (docs/ir-port.md) with ownership by file, canonical printed forms, and the name-order rule, and made the type checker the progress signal (403 errors after the contract commit).

## Research results (02:00-02:12)
- IR shape benchmark, 68 prototypes: numeric tuples 0.82 ms build / 3.31 ms flatten / 933 B brotli; numeric objects use 23% less heap on Node but +144 B; typed arena and postfix streams are slower to build and bigger. Identity references beat wrapper refs (+51% heap). Numeric builtin tables added 743 B brotli with no consistent speedup, so builtins stay WGSL-spelled strings.
- Baseline (main): resolve bundle 43.6 kB brotli (rolldown) / 74.5 kB (esbuild); 0.281 ms per particle-system resolve, 10.97 ms per 255-function procedural resolve, 1.35 MB / 28.5 MB allocated per resolve.
- GL audit: the fallback leaks WGSL wherever std functions skip the `ctx.gen` indirection; ~60 indirection call sites; no GL test validates GLSL.

## 02:10-02:30 Core port
- 15 minutes after the contract commit the tree compiled again and 4223/4450 tests passed (the 225 failures were mostly @typegpu/gl, which still subclassed the removed generator hooks). The type checker as the progress signal worked: 403 errors -> 0.
- Hurdle: legacy formatting can't always be derived from structure. The old generator printed `i < n` bare in for-of loop conditions but `(i < n)` everywhere else, and `atomicAdd(&x, 1u)` bare but `arrayLength((&arr))` parenthesized. Reproducing snapshots byte for byte forced a `bare` formatting flag into `binaryKind` (and std kept two raw `&x` spots). A from-scratch implementation should print by precedence and regenerate snapshots once, instead of carrying formatting flags in the IR.
- Behavior change worth keeping: the old resolver emitted a declaration for everything that was *resolved*, even if the value was then thrown away (`typeOf(struct)`, comptime checks). In the IR a declaration exists only if it is reachable from a root, so those dead declarations disappear.
- A per-instance `resolved` boolean on snippets showed up in snapshots that print snippets. Replaced by a `ResolvedSnippetImpl` subclass (`instanceof` check, no field).
- The parser needed 7 node kinds the generator never produces (alias, directive, const_assert, generic attributes, attributed statements, override-sized arrays, external values). Lesson: design the node set from the WGSL grammar, not from what the generator emits.
- std: 133 of ~160 functions collapsed to "call the builtin with this name" (`codegenImpl: 'sin'`). std functions are data (name, signature, CPU impl, builtin name), only ~15 need code.

## 02:33–02:45 Integration, snapshot policy, second wave

- Removed the resolution agent's "declare everything that was resolved" emulation (`useKind` at the end of each body). It existed for exactly one snapshot. Principle kept: a declaration exists only if something reachable references it.
- Deliberately updated 9 snapshots instead of emulating the old output:
  - `discard;;` → `discard;` (3 docs examples; the old double semicolon was a bug),
  - dead declarations dropped (`std.typeOf of a struct`, `isKnownAtComptime` with an unused storage buffer),
  - declaration order follows IR reference order, not JS evaluation order (ternary → `select(f, t, cond)` now declares the false-branch constant first),
  - unstruct declarations lose a stray blank line before `}`.
- **Hurdle (my mistake):** `vitest -u <one file>` from the repo root also rewrote 6 `@typegpu/gl` test files with WGSL output while that package is mid-rewrite. Restored them from HEAD right away. Lesson: scope `-u` runs by `cd`-ing into the package, and keep `-u` off limits for agents.
- **Behavior change that can't be emulated:** a nested `tgpu.resolve` inside a comptime function can't ask "what name did the outer resolve give X", because nothing has a name until flattening. The old test relied on that. The IR-native way is `rawCodeSnippet(...).$uses({ X })` (reference by identity). With a shared namespace, whichever resolve flattens X first declares it. Test rewritten to pin both facts.
- Kind-range test in `wgsir.test.ts` only knew two tags; rewrote it to check that every kind sits in some tag block.
- State: `packages/typegpu` and docs tests are green apart from `@typegpu/gl` (being rewritten) and 2 WebGL tests in `@typegpu/three` that depend on it.
- Second wave launched: perf profiling (Opus), IR purity = no internally generated raw WGSL (Opus), `compileToJs` on real TypeGPU functions (Opus), generation-shape research with ≥10 designs (GPT).

## 02:45–03:00 Parser, WASM, flattener, GLSL done

- Parser (116 tests, 24.9 kB min / 8.3 kB br, ~150k shaders/s), WASM target (62 tests, SIMD opt-in), WGSL flattener (31 tests) and the GLSL flattener for `@typegpu/gl` all reported back. Full suite: 4569 passed, 1 failed (a test the purity agent is still writing), 2 skipped.
- `@typegpu/gl`: `glslGenerator.ts` (1534 lines, 13 overrides of generator methods) is gone, GL uses zero generation hooks. Every GLSL output of the test suite is compiled and linked by headless Chromium (ANGLE/SwiftShader); that check found a real bug in the first run (`textureLodOffset` argument order).
- Relay hurdle: an agent measured that hanging `compileToJs` off `tgpu['~unstable']` drags the JS backend and the parser into every bundle (368 kB vs 320 kB min, esbuild). Members of an object can't be tree-shaken; new IR-powered APIs have to be standalone named exports. Relayed to the owner of that API.
- Design insight from GL worth carrying into the report: raw nodes don't say which language their text is in (`rawCodeSnippet`/templates carry *target* text, three.js passes GLSL through them; `tgpu.fn`/`tgpu.declare` carry WGSL).
- Generation-shape research (23 designs, identical output): nodes-only with on-demand origin beats snippet wrappers by 21% allocation, timing within noise.
- Third wave: naming/declaration-order research (GPT), optional WGSL parsing + capabilities (GPT), GL MRT + pixel-level e2e (Opus).

## 03:00–03:15 Purity, CPU targets, optional parsing, review

- IR purity done: TypeGPU-only programs produce zero raw nodes (docs examples: 269 → 7, all user-written). `stitch` is deleted. Cost: formatting flags (`bare` on unary/address-of, `block` on comments, `compactSignature` on fn) because the same IR shape had two legacy spellings. Hidden raw producers only showed up by counting in real examples (console.log serializers, `mainCompute`, `fullScreenTriangle` were WGSL strings inside the library).
- `unstable_compileToJs` and `unstable_compileToWasm` run real TypeGPU functions (37–189× the direct CPU call for JS; WASM wins when the loop runs inside it). Both share `compileCpu.ts` and one `Boundary` interface.
- Optional parsing: `ShaderTarget.lowerRaw` hook, +61 bytes when unused, 25.6 kB when used. 266/266 docs WGSL functions lower and reprint equivalently.
- **Independent review (GPT) found 14 confirmed bugs that 4,600 passing tests didn't**: shared `[groupKind, -1]` node breaks with memoized functions across resolves (the "patch in place" shortcut I put in the contract was wrong for anything that outlives one resolve), raw fn headers naming structs, a `tgpu.declare` lost when its user is folded away (consequence of my "only reachable declarations exist" rule: explicit declares need to be roots), marker leak for externals that shadow parameters, switch pruning ignoring raw `break`, struct node caching (frozen schemas, rename after resolve), exponential schema validation, failed flatten polluting shared state, `bare` flags changing meaning when nested, stack overflow on 3,000-argument `std.max`, cubic local naming.
- Lesson for the report: mutation-in-place of shared nodes and formatting flags were the two shortcuts that produced most review findings. Three fix agents launched (generation, flattener, parser).

## 03:15–03:50 Fix wave, GL pixel checks, perf result

- GL pixel-level replay (real root against a recording context, replayed in headless Chromium, `readPixels`) found 10 real bugs that "it compiles and links" had not: clip-space depth, flipped `position.y`, integer `%` on negatives, shifts ≥ 32, float `%=`, `dot` missing from the builtin table, texture+two samplers, `instanceCount` ignored, texel offsets on flipped textures, float render targets without the extension.
- Release checks: stable `.d.ts` entry points byte-identical to the merge-base; deprecated shims restored for `unstable_shaderGenerator`, `unstable_shaderGeneratorClass`, `dualGlOptions`.
- **Bundle regression** surfaced only through the repo's tree-shake report (337/360 per-export bundles bigger, median +13.6%). Nobody was watching bundle size while porting; a size check should run with every checkpoint. Bundle agent launched.
- Review fixes landed for generation (bind group table on the module instead of patched nodes, explicit roots for `tgpu.declare`, struct node refresh per resolution, memoized validation) and for lowering (exact wide literals, inferred abstract composites; Naga-validated fuzzing of 15,000 programs found 4 more parser bugs).
- Perf result (interleaved A/B, same session): Procedural Node 10.10 ms vs 11.90 main (−15%), Bun 9.64 vs 15.18 (−37%); Particles −22% / −39%. The "42% slower" of the first IR run was measurement noise on a loaded machine: three sequential processes can't tell 20% apart. Generation is ~90% of a resolve, flattening ~10%.
- **Hurdle:** benchmarks on a machine running 8 agents are unreliable. Only interleaved fresh-process A/B runs gave stable answers.
- Launched an isolated-worktree experiment to test the "nodes instead of snippets" recommendation on the real generator (the research only measured synthetic generators).

## 03:50–04:30 Bundle diet, second review, fuzzing

- Bundle diet: per-export tree-shake median +13.6% → +4.2%. All four fixes were the same mistake: a data-level module (schemas, vertex formats) importing a resolution-only helper directly. Resolve path lands at +5.4 kB brotli (+7.2%); attribution: flattener ≈4.3 kB (≈0.8 kB of it is legacy-output compatibility), IR plumbing ≈1.1 kB. The generator itself did not shrink, because formatting was never the bulk of it.
- CPU compilers moved to their own entry `typegpu/cpu` so the main entry's `.d.ts` is byte-identical to the merge-base again.
- GL: vertex/index buffers, read-only storage through data textures, map-style compute (analysis over IR; identity references made it a walk). The compute pixel check found a texture unit that was never bound, after all text + link checks had passed.
- **Second independent review: 15 more confirmed bugs.** The common root: memoized generation with side effects. A function generated once is reused by a later resolve and everything generation did on the side (layout registration, schema reads, immediates, console.log wiring) is skipped. The fix became a rule in the contract: generation of a memoized item = pure function of inputs + replayable effects recorded with the cache entry. I should have written that rule into the contract on day one; it is the price of "nodes are shared across resolves".
- **Stress:** my own test change from earlier (asserting new nested-resolve semantics) was wrong. The review showed nested resolves with a shared namespace duplicated or dropped declarations. The fix agent introduced claims (outer resolve claims what it reached; namespace splits "named" from "emitted") and restored the original test from main. Lesson: when a pre-existing test has to change meaning, that is a design question, and I answered it too quickly.
- CPU differential fuzzing: 25,765 programs, 2,750 mismatches + 31 WASM compile failures, all from a handful of root causes (abstract numerics, integer division, shifts), 0 after fixes.
- Lowering fixes round 2: binding identity preserved through lowering, parameter holes bound by identity, void snippets, iterative walks.

## 04:30 Final wave

- Running: final check pipeline + formatting (Opus), claims under lowering and in GLSL (GPT), third verification review (GPT), lean-generation experiment in its own worktree (Opus; journal shows 10 kept steps so far, allocation 25.3 → 16.4 MB and about −16% Node / −35% Bun on top of the current branch).
- Me: report corrections (nested-resolve bullet, prototype-only claim about 10,000-function chains, memoization rule, review round 2), `docs/ir.md` section on the full IR.

## 04:35–04:50 Checks green, lean generation merged, third review

- Claims under lowering and in GLSL fixed (GPT). `@typegpu/three` can really hit nested resolves (a `fromTSL` accessor building another `toTSL` node in one namespace).
- Final check pipeline green on 1f4fe01ba: types, lint, format, circular deps, unit suite (4,787 / 2 skipped), built-package tests (3,981 / 4 skipped), docs production build. Browser tests skipped: `@vitest/browser-preview` has no headless mode on this machine.
- **Lean generation result contradicts the synthetic research.** The 23-design study said "nodes instead of snippet wrappers" saves 21% allocation. On the real generator the wrappers are 5.5% of allocation. The real costs were memoizing per-use values (2,100 dead cache entries per resolve), the conversion search, closures/`.map` in std dispatch, a new Proxy per `.$` access, Array-subclass vectors. Ten commits: generation −29% Node / −46% Bun, allocation −35%. Lesson: a synthetic generator measures the design you imagined, not the code you have. I should have profiled the real generator before commissioning that study.
- Cherry-picked the ten commits (clean). The agent had not run tsc/oxlint yet: 4 type errors + 10 lint warnings, fixed by me (matrix `$transient` declared on the impl classes so public matrix types stay unchanged; deliberate `new Array(n)` annotated).
- **Third review: 12 more confirmed (4 high, 2 inherited from main).** 28/29 earlier findings verified. New ones cluster again: nested resolves over cached items (claims don't travel through cache hits), directives hidden behind comments, struct names matched by text in raw headers, lowering cache losing enables. Differential fuzz still byte-identical (4,939 shaders).
- **Stress / honest assessment:** each review round finds about as many issues as the one before. They are no longer in the core path (the differential fuzz is clean) but in the feature intersections: shared namespace × nested resolve × cache × raw text. These have no written semantics on main either. For the from-scratch implementation this is the real takeaway: specify shared-namespace semantics first, and use one tokenizer for all raw-text handling.
- Three fix agents launched for round 3 (generation/caching, flattener/raw headers, lowering).

## 04:50–05:30 Round-3 fixes, final measurements, round 4, report v1

- Round-3 fixes landed (3 agents): claims travel through cached items via per-entry `deps`; recursion guard compares slots read so far; log caches die with their root; one raw token scanner for directives and struct-name binding; lowering replays enables and pins literal names. Finding #4 (binding numbers across sequential resolves in one namespace, inherited from main) left as a written design.
- My own full pipeline on 1a5c49429: types, lint, format, circular deps, 4,826 unit tests (2 skipped), build, 4,020 built-package tests (4 skipped). Entry `.d.ts` files identical to a fresh merge-base build.
- **Final perf vs main (interleaved, 8 rounds):** Procedural Node 10.61 → 6.36 ms (−40%), Bun 14.56 → 5.20 (−64%); Particles Node 0.263 → 0.166 (−37%), Bun 0.337 → 0.127 (−62%); allocation 28.4 → 16.6 MB. Honest attribution: the port alone was at parity on Node (10.78 vs 10.74); the gain is hot-path work that mostly does not need the IR.
- **Bundle crept back up:** resolve esbuild 82,445 B brotli vs 74,523 on main (+10.6%); it was +7.2% after the first diet. Every fix wave added a few hundred bytes and nobody re-measured (the same mistake as before, made again by me: I told agents to watch size only in the last wave). Second diet agent launched.
- **Fourth review: again 12 confirmed** (1 high: raw header with an external array length, a real default-path regression introduced by the header comparison; the rest need prepass + shared namespace, internal API, or opt-in lowering). 41/41 earlier findings verified. Differential fuzz: 8,003 shaders byte-identical.
- **Stress:** the review count does not converge (14, 15, 12, 12). What converged is the default path. What does not converge is the combinatorial surface: {shared namespace, nested resolve, prepass via resolveToIR, lazy/comptime} × {cache} × {raw text}. `resolveToIR` on a shared namespace is itself a new feature of this branch that widens that surface (a "prepass" did not exist on main). I asked the generation fix agent to write the full memoization × effects matrix instead of patching one more cell.
- Report v1 published as a private artifact (placeholders filled with current numbers); will be republished after the last wave.

## 05:30–06:10 Round-4 fixes, final numbers, round 5

- Round-4 fixes landed: raw header comparison with literal/snippet holes (the default-path regression), one token stream over raw bodies, grammar-checked directive scanning, target language and varying locations as cache inputs (internal slots), lazies replay effects, conversion cache keyed by value, `Module.fixedNames`. The generation agent wrote the memoization × effects matrix into the contract; filling it found one more real bug by inspection (varying locations, also on main) — the matrix found in 20 minutes what reviews found one cell per round.
- Second bundle diet: only 53 B trimmable. The +2.5–2.8 kB since the first diet is claims/replay (1.1), flattener claims + directive hoisting (0.7), raw header binding + token scanner (0.7), caches (0.5). Final: resolve esbuild 82,727 B brotli (+8,204, +11.0%).
- Final pipeline on b01e9833d (run by me): types, lint, format, circular deps green; 4,855 unit tests (2 skipped); 4,049 built-package tests (4 skipped); entry .d.ts identical to merge-base. Final perf: Procedural −40% Node / −63% Bun, Particles −37% / −63%, allocation −41%.
- Report republished (v2).
- **Round 5, aimed at raw WGSL functions with a fresh namespace: 12 confirmed, 9 of them default-path regressions**, two returning valid WGSL with a different result. Most are in `rawFnParts` code added by round 2–4 fixes.
- **Stress, and the most important correction of the night:** my report said "single resolves were clean from round two". False. It was true for functions written in JavaScript (12,792 fuzzed shaders identical) because that is what the fuzzers generated. Nobody fuzzed raw WGSL functions until round 5 wrote a generator for them. The absence of findings was the absence of a test. Corrected in the report.
- Root cause worth more than the individual bugs: on main, names exist during generation, so a raw header `-> Pair` is compared with the resolved name and the body is left as text. With names assigned at flatten time, the port must guess from text which `Pair` is the struct. That guess (the "binder") was rewritten in every round. For the from-scratch design this is a decision to make up front: always parse raw functions (8.3 kB, about the port's whole bundle cost, replaces four scanners) or keep text and stop guessing.
- Three fix agents launched for round 5; the raw one was told to settle on one model (single token stream with holes, snippets, invisible declarations as token kinds) instead of another patch layer, and to use the reviewer's raw differential generator as its acceptance test.

## 06:10–06:35 Round-5 fixes, last measurements

- Round-5 fixes landed (3 agents). Raw function handling now runs on one token iterator (externals in source order, snippets expanded before boundaries are found, holes tracked by offset, nameless declarations invisible). Template declarations enter the module roots in occurrence order; return type read after externals; directive hoisting keeps line boundaries.
- Pipeline on e0513182d (run by me): types, lint, format, circular deps green; 4,885 unit tests (2 skipped); 4,079 built-package tests (4 skipped).
- Final numbers on e0513182d: Procedural 10.62 → 6.50 ms Node (−39%), 14.51 → 5.33 Bun (−63%); Particles −36% / −63%; allocation 28.3 → 16.8 MB. Resolve bundle 82,530 B brotli (+8,007, +10.7% vs main).
- Sixth review (GPT) was cut off by its provider's content filter after the raw generators: 10,400 new raw-function cases, 0 violations of "byte-identical for every input main accepts"; 1,800 extended cases with 150 whitespace-only differences (a declare that prints nothing no longer leaves blank lines); 6 `boundary` differences where the branch is right and main is not (external vs. same-named entry parameter). Relaunched the unfinished half (round-5 repros, 500 templates) on Opus.
- Journals, research reports, reviews and bench scripts copied into `packages/typegpu/docs/ir-notes/` with local paths replaced, because the scratch directory is not durable.

## 06:28–06:40 Wrap-up

- Sixth verification finished (Opus, after the GPT run died on a provider content filter): all 12 round-5 findings verified; 18 template outputs differ, all from directive hoisting, main's output is the questionable one in each. Recorded as behaviour changes.
- Re-ran on the final code (e0513182d source): declaration comparison against the merge-base build (entry files and public data types identical; additions all unstable; `WgslGenerator`/`ShaderGenerator` internal contract changed shape), docs build (760 pages, pass).
- Hurdle: the "entry .d.ts identical" check is weak on its own, because entry files only re-export. The checker-based type dump from the final-checks agent is the stronger evidence, and the report now names the one internal contract that changed.
- Not run at any point: browser tests (the configured provider opens the system browser, no headless mode).

## 09:45–11:00 Namespace study (after the port)

- Asked what namespaces are for and what could supersede them. Three surveys in parallel (usage, internals, prior art), then four prototypes in separate worktrees (catalogue and Three port, nested rule, effects from the IR, projections and binding ownership). Synthesis in `research/namespaces.md`.
- Hurdle: I briefed "generation reuse as a global invisible cache" as part of the design. Two prototypes independently showed it is wrong (stale JavaScript captures; Three's generation reads builder state). A brief that states a hypothesis as the design gets it tested only if the task says "say where the brief is wrong". It did, and that sentence paid for itself.
- Hurdle: the catalogue and projection prototypes each built a linker with a different half of the rules. Splitting one object across two parallel prototypes gives two incompatible halves. The combined implementation is still owed.
- Hurdle: four prototypes measuring on one machine at once. Default-path timings had spreads of 1 to 90%. Only the interleaved, same-process comparisons are quoted.
- Three new defects of the reference port came out of the internals survey (extension cache key, language-blind emitted set, unreserved template names). They are in the report's open problems. The contract doc claimed "no open cells" and was wrong.

## Combined linker (after the namespace study)

- Asked to push the four prototypes, combine them into one implementation, test it against real shaders and make the linker a migration step of the report. The combined linker is on `ir-linker` (`core/resolve/link.ts`, `core/resolve/bindingTable.ts`). Four tasks ran in parallel against it: an independent review, a sweep of every docs example, `@typegpu/three` in a real renderer, and the same API on main's string generator. Their reports are in `research/namespaces/linker-*.md`.
- Hurdle: the combined implementation passed its own 26 tests and the whole unit suite, and the review still confirmed 18 defects with 23 failing tests. My tests encoded what I built. The review tested what the rules said. A green suite written by the author of the code says little about a contract.
- Hurdle: I kept one requirement set per describe request. A record reached from two requests then reported the requirements of whichever request generated it first. Requirements are now read off the declarations of each output (group and binding attributes, immediates, log uses), so they cannot drift from the code.
- Hurdle: link-wide group numbering was the rule both prototypes agreed on. The docs examples broke it: 60 of 330 pipelines got group numbers past `maxBindGroups` or a shared catch-all group past the per-stage limits. Nothing in a unit test shows this. It only shows when a pipeline is created at default limits. The fix is a catch-all group per output and an opt-in `groupsPer: 'item'`.
- Hurdle: per-item numbering cannot be both incremental and conflict-free. Two layouts that were never used together can get one index, and a later item that uses both has nowhere to go. Two docs examples hit it in the incremental check. The linker throws and names the pin to add. I did not find a rule that avoids it without renumbering emitted code.
- Hurdle: I first tried to keep the namespace path on the new binding table too. It changed output of the deprecated path and I reverted it. Namespaces stay as they were and are only deprecated.
- Hurdle: `describe(item)` and `describe(items[])` as one overload is ambiguous, because vector instances are arrays to `Array.isArray`. The request form takes an array only.
- Hurdle: vitest runs hung twice when the agents' browsers and my suite shared the machine. Every run is wrapped in `timeout` and the built-package run was repeated on a quiet machine.
- Hurdle: two of my scripted edits to the report failed their own assertions because the formatter had rewrapped the target text. The assertions were the reason nothing was written half-way.
- The effects prototype's regression was confirmed while combining: caching the effect summary per function went stale when a slot changed the body. The combined linker has no such cache.
- The linker on main works (26 of 26 contract tests, no snapshot regenerated) with three gaps listed in its report. It predates the review fixes, so it passes 7 of the 23 review tests.
