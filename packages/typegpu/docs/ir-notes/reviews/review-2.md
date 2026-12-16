# TypeGPU IR review, round two

**15 CONFIRMED findings, 0 PLAUSIBLE.** Four high, seven medium, four low. Findings 1–5 affect the default WGSL path. Findings 6–12 involve the IR prepass or opt-in lowering. The last three are inherited from main. All 14 original repros passed their specific checks. Seven have failing variations.

I compared archived package sources at `b195bbdfc` with the merge-base `a2754f0c8`. I repeated the six suites `focused`, `cache`, `edge`, `more2`, `extra` and `directives` on `0beac4320` after the raw function refactor. Their JSON outputs were identical. Locations below are relative to `packages/typegpu/src` at the first snapshot. No shared checkout changes. The test device is a mock. Naga 30.0.1 validated the emitted WGSL offline.

Examples use `import tgpu, { d, std } from 'typegpu'`, `const u = tgpu['~unstable']` and a fresh `const names = u.namespace()` per example. Where indicated, `target` is `{ ...wgslTarget, lowerRaw }` from the IR implementation. Main lacks both `resolveToIR` and the target hook. For those comparisons the harness skips the optional prepass and main ignores the target option. Those are controls for ordinary WGSL, not evidence that main implements the new API.

## High

### 1. CONFIRMED — Nested resolves can still assign the same binding to two live uniforms

`resolutionCtx.ts:1224–1272`, `wgsir/flattenWgsl.ts:778–782`. Probes `focused.manual`, `focused.fixed`, `directives.nested`, `pipe.plain`.

```ts
const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } })
const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } })
const readA = () => { 'use gpu'; return A.$.a }
let prefix = ''
const nest = tgpu.comptime(() => { prefix = tgpu.resolve([readA], { names }) })
const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu'
  const y = B.$.b + 1
  const z = readA()
  nest()
  const t = z + y
})
const r = tgpu.resolveWithContext([entry], { names })
// Validate prefix + '\n' + r.code
```

Main emits no nested text and gives B group 0, A group 1 in the outer result. The branch emits A in the nested result at group 0 and B in the outer result at group 0, both binding 0. The outer layout list says [B, A]. Naga rejects the combined entry point with “Bindings for [1] conflict with other resource”. Replacing A and B with two direct uniforms gives the same conflict inside the catch-all group. A prior completed resolve followed by a new resource before the cached one also conflicts on both branches. The ordered case now works.

The module table gets the right indices for a standalone module, but the shared flatten state suppresses declarations that were already printed with different indices. Persist committed assignments alongside emitted identities and honor them when numbering later fragments, including catch-all bindings. Reject incompatible assignments explicitly if preserving them is impossible.

### 2. CONFIRMED — Raw entry points lose inputs referenced through snippets

`core/function/fnCore.ts:171–198`, `core/function/rawFnParts.ts:204–205`. Probes `edge.rawCompute`, `edge.rawFrag`.

```ts
const idx = u.rawCodeSnippet('i', d.u32)
const c = tgpu.computeFn({
  in: { i: d.builtin.localInvocationIndex }, workgroupSize: [4]
})('{ let k = idx; }').$uses({ idx })
tgpu.resolve([c])
```

Main prints `fn c(@builtin(local_invocation_index) i: u32) { let k = i; }`. The branch prints `fn c() { let k = i; }`. A fragment snippet containing `in.uv` similarly loses the entire input struct and parameter. Naga rejects both. Direct textual uses work. Search the inserted raw expression parts recursively for input references, stopping at declaration references. The marked text alone hides these uses.

### 3. CONFIRMED — A break wrapped by another snippet still escapes a pruned switch

`tgsl/wgslGenerator.ts:454–461,2364–2376`. Probe `more2.nestedBreak`.

```ts
const stop = u.rawCodeSnippet('break', d.Void)
const nested = u.rawCodeSnippet('stmt', d.Void).$uses({ stmt: stop })
const state = tgpu.privateVar(d.u32)
const sw = tgpu.fn([d.bool])(flag => {
  'use gpu'
  switch (1) { case 1: if (flag) { nested.$ } state.$++; break }
})
tgpu.resolve([sw])
```

Main retains the switch. The branch emits a plain block with an invalid break, confirmed by Naga. Inside another loop this can change the break target. Recurse through nested raw expression and statement parts in `rawTextMentionsBreak`, with a visited set, or conservatively retain the switch for opaque executable parts.

### 4. CONFIRMED — Folded helpers place directives after their first use

`core/resolve/moduleRoots.ts:53–69`, `wgsir/flattenWgsl.ts:25–28`. Probes `directives.enable`, `directives.diag`.

```ts
const A = d.arrayOf(d.f32, 2)
const enable = u.declare('enable f16;')
const helper = tgpu.fn([], A)(() => { 'use gpu'; enable.$; return A() })
const run = () => { 'use gpu'; return d.f16(helper().length) }
tgpu.resolve([run])
```

Main starts with `enable f16;` and validates. The branch emits `fn run() -> f16 { return 2h; }` followed by `enable f16;`. Naga reports missing f16. A folded `diagnostic(off, derivative_uniformity);` also fails because directives must precede declarations. Preserve the dependency at the fold site or collect directives into a module preamble. Ordinary constants and const_assert survived the fold.

## Medium

### 5. CONFIRMED — A compact raw header can rename the return type alone

`core/resolve/externals.ts:65–78`, `core/function/rawFnParts.ts:196–197`, `core/function/fnCore.ts:259–274`. Probes `focused.random`, `cache.collide`, `cache.collideNested`.

```ts
const Pair = d.struct({ f: d.f32 }).$name('Pair')
const raw = tgpu.fn([], Pair)('()->Pair{return Pair(2.0);}')
tgpu.resolve([raw], { names: 'random' })
```

Main rejects the signature with a Pair_1/Pair mismatch. The branch accepts it and emits `fn raw_0() -> Pair_1 {return Pair(2.0);}` without declaring Pair. Strict naming with another Pair already emitted can select the wrong constructor. Naga rejects both. Explicit `.$uses({ Pair })` works. Bind textual shell type names consistently in the body as well as the header, or preserve the mismatch diagnostic when the name cannot be honored.

### 6. CONFIRMED — A generation-only cache hit skips struct name refresh

`resolutionCtx.ts:929–933`, `data/wgsirNode.ts:62–77`. Probes `focused.old`, `cache.cachedOnly`, `extra.cachedDirect`.

```ts
const S = d.struct({ f: d.f32 }).$name('Old')
const make = tgpu.fn([], S)(() => { 'use gpu'; return S() })
u.resolveToIR?.([make], { names })
S.$name('New')
tgpu.resolve({ names, externals: { make }, template: '\nfn entry() -> New {return make();}' })
```

Main emits New. The branch emits Old and the template refers to undeclared New. No earlier text had committed Old. Swapping two deeply nested names shows the same stale hints, while resolving the schema directly alongside the cached function refreshes them. Replay reachable schema reads when returning cached IR, or defer reading the hint until first naming. Already flattened names staying stable and earlier IR hints changing on a subsequent schema read are documented in ir.md and excluded here.

### 7. CONFIRMED — A cached immediate loses its registration and bypasses conflict detection

`core/immediate/immediateVar.ts:192–195`, `resolutionCtx.ts:438–450,929–933,1287`. Probes `cache.single`, `cache.clash`, `extra.imm`.

```ts
const a = u.immediateVar(d.f32), b = u.immediateVar(d.f32)
const read = tgpu.fn([], d.f32)(() => { 'use gpu'; return a.$ })
const both = tgpu.fn([], d.f32)(() => { 'use gpu'; return read() + b.$ })
u.resolveToIR?.([read], { names })
tgpu.resolveWithContext([both], { names })
```

Main rejects both immediate variables in a single shader. The branch emits two `var<immediate>` declarations and reports only b. With read alone, or in a compute pipeline that calls it, main reports a and the branch reports undefined despite emitting the variable. Use a probe for immediate use and enforce uniqueness after replay.

### 8. CONFIRMED — Cached log code and decoding metadata disagree

`resolutionCtx.ts:416–422,929–933,1286`, `tgsl/consoleLog/logGenerator.ts:112–169`. Probes `focused.log`, `pipe.logAgain`, `extra.log`.

```ts
const compute = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu'
  console.log('a', 1)
})
const p = root.createComputePipeline({ compute })
u.resolveToIR?.([p], { names })
const r = tgpu.resolveWithContext([p], { names })
```

Both outputs include logging functions and one bind group. Main returns one log ID in logResources. The branch returns undefined. Pre-generating a rootless logging helper then calling it from a pipeline instead caches the fallback comment, with no logging bindings. Keep the log context in the cache key or avoid cross-context caching of log-dependent subgraphs. Replaying metadata must preserve IDs and buffer identities.

### 9. CONFIRMED — Reusing a lowered declaration breaks standalone flattening

`wgsir/parseWgsl.ts:109–115,221–227`, `wgsir/flattenWgsl.ts:331–335`. Probes `focused.lower`, `cache.lowerReflatten`.

```ts
const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } })
const read = () => { 'use gpu'; return A.$.a }
const options = { names, unstable_target: target }
tgpu.resolve([read], options)
const m = u.resolveToIR([read], options)
flattenWgsl(m, createFlattenState('strict'))
```

Main's ordinary resolve emits group 0. It has no module API. The branch throws “the module has no bind group index for an attribute”. A fresh module or a fresh lowerRaw pass without prior emission works. Reused subtrees bypass the copies map, so bindings is keyed by original attributes while the subtree references copied ones. Reuse attribute identities when copying or retain the original-to-copy mappings for reused subtrees.

### 10. CONFIRMED — Lowering a raw parameter that matches an external still fails

`core/function/fnCore.ts:237–250`, `wgsir/parse/parser.ts:269–275`. Probe `focused.argParsed`.

```ts
const a = tgpu.const(d.f32, 2).$name('v')
const f = tgpu.fn([d.f32], d.f32)('(a: f32) {return a;}').$uses({ a })
tgpu.resolve([f], { unstable_target: target })
```

Main and the default branch target emit `fn f(v: f32) -> f32 {return v;}`. Lowering fails with “expected identifier” at the hole in parameter position. Exclude parameter-bound identifiers from replacement, or introduce a parameter binding for the hole and redirect its body references consistently.

### 11. CONFIRMED — Lowering parses a void break as an expression

`wgsir/parseWgsl.ts:168–180`, `wgsir/parse/parser.ts:565–573`. Probe `focused.breakParsed`.

Use the switch in finding 3 with `stop.$` directly and `{ unstable_target: target }`. Main and the default branch target keep a valid switch. Lowering fails with “expected identifier, found b” at break. Parse void snippets in statement position as statements, accommodating the trailing semicolon supplied by the caller.

## Low and inherited findings

### 12. CONFIRMED — Optional lowering still overflows on wide min/max

`wgsir/parseWgsl.ts:109,184,198–207`. Probe `edge.parsed3000`.

Generate a tgpu.fn with one f32 parameter x returning `std.min(` + Array(3000).fill('x').join(',') + `)` before running the plugin. Main and the default branch target emit the nested expression. Adding the target above throws RangeError at 3,000 and 6,000. The copy and patch walkers recurse before the iterative flattener runs. Use iterative walkers or skip copying structured modules free of raw nodes. Naga has an independent parser recursion limit on both outputs.

### 13. CONFIRMED — Shared namespaces retain short-lived shell-less closures on both branches

`tgsl/shellless.ts:14,93–109`, `core/resolve/namespace.ts:16,45`. Probe `retain`.

In a loop create a fresh layout L and `const f = () => { 'use gpu'; return L.$.x }`, resolve f into one live namespace, keep only WeakRefs to f and L. After yielding to the next event-loop turn and forcing GC, 500/500 closures and layouts survived on each branch. The repository Map size was 500. With fresh namespaces, or explicitly shelled functions in the same live namespace, 0/500 survived. Use WeakMap for the function-keyed repository if no enumeration is required. The set of reserved name strings has a separate purpose and must remain stable.

### 14. CONFIRMED — A cached specialization masks recursion on both branches

`resolutionCtx.ts:1001–1010`. Probe `edge.slotRecur`.

```ts
const flag = tgpu.slot(false)
const rec = tgpu.fn([], d.i32)(() => { 'use gpu'; if (flag.$) return rec(); return 1 })
tgpu.resolve([rec], { names })
tgpu.resolve([rec], { names, config: cfg => cfg.with(flag, true) })
```

Both return 1 in the first shader and reach “Maximum call stack size exceeded” in the second. Ordinary direct and mutual recursion give the expected diagnostic. Track active resolutions by specialization. A completed instance with unrelated slot values should not disarm the guard.

### 15. CONFIRMED — Explicit duplicate group indices overwrite a layout on both branches

`resolutionCtx.ts:1226–1231,1268–1272`. Probe `extra.duplicate`.

Assign `.$idx(0)` to two distinct layouts containing one uniform each and add the two uniforms in a compute entry point. Both branches emit two declarations at group 0 binding 0. Naga rejects the entry. Reject duplicate explicit indices for distinct layouts before constructing the indexed layout array.

## Verification and reproduction

The adjacent files are executable probes and logs. From the checkout, export OUT as this directory and REPO as the checkout path. Run `bash "$OUT/both" focused` for example, then in OUT run `python3 compare.py focused`. Run `python3 validate.py` for combined validation. The original probes use `R="$REPO" bash "$OUT/run" more` and `R="$REPO" bash "$OUT/branch" flat`. The latter two scripts reuse one test filename, so run those serially. Exceptions are recorded in JSON for comparison and do not necessarily fail the Vitest harness.

- Original repros ran individually on the archived sources. The capture harness also sent 97 successful output fragments to Naga. Joining shared fragments removed the two missing-dependency diagnostics. The remaining seven are two unsupported buffer<6> uses, two unimplemented constant frexp evaluations and three parser nesting limits. For concatenated pipeline fragments I hoisted repeated enable directives for validation only. See validation.log and full/HEAD/*/naga.txt.
- Seed 921071, 1,600 generated plugin-transformed programs in fuzz.py. Both emitted 1,527 shaders, all byte-identical. Naga accepted 1,474 on each side. The same 53 failed, including invalid float bitwise operations, negative unsigned constants and division by zero. The separate operators.py matrix covered 380 cases, including scalar operand positions, assignments, atomics and rotation helpers. Both emitted 367 identical shaders, of which Naga accepted 349. These generators deliberately include invalid inputs.
- The mock device captured real TypeGPU pipeline descriptors and encoder calls. Render and compute bound the automatic group at 0, shared at 1 and extras at 2. Guarded compute bound three automatic entries at 0 and shared at 1. Descriptor dumps matched main. All five standalone modules passed Naga, including two logging pipelines. The shared automatic uniform had vertex plus fragment visibility. Custom generator instances and the root's generator class ran. Tested f16 and dual_source_blending enables, raw blend_src outputs, raw overrides and workgroup counts. The typed pipeline descriptors expose no separate constants field here. No hardware runs.
- The assorted and more2 suites covered 41 texture/sampler bindings, sampled and storage operations, comparison and external textures, atomics, refs, nested constructors, slot/accessor/lazy variants, shell-less specialization, ranges, tuples, comptime and unroll, raw externals, templates and wide literals. Naga rejected a workgroup-pointer parameter on both branches. The original bare cases, generated std and loop contexts, random/strict rollback inside nested declarations and templates, and local-scope cursor reuse passed. Two sibling blocks of 8,000 same-hint locals each took about 8.4 ms total.
- After 1,000 warmups, 10,000 repeated resolves of the same compute pipeline with a direct uniform and layout grew the branch's post-GC heap by 39,840 bytes with fresh namespaces and 41,040 with one shared namespace. The shared set stayed at three names. Main grew by 131,440 and 33,088 bytes. These small deltas are noisy. Of 1,000 weakly observed instances per category, zero modules, binding maps, fresh roots, one-off shelled roots, schemas or shelled functions survived. The distinct closure case is finding 13.

## Round-one verification

1. **Binding indices** — Original fix verified. A second resource before the nested resolve still collides. Reusing an already lowered graph can also lose binding keys. See 1 and 9.
2. **Raw struct signatures** — Original fix verified. Compact constructors still break under renaming. See 5.
3. **Folded declarations** — Original fix verified for K and const_assert. Module directives can appear too late. See 4.
4. **External parameter markers** — Default fix verified. Optional lowering fails at the parameter hole. See 10.
5. **Switch pruning** — Direct fix verified. Nested snippets still lose the switch and lowering rejects a bare break. See 3 and 11.
6. **Frozen and renamed structs** — Original fix verified. An IR-only prepass can retain a stale name until a schema read. See 6.
7. **DAG validation** — Fix verified. Depth 20 took about 0.1 ms for 21 schemas.
8. **Inferred declarations** — Fix verified, including nested arrays, intrinsic members and matrix materialization. Constant frexp validation is limited by Naga.
9. **Wide literals** — Fix verified, including adjacent values in vectors and arrays, hexadecimal and decimal equality and local uses.
10. **Rollback** — Fix verified for nested declaration and template failures under both naming strategies.
11. **Bare operators** — Fix verified in the direct cases and the generated operator, loop, atomic, rotation and logging probes.
12. **Wide expressions** — Default fix verified at 3,000 and 6,000. The lowerRaw traversal still overflows. See 12.
13. **Loose attributes** — Fix verified, including disarray inside unstruct.
14. **Local naming** — Fix verified at the indexing threshold and with 8,000 repeated hints in sibling blocks.
