# Prototype 4: one link, several complete outputs, and owned binding numbers

Branch `linker-projections` (worktree `<repo>`), parent `23df8e109` (`typegpu-ir-scaffold`). HEAD `bfdfdd79a`. Five local commits. Nothing pushed.

Legend: **[run]** = verified by running it (test, script or Naga). **[read]** = from reading code. **[not run]** = my reasoning only.

## 1. What I built

### API as it ended up

Two named exports from `typegpu` (not under `tgpu['~unstable']`, see §4 problem 1 for why):

```ts
import { unstable_link, unstable_linker } from 'typegpu';

// One-shot: one generation, one naming and numbering pass, any number of complete outputs
const linked = unstable_link([pipelineA, pipelineB, pipelineC], { enableExtensions?, names?, config? });
linked.records;                 // DeclarationRecord[] { id, name, code, deps }, dependencies first
linked.rootsOf(pipelineB);      // the records an input item resolved to
linked.recordOf(node);          // record by IR node
linked.entryPoints;             // [{ stage: 'vertex' | 'fragment' | 'compute', record }]
linked.header;                  // 'enable f16;\n' etc. Printed at the top of every output
linked.code;                    // everything joined (= what tgpu.resolve(items) would print, with link numbers)
const out = linked.output([pipelineB]);           // by input items
const vs = linked.output([linked.entryPoints[0].record]); // by records (per-stage modules)
out.code; out.declarations; out.usedBindGroupLayouts; out.catchall; out.logResources; out.usedImmediate;

// Incremental: append-only, names and numbers fixed at first commit
const linker = unstable_linker({ enableExtensions?, names? });
const r = linker.describe([readB]);              // { roots, fresh, tail, usedBindGroupLayouts, catchall }
linker.describe([], { template: 'fn helper() {…} …', externals: { gen } }); // host text, see V28
linker.records; linker.header; linker.usedBindGroupLayouts; linker.catchall; linker.recordOf(node);
```

`DeclarationRecord` is the brief's shape exactly (`id` = IR node, `name`, `code`, `deps` = direct dependencies as records). `code` never contains a directive.

### How it works

- **Flattener record mode** (`src/wgsir/flattenWgsl.ts`, `src/wgsir/target.ts`): opt-in through `FlattenState.records`. When set, the WGSL flattener records, for every declaration it emits, its entry and the global declarations its code referenced, in walk order (a dependency stack pushed/popped around each declaration). Committed with the names in `commit()`, so a failed flattening records nothing. The key `undefined` holds what the roots and the template referenced. When `records` is unset the cost is one optional-chained push per `nameOf` call and two `undefined` checks per declaration.
- **Projection**: an output is the closure of its roots over `deps`, sorted by the link's emission order. The single pass already fixed every name and every declaration's text, so no second flattening happens. Since the link's order is dependencies first, any subsequence that is closed under `deps` is a valid order for WGSL, and also for GLSL (declare before use) **[not run for GLSL]**. Locals were named avoiding the globals taken so far in the full pass. A projection has a subset of those globals, so no new clash can appear **[read]**.
- **Per-item effects**: the link's root item resolves each input item inside its own probe frame (`ResolutionCtxImpl.withOwnProbes`, 10 lines). `output(items)` unions those frames, so an output reports exactly the layouts, automatic bindings, immediate and log uses a separate resolve of those items reports. This includes effects of cached and folded code, which a walk of the declarations would miss. `output(records)` (per-stage) can't use frames, so it reads the layouts and catch-all use off the `@group` attribute nodes of the output's variables.
- **Numbering** (`numberOnTable` in `link.ts`): the same algorithm as `generate`, run on top of a committed `BindingTable` (`groups: layout | catch-all node → index`, `fixed: FixedBindingConfig → binding`, `uses` for visibility). It returns a staged table, which the linker keeps only after flattening succeeds. `generate()` now takes a `numbering` function argument. The default is the original code, unchanged and extracted as `numberBindings`. Only links pass their own (`src/resolutionCtx.ts`).
- **Linker**: a private namespace (generation cache plus a persistent `FlattenState` with `records`) and a persistent `BindingTable`. Each `describe` generates, numbers on the table, reserves template literals, flattens into the persistent state, then commits everything (records drained into the linker's own map, table replaced). If anything throws before that, nothing is committed.

### The disco example

`apps/typegpu-docs/src/examples/rendering/disco/index.ts`, "Test Resolution" button:

```ts
const variants = pipelines.slice(1);
const linked = unstable_link(variants);
for (const pipeline of variants) {
  root.device.createShaderModule({ code: linked.output([pipeline]).code });
}
```

**[run]** I split the old pinned snapshot into its 7 modules and ran each through Naga 30.0.1. Modules 3–7 fail with `no definition in scope for identifier: 'aspectCorrected'`. All 7 new modules pass. Every new module has `mainVertex`, `resolutionUniform` at `@group(0) @binding(0)`, `time` at `@group(0) @binding(1)`, the helpers, and its own fragment function.

### Per-stage WGSL modules (experiment, default pipeline path untouched)

`unstable_link([pipeline]).entryPoints` gives the vertex and fragment entry records. `output([record])` gives a vertex-only and a fragment-only module, each complete, with the same names and numbers. The vertex output has no `catchall` when the vertex stage binds nothing. **[run]** Both validate with Naga (`tests/link.test.ts` "projects a render pipeline into one module per stage").

## 2. Ownership rules (decided, implemented, tested)

| Fact | One-shot link, and every projection of it | Incremental linker |
|---|---|---|
| **Names** | One naming pass over the union of all items, in item order. Every output uses the same spelling. | Given at first commit, kept for the linker's life. A failed request takes no names. |
| **Group indices** | Owned by the link, numbered once for the union: explicit `$idx` pins first, then the catch-all group at the lowest free index, then the other layouts in first-use order at the lowest free index. Outputs keep these numbers. `usedBindGroupLayouts` is sparse, with holes for groups the output doesn't use. | A layout keeps the index it got at first commit. A request numbers only its new layouts, with the same order (pins, then the catch-all if this is the first request with an automatic binding, then the rest at the lowest free index). |
| **Explicit pins** | Two layouts pinned to the same index anywhere in the link is an error, even if no single output would use both. That's the price of agreement. | A pin that hits an index already committed to another layout or to the catch-all group throws **before anything is committed** (no names, records or numbers). The linker stays usable. |
| **Automatic bindings / catch-all** | One catch-all group for the whole link, binding numbers in first-use order. Each output that uses at least one automatic binding gets **the same** `catchall` object, whose layout has every entry of the link. | One catch-all group for the linker's life. Its index is fixed by the first request that uses an automatic binding, and new bindings are appended. `describe` returns a snapshot. The complete group is `linker.catchall`, which the host should take after the last request. |
| **Stage visibility** | Union of the stage uses across the whole link, so a superset of what each output needs. | Union over everything committed so far, which can grow. Another reason to take `linker.catchall` / `linker.usedBindGroupLayouts` last. |
| **What a caller gets back** | `output()`: the output's own layouts at link indices, the link's catch-all if used, the output items' immediate and log resources. The link object itself: everything. | `describe()`: the request's layouts at linker indices and the catch-all snapshot if used. `linker.usedBindGroupLayouts` / `linker.catchall`: everything committed. |
| **`enable` directives** | Owned by the link (its options). Printed in the header of every output, never inside a record. Directives hoisted out of raw code are link-wide header facts too. | Fixed at creation (`enableExtensions`), reported once in `linker.header`, never inside a record. The host puts the header at the top of its shader. |
| **Template literal names** | The one-shot link takes no templates. | A request's template is host text. The identifiers it declares at module scope (`fn`, `struct`, `var`, `const`, `override`, `alias` at brace depth 0, found with `rawTokens`) are reserved before naming, so generated declarations avoid them. A template declaring a name the linker already gave out throws before commit. |
| **Immediate** | At most one per link (inherited, see §4 problem 3). | One check per request, so not across requests **[not run]**. |
| **Log IDs** | One generator per link and root, so IDs are unique across outputs. Each output reports its items' log resources. | Per describe context **[not run]**. |

Why one catch-all per link and not one per output: pipelines built from one link can then share a single bind group for the automatic resources, and WebGPU accepts layout entries the shader doesn't use. The cost: per-stage resource limits are checked against the pipeline layout, so a large union can exceed a limit that a separate resolve wouldn't hit. A per-output catch-all option would fix that, but it isn't implemented.

Why one link rejects pins that no single output would use together: outputs of one link must be joinable (`linked.code`) and must agree, so a group index means one layout. Pipelines with clashing pins belong in separate links.

### V-rows from `internals/REPORT.md`

| Row | Status | Evidence |
|---|---|---|
| **V23** `[readA]` then `[readB → readA]` | Fixed in the linker: `x` at `@group(0)`, `z` at `@group(1)`, and the joined records validate | `tests/link.test.ts` "keeps group numbers given earlier (V23)" **[run]** |
| **V24** `[readA]` then an entry that uses B first, then readA | Fixed in the linker: B gets group 1. The same two requests through a shared namespace print `x` and `z` both at `@group(0) @binding(0)`, and **Naga rejects that joined module while it accepts the linker's** | "...reaches a new layout first (V24)" **[run]** |
| V26 enables in joined output | Fixed: header owned by the link/linker, records have no directives, joined output validates | "owns enables..." **[run]** |
| V28 template literal names | Fixed in the linker (reserve, or throw before commit). **Not changed** in plain `tgpu.resolve` | "reserves identifiers a template declares literally (V28)" **[run]** |
| V27 `extensionEnabled` cache hole | Closed for the linker by construction: its extensions are fixed and its cache is private, so no other resolve can warm it. The hole in the shared namespace is untouched | "keeps the extensions it was created with (V27)" **[run]** |
| V8 (WGSL then GLSL in one namespace) | Not addressed (WGSL only) | – |

## 3. Measurements

### Lines (`git diff --numstat 23df8e109 bfdfdd79a`)

| File | + | − |
|---|---:|---:|
| `packages/typegpu/src/core/resolve/link.ts` (new) | 686 | 0 |
| `packages/typegpu/src/resolutionCtx.ts` | 73 | 34 |
| `packages/typegpu/src/wgsir/flattenWgsl.ts` | 34 | 3 |
| `packages/typegpu/src/wgsir/target.ts` | 15 | 0 |
| `packages/typegpu/src/indexNamedExports.ts` | 11 | 0 |
| `packages/typegpu/src/core/resolve/tgpuResolve.ts` (export `tryFindRoot`) | 1 | 1 |
| `apps/typegpu-docs/src/examples/rendering/disco/index.ts` | 7 | 7 |
| `packages/typegpu/tests/link.test.ts` (new) | 468 | 0 |
| `apps/typegpu-docs/tests/individual-example-tests/disco.test.ts` (snapshot) | 200 | 0 |

`link.ts` is about 300 lines of code plus doc comments: numbering about 100, link about 120, linker about 110.

### Bundle bytes (bench `bundle-size.mjs` copied to scratch with an added `link` entry: `unstable_link([shade]).output([shade]).code`. Sizes identical across the 3 repeats.) **[run]**

| Entry | Bundler | Parent min / brotli | Prototype min / brotli | Δ min / Δ brotli |
|---|---|---:|---:|---:|
| resolve (feature unused) | esbuild | 329,387 / 82,530 | 329,969 / 82,674 | **+582 / +144** |
| resolve (feature unused) | Rolldown | 199,048 / 52,109 | 199,619 / 52,310 | **+571 / +201** |
| data | both | – | – | 0 / 0 |
| link entry vs parent's resolve entry (feature used) | esbuild | 329,387 / 82,530 | 334,646 / 84,416 | +5,259 / +1,886 |
| link entry vs parent's resolve entry (feature used) | Rolldown | 199,048 / 52,109 | 201,842 / 52,957 | +2,794 / +848 |
| all exports | esbuild / Rolldown | | | +6,867 / +2,129, +6,833 / +2,151 |

Per-file minified deltas on the unused path (each file minified on its own): `flattenWgsl` +325 min / +125 brotli (record mode), `resolutionCtx` about +250 min (`withOwnProbes`, `logResourcesFor`, the `numbering` parameter).

Two earlier versions show where the cost comes from. With `link` under `tgpu['~unstable']`, the esbuild resolve bundle grew by **+6,171 min / +2,105 brotli**, because esbuild keeps the whole `~unstable` object. Moving the exports out fixed that. With the generalized numbering on the default path, Rolldown resolve was +938 / +273. Moving it into `link.ts` brought it to +571 / +201.

### Time

In-process, interleaved per sample, Node 26, 300 warm-up rounds, 1,500 samples per variant, 3 processes. Medians of the 3 process medians. **[run]**

| Workload | Variant | Median ms | Output bytes |
|---|---|---:|---:|
| Disco-like, vertex + 6 fragment variants sharing helpers and a layout | 6 separate `tgpu.resolve` | 0.294 | 6,624 |
| | 6 resolves in one shared namespace (old disco: **incomplete** modules) | 0.136 | 2,789 |
| | **one link + 6 projections** (complete modules) | **0.135** | 6,654 |
| | one link, joined code only | 0.129 | 2,799 |
| Particles (compute + vertex + fragment) | `tgpu.resolve` of all three | 0.177 | 4,061 |
| | link, joined code | 0.182 (+3%) | 4,061 |
| | 3 separate resolves (one entry each) | 0.194 | 4,718 |
| | link + 3 projections (one per entry) | 0.189 | 4,718 |

One link plus N projections costs about the same as the broken shared-namespace approach, and less than half of N separate resolves when the outputs share code. When used, the link adds about 3% over a plain resolve (records, per-item frames). In the disco-like run, projections print 30 more bytes than separate resolves. The six fragment functions come from one factory and share a name hint, so the link suffixes them (`_1`…`_5`), while separate resolves don't need to.

Default `tgpu.resolve` timing (`perf.mjs`, interleaved proto, parent, proto, parent): **inconclusive**. The machine was loaded (other prototypes were running): run-to-run spread was 1–45%, and the medians alternated (Particles/Node: proto 0.172 and 0.221, parent 0.286 and 0.184). Nothing distinguishable from noise. The added default-path work is one optional-chained push per `nameOf` and two `undefined` checks per declaration **[read]**.

### Tests **[run]**

- Full non-browser suite: **361 files, 4,901 passed, 2 skipped, 0 failed** (16 new tests in `tests/link.test.ts`). `pnpm run test:types` and `pnpm run test:style` pass.
- No existing expectation changed except the disco snapshot. It changed on purpose: modules 3–7 were only `struct mainFragmentN_Input` + `@fragment fn mainFragmentN`, and each now also has the vertex struct and function, both uniforms and the helpers. I edited it by hand from a dumped run (see journal).
- Naga runs inside `tests/link.test.ts` when `naga` is on the PATH. On this machine it does. A self-test checks that Naga rejects a type error and a duplicated `@group(0) @binding(0)`. Without Naga the validations are skipped silently.

## 4. Brief rules: which held, which changed, problems found

**Held:** A (records with id, name, code and direct deps; one naming and numbering pass; outputs are exactly the closure of their roots, complete, agreeing on names and numbers). Rule 1, idempotent and non-consuming (test: describing again gives the same record objects and `fresh: []`, and a declaration first reached as a dependency returns its record). Rule 2 (names fixed at first commit). Rule 3 (no emitted set: `fresh` is just "first named by this request", and installation is up to the host). Rule 4 (failed describe commits nothing, tested for a pin conflict and a template conflict). Rule 6 (numbers pinned at first commit, a late conflicting pin throws before mutation, enables reported in a header). Rule 7 (one target per linker, one lowering policy, extensions fixed at creation).

**Changed or decided:**
- *The link has no per-request `enables`.* Extensions are a linker option, so `describe` can't add one, and the header only grows from directives hoisted out of raw code. Per-request enables would let a late request need a header the host may have frozen already. If it's needed later, it should throw once the header is frozen.
- *`describe` takes several items plus an optional template* (`roots` is a list): an item such as a pipeline or a layout stands for several declarations, so a single `entry` isn't enough.
- *One-shot pins conflict link-wide* (see §2).
- *Templates only in the linker*, where V28 is settled by reservation. A one-shot `tgpu.resolve` with a template still doesn't reserve its literal names (V28 single-call case is open).

**Problems found:**
1. **`tgpu['~unstable']` isn't tree-shaken by esbuild.** `export * as default from './tgpu.ts'` makes esbuild keep the whole namespace object, `~unstable` included. Anything added there costs about 2 kB brotli on every esbuild user's resolve path. Rolldown drops it. That's why the API is `unstable_link` / `unstable_linker` named exports. The existing `~unstable` members (namespace, declare, simulate...) presumably pay the same on esbuild **[not run separately]**.
2. **Catch-all union vs limits**: see §2. Not hit in any test.
3. **Immediate is per link, should be per output.** The context's at-most-one-immediate check spans the whole link, so two pipelines with different immediates can't share a link, though each output would be valid. The fix is a context option to defer the check, plus a per-output check. Not done because it adds bytes to the default path.
4. **Name suffixes depend on the link's contents.** A projection's names are the link's, so `fragmentFn_3` in a link may be `fragmentFn` in a separate resolve. That's expected, but outputs aren't byte-identical to separate resolves unless hints are unique. Where they are, an output equals `tgpu.resolve([item])` byte for byte (test "matches a separate resolve...").
5. **Linker `tail` extraction is fragile**: I recover the template's text as `flat.code` minus the printed prefix. A template whose own directives get hoisted breaks that, and `tail` comes back `''`. A real version should have the flattener return the template text separately.
6. **Re-entrancy is not handled.** A `describe` nested in another `describe` on the same linker would go through the existing claims machinery (the generation pushes a claim on the linker's flatten state). Claimed declarations get no record in the inner result. Rule 5 belongs to prototype 2. Untested here.
7. **Records of directive declarations** (from lowered modules) are treated as header facts, by kind. Lowering isn't exercised in this prototype.
8. `output(records)` reads bindings off the IR, so it can't report logs (it returns `undefined`). It reports the immediate only if the closure has an `immediate` variable.
9. Tooling: `vitest -u` from `apps/typegpu-docs` fails in this worktree, because Vite denies `/src/examples/...?raw` under a dot directory. I edited the snapshot by hand.

## 5. A shared implementation with GL

`packages/typegpu-gl/src/glsl/flattener.ts` already keeps `#flattened: Map<decl, { name, code, deps }>` and replays emission per output (`#emit`). That is the WGSL `FlatRecord` plus `closureOf`, expressed as a walk. A shared version would look like this **[not implemented]**:

- Every flattener fills `FlattenState.records` (GL's `#flattened` becomes that). `closureOf(roots, order)` and `numberOnTable` move to a target-independent `link` module.
- What stays target-specific:
  - The header: WGSL `enable`s, or GLSL `#version` plus precision.
  - Per-output tails: GL's `main()` stage wrapper and its varyings, which depend on the stage, so they're an output-specific record and not part of the shared closure.
  - Helper declarations: GL `Helper` objects are records whose `id` isn't an IR node.
- `flattenGlslStages` becomes a link plus `output([vertexEntry])` / `output([fragmentEntry])` plus the stage tails. The GL manifest (uniform and texture names) is read off records, like `bindingsReadOff`.

## 6. What I'd do differently

- Put `records` and the template text in `FlattenResult` instead of a side map keyed by `undefined` on the state. That removes the `tail` hack and the `drainRecords` bookkeeping.
- Make the per-output catch-all an option from the start, and the immediate check per output.
- Measure the default-path timing on a quiet machine, or in-process with two builds loaded side by side, instead of sequential processes.
- Test the linker under re-entrancy against prototype 2's semantics before claiming rule 5 composes with pinned numbers.
