# TypeGPU IR review, round five

**12 confirmed findings, 0 plausible.** Nine high, three medium, zero low. By primary category, nine default path, one shared namespace (#10, also needs lowering), two lowering (#11–12), zero other internal API. The top two produce valid WGSL with different results. #3 is a first-use failure. #8 and #9 are stress and unusual text cases, ranked high only because main handles them under the stated fresh-namespace rubric.

I compared archived package sources at `5590740b8d4be074a0ea7f062abb602b1199f143` and merge-base `a2754f0c88dc0b635f044a43c7f1ba5547e375e8`. The live checkout advanced to `b01e9833d` during the review. I kept the requested snapshots throughout. No checkout edits, benchmark runs, snapshot updates, commits or pushes. Vitest used one worker with both versions run serially. All paths below point into this review directory, including the archived source lines. Node 26.15.0, Vitest 4.1.12 and Naga 30.0.1. No GPU execution.

[Minimal suite](<scratch>/review5/minimal5) · [Main](<scratch>/review5/main/minimal5.json) · [Branch](<scratch>/review5/latest/minimal5.json) · [Short output comparison](<scratch>/review5/assert5.log) · [Naga errors](<scratch>/review5/full/latest/minimal5/naga.txt) · [Assertions](<scratch>/review5/assert5.py)

All 18 main programs validated. The branch threw on five, emitted eight Naga-invalid programs and emitted five valid programs including three controls. For #10–12 main has no lowering API, so main's control is the same input printed directly. Both versions use the same test plugin. Each example starts with a fresh namespace unless it explicitly passes one.

```ts
import tgpu, { d } from 'typegpu'
const { declare, rawCodeSnippet: sn, resolveToIR, namespace } = tgpu['~unstable']
```

## High · fresh WGSL

### 1. CONFIRMED — A body-only struct external captures an unrelated call inside a snippet

[fnCore.ts:184–196](<scratch>/review5/latest/src/core/function/fnCore.ts:184) and [rawFnParts.ts:220–242](<scratch>/review5/latest/src/core/function/rawFnParts.ts:220)

```ts
const Obj = d.struct({ x: d.f32 }).$name('Obj')
const helper = declare('fn samplePoint(x:f32)->vec2f{return vec2f(x+1);}')
const sample = sn('helper samplePoint(2).x', d.f32).$uses({ helper })
const test = tgpu.fn([], d.f32)('(){let v=samplePoint(1);return sample+v.x;}')
  .$uses({ samplePoint: Obj, sample })
tgpu.resolve([test])
```

Main emits `let v=Obj(1);return samplePoint(2).x+v.x;`. The branch emits `let v=Obj(1);return Obj(2).x+v.x;` while still defining the actual helper. Both validate. I parsed each emitted string using the same branch parser and ran each through its JS and Wasm backends. Both return **4 on main and 3 on the branch**. [Execution log](<scratch>/review5/semantic.latest) · [Mock compute pipeline](<scratch>/review5/latest/extras5.json) · [Main pipeline](<scratch>/review5/main/extras5.json)

There is no struct spelling in this function's header. The callback adds every direct struct external to `spelled`, even when it was explicitly substituted in the body. The second pass then rewrites previously resolved snippet text in the caller's scope. Probe 1b replaces the snippet's own `alias T=vec2f` constructor with `Obj(3,4).y`, rejected by Naga. Restrict the binder map to actual header spellings and automatic aliases. Preserve the external scope of snippets that supply their own declarations.

### 2. CONFIRMED — A later declaration in a template takes an earlier external's name

[tgpuResolve.ts:233–235](<scratch>/review5/latest/src/core/resolve/tgpuResolve.ts:233), [moduleRoots.ts:53–69](<scratch>/review5/latest/src/core/resolve/moduleRoots.ts:53) and [flattenWgsl.ts:36–40](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:36)

```ts
const A = tgpu.const(d.u32, 1).$name('size')
const B = tgpu.const(d.u32, 2).$name('size')
const D = declare('const y=B;').$uses({ B })
tgpu.resolve({ externals: { A, D }, template: '\nfn fun(size_1:u32)->u32{return A+y;} D' })
```

Main gives A the name `size`, B the name `size_1`, and returns `size+y`. The branch emits B and y before A and returns `size_1+y`, reading the parameter. **fun(7) returns 3 on main and 9 on the branch** on both [execution backends](<scratch>/review5/semantic.latest). The input references both generated constants through external substitutions. No guessed global name is used in the template. With an f32 parameter the branch fails validation instead. Helper functions also reproduce it, including a declaration reached transitively through another function. [Variants](<scratch>/review5/collision) · [Diagnostics](<scratch>/review5/full/latest/collision/naga.txt)

Template input starts with no ordinary roots. The explicit roots from `declare` are printed before the flattener visits any template references. Collect declarations from the template parts in occurrence order, including nested snippets, before appending remaining explicit roots. Keep directive hoisting separate.

### 3. CONFIRMED — An anonymous return struct loses its first inferred name

[fnCore.ts:166–180](<scratch>/review5/latest/src/core/function/fnCore.ts:166), [externals.ts:135–142](<scratch>/review5/latest/src/core/resolve/externals.ts:135) and [wgsirNode.ts:98–132](<scratch>/review5/latest/src/data/wgsirNode.ts:98)

```ts
const make = tgpu.fn([d.f32], d.struct({ x: d.f32 }))(
  '(item: f32) -> Pair {return Pair(item);}'
).$name('make')
tgpu.resolve([make])
tgpu.resolve([make])
```

Main uses `Pair` both times. On its first call the branch emits `struct item` and `fn make(item: f32) -> item {return item(item);}`. Naga reports that a local declaration cannot be called. Its second fresh resolve matches main. The mock compute pipeline also fails on first use. Arrays, explicit externals and nested names show the same first/second name change. [Additional cases](<scratch>/review5/latest/more5.json) · [Pipeline capture](<scratch>/review5/latest/drive.json)

Creating the raw node reads the return type before external replacement assigns the schema its name. The getter refreshes a name at most once per generation. Defer that first read until after external discovery or invalidate that name when the schema is auto-named. Include the cold invocation in tests.

### 4. CONFIRMED — Directive hoisting can comment out a function or an entry point

[flattenWgsl.ts:43–44](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:43), [flattenWgsl.ts:66–70](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:66) and [flattenWgsl.ts:1529–1579](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:1529)

```ts
const D = declare('// shader')
tgpu.resolve({
  externals: { D },
  template: '\nenable f16; D fn demo()->f16{return 1h;}\nfn outer()->f16{return demo();}'
})
```

Main prints the comment, newline, enable and both functions. The branch moves the newline with the enable, then concatenates `// shader  fn demo()->f16{return 1h;}`. Naga reports unknown `demo`. Replacing the two functions with a single compute entry silently removes that entry. A dependency ending in `diagnostic(off,derivative_uniformity); // shader` reproduces it too. [Main](<scratch>/review5/main/comments.json) · [Branch](<scratch>/review5/latest/comments.json)

Preserve a line boundary at the original splice point when moving a directive prefix that consumed one. Specifically test an unterminated line comment in the last dependency and a same-line token after the directive.

### 5. CONFIRMED — Automatic struct aliases containing a dollar sign fail

[externals.ts:44–60](<scratch>/review5/latest/src/core/resolve/externals.ts:44), [externals.ts:76–81](<scratch>/review5/latest/src/core/resolve/externals.ts:76), [rawTokens.ts:6–8](<scratch>/review5/latest/src/wgsir/rawTokens.ts:6) and [rawFnParts.ts:180–197](<scratch>/review5/latest/src/core/function/rawFnParts.ts:180)

```ts
const P = d.struct({ f: d.f32 }).$name('Pair')
const fn = tgpu.fn([P], P)('(p:$T){return $T(p.f);}')
tgpu.resolve([fn])
```

Main emits `(p: Pair) -> Pair {return Pair(p.f);}`. The branch throws a mismatch between `Pair` and `$T`. `Typ$e` also fails. The external matcher intentionally supports dollar signs. The body/header tokenizer splits these placeholders before the alias map can match them. Recognize the extended external identifier alphabet during binding, or preserve such aliases as typed holes. Keep directive validation WGSL-specific.

### 6. CONFIRMED — Injecting a typed parameter as a snippet duplicates the type

[fnCore.ts:245–270](<scratch>/review5/latest/src/core/function/fnCore.ts:245) and [rawFnParts.ts:158–162](<scratch>/review5/latest/src/core/function/rawFnParts.ts:158)

```ts
const params = sn('x: f32', d.f32)
tgpu.resolve([tgpu.fn([d.f32], d.f32)('(params){return x;}').$uses({ params })])
```

Main prints `fn item(x: f32) -> f32 {return x;}`. The branch prints `fn item(x: f32: f32) -> f32 {return x;}`. Naga rejects the second colon. An attribute supplied through a snippet survives as part of the argument name. A whole header or a body opening supplied by a snippet instead throws at extraction. [Variants](<scratch>/review5/trial) · [Branch](<scratch>/review5/latest/short.json)

The argument parser sees only a marker, assumes an untyped identifier, and adds the shell type. Expand inline text before extracting parameter, attribute and body boundaries, keeping opaque IR references and a mapping back to source parts.

### 7. CONFIRMED — A declaration that prints no inline text still interrupts header and body tokens

[fnCore.ts:179–199](<scratch>/review5/latest/src/core/function/fnCore.ts:179), [rawFnParts.ts:93–104](<scratch>/review5/latest/src/core/function/rawFnParts.ts:93), [rawFnParts.ts:162–174](<scratch>/review5/latest/src/core/function/rawFnParts.ts:162) and [rawFnParts.ts:229–237](<scratch>/review5/latest/src/core/function/rawFnParts.ts:229)

```ts
const D = declare('const K=1f;')
const P = d.struct({ f: d.f32 }).$name('Pair')
tgpu.resolve([tgpu.fn([], d.f32)('()->f32 D {return K;}').$uses({ D })])
tgpu.resolve([tgpu.fn([], P)('() -> S {return S D (K);}').$uses({ D })])
```

Main emits K and a valid function in each case. The first branch call throws a mismatch with `f32<unknown>`. The second prints `-> Pair {return S  (K);}`, leaving S undefined. The same interruption occurs in an annotation, array or pointer store type. [Variants](<scratch>/review5/more5) · [Naga](<scratch>/review5/full/latest/more5/naga.txt)

A nameless declaration already contributes its dependency. Omit it from the lexical view used for argument extraction and binding, retaining the dependency and its order. The opt-in [lexer](<scratch>/review5/latest/src/wgsir/parse/lexer.ts:55) already distinguishes these from raw functions.

### 8. CONFIRMED — Large flat raw bodies overflow the JS argument limit

[fnCore.ts:243](<scratch>/review5/latest/src/core/function/fnCore.ts:243), [fnCore.ts:292–299](<scratch>/review5/latest/src/core/function/fnCore.ts:292) and [rawFnParts.ts:241–245](<scratch>/review5/latest/src/core/function/rawFnParts.ts:241)

```ts
const src = '(){var x=0u;' + 'x+=N;'.repeat(70000) + '}'
tgpu.resolve([tgpu.fn([])(src).$uses({ N: 1 })])
```

Main emits 350,021 characters and Naga accepts all 70,000 flat updates. The branch throws `Maximum call stack size exceeded` both directly and inside a compute pipeline. A second body using a struct constructor and N per update failed at 33,000 repetitions. These were correctness probes only. The exact limit depends on the runtime. Replace unbounded argument spreads into `pushParts` with iteration over parts, including the two spreads in the binder.

### 9. CONFIRMED — Marker-shaped text in a valid comment crashes resolution

[rawFnParts.ts:11–13](<scratch>/review5/latest/src/core/function/rawFnParts.ts:11) and [rawFnParts.ts:37–48](<scratch>/review5/latest/src/core/function/rawFnParts.ts:37)

```ts
tgpu.resolve([tgpu.fn([])('(){/* \ue0000\ue001 */}')])
```

The JS escapes spell U+E000, the digit 0 and U+E001. Main preserves the comment and validates. With zero externals, the branch throws `Cannot read properties of undefined (reading '0')`. The regular expression in `unmark` turns source text into a nonexistent node. Track actual marker positions or use an escaped, collision-free encoding that also works with real holes. Checking bounds alone would still conflate in-range text with a real node.

## Medium · shared namespace and lowering

The following three probes use the same setup. Both `lowerRaw` and `lowerWgsl` reproduce them. [Control matrix](<scratch>/review5/lowmini) · [Branch](<scratch>/review5/latest/lowmini.json) · [Main](<scratch>/review5/main/lowmini.json) · [Naga](<scratch>/review5/full/latest/lowmini/naga.txt)

```ts
import { wgslTarget, lowerRaw, createFlattenState } from 'typegpu/~internal'
const opts = { unstable_target: { ...wgslTarget, lowerRaw } }
const a = declare('const x=1u;')
```

### 10. CONFIRMED — A lowered parent repeats an already emitted raw dependency

[parseWgsl.ts:90–103](<scratch>/review5/latest/src/wgsir/parseWgsl.ts:90), [parseWgsl.ts:133–136](<scratch>/review5/latest/src/wgsir/parseWgsl.ts:133) and [parseWgsl.ts:277–308](<scratch>/review5/latest/src/wgsir/parseWgsl.ts:277)

```ts
const b = declare('a const z=x;').$uses({ a })
const names = namespace()
const code = tgpu.resolve([a], { names }) + '\n' + tgpu.resolve([b], { names, ...opts })
```

Main emits `const x=1u;` once, then `const z=x;`. Switching from raw to lowered on the branch adds `const x: u32 = 1u;` before z. Naga rejects the redefinition. The same happens for a parent containing just the reference to a. Both raw, both lowered and lowered followed by raw all pass.

A parent enters `copies` before its dependencies. Its fragment roots include imported declarations. The first entry wins ownership, so x can be associated with b, which has no committed name. Assign each literal declaration to its defining fragment, skipping imported roots, or establish ownership from children before registering parent aliases. Test both target orders.

### 11. CONFIRMED — Standalone lowering can rename a global without renaming its use in a sibling

[parseWgsl.ts:314–326](<scratch>/review5/latest/src/wgsir/parseWgsl.ts:314) and [flattenWgsl.ts:645–652](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:645)

```ts
const f = tgpu.fn([], d.u32)('(){return x;}').$name('f')
const m = lowerRaw(resolveToIR([a, f]))
const code = wgslTarget.flatten(m, createFlattenState('random')).code
```

Main and direct branch printing with random names both emit `const x=1u;` and `fn f_0() -> u32 {return x;}`. Standalone lowering emits `const x_0: u32 = 1u;` and `fn f_1() -> u32 { return x; }`. Naga reports an unknown x. Supplying the flatten state during lowering avoids this. Round four #9 has a template and passes.

The `state || template` guard skips collecting literal names for this module. Retain the names of anonymous fragments that are referenced by raw text in siblings even when lowering without either input. Linking references across sibling scopes would allow consistent renaming too.

### 12. CONFIRMED — Inference from a sibling raw constant tries to print a void type

[parseWgsl.ts:199–210](<scratch>/review5/latest/src/wgsir/parseWgsl.ts:199), [parser.ts:373](<scratch>/review5/latest/src/wgsir/parse/parser.ts:373), [parser.ts:621–622](<scratch>/review5/latest/src/wgsir/parse/parser.ts:621), [flattenWgsl.ts:161–167](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:161) and [flattenWgsl.ts:931](<scratch>/review5/latest/src/wgsir/flattenWgsl.ts:931)

```ts
const y = declare('const y=x;')
tgpu.resolve([a, y], opts)
```

Main and the branch's default target print `const x=1u;` followed by `const y=x;`. On the branch the opt-in target throws `void has no representation in WGSL` even with a flatten state and strict names. Both `const y:u32=x;` and an explicit dependency via `declare('a const y=x;').$uses({ a })` pass.

Each fragment starts with a fresh scope. An unresolved bare x becomes an external value with `voidType`, then y inherits that type and the flattener tries to spell it. Resolve sibling globals at module scope or leave the annotation off an inferred declaration when the initializer is an unresolved external. Preserve actual void errors.

## Controls outside the regression count

- In [partial headers](<scratch>/review5/extras5), `tgpu.fn([R,d.f32],d.f32)('(p,x:f32){const y:f32=1;return p.x+x+y;}')` with `R = d.struct({x:d.f32}).$name('Obj')` makes main reject x as a type mismatch. The branch emits invalid `const y:Obj=1;`. Seven generated cases follow this pattern. [Alias discovery](<scratch>/review5/latest/src/core/resolve/externals.ts:49) counts annotations, so the first explicit annotation can be paired with the first untyped parameter. Associate aliases by parameter position.
- In [probe 7](<scratch>/review5/mini), let `s = tgpu.slot(1)`, `b = tgpu.lazy(() => s.$ + 1).with(s,8)`, `c = tgpu.lazy(() => b)`, `e = tgpu.slot(b)` and `g = tgpu.lazy(() => b.$)`. Returning `d.vec4f(b.$,c.$,e.$,g.$)` on the GPU emits `vec4f(9, 2, 2, 9)` on both versions. The indirect values miss b's binding. [Unwrapping](<scratch>/review5/latest/src/resolutionCtx.ts:946) checks for providers before the loop. Recheck after each layer if changing this inherited behavior.

## Differential coverage

### Generated programs and conversion tests

The saved [checker](<scratch>/review5/verify.py) asserts equal keys, equal generation failure sets, identical text for **every** emitted shader and identical per-key Naga verdicts. All four checks passed across the original generators. [Run log](<scratch>/review5/verify.log)

| Generator | Inputs | Emitted on each | Naga accepted on each | Different error messages |
|---|---:|---:|---:|---:|
| [Fuzz](<scratch>/review5/fuzz.py) 921071 | 1,600 | 1,527 | 1,474 | 5 |
| 742907 | 1,600 | 1,511 | 1,451 | 1 |
| 378653 | 1,600 | 1,534 | 1,488 | 1 |
| 456781 | 1,600 | 1,533 | 1,471 | 2 |
| 820069 | 1,600 | 1,531 | 1,470 | 4 |
| 137551, new | 1,600 | 1,531 | 1,465 | 5 |
| 672187, new | 1,600 | 1,524 | 1,463 | 1 |
| [Operators](<scratch>/review5/operators.py) | 380 | 367 | 349 | 8 |
| [Mixed std](<scratch>/review5/mix.py) | 2,112 | 1,632 | 1,536 | 0 |
| [Value and proxy](<scratch>/review5/values4) | 102 | 102 | 100 | 0 |
| **Total** | **13,794** | **12,792** | **12,267** | **27** |

Both rejected the same 525 emitted programs in Naga. Both failed generation on the same 1,002 inputs. [Conversion probes](<scratch>/review5/conv4) also matched byte for byte for 9,660 direct cases. The list mutation test observed f32 then i32 and i32.

### New raw generator and focused integrations

[Raw generator](<scratch>/review5/rawgen.py), seed 855191, produced 2,600 inputs covering direct strings and template calls, implicit, partial and explicit headers, arrays, pointers, nested types, spacing, comments, colliding names, field and local shadowing, and type and value substitutions. [Counts and diffs](<scratch>/review5/stats5.log)

| Main outcome | Branch valid | Branch invalid | Branch throws |
|---|---:|---:|---:|
| Valid | 1,645 | 0 | 0 |
| Invalid | 21 | 118 | 44 |
| Throws | 402 | 8 | 362 |

Main emitted 1,828 programs and the branch emitted 2,194. Of 1,784 common emissions, 1,738 were byte-identical. Of the 46 text differences, 21 changed from invalid to valid. The remaining 25 passed on both sides and differed in comments or parameter and local spelling. Seven of the eight new invalid emissions involved the partial header described above. One had an omitted result annotation with an unresolved Pair under random naming. The targeted suite above isolates cases missed by this random sample.

The [ordinary integration suite](<scratch>/review5/ordinary) produced 300 byte-identical Naga-valid modules on each version. Across 20 binding configurations it captured 80 compute and 40 render pipeline modules after unwrapping mock pipelines, 120 direct entry resolves and 60 combined function, specialization or template resolves. These combine raw and TGSL functions, entry builtins, nested structs, arrays of structs, uniforms, storage, constants, chained declarations, nested snippets, function-valued slots and lazies, accessors and `.with` overrides. The [pipeline probes](<scratch>/review5/drive) separately reproduce #3 and #8. [Additional probes](<scratch>/review5/extras5) cover #1 in a compute entry.

Additional branch checks passed 17/17 type cases, 53/54 binder cases, 20/21 missing-name cases and 9/9 logging cases. The two binder controls are the agreed exclusions. The earlier lowering matrix passed 34/36, with the other two concatenating independently named strict modules that each declare x.

### Docs examples

I adapted the existing docs configuration in scratch, forced package aliases to each archive and checked the loaded resolution source. The [harness](<scratch>/review5/docs/vitest.config.mts) records actual mock shader descriptors and direct resolves. The [branch run](<scratch>/review5/docs-latest.log) passed 76 tests across 64 files. The [main run](<scratch>/review5/docs-main.log) had three expected snapshot differences in appjs-venue, box-raytracing and gravity.

- 235 mock WGSL outputs per version, 232 byte-identical. All three differences reduce to the intentional extra semicolon after discard. Naga gave the same verdict for every pair. 226 passed individually. Five disco fragments rely on earlier declarations and pass when joined with the first fragment. The remaining four mnist-inference modules use the unsupported `subgroups` extension in this Naga build. [Diagnostics](<scratch>/review5/full/latest/docs/naga.txt)
- The [direct-call comparison](<scratch>/review5/morecheck.py) matched all 27 calls across seven examples. Of these, 26 overlapped the mock corpus. The additional wgsl-resolution module validated on both sides. That gives 236 captures after removing that overlap, with 233 byte-identical.
- Coverage is bounded by the paths exercised by the docs harness. The background-segmentation session-switch test uses fake sessions and emitted no shader. No browser, real device or performance measurements were used.


## Retests

### Round four · 12/12 verified

[Original cases](<scratch>/review5/minimal4) · [Branch output](<scratch>/review5/latest/minimal4.json) · [Metadata](<scratch>/review5/minimal4.latest) · [Checks](<scratch>/review5/check5.py). All 18 WGSL variants validate. Case 11 deliberately supplies arbitrary text and is checked byte for byte.

1. Verified — a numeric array length and snippet-provided parameter and result types match main.
2. Verified — WGSL emits 123f after the other language's prepass, matching a fresh resolve.
3. Verified — the claimed helper and its uniform both appear after omitting the original sibling.
4. Verified — the cached lazy replays the nested helper needed by the second caller.
5. Verified — mutating the conversion targets removes the old f32 cast from the i32 return.
6. Verified — a substitution inside a comment preserves shadowing and the following constructor.
7. Verified — compact and spaced signatures rename snippet constructors and preserve the field after a spaced dot.
8. Verified — `array` and `ptr` keep their template spelling when the struct receives a suffix.
9. Verified — standalone lowering with a template keeps literal x and matches direct lowering.
10. Verified — nested logging returns IDs 1, 2, 1 and the last resolve emits zero bytes.
11. Verified — `enable=1;enable=1;done` survives exactly.
12. Verified — the template enable stays in code and the declarations array stays empty.

### Round one

[Saved checks](<scratch>/review5/verify.log) · [Structural probes](<scratch>/review5/shape4.latest)

1. Verified — nested resolution and retry restore both layout and automatic binding data.
2. Verified — array, pointer and compact struct arguments resolve to the expected types.
3. Verified — the folded constant and its assertion are present.
4. Verified — replacing the external parameter yields v with no leaked marker.
5. Verified — the switch still encloses its break.
6. Verified — frozen, renamed and nested schemas receive the expected spellings.
7. Verified structurally — each of 21 distinct schemas was read twice.
8. Verified — vector, matrix, array and frexp declarations retain inferred types.
9. Verified — 9007199254740993 remains distinct from 9007199254740992.
10. Verified — a failed flatten releases names under both naming strategies.
11. Verified — parentheses preserve arithmetic grouping and separate two unary minuses.
12. Verified — max resolves with both 3,000 and 6,000 operands.
13. Verified — loose vertex fields and disarray retain their vector types.
14. Verified structurally — 800 distinct locals and matching suffixes in two blocks of 8,000 locals.

### Round two

1. Partial — direct nesting passes. The previously excluded sequential and late-nested binding collisions still fail.
2. Verified — entry inputs accessed through snippets survive in fragment and compute outputs.
3. Verified — a nested raw break keeps the required switch.
4. Verified — folded enable and diagnostic directives lead the module.
5. Verified — compact constructors track random and collision-renamed types.
6. Verified — cached schemas reflect direct and deeply nested name changes.
7. Verified — immediates register, and conflicting ones produce the expected error.
8. Verified — both pipeline and rootless prepass reuse return the logging metadata.
9. Verified — standalone lowering retains binding identity on another flatten.
10. Verified — lowering a value declaration in a parameter position produces v.
11. Verified — a parsed void break remains a statement.
12. Verified — lowered min matches default output with 3,000 and 6,000 operands.
13. Verified — none of the 500 temporary shell-less function and layout pairs remained live.
14. Verified — actual recursion during warm generation is diagnosed.
15. Verified — assigning two layouts the same explicit group is rejected.

### Round three

1. Verified — a cached wrapper claims the layout it depends on.
2. Verified — the folded helper is emitted for a nested compile-time reference.
3. Verified — an enable with a comment precedes the f16 code.
4. Reran — the known shared-namespace binding collision remains excluded.
5. Verified — generation can call a completed specialization.
6. Verified — a compact signature binds the constructor inside a snippet.
7. Verified — the parameter remains a value and conflicting schemas give an error.
8. Verified — disposed logging roots and buffers are released in both runs.
9. Verified — lowering a cached module produces the extension once.
10. Verified — raw and lowered output in the original namespace share the literal x.
11. Verified — template and mixed-fragment directives appear before declarations.
12. Verified — a snippet around the parameter resolves to v when lowered.

## Reproduction

Run from the [review directory](<scratch>/review5) with the existing source archives and dependencies. [Runner](<scratch>/review5/both) copies only into the two scratch packages. [Validation](<scratch>/review5/validate.py) records Naga output per suite and version. [Saved reruns](<scratch>/review5/launch) include the seven seeds and the prior correctness checks. The structural checks use counts and emitted names.

```sh
export OUT="$PWD"
export REPO="<repo>"
export TMPDIR="$OUT/tmp" TMP="$OUT/tmp" TEMP="$OUT/tmp" JITI_FS_CACHE="$OUT/tmp"
export RAYON_NUM_THREADS=1 GOMAXPROCS=1 UV_THREADPOOL_SIZE=1 PYTHONDONTWRITEBYTECODE=1
bash both minimal5
python3 validate.py minimal5
python3 assert5.py
bash both semantic latest
bash launch
bash both shape4 latest
python3 check5.py
python3 verify.py
python3 rawgen.py
for t in rawgen ordinary lowmini boundary drive extras5 conv4; do
  bash both "$t"
  python3 validate.py "$t"
done
cmp main/conversions.json latest/conversions.json
python3 stat5.py
```

For the docs, [the full run script](<scratch>/review5/rundocs) takes `main` or `latest`. The recording hooks append to scratch logs. Use the existing captures with [the comparison script](<scratch>/review5/doccompare.py) and [the direct check](<scratch>/review5/morecheck.py) to inspect this run. The [direct-call log](<scratch>/review5/dr-latest.log) identifies the seven examples instrumented for the extra pass.

