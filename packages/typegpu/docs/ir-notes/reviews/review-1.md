# TypeGPU IR to WGSL review

**14 confirmed findings, 0 plausible.** The first five affect the default WGSL path. The most serious is shared namespace binding allocation. One retry problem also exists on main. Findings 8–9 require opt-in WGSL parsing, and 11 and 14 use hand-built IR.

I compared archived package sources at `db655d150` and `main` at `26b847dc5` with the same installed dependencies, unplugin-typegpu and Vitest. I used the working contract in `packages/typegpu/docs/ir-port.md`. Paths and lines below are relative to `packages/typegpu/src` at that branch commit. Concurrent working-tree changes are outside the comparison. I inspected emitted WGSL and exceptions, without running a GPU or a separate WGSL validator.

The adjacent files `more`, `state`, `raw`, `dag`, `core`, `lower`, `deep` and `flat` contain the probes. The corresponding `.main`, `.HEAD` and `.diff` files record the results. The harness catches exceptions for comparison, so a green Vitest run means the probe completed. For example, from the checkout with OUT set to this directory, run `R="$PWD" bash "$OUT/run" more` or `R="$PWD" bash "$OUT/branch" flat`. The latter uses only the branch's new IR API. Run probes serially since they reuse the same scratch test file. Examples assume `import tgpu, { d, std } from 'typegpu'`.

## High

### 1. CONFIRMED — Cached functions reuse another resolution's bind group index

`resolutionCtx.ts:910–915, 715–724, 1199–1244`, `wgsir/flattenWgsl.ts:334–337` · **more**, **state**

```ts
const a = tgpu.bindGroupLayout({ x: { uniform: d.u32 } })
const b = tgpu.bindGroupLayout({ z: { uniform: d.u32 } })
const readA = () => { 'use gpu'; return a.$.x }
const readB = () => { 'use gpu'; return b.$.z + readA() }
const names = tgpu['~unstable'].namespace()
tgpu['~unstable'].resolveToIR?.([readA], { names })
const result = tgpu.resolveWithContext([readB], { names })
```

The branch emits both `x` and `z` at `@group(0) @binding(0)` in **one** shader, with just one entry in `usedBindGroupLayouts`. Both variables are read by `readB`. Main lacks the IR-only prepass, so the optional call skips it and the same final resolve gives groups 0 and 1 and two layouts. A fresh namespace on the branch does too.

A second repro uses only APIs on both branches. Start with a fresh namespace and the same `readA`.

```ts
const nest = tgpu.comptime(() => { tgpu.resolve([readA], { names }) })
const outer = () => { 'use gpu'; const x = readA(); nest(); return x }
tgpu.resolve([outer], { names })
```

Main emits the uniform, helper and outer function. The branch throws “the bind group index was never assigned” because the nested resolve sees the outer context's pending -1. A failure during generation can also leave -1 cached for a retry. Main's failure recovery is already imperfect in that case.

The cache replays probes but skips layout registration. Group numbers belong to a particular module. Cache the logical binding dependency, register it on a cache hit, then assign group attributes on a module-local copy. Alternatively isolate caching of binding-dependent subgraphs across contexts. Avoid repatching a previously returned module.

### 2. CONFIRMED — Explicit raw WGSL struct signatures fail even with identical types

`core/function/rawFnParts.ts:141–164`, `core/resolve/externals.ts:50–78` · **raw**, **dag**, **state**

```ts
const Pair = d.struct({ f: d.f32 }).$name('Pair')
const read = tgpu.fn([d.arrayOf(Pair, 2)], d.f32)(
  '(a: array<Pair,2>) -> f32 {return a[1].f;}'
)
tgpu.resolve([read])
```

Main emits `struct Pair` and `fn read(a: array<Pair,2>) -> f32`. The branch reports a mismatch between JS type "array<Pair,2>" and WGSL type "array<Pair,2>". The same issue affects `ptr<function,Pair>` and the compact return header `tgpu.fn([], Pair)('()->Pair{return Pair(1.0);}')`. Explicit `.$uses({ Pair })` works around the nested case.

Only references converted to markers contribute to `wgslStructs`. A textual name that main matched against the shell contributes nothing. Bind names recursively from the parsed shell signature, preserve identity checks for explicit externals and emit the shell type nodes so collisions can still cause renaming.

### 3. CONFIRMED — Folding fixed array length can drop a required user declaration

`tgsl/accessProp.ts:81`, `tgsl/wgslGenerator.ts:1730–1734`, `core/resolve/moduleRoots.ts:16–18` · **more**

```ts
const A = d.arrayOf(d.f32, 2)
const decl = tgpu['~unstable'].declare('const K = 9;')
const k = tgpu['~unstable'].rawCodeSnippet('K', d.i32)
const h = tgpu.fn([], A)(() => { 'use gpu'; decl.$; return A() })
const run = () => { 'use gpu'; return h().length + k.$ }
tgpu.resolve([run])
```

Both return `(2i + K)`. Main includes `const K = 9;` and `h`. The branch emits only the caller, leaving K undefined. The length fold removes the sole reference to the helper, along with its explicit declaration dependency. The old code also folded away the runtime call, so the regression here is declaration loss.

Preserve explicit declaration dependencies as module roots or carry them through folds independently of the resulting value. Test an unreferenced `const_assert` in the same position too.

### 4. CONFIRMED — An external matching a raw parameter leaks the marker into the signature

`core/function/fnCore.ts:165–167, 229–239`, `core/function/rawFnParts.ts:18–48` · **more**, **raw**

```ts
const ext = tgpu.const(d.f32, 2).$name('v')
const f = tgpu.fn([d.f32], d.f32)('(a: f32) {return a;}').$uses({ a: ext })
tgpu.resolve([f])
```

Main generates `fn f(v: f32) -> f32 {return v;}`. The branch writes the literal private-use sequence U+E000, 0, U+E001 as the parameter identifier and still returns `v`. The header interpolates the marked identifier as text. Resolve parameter binding and body references consistently, preferably by excluding locally bound names from external replacement. If preserving old substitution behavior, unmark the identifier before adding it to the parts.

## Medium

### 5. CONFIRMED — Switch pruning strands a raw break outside its switch

`tgsl/wgslGenerator.ts:454–461, 2336–2358` · **dag**

```ts
const stop = tgpu['~unstable'].rawCodeSnippet('break', d.Void)
const state = tgpu.privateVar(d.u32)
const f = tgpu.fn([d.bool])((cond) => {
  'use gpu'
  switch (1) {
    case 1:
      if (cond) { stop.$ }
      state.$++
      break
  }
})
tgpu.resolve([f])
```

Main retains `switch 0u { case default: { if (cond) { break; } state++; } }`. The branch replaces the switch with an ordinary block containing `break;`, which has no target. Inside an outer loop it could instead exit that loop. The traversal ignores raw code. Keep the switch when its body contains opaque control flow, or check raw statement text conservatively. The equivalent structured JS break worked on both branches.

### 6. CONFIRMED — Caching the struct node on the schema freezes its first name and breaks frozen schemas

`data/wgsirNode.ts:21–27`, `data/struct.ts:162–165` · **raw**, **dag**

```ts
const S = d.struct({ x: d.f32 }).$name('Foo')
tgpu.resolve([S])
S.$name('Bar')
tgpu.resolve([S])
tgpu.resolve([Object.freeze(d.struct({ x: d.f32 }).$name('Frozen'))])
```

Main emits Foo, then Bar, then Frozen. The branch emits Foo twice in independent namespaces and throws “Cannot define property ~wgsir, object is not extensible” for Frozen. An already resolved parent struct also retains its child's old name. The **dag** probe leaves a subsequent raw function returning an undeclared New.

Use a WeakMap keyed by the schema for lazy identity. Read names for each new generation or namespace, including nested schemas, without changing IR handed to earlier consumers.

### 7. CONFIRMED — Validation repeatedly walks shared schema subtrees

`resolutionCtx.ts:926, 1101–1133` · **dag**

```js
let s = d.struct({ v: d.f32 })
for (let i = 0; i < 20; ++i) s = d.struct({ a: s, b: s })
tgpu.resolve([s])
```

This creates 21 distinct schemas. The two outputs are both 775 characters. At depths 16, 18 and 20 the branch took about 13, 45 and 171 ms, compared with about 0.1 ms each on main. The recursion visits both fields at every level, making the walk exponential. Main went through the memoized schema resolver. Track validated schema identities once per context, with extension-dependent validation scoped to that context.

### 8. CONFIRMED — Opt-in lowering spells out types that WGSL must infer

`wgsir/flattenWgsl.ts:182–203, 586–596, 923–924`, `wgsir/parse/parser.ts:640–645` · **lower**, **flat**

For findings 8 and 9 I ran each template separately, passing `unstable_target` only on the branch. Main and the branch's default WGSL target keep the raw text.

```ts
import { wgslTarget, lowerWgsl } from 'typegpu/~internal'
const roundTrip = (template: string) => tgpu.resolve({
  template, externals: {}, unstable_target: { ...wgslTarget, lowerRaw: lowerWgsl }
})
roundTrip('const v = vec2(1,2);')
roundTrip('const v = array(1,2);')
roundTrip('const r = frexp(2.0);')
```

The first becomes `const v: vec2 = vec2(1, 2);`, an incomplete type annotation. A matrix similarly becomes `: mat2x2`. The array throws “abstractInt has no representation in WGSL”. The last example throws because the frexp result type cannot be spelled out. These are valid inferred declarations. Avoid explicit annotations for abstract composites and intrinsic result types. Print inferred array constructors as `array(...)` when the element type cannot be spelled.

### 9. CONFIRMED — Opt-in lowering silently rounds valid AbstractInt literals

`wgsir/parse/lexer.ts:169–180`, `wgsir/index.ts:534` · **lower**

```ts
roundTrip('const a = 9007199254740993; const_assert a != 9007199254740992;')
```

Main preserves the two distinct integers. The branch's structured path emits `const a = 9007199254740992;` and `const_assert (a != 9007199254740992);`, turning a true assertion into a false one. Conversion to JS Number happens before flattening. Preserve exact integer values or lexemes in the parser and IR. At minimum, reject lossy conversion explicitly.

### 10. CONFIRMED — Failed flattening commits names for declarations never returned

`wgsir/flattenWgsl.ts:20–26, 520–523, 626–627` · **flat**, **state** · **also affects main's public API**

```ts
const A = tgpu.const(d.f32, 1).$name('A')
const reader = tgpu.fn([d.ptrStorage(d.buffer(6))], d.f32)((p) => {
  'use gpu'
  return A.$
}).$name('reader')
const names = tgpu['~unstable'].namespace()
try { tgpu.resolve([reader], { names }) } catch {}
tgpu.resolve([reader], { names, enableExtensions: ['f16'] })
```

The first call fails for lack of f16. On both branches the retry emits `reader_1` returning undeclared A. A fresh namespace emits both `const A: f32 = 1f;` and `reader`. The direct IR test independently showed that after a valid constant A followed by an invalid infinite literal in f, the failed flatten left A and f reserved, then emitted only `fn f_1() -> i32 { return A; }` on retry.

Stage newly reserved names and declaration mappings in a per-call overlay. Merge them into shared state only on success. A failure during generation also calls for invalidating incomplete cached binding allocations as in finding 1.

### 11. CONFIRMED — Bare expressions can change the result or merge tokens

`wgsir/flattenWgsl.ts:926–943` · **flat** · **direct IR only**

For these and the local naming probe, import `* as ir` from `wgsir/index.ts`, `flattenWgsl` from `wgsir/flattenWgsl.ts` and `createFlattenState` from `wgsir/target.ts`.

```js
const i = n => [ir.literalKind, ir.i32, n]
const emit = expr => flattenWgsl({
  enables: [],
  roots: [[ir.fnKind, ir.i32, 'f', [],
    [ir.blockKind, [[ir.returnKind, expr]]], [], []]]
}, createFlattenState('strict')).code
emit([ir.binaryKind, ir.i32, '*',
  [ir.binaryKind, ir.i32, '+', i(1), i(2), true], i(3)])
emit([ir.unaryKind, ir.i32, '-', i(-1), true])
```

The first returns `(1i + 2i * 3i)`, or 7, although the tree computes 9. The second returns `--1i` instead of `-(-1i)`. Main has no direct IR API. I found no default generator call site producing these particular combinations. Treat bare as a preference subject to operator precedence, associativity and token boundaries.

## Low

### 12. CONFIRMED — A wide variadic max now overflows the flattener stack

`std/codegen.ts:38–43`, `wgsir/flattenWgsl.ts:949–957, 1006–1012, 1044–1046` · **deep**

Generate this test source before the plugin runs, then resolve the resulting function.

```js
const args = Array(3000).fill('x').join(',')
const source = "const o = tgpu.fn([d.f32], d.f32)(x => { 'use gpu'; return std.max("
  + args + ") }); console.log(tgpu.resolve([o]).length)"
```

Main produced 24,027 characters at 3,000 arguments and 48,027 at 6,000. The branch threw `RangeError: Maximum call stack size exceeded` at both sizes. Both worked at 1,000. Main built the nested calls iteratively. The new builder makes a left-deep tree that the flattener prints recursively. Use an explicit traversal stack for long chains while preserving operand order. This concerns resolver robustness, independent of downstream shader nesting limits.

### 13. CONFIRMED — Loose schemas lost the vertex attribute format fallback

`data/unstruct.ts:69–71`, `data/wgsirNode.ts:58–62`, `resolutionCtx.ts:1103–1114` · **dag** · **JS compatibility edge**

```js
const V = tgpu.vertexLayout(d.disarrayOf(d.float32x2))
tgpu.resolve([d.unstruct({ v: V.attrib })])
```

Main emits a struct containing `v: vec2f`. The branch throws “unstruct:<unnamed> has no WGSL representation”. Validation still recognizes attribute objects but the new node builder only looks for `~wgsir`. The public TS constructor constrains members to AnyData, so this is a runtime compatibility finding for JS or untyped uses. Normalize attribute objects through `formatToWGSLType[attrib.format]` at the loose schema boundary, or document the intentional removal of that path.

### 14. CONFIRMED — Reusing one local hint leads to cubic naming work

`wgsir/flattenWgsl.ts:457–475, 490–516` · **flat** · **direct IR only**

```js
const locals = Array.from({ length: 800 }, () =>
  [ir.letKind, ir.i32, 'x', [ir.literalKind, ir.i32, 0]])
const f = [ir.fnKind, ir.voidType, 'f', [], [ir.blockKind, locals], [], []]
flattenWgsl({ roots: [f], enables: [] }, createFlattenState('strict'))
```

In a single run, 200, 400 and 800 locals took roughly 4.7, 26 and 201 ms. Each local retries prior suffixes, and each candidate linearly scans open locals. Main had no direct IR endpoint. Its block name membership check used a Set. Use scoped name sets or reference counts, plus a suffix cursor that can roll back on scope exit. This is most relevant to generated IR where normal JS restrictions on duplicate names do not apply.

## Other checks and maintenance notes

- The tested `d.ref` vector mutation, struct copies and aliases, for-of pointers, shadowing, repeated slot specializations, short-circuit calls, compound indexing, unrolling, matrix swizzles and u32 maximum agreed with main. The slot probe generated separate let and var implementations and reused the first one on a third call.
- Both branches reorder side-effectful object properties to schema order with a warning. Both print a captured f32 negative zero as `0f` and reject NaN and Infinity. These are baseline observations. The default fallback console.log still emits a comment. A helper reachable only through a fallback log can disappear, consistent with finding 3.
- Legacy text choices are split between generation and flattening. Examples include `bare`, `compactSignature`, the raw header type printer in `core/function/rawFnParts.ts:99–120`, and the deferred operand heuristic in `wgsir/flattenWgsl.ts:377–397`. Centralizing WGSL rendering and keeping declaration dependencies explicit would reduce the number of cases where changing formatting or folding an expression changes behavior.
