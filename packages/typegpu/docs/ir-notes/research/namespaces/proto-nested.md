# Prototype 2: nested semantics and what they delete

Branch `nested-namespace-semantics` in `<repo>`, HEAD `408d8b5ad`, parent `23df8e109` (from `typegpu-ir-scaffold`). Three local commits, none pushed:

| Commit | What |
|---|---|
| `8f8bf4fea` | Step 1: rule 5 (nested resolves complete and commit first), claims removed, lazy probe frames and `loggingLazy` removed |
| `77a6b397c` | Step 2: `tgpu.resolve` without a namespace, pipelines and `simulate` use a throwaway flatten state; a namespace flattens into a transaction |
| `408d8b5ad` | `aliasName` declared as a function-typed property (lint) |

Files next to this report:
- `journal.md`: running log.
- `probe-outputs.md`: every nested scenario, old output against new.
- `probes/`: probe tests and JSON from parent, step 1 and step 2. Step 2 is byte-identical to step 1 everywhere.
- `perf/`: the timing scripts, `timings.json` and the bundle JSONs.

## What I built

Rule 5 is now the only nesting rule. A nested `resolve` into the same namespace is an ordinary resolve. It generates, flattens and commits its declarations right away. The outer resolve still has the nested call on its stack, and when it later reaches the same items they are already in the namespace, so it emits only what it hasn't seen. Nothing is reserved or claimed for later.

The public API doesn't change. Usage, with what comes out now:

```ts
const ns = tgpu['~unstable'].namespace();
const helper = tgpu.fn([], d.u32)(() => { 'use gpu'; return 1; }).$name('helper');

const outer = tgpu.resolve([tgpu.fn([], d.u32)(() => {
  'use gpu';
  // The template runs during the outer's generation (e.g. inside a raw fn, a lazy or @typegpu/three).
  const inner = tgpu.resolve([helper], { names: ns }); // "fn helper() -> u32 { return 1; }"
  return helper();
})], { names: ns });                                   // no `helper` here: it's already in `ns`
// Valid program: inner + outer, in the order the resolves finished.
```

Internally:

- **Default path** (`tgpu.resolve(items)` and `tgpu.resolve(items, { names: 'strict' | 'random' })`, compute and render pipelines, `tgpu['~unstable'].simulate`). These get a `generationScope(strategy)` (`core/resolve/scope.ts`): fresh caches plus a plain `createFlattenState(strategy)` (a `Set` and a `Map`). There is no overlay, commit or rollback. A failed flatten only throws away state nobody else sees.
- **User namespace** (`namespace()`). This gets the same caches plus `sharedNames: SharedNames`. Each resolve calls `sharedNames.begin()`, flattens into an overlay state (taken names, decl→name, enabled extensions, `aliasName`/`lowered` passed through, `scope` pointing at the namespace state), then calls `commit()`. A throw before `commit()` leaves the namespace untouched.
- **Flatteners** (`flattenWgsl.ts`, GL `flattener.ts`). They no longer know about claims, rollback or a "taken this run" set. Both flatten straight into whatever state they're given.

## What it deletes, and what it doesn't

### Lines (`git diff --numstat`, parent → HEAD)

| File | Step 1 (+/−) | Final (+/−) |
|---|---|---|
| `typegpu/src/resolutionCtx.ts` | +23 / −128 | +46 / −133 |
| `typegpu/src/wgsir/flattenWgsl.ts` | +2 / −38 | +28 / −87 |
| `typegpu/src/wgsir/target.ts` | +1 / −63 | +19 / −72 |
| `typegpu/src/wgsir/parseWgsl.ts` | +3 / −20 | +3 / −20 |
| `typegpu-gl/src/glsl/flattener.ts` | +1 / −10 | +7 / −34 |
| `typegpu/src/core/resolve/namespace.ts` | +0 / −11 | +65 / −34 |
| `typegpu/src/core/resolve/scope.ts` (new) | — | +21 / −0 |
| `typegpu/src/core/resolve/tgpuResolve.ts` | — | +4 / −3 |
| `computePipeline.ts`, `renderPipeline.ts`, `tgpuSimulate.ts` | — | +2 / −2 each |
| `typegpu/src/internal.ts` | +1 / −1 | +1 / −1 |
| **src total** | **+31 / −271 (net −240)** | **+200 / −390 (net −190)** |
| tests (4 files + 2 GL test utils) | +157 / −115 | +184 / −123 |

Removed in step 1:

- **Claims.** `Claim`, `ClaimedNames`, `ClaimedDecls`, `FlattenState.claims/reserved/claimSource`, `CachedResolve.deps`, `#deps`, `#reached`, `#reuse`, `addRoot`, the claims push/pop in `generate()`, and the claim lookup in both flatteners' `nameOf`.
- **Claims-only helpers.** `declaresName`/`nameHintOf` in `flattenWgsl.ts`, the claim keys in `parseWgsl.ts`'s `Copies`, and the lazy probe frame in `_getOrCompute` plus `loggingLazy`.
  - I verified the lazy frames were dead weight. I instrumented every non-empty lazy probe frame and ran the full suite: zero hits. Lazies compute in normal mode, so only internal-API misuse (a lazy calling `getResolutionCtx().resolve(schema)`) can fill one.

Step 2 moved commit and rollback out of the flatteners and into `SharedNames`. It deleted about 50 lines from the flatteners but added about 100 in `namespace.ts` and `scope.ts`, so it is a net **+50 lines**. Its gain is structural: the default path never builds an overlay. It doesn't make the code shorter.

### Bundle bytes (bench from the brief, 3 identical runs each)

| Bundle | Parent (min / brotli) | Step 1 | Final | Final − parent |
|---|---|---|---|---|
| resolve, esbuild | 329,387 / 82,530 | 327,617 / 82,052 | 328,118 / 82,148 | **−1,269 / −382** |
| resolve, Rolldown | 199,048 / 52,109 | 197,269 / 51,497 | 197,100 / 51,472 | **−1,948 / −637** |
| all, esbuild | 360,765 / 89,190 | 358,984 / 88,771 | 359,485 / 88,766 | −1,280 / −424 |
| all, Rolldown | 355,848 / 85,931 | 354,069 / 85,408 | 354,570 / 85,517 | −1,278 / −414 |
| data (both) | unchanged | unchanged | unchanged | 0 |
| `dist` total | 1,267,699 / 298,384 | 1,260,907 / 296,749 | 1,262,819 / 297,348 | −4,880 / −1,036 |

- **Step 1 is where the bytes go:** about −1.78 kB minified on every bundle.
- **Step 2 adds back +501 B** minified everywhere except the Rolldown resolve bundle, where it saves another −169 B.
  - Rolldown drops the `namespace.ts` module when only `tgpu.resolve` is imported, because the default path now imports `scope.ts` instead.
  - esbuild keeps it. That's inferred from the deltas; I did not inspect the esbuild output.
- So on the default resolve path the simpler rule is worth about **1.3–1.9 kB minified, 0.4–0.6 kB brotli**. That's about 0.6–1% of the resolve bundle.

### What it does not delete

- **Probe-based effect replay (M2)** for items. Rule 5 changes nothing there: a cached item still has to replay its layouts, catch-all bindings, immediates and logs into every resolve that reaches it.
- **Lowering (M8).**
  - `parseWgsl.ts` lost only its claim keys. `aliasName`, `enabled` (extension dedupe) and `lowered` (per-namespace lowered copies) stay, because they serve chunking into one namespace, not nesting.
  - On the default path the flattener still checks the optional `state.aliasName`/`state.lowered`/`state.enabled`, and still has `reserveFixedNames` and `publishEnables`.
  - The opt-in parser still builds `Copies` for a throwaway state. I didn't split these into a namespace-only flattener: that would duplicate the flattener for a few `?.` checks.
- **Commit/rollback (M6).** This now exists only in `SharedNames`. It's still needed for user namespaces, because a failed nested or outer resolve must not leave names behind.
- **The GL flattener** still copies its `#names` into `state.names` after `run()`.

## Measurements

### Tests

| | Files | Passed | Skipped | Failed |
|---|---|---|---|---|
| Parent | 310 | 4178 | 2 | 0 |
| Step 1, before test updates | 310 | — | 2 | 30 (`resolve.test.ts` nested sections, GL `flattener.test.ts` namespace tests, 2× W1 in `wgslFunctions.test.ts`) |
| Step 1 and final, after updates | 310 | 4178 | 2 | 0 |

- `pnpm run test:types`: 0 errors.
- `pnpm run test:style`: clean at HEAD. `77a6b397c` alone has one `unbound-method` warning, fixed in `408d8b5ad`.
- `@typegpu/three` tests pass (they're included in the 310 files).

Changed expectations:

- **`resolve.test.ts`**: 10 tests renamed and re-pinned, plus N1 and the W1-style assertions edited in place.
  - Every test that now pins invalid output has a comment saying so.
  - The old "emits a helper whose name was reserved earlier for a different caller" is now "leaves out a helper that a discarded nested resolve emitted for a different caller (invalid)".
- **GL `flattener.test.ts`**: 4 tests.
  - The GL harness (`tests/utils/glslCompiler.ts`, `setup.ts`) now compiles every output flattened into one namespace as one program, joined in finish order (`state.scope ?? state`), instead of compiling each chunk alone. Chunks aren't valid alone any more.
- **`wgslFunctions.test.ts`**: W1 (2 cases).
- **`internal/flattenWgsl.test.ts`**: the rollback tests go through `SharedNames` (`describe('failed flattenings into a namespace')`).

### Timings

Setup:

- One fresh `node --expose-gc` process per sample set, 7 rounds, with the order of parent/step 1/final rotated each round.
- Esbuild bundles against each checkout's `dist`, a stub device, and an Apple M5 Pro on Node 26.
- Each number is the median of 7 per-process medians. `[min–max]` of those 7 is in `perf/timings.json`.
- Output hashes are identical across all three checkouts for every workload except `nested`, which is a behaviour change (see below).

| Workload | Parent | Step 1 | Final |
|---|---|---|---|
| particles (bench shader set, 1000 warmup / 3000 samples) | 0.1663 ms | 0.1656 ms (−0.4%) | 0.1637 ms (−1.6%) |
| procedural (118 kB output) | 6.389 ms | 6.365 ms (−0.4%) | 6.361 ms (−0.4%) |
| freshPipeline (new compute pipeline, own scope) | 14.33 µs | 14.14 µs (−1.4%) | 14.18 µs (−1.1%) |
| **reresolve** (re-resolve an emitted pipeline in a shared namespace) | 1.845 µs | 1.759 µs (−4.7%) | 1.817 µs (−1.5%) |
| chunks (20 sequential resolves into one namespace) | 126.1 µs | 122.9 µs (−2.5%) | 127.6 µs (+1.3%) |
| nested (outer resolve with 5 nested shared resolves) | 59.0 µs | 55.25 µs (−6.4%) | 56.42 µs (−4.4%) |

How to read these:

- Run-to-run spread is about ±1–2%. Only `reresolve` and `nested` in step 1 clearly beat the noise. Dropping the claim pushes, the claimed-deps walk and `#reached` is measurable when a resolve does almost nothing else.
- Step 2 gives back part of that on namespace workloads: each namespace resolve allocates an overlay and merges it on commit.
- On the default path step 2 is neutral within noise.
- None of this matters for real shaders: particles and procedural move less than the noise.

## Behaviour changes

Joined order means the outputs concatenated in commit order: nested first, then outer. That's the order the namespace saw them. Full old/new text is in `probe-outputs.md`.

### Valid alone and joined

| Case | Old | New |
|---|---|---|
| N5 folded pair, L3 fragment, L4 ×3 folded raw | Nested returned only the call text; outer emitted `K`, `pair`, … | Nested output carries the declarations; outer omits them |
| C7 ×4 effect replay (layout, buffer, immediate, after failed generation) | `caller`'s output contained `h`, `buffer_1 @g0b0`, catch-all `(0,[0])` | Nested prefix carries `h` and its binding; `caller`'s output is just `fn caller`, layouts `[]`, no catch-all or immediate. Correct for the outer resolve's own text. |
| C10 lazy logs | Outer carried the log buffers; lazy recomputed per root | Nested pipeline output carries them; the lazy is reused. The outer catch-all `(0,[0,1])` happens to agree. |
| W1 ×2 literal names | Outer declared `const x`/`const y` | The `prefix` (nested) declares them; the outer doesn't |
| GL G1–G4 | Each chunk compiled alone; nested chunks referred to declarations the outer emits later | Joined output compiles in a real WebGL 2 compiler (headless Chrome, the existing harness) |
| N2 (not yet reached), C9 (logs) | — | Unchanged |

**GLSL ordering.** Under claims, the nested chunk could refer to a declaration the outer would emit later. That order is legal in WGSL but not in GLSL, so joined GLSL in finish order was invalid. Under rule 5 each chunk is self-contained relative to earlier chunks, so joined finish order always declares before use. This is a real improvement for GLSL, and it's what fixes `@typegpu/three` below.

### Invalid 1: nested text spliced into outer code

Five scenarios break. All of them are test-only patterns; the usage study found no consumer that does this. Each one resolves inside the outer's generation and splices the returned **text** into the outer function's body:

- **N1.** The nested result ends up in a WGSL comment. Old: outer emitted `const flag`, comment held `flag`. New: `// const flag: bool = false;flag;`, and the outer has no `flag` declaration, so `let a = (flag && flag_1)` is undeclared.
- **C4 structured/raw** (folded helper prepass). New outer: `return (fn h() -> array<u32,2> { … }h()[0] + u32(n));`. The prepass's `module.roots` dropped from 2 to 1.
- **C5.** The first nested resolve emitted `h` and its text was baked into `f`'s cached IR. `g`'s resolve then reached `h` as already emitted, so `h` is never declared in any program that only uses `g`.
- **C6 generation/flattening retry.** The same splice, on a resolve that failed once and retried.
- **C8 lazy prepass/failed generation.** The same splice inside a lazy. This test still passed under loose `toContain` checks. I rewrote it to pin the actual (invalid) text.

**Why.** The library can't tell "I want this text to embed" from "I'm emitting a chunk". Claims gave embedding semantics; rule 5 gives chunk semantics. Both are consistent; they serve different callers.

**Extra rule that fixes it (rule 5a):** never splice nested resolve text.

- A caller that needs a name to embed asks for the name without consuming anything: a non-consuming lookup such as `describe(item).entry.name`, or a new `ns.nameOf(item)` (doesn't exist yet). That registers the item as a dependency (an edge) of the code being generated, so the outer emits it.
- The splice patterns in N1/C4/C5/C6/C8 should become that lookup.
- If they must stay, an `embed: true` option on the nested resolve would mean "return the name, emit nothing" — which is the old claims behaviour for that one call. I'd rather not keep it.

### Invalid 2: bind-group numbers collide across chunks

Group numbering still happens per resolve in `generate()`, but the namespace now carries declarations from more than one resolve, so numbers collide. Rule 5 exposes this; it doesn't cause it. Verified on the parent: two sequential resolves into one namespace, one reaching layout A and one reaching B, both print `@group(0) @binding(0)`. Probe: `probes/seq.probe.test.ts`; output is identical on parent and prototype.

- **Explicit layouts** (N3, L1, C1 ×3, C3). Nested emits `@group(0) @binding(0) var a` (layout A on its own is group 0). Outer emits `@group(0) @binding(0) var b` and returns layouts `[B, A]`, i.e. A at group 1. The text disagrees with the returned layouts, and joined there are two `@group(0) @binding(0)`.
- **Catch-all** (N4, L2, C2). Nested emits `second @g0b0` with catch-all `(0,[0])`. Outer emits `first @g0b0` with catch-all `(0,[0,1])`: it puts `second` at binding 1, where nothing declares it.

**What the defined behaviour should be (rule 6; Prototype 4's job, not implemented here):**

1. Group indices and catch-all bindings belong to the namespace (the linker), not the resolve. A layout's group index and a catch-all binding's slot are pinned the first time a resolve that uses them commits.
2. A later resolve reuses the pinned numbers and allocates new ones avoiding taken numbers. In N3: `A` pinned at group 0 by the nested resolve, so the outer puts `B` at group 1 and returns `[A, B]` by index. Text and layouts agree, and the joined program is valid.
3. The catch-all is one namespace-wide group. Its returned layout/bind group covers every committed catch-all binding, so a later chunk extends it and never renumbers it. In N4: `second` stays at g0b0 and `first` takes g0b1.
4. A late explicit pin that conflicts with a committed one (e.g. `layout.$idx(0)` after group 0 went to another layout) throws before commit, leaving the namespace unchanged.
5. With no user namespace (pipelines, plain `tgpu.resolve`), the scope is throwaway, so this reduces to today's per-resolve numbering. Pipeline output doesn't change.

## `@typegpu/three`

The Three package re-enters `resolve` on a shared namespace from inside TSL node builds. Its tests pass. I probed four cases in both WGSL and GLSL builders (`probes/three-nested.probe.test.ts`):

| Case | Parent | Prototype |
|---|---|---|
| outerFirst: outer reaches `h`, inner node also calls `h` | WGSL valid (WGSL allows any declaration order). **GLSL invalid**: `float item(){ h()… }` before `float h()` | `h` first, then `item`, then `item_1`. Valid in both. |
| innerFirst | valid | unchanged |
| wrapsReached: inner `fromTSL(toTSL(f))` wraps `f`, which the outer calls directly | **throws** "[@typegpu/three] Internal error, function declaration wasn't found in the generated shader code" (the claim left `f`'s declaration to the outer, but Three looks for it in the inner's code) | works: `fn f` in the inner chunk, `item` calls it |
| sharedStruct | valid | unchanged |

Rule 5 fixes two real bugs in Three's re-entrant use and changes no output that was already valid. I don't have a live Three.js render check: the output was checked by reading it, and the GLSL ordering by the reasoning above. The GL compile harness doesn't cover Three.

## Brief rules: held and changed

- **Rule 5 (nested completes and commits first).** Adopted; it's the whole prototype. It holds for chunking. It doesn't hold for text splicing, which needs rule 5a above.
- **Rule 3, inside the existing implementation.**
  - Default path: one throwaway state per resolve.
  - Namespace: one overlay per resolve, committed at the end, or dropped on throw.
  - Nested resolves inside a namespace commit their own overlay first. The outer's overlay reads through to the parent, so it sees them.
- **Rule 6 (bind groups).** Not implemented. The proposal above is my answer to V13/V20.
- **M1 claims.** Deleted completely.
- **Lazy frames and `loggingLazy`.** Deleted, with the frames verified dead.
- **M6 overlay and M8 lowering namespace.** Off the default path, partly:
  - The default path doesn't build an overlay or carry claim keys.
  - The optional checks for `aliasName`/`lowered`/`enabled` remain in the shared flattener.
  - `namespace.ts` shakes out under Rolldown only.

## Problems found

1. **Text splicing** silently produces invalid WGSL (rule 5a above). No error; the outer just lacks the declaration. C8 passed under loose assertions until I tightened it.
2. **Bind-group collisions** across chunks (rule 6). Rule 5 exposes these but doesn't cause them: two sequential resolves into one namespace collide the same way on the parent (verified, `probes/seq-*.json`).
3. **Double generation of an in-progress item (inferred, not run).** A nested resolve of an item the outer is still generating would generate it a second time: separate contexts, so no recursion guard catches it. I didn't check whether the parent behaves the same.
4. **The GL test harness assumed each chunk was standalone.** That's no longer true. The harness now joins by namespace, and a folded-call template needed a leading `\n` because `}#define` is a preprocessor error.
5. **Docs are stale.** `docs/ir-port.md` and related docs still describe claims. Not updated.

## What I'd do differently

- Do rule 5a in the same change: add a non-consuming name lookup and port the splice tests to it, so no test has to pin invalid output.
- Skip step 2 as written. It costs +50 lines and +500 B on esbuild for a structural nicety, and slows namespace resolves by about 2–4%. A cheaper version keeps the transaction inside the flattener for namespaces only and doesn't import `namespace.ts` from the default path. That would keep the Rolldown win without the overlay allocation.
- Measure `chunks`/`nested` with more realistic shaders. The current ones are tiny, so per-resolve overhead dominates.

## Not verified

- That esbuild keeps `namespace.ts` in the resolve bundle (inferred from equal deltas).
- Double generation of an in-progress item (problem 3).
- A live Three.js render. Three output was checked by reading it; its GLSL wasn't compiled.
- Rule 6 behaviour (described, not built).
- Any consumer outside this monorepo.
