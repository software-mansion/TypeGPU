# TypeGPU IR review, round three

**12 CONFIRMED findings, 0 PLAUSIBLE.** Four high, seven medium, one low. Two are inherited from main (#4 and #11). Of the earlier 29 findings, 28 passed all their specific repros. Round two #1 is partial. Its direct nested repros pass, but its sequential variants still fail.

I used package sources at `1f4fe01ba` and the merge-base `a2754f0c8`, the same installed plugin and dependencies, Vitest 4.1.12, Node 26.15.0 and Naga 30.0.1. I first tested `e33458ad0` and repeated the suites on the concurrent WGSL claim changes. The `latest/src` copy matched `1f4fe01ba`. Everything ran in this scratch directory. Pipeline and GC tests used the supplied mock device. No GPU execution.

Examples assume `import tgpu, { d } from 'typegpu'`, `const u = tgpu['~unstable']` and a fresh `const names = u.namespace()` unless overridden. `target` is `{ ...wgslTarget, lowerRaw: lowerWgsl }` from the internal API. Main has no IR prepass or target hook. The comparison skips `resolveToIR?.` and uses main's ordinary WGSL for those controls. Source locations below are relative to `packages/typegpu/src`. Probe references give the script and JSON key in `latest` and `main`.

## High

### 1. CONFIRMED — A cached wrapper leaves its dependencies unclaimed

[resolutionCtx.ts:965–974](<repo>/packages/typegpu/src/resolutionCtx.ts:965), [wgsir/target.ts:84–95](<repo>/packages/typegpu/src/wgsir/target.ts:84). Probes `claims.cache`, `cacheX`, `deepcache`, `renderCache`, `rawPre`, `rawPreLower`.

```ts
const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } })
const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } })
const a = () => { 'use gpu'; return A.$.a }
const middle = () => { 'use gpu'; return a() + 1 }
u.resolveToIR?.([middle], { names })
let prefix = ''
const sub = tgpu.comptime(() => { prefix = tgpu.resolve([a], { names }) })
const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu'
  const y = B.$.b + 1
  const z = middle()
  sub()
  const t = z + y
})
const r = tgpu.resolveWithContext([entry], { names })
// Validate prefix + '\n' + r.code
```

The branch reports layouts [B, A], but the nested result emits A at group 0, binding 0. The outer result emits B at exactly the same address. Naga rejects the live entry point for conflicting resources. Main produces an empty prefix and groups 0 and 1, as does a cold branch resolve. The same failure occurs with two automatic uniforms, a deeper cache, a raw wrapper and a render pipeline fragment stage. A failed prior generation also warms this cache, though main already mishandles retries.

The hit path replays layout uses but claims only `instance.result.value`. A cold traversal claims the descendants too. Record the transitive declaration identities in the cached effects and restore them on hits, or look up nested claims through the cached dependency graph on demand. A binding probe alone cannot tell the flattener which helper must be left for the outer module.

### 2. CONFIRMED — A folded helper named by a nested resolve disappears on replay

[resolutionCtx.ts:1270–1287](<repo>/packages/typegpu/src/resolutionCtx.ts:1270), [resolutionCtx.ts:1350–1355](<repo>/packages/typegpu/src/resolutionCtx.ts:1350), [wgsir/target.ts:88–102](<repo>/packages/typegpu/src/wgsir/target.ts:88). Probes `folded.pre`, `preOther`, `preRaw`, `indirectPre`, `retry`, `throwflat`.

```ts
const Arr = d.arrayOf(d.u32, 2)
const h = tgpu.fn([], Arr)(() => { 'use gpu'; return Arr() })
const expression = tgpu.comptime(() => {
  const code = tgpu.resolve({ names, externals: { h }, template: 'h()[0]' })
  return u.rawCodeSnippet(code, d.u32)
})
const f = () => { 'use gpu'; const n = h().length; return expression().$ + d.u32(n) }
u.resolveToIR?.([f], { names })
tgpu.resolve([f], { names })
```

The first IR module contains both f and h. The final branch output contains only f, including `return (h()[0] + u32(n));`. Naga reports no definition for h. Main emits both, as does the cold branch. A raw h behaves the same. Even a different caller repeating the lookup can fail because the name was already reserved. After an outer generation or flattening error, the branch leaves the call dangling on retry. Main's retry can instead return an empty result.

Two paths need repair. Cache the requirement to emit h with the item that captured its name, so it travels through cached callers. Also register an already-reserved, still-unemitted declaration with the current claiming resolve. Currently only a fresh reservation appends to `claim.named`. Keep reservation and successful emission separate.

### 3. CONFIRMED — A comment hides a directive from hoisting

[wgsir/flattenWgsl.ts:536–537](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:536), [wgsir/flattenWgsl.ts:851–852](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:851), [wgsir/flattenWgsl.ts:910–914](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:910). Probes `preamble.lt`, `block` and `commentOnly`.

```ts
const Arr = d.arrayOf(d.f32, 2)
const enable = u.declare('// use half floats\nenable f16;')
const helper = tgpu.fn([], Arr)(() => { 'use gpu'; enable.$; return Arr() })
const run = () => { 'use gpu'; return d.f16(helper().length) }
tgpu.resolve([run])
```

Main starts with the comment and enable and validates. The branch emits `fn run() -> f16 { return 2h; }` before the commented enable. Naga rejects the f16 use. A leading block comment also fails. With a commented `diagnostic` the error is a global directive after a declaration. Bare directives and leading whitespace pass.

Identify the first WGSL token after whitespace, line comments and nested block comments. Preserve the comments with the directive. See #11 for fragments containing more than directives.

### 4. CONFIRMED — Earlier fragments and resources first reached inside a nested resolve can collide (inherited)

[resolutionCtx.ts:1290–1347](<repo>/packages/typegpu/src/resolutionCtx.ts:1290), [wgsir/flattenWgsl.ts:813–822](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:813). Probes `focused.prior`, `sibling`, `pipe.pipeline`, `plain`, `claims.late`, `renderLate`, `three`, `extra.forward`, `reverse` and `same`.

Use A, B and a from #1 with a fresh namespace and no prepass.

```ts
const prefix = tgpu.resolve([a], { names })
const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu'
  const y = B.$.b + 1
  const z = a()
  const t = z + y
})
const code = prefix + '\n' + tgpu.resolve([entry], { names })
```

Both emit two uniforms at (0,0). Naga rejects the combined entry. Moving the first resolve into a comptime call between y and z has the same effect. The branch reports [B, A] in that late case, main only [B]. At three levels the inner lookup of an already reached A correctly emits nothing, but a new C in the middle collides with B in the outer entry. The render-then-compute probe similarly assigns scale and sink to (0,0). Repeated enables were normalized for that pipeline validation only.

This differs from #1 because the first emission really did precede the outer use. Keep committed group and binding assignments per shared namespace when outputs are meant to be joined. Allocate around those assignments, preserve the catch-all layout's binding positions, and reject irreconcilable explicit assignments. Keep ordinary standalone IR numbering module-local.

## Medium

### 5. CONFIRMED — The recursion guard rejects an acyclic call to a completed specialization

[resolutionCtx.ts:1045–1058](<repo>/packages/typegpu/src/resolutionCtx.ts:1045), [resolutionCtx.ts:965–975](<repo>/packages/typegpu/src/resolutionCtx.ts:965). Probes `special.seq` and `slotcases.atrue`.

```ts
const flag = tgpu.slot(false)
const outer = tgpu.fn([], d.i32)(() => {
  'use gpu'
  if (flag.$) return baseFn()
  return 5
})
const baseFn = outer.with(flag, false)
const step = outer.with(flag, true)
tgpu.resolve([baseFn, step])
```

Main emits a base returning 5i and a distinct function returning `outer()`. Naga accepts that call graph. The branch throws “Recursive function fn:outer detected.” Reversing the roots also fails on main. The new guard correctly rejects genuine warm and cold cycles, including shell-less mutual recursion through a slot.

Allow a matching completed instance to return before checking the in-progress guard on a miss. For order independence, distinguish active specializations using the relevant slot bindings. An unrelated cached specialization must never disable the guard.

### 6. CONFIRMED — A compact raw header still loses the constructor inside a snippet

[core/function/rawFnParts.ts:231–255](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:231), [core/function/fnCore.ts:277–283](<repo>/packages/typegpu/src/core/function/fnCore.ts:277). Probes `spell.snippetRandom`, `snippet2Random`, `snippetClash`.

```ts
const P = d.struct({ f: d.f32 }).$name('Pair')
const sn = u.rawCodeSnippet('Pair(2.0)', P)
const fn = tgpu.fn([], P)('()->Pair{return sn;}').$uses({ sn })
tgpu.resolve([fn], { names: 'random' })
```

Main rejects a Pair_1/Pair mismatch. The branch accepts it and emits `-> Pair_1 {return Pair(2.0);}`, with no Pair declaration. Naga rejects it. A second snippet layer and opt-in lowering also fail. With another Pair emitted first, the constructor can refer to the wrong type.

Bind the header's type names in raw expression and statement text that will be inserted into this body. Copy changed snippet parts per caller without mutating shared snippets or descending into independent declarations. Reject ambiguous references if binding cannot be determined.

### 7. CONFIRMED — Textual struct binding rewrites value references and can silently choose the wrong schema

[core/function/rawFnParts.ts:214–219](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:214), [core/function/rawFnParts.ts:239–252](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:239). Probes `spell.paramArrayRandom`, `spaceRandom`, `commentRandom` and `multi`.

```ts
const P = d.struct({ f: d.f32 }).$name('Pair')
const fn = tgpu.fn([d.arrayOf(P, 2), d.f32], d.f32)(
  '(a:array<Pair,2>,Pair:f32)->f32{return Pair+a[0].f;}'
)
tgpu.resolve([fn], { names: 'random' })
```

The result declares parameter Pair but returns `Pair_1+a[0].f`. Naga expects a value and finds a type. Main rejects the renamed header. Without renaming both validate. A field accessed as `p. Pair` or `p./* a */Pair` is also rewritten. In strict mode the following ambiguous input is accepted even without random naming.

```ts
const Q = d.struct({ u: d.u32 }).$name('Pair')
const multi = tgpu.fn([d.arrayOf(P, 2), d.arrayOf(Q, 2)], d.f32)(
  '(p:array<Pair,2>,q:array<Pair,2>)->f32{return Pair(2.0).f;}'
)
tgpu.resolve([multi])
```

Main rejects the second header. The branch rewrites the constructor to the last schema, `Pair_1(2.0).f`, whose member is u and whose constructor expects u32. Naga rejects it. Use token context to distinguish a type use or constructor from a field or shadowing binding. Reject two different nodes claiming the same textual type in one signature instead of overwriting the map entry.

### 8. CONFIRMED — A long-lived logging entry retains every disposed root

[core/resolve/namespace.ts:20–27](<repo>/packages/typegpu/src/core/resolve/namespace.ts:20), [resolutionCtx.ts:432–436](<repo>/packages/typegpu/src/resolutionCtx.ts:432), [resolutionCtx.ts:1022–1023](<repo>/packages/typegpu/src/resolutionCtx.ts:1022), [tgsl/consoleLog/logGenerator.ts:73–86](<repo>/packages/typegpu/src/tgsl/consoleLog/logGenerator.ts:73), [tgsl/consoleLog/logGenerator.ts:169](<repo>/packages/typegpu/src/tgsl/consoleLog/logGenerator.ts:169). Probes `disposed`, `leaks2` and `leaks`.

```ts
const compute = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu'
  console.log('message')
})
function once() {
  const rt = tgpu.initFromDevice({ device })
  const p = rt.createComputePipeline({ compute })
  const r = tgpu.resolveWithContext([p], { names })
  const refs = [new WeakRef(rt), new WeakRef(r.logResources!.dataBuffer)]
  rt.destroy()
  return refs
}
```

Keep names and compute alive. Call once 100 times, yield to the event loop, force GC twice and repeat the batch. The branch retained 100/100 roots and data buffers per batch, while 0/100 pipelines survived. The memoized compute array grew from 100 to 200. Heap grew by 1,457,464 and 1,402,896 bytes. Main kept one root from the first batch and zero new roots from the second. Its one cached instance has the old log-replay bug. Fresh namespaces, a silent entry or a fresh string-only entry per root retained zero roots on the branch. With numeric arguments the global serializer slot also retains transient roots on both versions, so the string-only repro isolates the new path.

The weak map keyed by root does not help when a live function's cache array strongly owns the log probe, generator, bindings and root. Store generator-dependent instances in a weak partition keyed by the generator or root. Keep independent instances shareable and avoid strong backreferences from shared serializer slot specializations.

### 9. CONFIRMED — Cached lowering loses or repeats enables

[wgsir/parseWgsl.ts:170–176](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:170), [wgsir/parseWgsl.ts:202–217](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:202), [wgsir/parseWgsl.ts:264–294](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:264). Probes `repeat.cstandalone`, `paired-structured-standalone`, `single-raw-again` and `single-structured-switch`.

```ts
const decl = u.declare('enable f16; const S = 2h;')
const opts = { names, unstable_target: target }
tgpu.resolve([decl], opts)
const m = u.resolveToIR([decl], opts)
flattenWgsl(m, createFlattenState('strict')).code
```

The first result and main's ordinary result include the enable. The standalone branch module prints only `const S: f16 = 2h;`. Naga rejects the missing enable. A fragment containing an enable plus a diagnostic fails too. Conversely, for a pure `u.declare('enable f16;')` referenced in a function, two lowered resolves in one namespace emit the directive again after the first function. Main emits an empty second fragment. The joined branch output fails validation.

An emitted cached copy skips the parse that collected `unit.enables`. If the fragment had only enables there is no copied root to cache. Store enable dependencies with the fragment, replay them for a fresh standalone module and track which directives have been committed for shared text emission. Preserve the existing treatment of caller-supplied `enableExtensions` separately.

### 10. CONFIRMED — Switching between raw and lowered WGSL breaks anonymous declarations under random naming

[wgsir/parseWgsl.ts:80–102](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:80), [wgsir/parseWgsl.ts:273–290](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:273), [wgsir/target.ts:84–102](<repo>/packages/typegpu/src/wgsir/target.ts:84). Probes `fragments.single-random-10`, `single-random-01`, `variants.seq-random-1`.

```ts
const names = u.namespace({ names: 'random' })
const a = u.declare('const x = 1u;')
let prefix = ''
const nest = tgpu.comptime(() => {
  prefix = tgpu.resolve({
    names, externals: { a }, template: '\na fn sub()->u32{return x;}',
    unstable_target: target
  })
})
const outer = () => { 'use gpu'; a.$; nest(); return 5 }
const result = tgpu.resolve([outer], { names })
// Validate prefix + '\n' + result
```

The branch inner result returns `x_0`, while the outer raw fragment defines x. Reversing the targets gives a read of x with a declaration of `x_1`. Main uses x consistently. Of 88 combinations 16 failed on the branch, all mixed-target random cases, and none failed on main. Even without nesting, lowering a declaration first and using it from a later raw template fails. The claimed named raw function itself works in both directions.

The alias map can suppress the other representation, but opaque raw text still contains literal names. Preserve literal identifiers for anonymous declarations crossing the raw boundary, rewrite their references consistently, or reject an incompatible switch before returning invalid text.

### 11. CONFIRMED — Template directives and mixed raw fragments can land after declarations (inherited)

[wgsir/flattenWgsl.ts:29–56](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:29), [wgsir/flattenWgsl.ts:844–852](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:844), [wgsir/flattenWgsl.ts:909–915](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:909). Probes `preamble.template`, `tComment`, `tDiag`, `mix` and `minimal.11b`.

```ts
const f = tgpu.fn([], d.f16)(() => { 'use gpu'; return d.f16(1) })
tgpu.resolve({ externals: { f }, template: '\nenable f16;\nfn g()->f16{return f();}' })
tgpu.resolve([
  u.declare('enable f16; const qq=1;'),
  u.declare('diagnostic(off, derivative_uniformity);')
])
```

Both versions print f before its enable. Both also print qq before the diagnostic in the second example. Naga rejects both. The full `lowerWgsl` pass handles these examples. An external `declare` used as the directive in a template works on the default branch. Several separate directives, duplicate enables, equivalent duplicate diagnostics, and mixing `enableExtensions: ['f16']` with `declare('enable f16;')` all validate in a single resolve. Contradictory diagnostics fail on both, as expected.

Split only leading WGSL directives from raw fragments and complete WGSL templates, retaining all other text. Hoist those directives together before declarations. Keep arbitrary non-WGSL templates on their existing path.

## Low

### 12. CONFIRMED — A parameter hole wrapped in a snippet still fails lowering

[wgsir/parse/parser.ts:275–289](<repo>/packages/typegpu/src/wgsir/parse/parser.ts:275), [wgsir/parseWgsl.ts:122–137](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:122), [core/function/fnCore.ts:239–247](<repo>/packages/typegpu/src/core/function/fnCore.ts:239). Probes `variants.textLower`, `holeLower` and `indirectLower`.

```ts
const a = u.rawCodeSnippet('v', d.f32)
const f = tgpu.fn([d.f32], d.f32)('(a:f32){return a;}').$uses({ a })
tgpu.resolve([f], { unstable_target: target })
```

Main and ordinary branch WGSL emit `fn f(v: f32) -> f32 {return v;}`. The lowered branch throws “expected identifier” at WGSL 1:6. Wrapping a value declaration in a snippet or adding another snippet layer has the same effect. A direct constant hole works. Normalize snippet holes that consist solely of an identifier or value declaration before parsing the parameter and use the same local binding inside the body.

## Differential and performance checks

The same plugin transformed all generated tests. I compared the actual successful WGSL strings, rejected program IDs and Naga failure IDs. `operators.py` is deterministic and has no seed.

| Input | Programs | Emitted on each | Valid on each | Different WGSL | Different Naga verdicts | Changed error messages |
|---|---:|---:|---:|---:|---:|---:|
| fuzz 921071 | 1,600 | 1,527 | 1,474 | 0 | 0 | 5 |
| fuzz 742907 | 1,600 | 1,511 | 1,451 | 0 | 0 | 1 |
| fuzz 378653 | 1,600 | 1,534 | 1,488 | 0 | 0 | 1 |
| operators | 380 | 367 | 349 | 0 | 0 | 8 |
| Total | 5,180 | 4,939 | 4,762 | 0 | 0 | 15 |

The same 241 inputs threw before WGSL generation. Fifteen invalid shift expressions now give operand-specific errors in place of abstract type errors. Naga rejected the same 177 emitted shaders. The generators deliberately include invalid inputs.

I used the lighter in-process loop, with no builds in the checkout. The round-two memory probe resolves one mock compute pipeline with a direct uniform and a layout. Each of three isolated processes per source warmed up 1,000 times, then did five batches of 2,000, yielding and forcing GC twice between batches. Times below are medians of the three run medians in microseconds per resolve. Heap deltas are medians in bytes after 10,000 calls.

| Source | Fresh µs | Shared µs | Fresh heap change | Shared heap change |
|---|---:|---:|---:|---:|
| main | 32.94 | 2.39 | +131,640 | +45,992 |
| Round-two scratch snapshot | 29.97 | 4.88 | +39,224 | +42,944 |
| Current | 31.18 | 5.19 | −15,592 | +40,024 |

The short sample was 4% slower fresh and 6% slower shared than the archived round-two source. Shared resolves were more than twice main's time for this tiny already-emitted pipeline. The comparison specifically against the fixes was noisy. A longer alternating-order check at the exact pre-fix commit `786c3e364` versus current used 20 batches of 1,500 fresh and 10,000 shared calls after 5,000 warmups. Pre-fix run medians ranged from 30.60–37.13 µs fresh and 4.52–7.15 shared. Current ranged from 32.42–33.59 and 4.49–5.17. I could not isolate a consistent slowdown attributable to the fixes. These are local Vitest timings, not throughput estimates for large shaders.

No sustained leak for that repeated pipeline. The shared name count stayed at three. The branch's three fresh heap deltas were +249,160, −20,512 and −15,592 bytes. Shared deltas were +40,936, +40,024 and +39,984. None of 1,000 weakly observed instances per category survived for modules, binding maps, fresh roots, one-off shelled roots, schemas or shelled functions. The rotating-root log case in #8 is separate.

Deep A → B → C prepasses restored renamed nested structs, the correct immediate, layouts and logs. A slot switch selected the second immediate, removed the unused layout, changed the logged tag and produced fresh IDs. Switching back restored the original specialization. A second immediate was rejected both times. On one root the two logging pipelines reused buffers, with IDs [1,2] and [1,3]. Two roots sharing names had distinct buffers and independent ID sequences. Repeated resolutions returned the same metadata even with empty code. All eleven successful combined log and deep-cache examples passed Naga. Real recursion diagnostics, repeated shell-less argument types, slot variants, nested errors caught during generation and flattening, independent namespaces, random naming, cold folded calls, and three-layer raw input and break snippets passed the focused controls.

## Earlier findings

### Round one

1. **Verified** — layout and automatic binding replay, direct nesting and retry. See #1 and #4 for variants.
2. **Verified** — array, pointer and compact raw struct headers. See #6–7.
3. **Verified** — folded K and const_assert survive. See #2–3.
4. **Verified** — raw parameter markers are gone.
5. **Verified** — the raw break stays inside the switch.
6. **Verified** — renamed, nested and frozen structs.
7. **Verified** — depth 20 took 0.094 ms for 21 distinct schemas.
8. **Verified** — inferred vectors, matrices, arrays and frexp. Naga lacks constant frexp evaluation.
9. **Verified** — adjacent wide integer values remain distinct.
10. **Verified** — original retry and flatten rollback tests in both strategies. See #2 for nested reservations.
11. **Verified** — precedence and negative token boundaries.
12. **Verified** — variadic max at 3,000 and 6,000. Naga has a separate source nesting limit.
13. **Verified** — loose vertex attribute formats, including disarray.
14. **Verified** — 800 same-hint locals took 0.63 ms, two 8,000-local sibling scopes took 11.35 ms.

### Round two

1. **Partial** — direct nested layouts and uniforms pass. Prior, sibling and concatenated pipeline cases still collide on both. See #1 and #4.
2. **Verified** — compute and fragment inputs used through snippets.
3. **Verified** — nested raw breaks retain the switch.
4. **Verified** — plain folded enable and diagnostic. See #3 and #11.
5. **Verified** — direct compact constructors under random naming and collisions. See #6–7.
6. **Verified** — cached direct and deeply nested schema renames.
7. **Verified** — immediate registration and conflict checks.
8. **Verified** — pipeline and rootless prepass log metadata. See #8 for retention.
9. **Verified** — standalone reflattening retains binding keys. See #9–10 for other lowering cases.
10. **Verified** — direct value-declaration parameter holes. See #12.
11. **Verified** — lower a void break as a statement.
12. **Verified** — lowered min at 3,000 and 6,000 matches default WGSL exactly.
13. **Verified** — 0/500 ephemeral shell-less functions and layouts survived in a live namespace.
14. **Verified** — genuine warm recursion gets a diagnostic. See #5.
15. **Verified** — distinct layouts explicitly set to the same group are rejected.

## Reproduction notes

The [minimal probe](<scratch>/review3/minimal) uses finding numbers as keys for every finding except #8, which has a [GC probe](<scratch>/review3/disposed). The corresponding [branch output](<scratch>/review3/latest/minimal.json), [main output](<scratch>/review3/main/minimal.json), [Naga diagnostics](<scratch>/review3/full/latest/minimal/naga.txt), [GC output](<scratch>/review3/disposed.latest), [verification script](<scratch>/review3/verify.py), [verification log](<scratch>/review3/verify.log), [timing summary](<scratch>/review3/perfstats.log) and [longer runs](<scratch>/review3/perfcheck.log) are adjacent. The probe harness catches expected exceptions and writes them to JSON. A successful Vitest process alone does not establish correctness.

From the checkout, set OUT to this report's directory and REPO to the checkout path. Run `bash "$OUT/both" minimal 'main latest'` or replace minimal with disposed. In OUT, `python3 verify.py` checks the saved repro outputs and differential verdicts. The archived Vite configs and plugin dependencies are linked to the checkout. `full/<version>/<suite>/naga.txt` records validation. Original shared fragments were joined before validation, and the four concatenated pipeline cases normalized repeated f16 enables only for validation. No such normalization was applied to the directive probes.

The original `extra` probe constructed an obsolete flatten state without `claims` for two unrelated before/after checks. I reran those using `createFlattenState` in `extraState`. The later hint changes as documented. The `robust` and `flat` probes require the new IR and have no corresponding main API.

