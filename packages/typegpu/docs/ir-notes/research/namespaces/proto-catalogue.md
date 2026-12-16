# Prototype 1: a catalogue linker, and `@typegpu/three` ported onto it

Branch `three-tsl-catalogue-prototype` (worktree `<repo>`), three commits on top of `typegpu-ir-scaffold` @ `23df8e109`:

- `8e1c2d108` linker scope with non-consuming `describe` and declaration records
- `bb0bb1d19` port of `@typegpu/three` onto the linker, plus scenario tests
- `5bf3836ed` test: a GLSL helper shared by two `toTSL` functions is declared once

Legend: **[run]** means I ran it. **[read]** means I established it by reading source (Three r181.2 in `node_modules`, or this repo). **[inferred]** means my own reasoning, not run.

## Short answers

1. **Exactly-once installation holds on WGSL and on the WebGL (GLSL) path** in every scenario of the experiment. It takes a non-consuming `describe` plus one canonical `TSL.code(record.code, record.deps.map(include))` node per record, kept per (builder, shader stage). On the old integration, 5 of the 14 scenarios fail on each backend. On the port, all pass. **[run]**
2. **`typegpu-node.ts`: 611 → 540 lines (+106 / −177).** All three identity workarounds are gone: the second `template: 'impl'` resolve, the `$var$` bridge template and the `existingDeclarations` search by name. So are the four stage-data classes, all namespace state and the persistent analyze namespace. What's left is one `StageCatalogue` class (linker + canonical include nodes + bridge records) and a `describe`/`generate` pair.
3. **Dependency leak fixed.** Bridge variables are declarations, so they show up in the record closure of the described function. Three walks the closure at `generate` and assigns every bridge it finds, whether or not the helper was a cache hit. **[run]** Direct (non-bridge) accessors need nothing on a cache hit, see "Rules" (N5).
4. **Cost in core: 120 code lines for the linker (186 with docs) and 30 code lines in the flatteners.** No existing test changed. Rolldown resolve bundle +356 B min / +38 B brotli (the flattener hook only, the linker tree-shakes). esbuild +1,675 B min / +547 B brotli, because esbuild keeps the whole `tgpu['~unstable']` namespace object. Default-path timing differences are inside the noise, and the output is byte-identical.

## What I built

### Core (`packages/typegpu`)

`FlattenState.record` (`wgsir/target.ts`) is an optional hook. When it's set, the WGSL flattener (`flattenWgsl.ts`, `#deps` stack plus a `#declare` split out of `nameOf`) and the GLSL flattener (`typegpu-gl/src/glsl/flattener.ts`, which already had a dep stack) call it once per emitted declaration, after its dependencies, with the declarations its code references directly. That list includes ones named by earlier flattenings into the same state. When nobody sets the hook, the cost is one `?.` per `nameOf` and one branch per new declaration.

`core/resolve/linker.ts`, exported as `tgpu['~unstable'].linker` with types `Linker`, `DeclarationRecord`, `LinkDescription` and `LinkerOptions`:

```ts
interface DeclarationRecord {
  readonly id: object;                // the declaration's IR node
  readonly name: string | undefined;  // final spelling
  readonly code: string;              // this declaration alone, in the target language
  readonly deps: readonly DeclarationRecord[]; // direct dependencies
}
interface LinkDescription {
  readonly entry: DeclarationRecord;           // the item's own declaration
  readonly roots: readonly DeclarationRecord[]; // entry + explicit roots (tgpu.declare)
  readonly enables: readonly string[];
}
interface Linker {
  readonly target: ShaderTarget;
  describe(item: ResolvableObject): LinkDescription; // idempotent, non-consuming
  record(id: object): DeclarationRecord | undefined; // lookup by IR node
}

const linker = tgpu['~unstable'].linker({ target?, names?: 'strict' | 'random', enableExtensions? });
const a = linker.describe(A);          // S, H, A get records (and names, for the linker's life)
const b = linker.describe(B);          // B only; b.entry.deps[0] === a.entry.deps[0] (H)
linker.describe(H).entry === a.entry.deps[0];  // first reached as a dependency
linker.describe(A).entry === a.entry;          // asking again returns the same record
linker.describe(someVar).entry.name;           // the name lookup
```

How it works:

- The linker owns a private `Namespace`, used **only as a generation cache** (memo, shell-less repo). It also owns a separate `FlattenState` for naming. Flattening into that separate state means the namespace's claim stack (M1) is never seen, so the old ancestor-claim rule simply doesn't apply (rule 5).
- `describe` = `generate()` of a wrapper item, then `target.flatten()` into the linker state with `record` set. Records are created only after the flatten succeeds, and the flattener's own commit/rollback handles names.
- Not supported yet, each of which **throws before anything is committed**: bindings and immediates (rule 6's numbering is prototype 4's job), `enable`/`diagnostic` directives inside raw WGSL, targets with `lowerRaw`, and describing during a link. GL: in linker mode the GLSL helper map lives on the state (`FlattenState.targetData`), so a polyfill is one declaration for the whole catalogue.

### `@typegpu/three` (`src/typegpu-node.ts`)

```ts
class StageCatalogue {                       // one per (NodeBuilder, shaderStage)
  readonly linker = tgpu['~unstable'].linker(webgl ? { target: glslTarget } : {});
  include(record) {                          // one canonical code node per record
    return this.#includes.get(record) ??
      set(record, TSL.code(record.code, record.deps.map((d) => this.include(d))));
  }
  addBridge(accessor, variable) { this.#bridges.set(this.linker.describe(variable).entry, accessor); }
  bridgesOf(roots) { /* walk deps, collect records that are bridge variables */ }
}

// TgpuFnNode
#describe(builder)  → nodeData.custom ??= { description: catalogue.linker.describe(impl),
                                            nodeFunction: parser.parseFunction(entry.code), ... }
generate(builder)   → build accessor nodes; builder.enableDirective(e) for e of enables (WGSL);
                      catalogue.include(root).build(builder) for each root;
                      addLineFlowCode(`${bridge.name} = ${value};`) for each bridge in the closure;
                      return entry.name (+ '()')
analyze(builder)    → once per node (flag in Three's node data): tgpu['~unstable'].resolveToIR([impl])
                      with the analyze-mode getters. No state is kept by Three.
TSLAccessor.$ (generate, bridge) → ctx.catalogue.addBridge(this, this.#var)  // a nested describe (rule 5)
```

## The experiment (priorart "Riskiest unknown")

`packages/typegpu-three/tests/installation.test.ts`, run for `WGSLNodeBuilder` and `GLSLNodeBuilder` with the existing renderer mocks. The assertions are on `builder.getCodes(stage)` (declaration counts and declaration-before-use order) and on the builder's flow code (bridge assignments). There's also a snapshot of the final strings (`__snapshots__/installation.test.ts.snap`). A and B share H → S, and H reads one TSL value through a bridge variable.

| Scenario | Old (namespace) WGSL / GLSL | Port WGSL / GLSL |
|---|---|---|
| Inspect A only (`getNodeType`), then build B | **fail / fail**: S and H missing from the stage (they rode in A's `priorCode`, and A never built) | pass / pass |
| Then expose H directly, then build A | **fail / fail**: an extra empty code chunk per node (cosmetic), and the scenario inherits the missing S/H | pass / pass: nothing new for H, only `A` for A |
| Reverse order (inspect B, build A, H, B) | pass / pass | pass / pass |
| Same function built twice, through one node and through two | pass / pass | pass / pass |
| Second shader stage | pass / pass | pass / pass (each stage has its own S, H) |
| Second builder | pass / pass | pass / pass |
| Cached helper's bridge for a second caller (the leak) | **fail / fail**: 1 assignment, expected 2 | pass / pass |
| Bridge of a helper first reached while only inspecting another node | **fail / fail**: 0 assignments | pass / pass |
| Nested `toTSL` node read by an outer function | pass / pass | pass / pass |
| Nested `toTSL` whose function the outer reached first | **fail / fail**: throws "[@typegpu/three] Internal error, function declaration wasn't found" (usage report's inferred bug, now reproduced) | pass / pass, and H is declared before `outer` |
| Caught nested failure (`getNodeType` of a failing node inside an outer build) | pass / pass | pass / pass, nothing of the failed one in the output |
| Void return | pass / pass | pass / pass |
| Node built inside a Three sub-build | pass / pass | pass / pass |
| GLSL helper shared by two functions (separate test, `5bf3836ed`) | `select_1` and `select_2`, the helper is declared twice | one `select_1` |

Old-code output: `scenarios-before-port.txt` in this folder. The final strings after the port (WGSL, abbreviated):

```
struct S { v: f32, }
var<private> var_1: f32;
fn H() -> S { return S(var_1); }
fn B() -> f32 { return (H().v + 2f); }
fn A() -> f32 { return (H().v + 1f); }
flow: var_1 = 7.0;  (before B)   var_1 = 7.0;  (before H)   var_1 = 7.0;  (before A)
```

### What Three's builder does with canonical include nodes **[read, then run where noted]**

- `CodeNode.generate` builds its includes first, then takes a slot with `builder.getCodeFromNode(this)`. That slot is one `NodeCode` per node data. Node data comes from `globalCache` because `CodeNode.global = true`, and is keyed by shader stage. `CodeNode.generate(builder)` takes one parameter, so `Node.build` treats it as generate-once (cached `snippet`). Result: a canonical node is installed once per (builder, stage), after its includes, whichever `TgpuFnNode` builds it first. **Three does no content dedup**: two `TSL.code` nodes with the same text produce two slots. `getCodes(stage)` concatenates the slots, and `buildCode` puts exactly that into the final shader (`stageData.codes = this.getCodes(shaderStage)`, WGSL :1850, GLSL :1471).
- **Sub-builds.** `getDataFromNode` keys data by the closest sub-build when the node's `any` data has `subBuilds`. `ShaderCallNodeInternal` sets that, during setup, on every node in `builder.chaining` when the `Fn` has sub-builds. A `TgpuFnNode` inside such a `Fn` therefore gets one `custom` per sub-build, and `describe` runs again. That's harmless: it is idempotent and returns the same records, hence the same include nodes. The include nodes are created in generate and never sit in a setup chain, so their data is never split. **[run]** I simulated this by setting `subBuilds` on the node's `any` data and building through `TSL.subBuild(node, 'velocity')`. I did not build a real `Fn` with sub-builds.
- **`getNodeType` before `generate`** reaches `#describe` and links, but installs nothing. Installation happens only in `generate` through includes, so the A-inspected-but-never-built case is safe. **[run]**
- **Building a code node in generate** first runs its setup and analyze (`_parentBuildStage`). Nothing in a code node reacts to that.
- I couldn't run a full `builder.build()`. In this test setup the builder classes come from `three/src/...` and TSL from the `three/tsl` build, so they use two copies of TSL's stack. The kernel body came out empty. Neither compiled shaders nor vertex/fragment linking were verified.

## Measurements

### Lines

| File | Added | Removed |
|---|---:|---:|
| `typegpu/src/core/resolve/linker.ts` (new) | 186 (120 code) | 0 |
| `typegpu/src/wgsir/flattenWgsl.ts` | 27 | 0 |
| `typegpu/src/wgsir/target.ts` | 12 | 0 |
| `typegpu/src/indexNamedExports.ts`, `tgpuUnstable.ts` | 7 | 0 |
| `typegpu-gl/src/glsl/flattener.ts` | 7 | 1 |
| `typegpu-three/src/typegpu-node.ts` | 106 | 177 |
| tests: `typegpu/tests/linker.test.ts`, `typegpu-three/tests/installation.test.ts` + snapshot | 588 | 0 |

`typegpu-node.ts` goes from 611 to 540 lines. The part above `TSLAccessor` goes from 270 to 228 non-comment lines. The `TSLAccessor` getter gained one line (`addBridge`) and lost `getBridgeVar`.

### Bundle (`bundle-size.mjs`, parent source vs HEAD in the same worktree, sizes deterministic)

| Entry | Bundler | Parent min / brotli | HEAD min / brotli | Δ min / brotli |
|---|---|---:|---:|---:|
| resolve | Rolldown | 199,048 / 52,109 | 199,404 / 52,147 | **+356 / +38** |
| resolve | esbuild | 329,387 / 82,530 | 331,062 / 83,077 | +1,675 / +547 |
| all exports | Rolldown | 355,848 / 85,931 | 357,491 / 86,361 | +1,643 / +430 |
| all exports | esbuild | 360,765 / 89,190 | 362,440 / 89,643 | +1,675 / +453 |
| data | both | unchanged | | 0 |
| resolve + `linker().describe` (new entry) | Rolldown | | 197,601 / 51,744 | (smaller than resolve: no ResolutionResult wrapper) |
| same | esbuild | | 331,146 / 83,136 | +84 / +59 over resolve |

The Rolldown delta is the flattener hook. It includes two identical error strings for directives that could be shared. esbuild does not drop unused members of `export * as unstable`, so every esbuild user already pays for all of `~unstable`, the namespace included.

### Timing

Default path (`perf.mjs`): 4 interleaved rounds (P H P H H P H P), medians of each run in ms. The machine was shared with the other prototypes, and run spreads reached 90 %.

| Workload | Parent | HEAD | Δ (median of 4) |
|---|---|---|---:|
| Particles, Node | 0.174 0.168 0.201 0.276 | 0.167 0.280 0.178 0.191 | −1.4 % |
| Particles, Bun | 0.129 0.125 0.138 0.160 | 0.129 0.217 0.149 0.146 | +10.6 % |
| Procedural, Node | 6.83 6.68 7.75 7.49 | 6.73 6.92 8.44 7.70 | +2.1 % |
| Procedural, Bun | 5.66 6.02 8.40 5.89 | 5.40 5.63 9.78 6.83 | +4.6 % |

No difference shows above the noise. The output SHA-256 is identical on both trees, so the default output is byte-identical. **[run]**

Three, old integration vs port, in-process (vitest, 30 interleaved iterations, median ms per fresh builder: analyze pass, then generate pass). N `toTSL` nodes all call `h2 → h1 → h0 → S` and one bridge:

| Backend, N | Old analyze / generate | Port analyze / generate | Total old → port |
|---|---|---|---|
| WGSL, 1 | 0.126 / 0.149 | 0.091 / 0.158 | 0.30 → 0.27 |
| WGSL, 8 | 0.174 / 0.221 | 0.287 / 0.223 | 0.47 → 0.56 |
| WGSL, 32 | 0.454 / 0.551 | **0.770** / 0.540 | 1.16 → 1.47 |
| GLSL, 32 | 0.599 / 0.782 | 0.743 / 0.672 | 1.50 → 1.55 |

Generation costs the same or less (one `describe` instead of two resolves). Analysis is slower when many nodes share helpers. It no longer memoizes across nodes, so shared helpers are regenerated per node. That is the price of dropping the per-stage analyze namespace (see "What I'd do differently"). The final code is 7-8 bytes smaller per run: the old integration added a `TSL.code('')` chunk for every node whose function was already emitted.

### Tests

- Before any change: the selected suites (three, namespace, resolve, GL) gave 376 passed and 2 skipped.
- HEAD: full non-browser run, **362 files, 4,917 passed, 2 skipped, 0 failed**. New tests: 3 in `linker.test.ts` and 29 in `installation.test.ts` (14 scenarios × 2 backends, plus the GLSL helper test). **No existing test or snapshot changed.** One new snapshot file was written (`typegpu-three/tests/__snapshots__/installation.test.ts.snap`, from the package directory with an explicit file path).
- `test:types` for `typegpu` and `@typegpu/three`: clean. `test:style`: clean.

## Which rules held

| Rule | Status |
|---|---|
| 1. `describe` idempotent and non-consuming, dependency lookup | **Held.** Same record objects on repeat. `describe(H)` after H was linked as A's dependency returns that record. `record(id)` is the lookup by node, and `describe(x).entry.name` the name lookup (Three uses it for bridge variables) |
| 2. Name at first commit, kept, defined order | **Held.** Names come from the flattener's demand-driven walk (dependencies first). `describe` takes one item, so "roots in request order" isn't exercised |
| 3. No emitted set, host installs through canonical nodes | **Held for Three** on both backends in all scenarios. Caveat **[read]**: this relies on include nodes never sitting in a `Fn` sub-build's setup chain. A host that created include nodes during setup inside such a `Fn` would get one slot per sub-build. Our nodes are created in generate |
| 4. A failed describe commits nothing | **Held for the linker** (names and records, `linker.test.ts`). Host-side effects of a failed outer describe stay. A nested `toTSL` that completed inside a failed outer one has already installed its include nodes into Three's builder. That's valid (unused declarations) and can't be rolled back by TypeGPU |
| 5. Re-entrancy, inner commits first, no claims | **Held.** Three now relies on it twice: nested `toTSL` builds, and `addBridge`, which describes the bridge variable from inside the getter while the outer function is generating. The outer link then finds the variable already named. The GLSL ordering hazard the usage report inferred doesn't arise: inner include nodes are built (installed) before the outer's |
| 6. Module-level facts | Only `enable`s are done: `LinkDescription.enables` is the module's enables, and Three forwards them to `WGSLNodeBuilder.enableDirective`. **Not exercised by any test**, since Three passes no extensions. Bindings and immediates throw. Directives inside raw WGSL throw |
| 7. One target, one lowering policy | Held by construction. Targets with `lowerRaw` are rejected |

### Where the brief needs a correction for Three

- **N5 (host values read transitively) is narrower than stated.** Only bridges need anything per caller. A bridge is a private variable declaration, so it is derivable from the record closure with no core support beyond records. Direct accessors are always globals by `#classify` (uniforms, storage, textures and samplers, workgroup, global varyings). The builder declared them when the getter first ran, in the same builder and stage as every later caller (the catalogue is per builder and stage). So a cache hit loses nothing for them. **[read + run for bridges]** A generic "host uses" side table in core is therefore not needed for Three. It would become necessary if `#classify` ever returned `direct` for a non-global expression.
- **Part C (an invisible cache with a wider scope than the catalogue) would break Three [inferred, not run].** Generation of a `toTSL` function reads host state that isn't a cache input: `currentlyGeneratingFnNodeCtx` (which builder, which stage, analyze vs generate) and the builder's own names (`nodeUniform0`, `varyings.vNormal`). Today and in this prototype, the cache scope (one namespace per linker, per builder and stage; a fresh one per analysis) is what keeps this correct. A global or per-root generation cache would hand builder 1's snippets, or analysis placeholders (`rawCodeSnippet('')`), to builder 2's generation. This is a counterexample to "every input generation can observe must be in the key" being achievable through slots alone, unless `comptime`/getter results that read host state are excluded from caching or Three binds the builder through a slot.
- The brief's rule 3 sketch `TSL.code(record.code, record.deps.map(include))` works as written. The one adapter-owned per-stage installation set that prior art suggested as a fallback is not needed.

## Problems found

1. **Old integration (verified, both backends):** inspect-then-build loses shared declarations. The leak covers both the second caller and the inspected-only case. A nested `toTSL` over a function the outer reached first throws an internal error. See the table.
2. **GLSL helpers are per flattening (verified on the namespace path):** two functions resolved into one namespace each get their own copy of a polyfill (`select_1`, `select_2`). It's harmless for hint-named helpers. **[inferred]** For a helper with a `fixedName` it would be a duplicate definition. Fixed only in linker mode.
3. **`lowerReadonlyStorage` rebuilds IR nodes on every GLSL flatten [read].** With TypeGPU readonly storage buffers, record identity would not be stable across describes. This is moot while the linker rejects bindings, but it has to be fixed before the linker takes resources on GL.
4. **esbuild ships all of `tgpu['~unstable']`.** Any new unstable API costs esbuild users bytes whether they use it or not.
5. **Analysis cost.** See "Timing": up to +70 % on the analyze pass with 32 nodes sharing helpers.
6. Bridge variables are named `var_1` because the unnamed private var's hint `var` is a WGSL keyword. Unchanged from before.

## What I'd do differently, and what's missing

- **Analysis:** If the analysis cost matters, keep a per-(builder, stage) generation cache for analysis only. That would be a linker without a catalogue, or a `generationCache()` object once part C exists. Then getters of cached helpers don't re-run during analysis. That's fine for `needsInterpolation`, which only needs one visit per stage. I dropped it because the brief asked to try, and to measure the cost honestly.
- **Records could carry a `kind`** (`fn`/`struct`/`var`/`directive`). That would let a host put directives in its header instead of throwing on them in linker mode.
- **`describe` takes one item.** A real API probably wants `describe(items[])` and templates for the deprecated `names: namespace` delta path. Neither is built, and the namespace path is untouched.
- **Not built or not verified:**
  - bindings, catch-all and immediates in the linker (rule 6 numbering)
  - directives in raw WGSL
  - lowering targets
  - a delta-view helper for the old namespace contract
  - a full Three `builder.build()` with compiled shaders and linked GL programs
  - a real `Fn` sub-build (simulated only)
  - `enables` forwarding (plumbed, untested)
  - garbage collection of catalogues (they live in a `WeakMap` on the builder, unmeasured)

## Files in this folder

- `REPORT.md` (this file), `journal.md`
- `scenarios-before-port.txt`: the scenario tests run against the old integration

- `bench/` holds:
  - the bundle and perf JSON (`bundle-parent.json`, `bundle-head.json`, `perf-parent1..4.json`, `perf-head1..4.json`)
  - the interleaving scripts
  - the bundle script with the extra `linker` entry (`bundle-size-linker.mjs`, run from a copy of `packages/typegpu/docs/ir-notes/bench/`)
  - the Three micro-benchmark (`three-bench.test.ts`). It was run temporarily from `typegpu-three/tests/`, with `git show 23df8e109:packages/typegpu-three/src/typegpu-node.ts` saved as `old-node.ts`, then deleted.
