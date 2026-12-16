# TypeGPU IR review, round four

**12 confirmed findings, 0 plausible.** One high, ten medium and one low. Start with #1 for ordinary WGSL, #2 for silently wrong code, and #3–4 for shared namespaces. #7 is inherited. Main rejects the input in #8 at resolution. I excluded the previously agreed binding issue from the findings.

I compared the package sources at `1a5c49429` with merge-base `a2754f0c8`. HEAD advanced to `cee5228f3` during the review. Only the HTML report changed. I used archived source copies in this scratch directory, the earlier mock and Vite setup, Node 26.15.0, Vitest 4.1.12 and Naga 30.0.1. I ran no performance benchmarks and made no repository edits. Source line numbers refer to the committed snapshot. A separate copy of the concurrent uncommitted changes to `data/wgsirNode.ts` and `resolutionCtx.ts` produced byte-identical JSON for both minimal suites and the same structural results. The full differential corpus used the committed sources.

The [minimal probes](<scratch>/review4/minimal4) use the finding numbers below. See [branch output](<scratch>/review4/latest/minimal4.json), [main output](<scratch>/review4/main/minimal4.json), [branch log](<scratch>/review4/minimal4.latest), [main log](<scratch>/review4/minimal4.main) and [Naga diagnostics](<scratch>/review4/full/latest/minimal4/naga.txt). Examples share the following setup, with a new namespace for each example.

```ts
import tgpu, { d, std } from 'typegpu'
const u = tgpu['~unstable']
const names = u.namespace()
const P = d.struct({ f: d.f32 }).$name('Pair')
```

Main has no IR prepass or standalone flattening API. In #2–4 the optional prepass is skipped on main. In #9 main prints the same input directly. Each comparison below distinguishes the direct control from the new API.

## High

### 1. CONFIRMED — External array lengths break otherwise valid WGSL headers

[rawFnParts.ts:176–207](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:176) and [fnCore.ts:244](<repo>/packages/typegpu/src/core/function/fnCore.ts:244)

```ts
const read = tgpu.fn([d.arrayOf(d.f32, 2)], d.f32)(
  '(a:array<f32,N>)->f32{return a[1];}'
).$uses({ N: 2 })
tgpu.resolve([read])
```

Main emits `fn read_1(a: array<f32,2>) -> f32 {return a[1];}`, accepted by Naga. HEAD throws a type mismatch between `array<f32,2>` and `array<f32,<unknown>>`. A number supplied through a slot or lazy has the same result. Return types fail too. Probe 1b substitutes a snippet containing `f32` for `T` in `(x:T)->T`. Main emits the ordinary f32 function and HEAD reports `<unknown>`. [More header cases](<scratch>/review4/latest/types4.json)

The fallback in the header comparison treats all non-type holes as declarations with name hints. Recognize numeric literal nodes and recursively inspect inline snippet parts during comparison, retaining node identity checks for actual type holes. Emit the corresponding shell type after a successful match. Cover both positive cases and a mismatched count.

## Medium

### 2. CONFIRMED — A prepass for another language silently changes WGSL behavior

[environment.ts:56–61](<repo>/packages/typegpu/src/std/environment.ts:56), [resolutionCtx.ts:971–980](<repo>/packages/typegpu/src/resolutionCtx.ts:971) and [resolutionCtx.ts:1066–1068](<repo>/packages/typegpu/src/resolutionCtx.ts:1066)

```ts
import { glOptions } from '@typegpu/gl'
const choose = tgpu.fn([], d.f32)(() => {
  'use gpu'
  if (std.getTargetShaderLanguage() === 'wgsl') return 123
  return 456
})
u.resolveToIR?.([choose], { names, ...glOptions() })
tgpu.resolve([choose], { names })
```

HEAD emits `return 456f;` in WGSL. Cold HEAD and direct main both emit `return 123f;`. Naga accepts both, so a syntax comparison alone misses the behavior change. Reversing the prepass and output languages gives GLSL `123.0` instead of `456.0`. The [language probe](<scratch>/review4/lang4) uses each revision's own GL implementation. Main lacks the prepass. Mixing two already printed languages in one namespace also fails to produce a self-contained second shader on main, a separate situation from this prepass.

Reading `ctx.languageKey` creates no cache dependency. Make the observed target language a tracked input, for example through a slot like shader stage, including when a lazy or comptime callback reads it. Test both directions before any declarations have been emitted.

### 3. CONFIRMED — Replaying a claimed helper without the original sibling loses its resources

[target.ts:100–113](<repo>/packages/typegpu/src/wgsir/target.ts:100), [resolutionCtx.ts:1410–1414](<repo>/packages/typegpu/src/resolutionCtx.ts:1410), [resolutionCtx.ts:1435–1454](<repo>/packages/typegpu/src/resolutionCtx.ts:1435) and [flattenWgsl.ts:358–362](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:358)

```ts
const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } })
const h = tgpu.fn([], d.u32)(() => { 'use gpu'; return A.$.a })
let prefix = ''
const sub = tgpu.comptime(() => {
  prefix = tgpu.resolve({ names, externals: { h }, template: '\nfn sub()->u32{return h();}' })
})
const caller = tgpu.fn([], d.u32)(() => { 'use gpu'; sub(); return 5 })
u.resolveToIR?.([h, caller], { names })
const tail = tgpu.resolve([caller], { names })
const code = prefix + '\n' + tail
```

HEAD throws `Internal error, the module has no bind group index for an attribute.` Main's direct result contains the uniform, h, sub and caller and validates. Without the prepass, cold HEAD also validates. A catch-all uniform reproduces the error. An immediate instead leaves `var<immediate>` in the output with `usedImmediate` unset. A failed outer generation in place of the prepass also triggers the problem. Main's failed-generation retry independently drops code. [Variants](<scratch>/review4/claimsMin) and [metadata](<scratch>/review4/claimsMin.latest)

The prepass reaches h as a sibling. The nested resolve causes caller to record h as an explicit root, but caller never recorded the resource probes of h. Carry the supplying cached instance or its effects with the claim and replay them when the root is reused. Include layout, automatic binding and immediate probes. This fails with only one binding in the entire shader.

### 4. CONFIRMED — A cached lazy loses the helper named by its nested resolve

[resolutionCtx.ts:1010–1041](<repo>/packages/typegpu/src/resolutionCtx.ts:1010), [namespace.ts:48–53](<repo>/packages/typegpu/src/core/resolve/namespace.ts:48) and [resolutionCtx.ts:1413](<repo>/packages/typegpu/src/resolutionCtx.ts:1413)

```ts
const Arr = d.arrayOf(d.u32, 2)
const h = tgpu.fn([], Arr)(() => { 'use gpu'; return Arr() })
const x = tgpu.lazy(() => u.rawCodeSnippet(
  tgpu.resolve({ names, externals: { h }, template: 'h()[0]' }), d.u32
))
const f = () => { 'use gpu'; const n = h().length; return x.$ + d.u32(n) }
const g = () => { 'use gpu'; const m = h().length; return 1 + x.$ + d.u32(m) }
u.resolveToIR?.([f], { names })
tgpu.resolve([g], { names })
```

HEAD emits g containing `h()[0]` and no h. Naga reports an unknown identifier. Direct main includes h and validates. With a failed first resolve in place of the prepass both revisions omit h. The equivalent comptime repro from round three passes.

The lazy cache stores a result and slot values. The first call reports the nested claim to f, and the second returns the raw text to g without replaying that requirement. Capture and replay the lazy computation's probe effects, especially claimed roots, on every lazy hit.

### 5. CONFIRMED — An in-place change to a conversion target list can generate an invalid return

[conversion.ts:337–365](<repo>/packages/typegpu/src/tgsl/conversion.ts:337) and [dualImpl.ts:91–109](<repo>/packages/typegpu/src/core/function/dualImpl.ts:91)

```ts
import { dualImpl } from 'typegpu/~internal'
const targets = [d.f32, d.f16]
const cast = dualImpl({
  name: 'cast', normalImpl: 'not supported', sideEffects: false,
  signature: () => ({ argTypes: [targets], returnType: targets[0] }),
  codegenImpl: (ctx, args) => ctx.resolveSnippet(args[0]).value
})
tgpu.resolve([tgpu.fn([d.i32], d.f32)(x => { 'use gpu'; return cast(x) })])
targets.splice(0, 2, d.i32, d.u32)
tgpu.resolve([tgpu.fn([d.i32], d.i32)(x => { 'use gpu'; return cast(x) })])
```

This is a runtime JS example using the internal extension API. Both first outputs return `f32(x)`. The second function on main returns x. HEAD emits `fn item(x: i32) -> i32 { return f32(x); }`, rejected by Naga. The two resolves even have independent namespaces. The [direct conversion check](<scratch>/review4/conv4) also finds a stale f32 result for abstractFloat after the same list changes, while a copy selects i32.

The cache keys lists with two or more elements by object identity. Cache only demonstrably fixed lists, compare a saved ordered snapshot before reuse, or key by ordered members. I found no mismatch with built-in fixed lists or distinct list objects.

### 6. CONFIRMED — A hole splits comment and constructor tokenization

[rawFnParts.ts:245–277](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:245) and [externals.ts:113–167](<repo>/packages/typegpu/src/core/resolve/externals.ts:113)

```ts
const f = tgpu.fn([d.arrayOf(P, 2), d.f32], d.f32)(
  '(p:array<Pair,2>,Pair:f32)->f32{/* N Pair(7) */ return Pair+p[0].f;}'
).$uses({ N: 1 })
tgpu.resolve([f])
```

Main emits the valid parameter reference and comment `/* 1 Pair(7) */`. HEAD throws `The parameter 'Pair' shadows the struct constructor.` Line comments also reproduce it. In 6b, `()->Pair{return Pair /* N */ (2);}` under random naming emits `-> Pair_1 {return Pair /* 1 */ (2);}`. Naga cannot find Pair. Main rejects the renamed header in 6b.

External replacement splits the comment into two strings. Each invocation of `rawTokens(part)` starts with fresh lexical state. Tokenize the complete marked body with hole boundaries preserved. Keep surrounding lexical context across inline snippets, so a snippet containing just a constructor name can see the caller's opening parenthesis too.

### 7. CONFIRMED — Ordinary spaced signatures bypass the new struct binder (inherited)

[externals.ts:44–74](<repo>/packages/typegpu/src/core/resolve/externals.ts:44), [tgpuFn.ts:242–246](<repo>/packages/typegpu/src/core/function/tgpuFn.ts:242) and [rawFnParts.ts:211–216](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:211)

```ts
const s = u.rawCodeSnippet('Pair(2)', P)
const f = tgpu.fn([], P)('() -> Pair {return s;}').$uses({ s })
tgpu.resolve([f], { names: 'random' })
```

Both revisions emit `fn f_0() -> Pair_1 {return Pair(2);}`. Naga finds no Pair. Removing the spaces to give `()->Pair{return s;}` makes HEAD bind the constructor correctly. The same issue affects direct struct parameters and two-level snippets. In 7b both versions also change `x. Pair` to the nonexistent field `x. Pair_2` when the return type is automatically added as an external.

The regex for automatic externals consumes certain type names before the binder runs. These are then absent from the binder's map, while the general external substitution can rewrite fields. Route the source spellings of auto-bound types through the same token-aware logic as compact types. Preserve explicit user-provided externals. [Additional cases](<scratch>/review4/bind4)

### 8. CONFIRMED — A struct called array or ptr captures the generic type constructor

[rawFnParts.ts:268–280](<repo>/packages/typegpu/src/core/function/rawFnParts.ts:268)

```ts
const T = d.struct({ f: d.f32 }).$name('array')
tgpu.resolve([tgpu.fn([], T)('()->array{var a:array<array,2>;return a[0];}')])
```

HEAD declares `struct array_1`, then emits `var a:array_1<array_1,2>;`. Naga rejects the type arguments. Main rejects the original header with an array_1/array mismatch. The same occurs for `ptr<function,ptr>` in [missing4](<scratch>/review4/missing4). The unambiguous forms are `array<array_1,2>` and `ptr<function,ptr_1>`.

The colon heuristic accepts the generic head as a struct. Exclude built-in template heads followed by `<` in type position. Continue binding their element or store type.

### 9. CONFIRMED — Standalone lowerRaw flattening loses literal names needed by the template

[parseWgsl.ts:207–212](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:207), [parseWgsl.ts:322–326](<repo>/packages/typegpu/src/wgsir/parseWgsl.ts:322) and [flattenWgsl.ts:641](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:641)

```ts
import { createFlattenState, flattenWgsl, lowerRaw, wgslTarget } from 'typegpu/~internal'
const a = u.declare('const x=1u;')
const opts = { externals: { a }, template: '\na fn read()->u32{return x;}',
  names: 'random', unstable_target: { ...wgslTarget, lowerRaw } }
const mod = u.resolveToIR(opts)
flattenWgsl(mod, createFlattenState('random')).code
```

HEAD emits `const x_0: u32 = 1u;` followed by `return x;`. Naga finds no x. Direct HEAD with those same options and direct main without lowering both keep x and validate. No generated name was pasted into this input. The original source itself spells x. Cached, multi-declaration, nested and alias examples fail too. Full `lowerWgsl` parses the template and correctly renames both sides. [Controls](<scratch>/review4/latest/lower4.json)

Only the originating state holds the fixed names. Keep the required pins with the lowered module, or retain structured references in the template where possible. A fresh standalone state should receive the same constraints.

### 10. CONFIRMED — The first nested logging resolve can lose its cache partition

[resolutionCtx.ts:512](<repo>/packages/typegpu/src/resolutionCtx.ts:512), [resolutionCtx.ts:1068](<repo>/packages/typegpu/src/resolutionCtx.ts:1068) and [resolutionCtx.ts:1161–1162](<repo>/packages/typegpu/src/resolutionCtx.ts:1161)

```ts
const inner = tgpu.computeFn({ workgroupSize: [1] })(() => { 'use gpu'; console.log('inner') })
const p = root.createComputePipeline({ compute: inner })
let first
const sub = tgpu.comptime(() => { first = tgpu.resolveWithContext([p], { names }) })
const outer = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu'; sub(); console.log('outer')
})
const q = root.createComputePipeline({ compute: outer })
const mid = tgpu.resolveWithContext([q], { names })
const last = tgpu.resolveWithContext([p], { names })
```

HEAD gives first, mid and last log IDs 1, 2 and 3. The last call re-emits 267 bytes including `fn inner_1()` calling log3. Main returns zero bytes on the last resolve, though it also loses the metadata. HEAD should reuse ID 1 and emit zero bytes, as it does when the outer log is generated first. Naga accepts the duplicate renamed entry. The issue is the changed log identity and repeated emission. See [probe output](<scratch>/review4/minimal4.latest) and [controls](<scratch>/review4/logs4.latest).

The outer context snapshots an absent partition. The inner creates one. The outer then installs a second map over it. Initialize the per-generator map once or re-read the namespace map on an absent local lookup before creating it, including on the read path.

### 11. CONFIRMED — The default template scanner deletes arbitrary text beginning with enable

[flattenWgsl.ts:43–44](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:43) and [flattenWgsl.ts:1515–1556](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:1515)

```ts
tgpu.resolve({ externals: {}, template: 'enable=1;enable=1;done' })
```

Main returns the exact input. HEAD returns `enable=1;done`. It also rewrites `enable 3 of 3;` as `   enable 3, of;`. These are arbitrary text probes, so WGSL validation is irrelevant. Ordinary text containing enable away from the first token survives. Both versions' actual `glOptions()` preserve all six [non-WGSL templates](<scratch>/review4/lang4). A target borrowing the WGSL printer with another language key also preserves them.

The scanner accepts every token except commas as an extension name. Check the directive grammar before deduplicating or moving it. Leave unrecognized prefixes alone and preserve the non-WGSL target guard.

## Low

### 12. CONFIRMED — A directive from the template appears in declarations

[resolutionCtx.ts:1370–1375](<repo>/packages/typegpu/src/resolutionCtx.ts:1370), [flattenWgsl.ts:43–44](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:43) and [flattenWgsl.ts:1556](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:1556)

```ts
tgpu.resolveWithContext({ externals: {}, template: 'enable f16;\nconst X=1h;' })
```

Both return valid, identical code. Main returns `declarations: []`. HEAD returns one entry with code `enable f16;` even though the entire input is template text. The result contract explicitly excludes the template. Keep the hoisted template prefix in the code assembly and exclude its entries from the returned declaration list. The [text probe](<scratch>/review4/text4.latest) also covers diagnostic directives and mixed templates.

## Differential checks

Every emitted shader in the requested corpus was byte-identical across revisions. The same cases threw during generation and the same cases passed or failed Naga. Of 8,380 programs, 8,003 emitted WGSL, 7,703 validated, 300 failed validation on both versions and 377 failed generation on both. Of the 377, 21 diagnostics changed. See [comparison log](<scratch>/review4/stats.log) and [assertions](<scratch>/review4/verify.py).

| Suite | Programs | Emitted | Naga accepted | Changed error messages |
| --- | ---: | ---: | ---: | ---: |
| 921071 | 1,600 | 1,527 | 1,474 | 5 |
| 742907 | 1,600 | 1,511 | 1,451 | 1 |
| 378653 | 1,600 | 1,534 | 1,488 | 1 |
| 456781 | 1,600 | 1,533 | 1,471 | 2 |
| 820069 | 1,600 | 1,531 | 1,470 | 4 |
| Operators | 380 | 367 | 349 | 8 |

## Other controls and limitations

- [Raw inputs](<scratch>/review4/scan) covered nested comments, comma lists, trailing commas, partially overlapping enables, requires, spaced diagnostic controls, CRLF and bare CR, const_assert first, body identifiers, and externals in comments or before the prefix. The valid inputs in these groups passed. The unfinished comment stayed unfinished and failed validation without hanging. Naga does not implement the compound statement diagnostic attribute used by the attribute probe. Both emitted it. The [dedicated GL probe](<scratch>/review4/glprobe) also tested a target borrowing the WGSL printer.
- Compact array and pointer spellings, a swizzle-named struct, a shadowing local, makePair, intact comments, and shared two-level snippets passed. [A, B, A again](<scratch>/review4/latest/missing4.json) uses Pair_1, Pair_3 and Pair_1. The separate repeated-resolve control in [scan](<scratch>/review4/latest/scan.json) deduplicated A.
- [Claims](<scratch>/review4/claims4) exercised diamonds, prepasses, failed outer generation, three levels and several resource types. A different namespace has to emit its own dependencies. [The independent parent and child](<scratch>/review4/latest/missing4.json) both validated. The earlier exploratory `different` variants in claims4 discarded the inner declaration list while passing its literal text back to the parent. Their missing references are not evidence of shared claims. The `three` variants that join a declaration before an enable also depend on concatenation order. Neither set is counted. [GC-only measurements](<scratch>/review4/mem4.latest) showed 7 reachable cached instances and 8 edges initially and after 10,000 repeated resolves. Heap after double GC was 24,497,408 bytes initially, 24,895,264 after 5,000 and 24,927,440 after 10,000. No growth in the tracked dependency lists.
- [Recursion](<scratch>/review4/recursion4) covered a three-function cycle with slots, warm and cold acyclic specializations, mixed in-progress and completed specializations, and a slot read later. All eight shaders emitted on HEAD passed Naga. Real recursion was rejected. No plausible finite program accepted on main was rejected by the new guard.
- [Logging](<scratch>/review4/logs4.latest) kept root-specific buffers separate through destruction of the first root. Rootless passes had no log resources and pipeline reuse restored the original metadata. All nine combined branch outputs passed Naga. [Disposed-root checks](<scratch>/review4/disposed.latest) retained zero roots, pipelines or data buffers in each batch of 100.
- [Mixed std calls](<scratch>/review4/mix.py) exercised 2,112 additional combinations. All 1,632 emitted shaders were identical, with 1,536 accepted on both. [Values and proxies](<scratch>/review4/values4) yielded 102 identical shaders including captured vectors and matrices, repeated reads of swizzles and references, and a slot or accessor switched between uniforms, layouts and constants. Naga accepted 100 on both and rejected the same swizzle assignment and uniform pointer parameter on both. These are comparison controls. [9,660 conversion calls](<scratch>/review4/conv4) matched exactly with distinct or unchanged target lists, including reversed lists, abstract and concrete types, pointers and decorated types. Only the explicit in-place edit in #5 diverged.
- No GPU execution or timing tests were run. The two older performance issues have structural checks only. The [shape probe](<scratch>/review4/shape4.latest) counted two propTypes reads per schema at depth 20 and checked the full suffix sequence in both 8,000-local blocks.

## Earlier findings

The [verification log](<scratch>/review4/verify.log) covers the saved assertions and the round-three minimal cases. A verified status refers to the original repro. Related variants are listed above.

### Round one

1. Verified — cached layout and automatic binding replay, direct nesting and retry.
2. Verified — explicit array, pointer and compact struct headers.
3. Verified — folded K and const_assert survive.
4. Verified — external parameter substitution leaves no marker.
5. Verified — the raw break stays inside its switch.
6. Verified — renamed, nested and frozen structs.
7. Verified structurally — 21 distinct schemas, two propTypes reads each.
8. Verified — inferred vector, matrix, array and frexp forms.
9. Verified — adjacent wide integers stay distinct.
10. Verified — failed flattening rolls back names in both strategies.
11. Verified — expression grouping and adjacent minus signs.
12. Verified — variadic max at 3,000 and 6,000 operands.
13. Verified — loose vertex formats, including disarray.
14. Verified structurally — 800 unique names and correct reuse in two 8,000-local blocks.

### Round two

1. Partial — direct nested layouts and uniforms pass. Remaining variants are the agreed exclusion.
2. Verified — compute and fragment inputs used through snippets.
3. Verified — nested raw breaks retain the switch.
4. Verified — folded enable and diagnostic are hoisted.
5. Verified — direct compact constructors under random naming and collisions.
6. Verified — cached direct and deeply nested schema renames.
7. Verified — immediate registration and conflicts.
8. Verified — pipeline and rootless prepass log metadata.
9. Verified — standalone lowering preserves binding identities.
10. Verified — direct value-declaration parameter holes.
11. Verified — void break lowers as a statement.
12. Verified — lowered min matches default WGSL at 3,000 and 6,000 operands.
13. Verified — zero of 500 ephemeral shell-less functions and layouts retained.
14. Verified — genuine warm recursion receives a diagnostic.
15. Verified — duplicate explicit group indices rejected.

### Round three

1. Verified — the cached wrapper claims its layout dependency.
2. Verified — the nested comptime reference restores the folded helper.
3. Verified — a commented enable precedes the f16 use.
4. Rerun and excluded as requested.
5. Verified — a completed specialization can be called during generation.
6. Verified — the compact header binds the inserted snippet constructor.
7. Verified — parameter stays a value and conflicting schemas are rejected.
8. Verified — disposed logging roots and buffers are collectible.
9. Verified — cached lowering replays one enable.
10. Verified — mixed raw and lowered declarations keep x in the original namespace.
11. Verified — template and mixed-fragment directives precede declarations.
12. Verified — a snippet-wrapped parameter lowers to v.

## Reproduction

Set OUT to this report's directory and REPO to the original checkout. Run these commands from OUT. All test files and results are written under OUT. The scratch GL imports point to each source copy. Each [both](<scratch>/review4/both) invocation runs the revisions serially with one worker. The probes catch expected errors, so the JSON comparisons matter.

```sh
export OUT="$PWD"
export REPO="<repo>"
bash both minimal4
python3 validate.py minimal4
python3 check4.py
bash rerun
bash saved
python3 verify.py
```

[rerun](<scratch>/review4/rerun) regenerates the five fuzz seeds and operator cases and runs the previous minimal and disposed probes. [saved](<scratch>/review4/saved) runs the archived branch suites with timing calls removed. [check4.py](<scratch>/review4/check4.py) asserts the new findings and controls. The other named probe files can be run with the same harness. Use `bash both mem4 latest` and `bash both shape4 latest` for the two branch-only structural checks.
