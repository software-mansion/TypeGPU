# Fix F2: functions, expressions, statements, bindings

Branch `ir-v2-fix-f2`, head `c0952f17b`. Started from `43d0cf4c1`. It merges `ir-v2` (last at `259c471c8`), `ir-v2-fix-f1` and `ir-v2-fix-f3`, and no branch has commits it lacks. Unit suite at head: 4,671 passed and 394 failed of 5,068. At `43d0cf4c1`, 528 failed. Corpus capture: `candidate/`. It is compared with the old corpus in `compare.json` and with ir-v2's capture `corpus-4/259c471c8` in `compare-vs-irv2.json`, and Naga's results are in `candidate-naga.json`.

## Items

### 1. Return rules

**Cause.** Most of the reported "rejected returns" came from the test helper, not the generator. The old `ExtractingGenerator` replaced the inspected `return X` with `return;`, so the old return rules never ran in inspection tests. The probe in `base/` showed the old generator also rejected returning a vector, texture or sampler that lives in memory. The real regressions:

- an explicit copy (`Boid(a)`, `std.copy`) of an argument was treated as a reference;
- an alias of external memory was not rejected;
- `return d.ref(...)` and a stored ref were not rejected;
- `return voidCall()` was printed as a return with a value.

**Fix.**
- `tgsl/gen/functions.ts`, `returnValue`, rewritten to follow the old `_return`:
  - a `RefOperator`, or `&` of a pointer, throws "Cannot return '…' because it is a d.ref";
  - a non-scalar from an argument throws "cannot return references to arguments";
  - without a shell, a non-scalar whose origin is not runtime, constant or local-def throws "cannot return references. Try 'return T(x)'";
  - a value wrapped in `Copy` counts as runtime;
  - a void call with no declared type becomes `call; return;`;
  - the value is generated with the declared return type as `ctx.expectedType`, which is also how a JS object or array known at generation time is built with the declared type (commit `cef236ede`).
- `tgsl/gen/construct.ts`: added `isCopy`.
- `tests/utils/parseResolved.ts`, `inspectReturn`, rewritten. It now wraps each `return X` in a call to an inspector callable, so the generator's return rules run as in a real shader. The inspector records the value converted to the shell's return type and its origin (`originOf(ctx.fn, …)`).

**Flipped.** Review C1 F08, F09, F10 and F48 pass. Also:
- `tgsl/accessIndexOrigin.test.ts`: the 18 entries under "index access origin" in the fixed list;
- `tgsl/memberAccess.test.ts`: 3;
- `tgsl/sideEffects.test.ts`: "bound/external/fixed texture access" and "sampler access";
- `ref.test.ts`: "fails when returning a ref";
- `typeInference.test.ts`: "throws when returning a value from void function" and "throws when returning an unconvertible value".

New tests are in `tests/gen/seams.test.ts` under "return rules".

**Left.**
- `[void, abstractInt]` gives the same message as the old generator, so there was nothing to fix.
- The texture case's message prints `type #385`, because `typeName` has no texture names (message text only).
- Returning `&local` is now rejected as a d.ref, so the two Naga rejections from `sideEffects.test.ts` are gone.

### 2. A vector copy in a conditional

**Cause.** `conditional` in `tgsl/gen/expressions.ts` applied the non-ephemeral-reference check to an explicit copy `d.vec2f(p)`.

**Fix.** A branch that `isCopy` skips the unknown-box and `isNonEphemeralReference` checks (commit `c7e64079d`).

**Flipped.** `typegpu-sdf/tests/shapes.test.ts > sdgHexagon2d resolves to WGSL`, plus seams "conditional expressions" (2 tests).

### 3. Expected type leaking into declarations

**Cause.**
- The function-boundary leak: F3 fixed it by resetting `expectedType` in `withFnScope`.
- The "didn't throw" cases: `constLocal` (`tgsl/gen/statements.ts`) silently bound a JavaScript value without a WGSL type to the name, so `const a = null / 'str' / arr / std.typeOf(x)` never reached the old "cannot determine WGSL type" rule.

**Fix.**
- `constLocal` sends every initializer through `initializerNode`, which throws for values without a WGSL type (commit `9247634b3`).
- `ctx.expectedType` is a single `TypeNode | undefined`. The list form is gone from `types.ts`, `resolutionCtx.ts`, `expressions.ts` and `construct.ts` (commit `2faec18ff`).
- Two R04 tests in `review-c2.resources.test.ts` stored `std.typeOf(...)` in a `const`, which `std/typeOf.test.ts` requires to throw. They now compare the schema instead, with a comment (commit `91e88cbfd`).

**Flipped.**
- `array.test.ts`: "throws when trying to resolve an untyped external array"
- `std/typeOf.test.ts`: "assigned to a variable throws"
- `typeInference.test.ts`:
  - "throws when no info about what to coerce to"
  - "throws when creating an empty untyped array"
  - "does not suggest wrapping a string / null with a schema"
  - "rejects bare undefined"
  - the struct and argument coercions

### 4. Known `if` conditions

**Cause.** `ifStatement` generated the condition without a bool expectation. `logical` then folded `undefined && …` to the `undefined` box instead of `false`, which gave "undefined has no shader representation" in the dynamic-dispatch unroll test. The old generator used `_expressionWithTypeConversion(cond, bool)`; `while` and `for` already used `typedExpression(…, bool)`.

**Fix.** Commit `6f18b6444` generated the condition under `ir.bool`. ir-v2 then made the same change independently (`g.typedExpression(node[1], ir.bool)`), and the merge kept ir-v2's line.

**Flipped.** `unroll.test.ts > allows for emulating dynamic dispatch`. Before its snapshot was refreshed upstream, it differed only in spelling: the old `// unrolled iteration` comments and `((…))`.

### 5. `d.ref`

**Cause.** The meaning defects (`d.ref(d.f32(a))`, `d.ref(arg.x)`, the arrayOf copy) had already been fixed by earlier merges. Two gaps remained:
- the error for an unstored `d.ref` had lost its `d.ref(…)` trace frame;
- an implicit pointer passed to `d.ref` was returned as is.

**Fix.** `data/ref.ts`:
- the `RefOperator[$ownSnippet]` getter throws `ResolutionError(WgslTypeError, ['d.ref(…)'])`;
- for an implicit pointer it returns an explicit pointer node `&*p` (commit `bd3fde8c8`).

**Flipped.**
- `ref.test.ts`:
  - "rejects passing d.ref created from non-refs directly into functions"
  - "fails when passing a reference of a value…"
  - "fails when implicitly passing a non-ref value…"
- `std/copy.test.ts`: "cannot be used in d.ref", and the three other copy tests in the fixed list.

**Left.** `ref.test.ts` snapshots still differ in spelling (`&*pos`, identity casts, which are F1's item 4). `++` on f32 is F15, which belongs to F3.

### 6. Bindings numbered for pruned resources (with review C2 R03, R04)

**Cause.** A binding, layout or immediate use is an effect reported when the resource is generated. That includes a resource inside a folded `[a, b][0]` or a `std.typeOf` inspection, whose node never reaches the module. Both standalone resolution and the linker numbered from all reported uses.

**Fix.** One reachability pass, shared by both paths:
- `reachableResources(roots, effectsOf)` in `tgsl/gen/moduleResources.ts` walks the module from its roots (`forEachChild` plus `explicitRootProbe`) and collects the layouts, catch-all bindings and immediates of the reachable global variables;
- `moduleResources` and `moduleImmediate` filter by it;
- `generateModule` (`resolutionCtx.ts`) records a per-root effects frame (`effectsByNode`) and passes the filter;
- `link.ts #groups` uses the same function;
- `docs/ir-generation.md` says so (commit `1a81824a7`).

**Flipped.**
- `array.test.ts`: "prunes definitions in array expressions accessed with comptime-known index" and "array expressions can be indexed into with a comptime-known index"
- R03 (2 tests) and R04 (2 tests) in `review-c2.resources.test.ts`
- seams "bindings of pruned resources" (2 tests)

R01, R02 and R05 are F4's.

**Left.** The `link.test.ts` record "is idempotent" numbers `z` group 0 and `x` group 1, where the old generator did the reverse. Groups follow declaration order on both sides. Old declared `x, readA, z, readB`; new declares in evaluation order, `z` first. This is the declaration-order difference the brief allows.

### 7. Entry-point interface order

**Cause and fix.** F3's lazy entry inputs (`EntryScope.inputs` thunks) look up members when the body first uses them, so members appear in first-use order, as in the old generator. Nothing further was needed here.

**Result.** `renderPipeline.test.ts > generates a struct that matches vertex attributes` has the old IO members, and the 11 "IO order or location" keys are now 6 equivalent, 3 equivalent-canonical and 2 different. The 2 differ in root declaration order (fragment before vertex: `orderRoots` sorts named runs by hint). The brief allows that, so it was left. F31 and F47 are F3's.

### 8. Names

**Cause.**
- Destructured and unnamed parameters took hints like `item`.
- The entry input struct parameter was named `input`.
- Standalone modules named dependencies before roots, so a helper took `mainCompute` from the entry point.

**Fix.**
- `tgsl/gen/functions.ts`:
  - `parameter` gives destructured or unnamed parameters `_arg_<i>`;
  - `entryFunction` names the input struct after the user's identifier parameter, or `_arg_0` (commit `baf65cf6e`).
- `generateModule` sets `namePriority: generated.roots`, which the linker already used, so an entry point keeps the plain name (commit `ef4490a02`).

**Result.**
- `perlin-noise` matches the old corpus (`mainCompute`).
- The gl `textureSampling` snapshots at `f68ea99c7` already said `_arg_0`. The port had changed them, and they now get the old names back.
- Seven tests newly fail on snapshots that had been written for the port's names (listed below). Their files do not compare clean against the old corpus: they contain added tests or changed GLSL, so the snapshots stay as they are. `pipelineInit.test.ts` compared clean and was refreshed (commit `c0952f17b`).

**Left.**
- The flattener names locals uniquely per function (`i`, `i_1`), where the old generator reused a name in sibling blocks. That is the flattener's `Locals`, outside this list.
- `std.range` loops now use the user's identifier (`value`) where the old generator printed `i`.

### 9. Triage groups

Counts are against the old corpus. The same counts at ir-v2's head are in brackets where they differ.

- **"return or signature" (171).** 85 identical, 4 equivalent-canonical, 3 equivalent, 79 different. All 79 come from the old `ExtractingGenerator`: it dropped the inspected value but still declared the globals it touched ("unreachable in old var source"), or it emptied the body (`fn item() {}` against `fn item() -> i32 { return 12; }`). The comparison is meaningful again: what differs is old's output, not the generator.
- **"phony value statement" (62).** All different, and every one is "now Naga valid": the old output was a bare value statement (`foo;`), and the new one is `_ = foo;`. Confirmed.
- **"address or indexing" (7).**
  - 6 are `&(*p)` against `p`, the same pointer. The canonical rules lack `&*x → x`.
  - 1 (`shellless > binds a memory-backed default param value`): old aliased `let v = &state`, new copies `let v = state`, as an argument would be. The test asserts origin `argument` and now passes.
- **"other" (13)** [ir-v2: 12 different].
  - Explicit `f32(a)` casts in `3d-fish`, `boids` and `game-of-life`: F1's conversions.
  - Folded constant comparisons and indexing (`2 == 2i → true`, `mat…[0i].x → 0f`, `array…[3i] → 6u`).
  - `*vec += 1u` against `(*vec) += 1`, and a typed `var<private>` spelling.
  - `ray-marching`: calls hoisted out of `Shape(...)` with the same order. Hoisting is F3's.
  - `perlin-noise` is now equivalent; this is item 8.
- **Records.**
  - `resolve.test.ts` (3): equivalent-canonical.
  - `declarationNames.test.ts` (7): the printed records are identical text on both sides. The verdict comes from the request structure the comparer checks, not from code.
  - `link.test.ts` (4): see item 6, declaration order.
  - `consoleLog.test.ts` (2): old reused the log-free helper from a rootless request inside the pipeline, so the pipeline never logged. New regenerates it, which is what the test asserts. Old was wrong.

**Against ir-v2's capture.** 3,158 identical, 220 equivalent, 1 different (`perlin-noise`, item 8), 4 changed GLSL (`_arg_0` names), 8 added (R04 tests that now run). The 11 "record error" rows are captures that are byte-identical to ir-v2's (three `review-b.three` records and a `jsTarget` JS record the comparer cannot parse).

**Naga.** Against the old corpus: 85 "now Naga valid", no new rejections. Against ir-v2's validation: the same 22 unsupported and 67 invalid. 3 more "partial" entries come from the R04 record fragments that now run (undeclared identifiers of sibling records).

### 10. Type errors

**Cause.** `captureSnippets` returns IR nodes, and three tests read `.origin` off them.

**Fix.**
- `typegpu-testing-utility/src/capture.ts` records the origin when `CAPTURE` runs, with `originOf(ctx.fn, node)` while the function's bindings are in scope, and exposes it as `captureOrigins(fn)`.
- `originOf` is exported from `typegpu/~internal`.
- `tests/switch.test.ts` and `tests/tgsl/shellless.test.ts` use `captureOrigins` (commit `184e85c24`). The ir-v2 merge changed `CAPTURE` to a `$gpuCallable`; the origin recording moved there.

`tsc -p packages/typegpu` and `tsc -p packages/typegpu-testing-utility` are clean.

**Flipped.** `shellless > binds a memory-backed default param value with argument origin` and `shellless > can call function as the default param value`. `switch > does not inline arrayOf index access` still fails on spelling: `_ = array<i32, 1>()[0];` is valid WGSL, and the old `array<i32, 1>()[0i];` was not.

### 11. Swizzle-assignment messages; `for...of` over value iterables

Loop-condition hoisting is F3's and was skipped.

**Swizzles.** A vector indexed with a string that is not a swizzle fell through to the generic index error. `accessIndex` (`tgsl/accessIndex.ts`) now throws "The swizzle '…' is invalid." as the old generator did (commit `0d503245b`). `swizzleAssignment > disallows string injection` flipped.

The two other message tests (`runtime`, `runtime-immutable-def`) use `const` inputs (`const x = 7`, `const i = 0`). The old generator gave a `const` local the origin `local-def`, which lost the fact that it is constant. So it reported "not a reference" or "immutable" for what WGSL treats as a constant. The new message, "the left side is a constant", is right for those inputs, so they were left. Seams tests show that runtime inputs (shell parameters) still give "immutable" and "not a reference to an existing value".

**`for...of`.** No meaning defect is left. The failures are spelling:
- sibling-loop names, see item 8;
- parentheses;
- the user's loop variable name;
- in unroll, the element read once per iteration (`let foo = arr[0u]`, as JS does) instead of at every use.

## Unit suite, before and after

- Before (`S/status/failing-43d0cf4c1.txt`): 528 failing.
- After (`failing-after.txt`): 394 failing.
- Fixed since `43d0cf4c1`: 168 tests, listed below (`fixed-since-43d0cf4c1.txt`). Many come from the merged branches; the review-A typing and validation ones are a2's.
- Newly failing since `43d0cf4c1`: 33 tests (`new-since-43d0cf4c1.txt`), explained below.
- Against ir-v2 at `4d284166f`: 16 fixed (`fixed-since-ir-v2.txt`) and 7 newly failing (the item-8 group below).

### Newly failing since 43d0cf4c1

**Mine: item 8 names (7). The snapshots were written for the port's names.**
- `typegpu-gl/tests/glslGenerator.test.ts > … concretizes values returned from an auto-struct entry function`: `input_1` → `_arg_0`.
- `typegpu-gl/tests/textureSampling.test.ts` × 4 (laid-out and fixed, GLSL and WGSL): `input`/`input_1` → `_arg_0`. These were `_arg_0` at `f68ea99c7`.
- `typegpu/tests/gen/functions.test.ts > shell-less functions take destructured parameters`: `item` → `_arg_0`.
- `typegpu/tests/gen/functions.test.ts > recursion lets a specialization call another specialization of the same function`: the root takes `outer`, its specialization `outer_1` (roots first, as in the old generator).

**From the ir-v2 merge. They fail identically at ir-v2 `4d284166f`, and their causes are outside F2.**
- `assertValidModule` (a2's `04214021b`) requires uniform and handle variables to carry one `@group` and one `@binding`. The WebGL root's `declare` (`typegpu-gl/src/resources.ts`) gives them none, so every resolve with a WebGL uniform, texture or sampler throws "Invalid IR at var …". This covers:
  - `garbageCollection` ×3
  - `implicitPointer > copies references to immutable memory`
  - `link.review` ×2
  - `programCache` ×3
  - `textureSamplerPairing > allows a sampler to sample two different textures`
  - `uniforms` ×6
  - `webglFallback` ×2
- Conversion spellings (F1 and a2):
  - `jsMath > allows using Math.sin` (`sin(f32(a))`)
  - `nameClashes > should give new names to functions that collide with builtins` (`min(i32(a), i32(b))`)
  - `dualImpl > fallbacks to codegenImpl on error` and `… on missing cpuImpl` (`2i`)
  - `extensionEnabled > should include extension code when the feature is used` (f16 rounding, `6.6015625f`)
- `typegpu-gl` snapshot changes from the same merge:
  - `glslGenerator > warns when an excess property with side effects is omitted in entry point return`
  - `glslGenerator > warns when a property with side effects is omitted`
  - `textureSamplerPairing > throws when a texture is sampled by two different samplers`

## Hurdles

- The two worktree paths and `cd` with zoxide. Everything ran from the repo root with relative paths, and the base worktree ran through `pnpm --dir`.
- The old generator's behaviour often had to be probed rather than read: the probes ran in `base/` (`zzprobe*.test.ts`, removed with it).
- The return-inspection helper had to patch and restore the function's AST and externals. A first version restored `expectedType` before `toNode` and broke struct coercion of returned JS objects.
- The strict `const` rule contradicted two review C2 tests written against the lenient port.
- `failing-4d284166f.txt` lists paths without the `packages/` prefix, which at first made every test look new.

## Where the port's design made these defects likely

- **Origins.** The contract gives origin as a function of `(scope, node)`, but nothing said who may ask, or that an explicit copy changes it. The old generator carried the origin on the snippet. The port derives it from the node, and the copy (`Copy` box) disappears when the box lowers. Every check that must honour a copy (return, conditional, `d.ref`, `arrayOf`) had to rediscover it, and each missed it once. The contract should have said: "an explicit copy is runtime-originated; a check on origin must see the value before lowering". It should also have said that tests read origins through the function scope (`captureOrigins`, `inspectReturn`), never off a node.
- **Expected types.** `ctx.expectedType` was an ambient, mutable field, typed as a node or a list of nodes, and set and reset by hand. Its scope was never stated: does it cross a function boundary, a declaration, or a condition? So it leaked into declarations and was missing from `if`. The contract should state: one type node or none; set only by the construct that knows the type (a typed return, a declaration with a schema, a condition = bool, an argument); always reset at function and declaration boundaries.
- **Effects of pruned code.** Effects are reported when a resource is generated, which is earlier than knowing whether its node survives folding. The contract named the probes but not when an effect counts. Numbering should have been defined as a function of the module (what is reachable), not of the generation trace. Once it was, the linker and standalone resolution could share it.
- **Test helpers as part of the contract.** The old inspection helper changed what the generator saw (`return;`). Porting it to keep the value changed what 171 corpus keys meant, and hid the return rules from inspection tests in both versions. Helpers that observe generation should be specified to observe, not rewrite.
- **Names as behaviour.** Parameter hints, the naming order of roots and per-block reuse are user-visible, and tests snapshot them, but the port treated them as the flattener's free choice. A short naming contract (roots first; `_arg_<i>` for destructured parameters; scope of local reuse) would have kept the snapshots stable.

## Fixed since 43d0cf4c1 (168)

- packages/typegpu-sdf/tests/shapes.test.ts > sdgHexagon2d resolves to WGSL
- packages/typegpu/tests/array.test.ts > array array expressions can be indexed into with a comptime-known index
- packages/typegpu/tests/array.test.ts > array prunes definitions in array expressions accessed with comptime-known index
- packages/typegpu/tests/array.test.ts > array throws when trying to resolve an untyped external array
- packages/typegpu/tests/internal/capturedSnippets.test.ts > CAPTURE is a no-op in regular resolves
- packages/typegpu/tests/internal/review-a.integration.test.ts > I05 Validation overflows on an acyclic chain the flattener supports
- packages/typegpu/tests/internal/review-a.typing.test.ts > T02 Boolean XOR has no WGSL overload
- packages/typegpu/tests/internal/review-a.typing.test.ts > T03 Boolean vectors are accepted as numeric operands
- packages/typegpu/tests/internal/review-a.typing.test.ts > T04 A scalar cannot be added to a matrix
- packages/typegpu/tests/internal/review-a.typing.test.ts > T05 WGSL unary negation has no matrix overload
- packages/typegpu/tests/internal/review-a.typing.test.ts > T06 Equal nonnumeric types pass the scalar path even for atomic multiplication
- packages/typegpu/tests/internal/review-a.typing.test.ts > T07 Struct identity is insufficient to make struct equality an operator
- packages/typegpu/tests/internal/review-a.typing.test.ts > T08 WGSL binary overload selection silently inserts a concrete signedness cast
- packages/typegpu/tests/internal/review-a.typing.test.ts > T10 Mixed vector components cannot change concrete element type in a constructor
- packages/typegpu/tests/internal/review-a.typing.test.ts > T11 Matrix columns of the right height but different element types pass unchecked
- packages/typegpu/tests/internal/review-a.typing.test.ts > T12 A runtime-sized array has no zero constructor
- packages/typegpu/tests/internal/review-a.typing.test.ts > T13 A workgroup array sized by an override has no zero constructor
- packages/typegpu/tests/internal/review-a.typing.test.ts > T15 A struct containing an atomic has no value constructor
- packages/typegpu/tests/internal/review-a.typing.test.ts > T16 Equal creation-time array counts compare unequal across signedness and spelling
- packages/typegpu/tests/internal/review-a.typing.test.ts > T17 Sharing a non-identifier override expression conflates distinct array types
- packages/typegpu/tests/internal/review-a.typing.test.ts > T18 Automatic conversions omit the language-defined abstract modf result ranks
- packages/typegpu/tests/internal/review-a.typing.test.ts > T20 The length of an abstract float is prematurely forced to f32
- packages/typegpu/tests/internal/review-a.typing.test.ts > T21 A common f16 vector type depends on argument order in distance
- packages/typegpu/tests/internal/review-a.typing.test.ts > T22 Variadic min/max reports a signature even when no common type exists
- packages/typegpu/tests/internal/review-a.typing.test.ts > T23 Deduplicating candidates changes the reported index of the winner
- packages/typegpu/tests/internal/review-a.typing.test.ts > T24 The implicit pointer mask for operand zero leaks to operand 32
- packages/typegpu/tests/internal/review-a.typing.test.ts > T25 An implicit dereference cannot also perform an unrelated struct conversion
- packages/typegpu/tests/internal/review-a.typing.test.ts > T26 Buffer views can turn a read-only pointer into a writable one
- packages/typegpu/tests/internal/review-a.typing.test.ts > T27 Layout mistakes a named constant count for an override
- packages/typegpu/tests/internal/review-a.typing.test.ts > T28 Bare handles are assigned a fictitious four-byte layout
- packages/typegpu/tests/internal/review-a.typing.test.ts > T29 A scalar zero constructor for an abstract type has no WGSL spelling
- packages/typegpu/tests/internal/review-a.typing.test.ts > T30 An inferred abstract array cannot be built from concrete boolean elements
- packages/typegpu/tests/internal/review-a.validation.test.ts > V01 A back edge is mistaken for a second visit to a valid node
- packages/typegpu/tests/internal/review-a.validation.test.ts > V02 Sparse lists bypass the required child category checks
- packages/typegpu/tests/internal/review-a.validation.test.ts > V03 The validator accepts a statement in a raw hole the printer cannot fill
- packages/typegpu/tests/internal/review-a.validation.test.ts > V04 An arbitrary interpolation sampling mode passes the data check
- packages/typegpu/tests/internal/review-a.validation.test.ts > V05 A binding resolved from the side table bypasses numeric index validation
- packages/typegpu/tests/internal/review-a.validation.test.ts > V08 A keyword is accepted verbatim as a struct member name
- packages/typegpu/tests/internal/review-a.validation.test.ts > V09 Multiple members can declare the same name
- packages/typegpu/tests/internal/review-a.validation.test.ts > V10 A uniform pointer may claim read_write access that the printer discards
- packages/typegpu/tests/internal/review-a.validation.test.ts > V11 Storage buffers accept the texture-only write access mode
- packages/typegpu/tests/internal/review-a.validation.test.ts > V12 Storage textures accept arbitrary strings as texel formats
- packages/typegpu/tests/internal/review-a.validation.test.ts > V13 An expression can claim a different result type and erase the binding annotation
- packages/typegpu/tests/internal/review-a.validation.test.ts > V14 The return type is unchecked against the enclosing function
- packages/typegpu/tests/internal/review-a.validation.test.ts > V15 A declaration in a different function counts as an in-scope reference
- packages/typegpu/tests/internal/review-a.validation.test.ts > V16 A local can be used before its declaration
- packages/typegpu/tests/internal/review-a.validation.test.ts > V17 Break is accepted without a loop or switch
- packages/typegpu/tests/internal/review-a.validation.test.ts > V18 Break-if is accepted before the end of continuing
- packages/typegpu/tests/internal/review-a.validation.test.ts > V19 A return statement passes as a for-loop initializer
- packages/typegpu/tests/internal/review-a.validation.test.ts > V20 Switch permits multiple default selectors
- packages/typegpu/tests/internal/review-a.validation.test.ts > V21 A swizzle beyond the vector width passes validation
- packages/typegpu/tests/internal/review-a.validation.test.ts > V22 The address of a vector component is accepted as a pointer
- packages/typegpu/tests/internal/review-a.validation.test.ts > V23 A floating-point index passes as an integer subscript
- packages/typegpu/tests/internal/review-a.validation.test.ts > V24 An assignment accepts a let declaration as its writable target
- packages/typegpu/tests/internal/review-a.validation.test.ts > V25 Calls to a known function need not supply its parameters
- packages/typegpu/tests/internal/review-a.validation.test.ts > V26 A workgroup size expression can be boolean
- packages/typegpu/tests/internal/review-a.validation.test.ts > V27 Diagnostic directives can give conflicting severities for the same rule
- packages/typegpu/tests/internal/review-a.validation.test.ts > V28 An override-sized array can escape the workgroup address space
- packages/typegpu/tests/internal/review-a.validation.test.ts > V29 A runtime array can precede another member in a struct
- packages/typegpu/tests/internal/review-a.validation.test.ts > V30 Multiple stage attributes make entry-point classification ambiguous
- packages/typegpu/tests/numeric.test.ts > TGSL bool throws when argument datatype is not numeric and boolean
- packages/typegpu/tests/ref.test.ts > d.ref fails when implicitly passing a non-ref value to a function expecting a pointer
- packages/typegpu/tests/ref.test.ts > d.ref fails when passing a reference of a value to a function expecting a pointer
- packages/typegpu/tests/ref.test.ts > d.ref fails when returning a ref
- packages/typegpu/tests/ref.test.ts > d.ref rejects passing d.ref created from non-refs directly into functions
- packages/typegpu/tests/renderPipeline.test.ts > render pipeline behavior resolve keeps explicit interpolation of integer varyings in shells
- packages/typegpu/tests/renderPipeline.test.ts > render pipeline behavior resolve keeps explicit interpolation when a vertex shell is paired with a shellless fragment
- packages/typegpu/tests/renderPipeline.test.ts > root.createRenderPipeline generates a struct that matches the access pattern for shell-less fragments
- packages/typegpu/tests/renderPipeline.test.ts > root.createRenderPipeline generates a struct that matches the access pattern for shell-less fragments (only builtins)
- packages/typegpu/tests/renderPipeline.test.ts > root.createRenderPipeline generates proper vertex layout for shell-less attributes
- packages/typegpu/tests/std/copy.test.ts > std.copy on the GPU cannot be used in d.ref
- packages/typegpu/tests/std/copy.test.ts > std.copy on the GPU produces a mutable result for const
- packages/typegpu/tests/std/copy.test.ts > std.copy on the GPU works for array element access
- packages/typegpu/tests/std/copy.test.ts > std.copy on the GPU works for arrays
- packages/typegpu/tests/std/range.test.ts > on the GPU std.range - valid for of iterable
- packages/typegpu/tests/std/range.test.ts > passed into comptime functions receives a range created from comptime-known expressions
- packages/typegpu/tests/std/range.test.ts > passed into comptime functions receives a range created outside of the shader
- packages/typegpu/tests/std/range.test.ts > passed into comptime functions receives the range as an array, along with its metadata
- packages/typegpu/tests/std/range.test.ts > passed into comptime functions receives the underlying range when wrapped in tgpu.unroll
- packages/typegpu/tests/std/range.test.ts > passed into comptime functions throws when an unrolled runtime-known iterable is passed in
- packages/typegpu/tests/std/typeOf.test.ts > std.typeOf assigned to a variable throws
- packages/typegpu/tests/swizzleAssignment.test.ts > Swizzle assignment GPU allows for string indexed swizzle assignment
- packages/typegpu/tests/swizzleAssignment.test.ts > Swizzle assignment GPU allows for swizzle +=
- packages/typegpu/tests/swizzleAssignment.test.ts > Swizzle assignment GPU disallows string injection
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on arrays preserves array origin when indexed with a constant local-def
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on arrays preserves array origin when indexed with a runtime index local-def
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant argument
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant local-def
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant mutable
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant private
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant readonly
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant uniform
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a constant workgroup
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index argument
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index local-def
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index mutable
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index private
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index readonly
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index uniform
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on matrix columns preserves matrix origin when indexed with a runtime index workgroup
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on vectors preserves vector origin when indexed with a constant local-def
- packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts > index access origin on vectors preserves vector origin when indexed with a runtime index local-def
- packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts > binaryLogicalOps operator && runtime operands throws when both operands are not boolean
- packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts > binaryLogicalOps operator || runtime operands throws when both operands are not boolean
- packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts > binaryLogicalOps relational runtime throws when both operands are not numeric
- packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts > binaryLogicalOps short-circuit evaluation inside condition throws when rhs cannot be converted to boolean
- packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts > binaryLogicalOps short-circuit evaluation inside condition throws when rhs cannot be converted to boolean
- packages/typegpu/tests/tgsl/conversion.test.ts > convertToCommonType maps values requiring implicit casts and warns
- packages/typegpu/tests/tgsl/conversion.test.ts > convertToCommonType performs implicit casts and warns
- packages/typegpu/tests/tgsl/conversion.test.ts > convertToCommonType returns undefined if any type is UnknownData
- packages/typegpu/tests/tgsl/conversion.test.ts > convertToCommonType throws on missing property
- packages/typegpu/tests/tgsl/handleAliases.test.ts > handle aliases aliases both texture and sampler used in textureSample
- packages/typegpu/tests/tgsl/memberAccess.test.ts > Member Access derefs access to local variables with proper address space
- packages/typegpu/tests/tgsl/memberAccess.test.ts > Member Access derefs access to storage with proper address space
- packages/typegpu/tests/tgsl/memberAccess.test.ts > Member Access should access member properties of variables
- packages/typegpu/tests/tgsl/shellless.test.ts > shellless binds a memory-backed default param value with `argument` origin
- packages/typegpu/tests/tgsl/shellless.test.ts > shellless can call function as the default param value
- packages/typegpu/tests/tgsl/sideEffects.test.ts > code without side-effects bound texture access
- packages/typegpu/tests/tgsl/sideEffects.test.ts > code without side-effects external texture access
- packages/typegpu/tests/tgsl/sideEffects.test.ts > code without side-effects fixed texture access
- packages/typegpu/tests/tgsl/sideEffects.test.ts > code without side-effects sampler access
- packages/typegpu/tests/tgsl/ternaryOperator.test.ts > ternary operator should throw when condition cannot be converted to bool
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator js type inference coerces argument to a struct
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator js type inference coerces structs
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator js type inference enforces length of array literal when expecting a specific array type
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator js type inference throws when creating an empty untyped array
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator js type inference throws when no info about what to coerce to
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference coerces argument to a struct
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference converts float to int implicitly with a warning
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference does not suggest wrapping a string with a schema
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference does not suggest wrapping null with a schema
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference enforces length of array literal when expecting a specific array type
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference rejects bare undefined because it has no WGSL type
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference throws when for condition is not boolean
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference throws when if condition is not boolean
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference throws when returning a value from void function
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference throws when returning an unconvertible value
- packages/typegpu/tests/tgsl/typeInference.test.ts > wgsl generator type inference throws when while condition is not boolean
- packages/typegpu/tests/tgsl/wgslGenerator.test.ts > WgslGenerator generates correct resources for nested struct with atomics in a complex expression
- packages/typegpu/tests/tgsl/wgslGenerator.test.ts > WgslGenerator handles unary operator - throws on unsigned integer vector operands passed to std.neg
- packages/typegpu/tests/tgsl/wgslGenerator.test.ts > WgslGenerator throws a descriptive error when returning a reference
- packages/typegpu/tests/tgsl/wgslGenerator.test.ts > WgslGenerator throws when if statement condition is not convertible to bool
- packages/typegpu/tests/tgsl/wgslGenerator.test.ts > WgslGenerator warns when an excess property with side effects is omitted
- packages/typegpu/tests/tgslFn.test.ts > TGSL tgpu.fn function allows destructuring any struct argument
- packages/typegpu/tests/tgslFn.test.ts > TGSL tgpu.fn function allows destructuring the input struct argument
- packages/typegpu/tests/tgslFn.test.ts > TGSL tgpu.fn function correctly coerces type of destructured aliased input arguments
- packages/typegpu/tests/tgslFn.test.ts > TGSL tgpu.fn function resolves its header based on the shell, not AST, allowing passing function accepting a subset of arguments
- packages/typegpu/tests/tgslFn.test.ts > TGSL tgpu.fn function resolves its header based on the shell, not AST, allowing passing function with no arguments
- packages/typegpu/tests/tgslFn.test.ts > tgsl fn when using plugin does not accidentally shadow std
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll allows for emulating dynamic dispatch
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll called inside the gpu function but outside of forOf returns passed iterable
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll indexes an entry function's input with unrolled keys
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll stops generating blocks when an early return is encountered
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls a range
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls array expression of complex types
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls array expression of pointers
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls array expression of primitives
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls array expression of struct field names - (complex)
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls array expression of struct field names - (simple)
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls correctly when loop variable is overridden
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls correctly when loop variable is overriding
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls ephemeral vector - (instance)
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls external comptime iterable
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls external comptime iterable of vectors
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls named iterable of complex types
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls named iterable of vectors
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls tgpu.const arrays
- packages/typegpu/tests/unroll.test.ts > tgpu.unroll unrolls when `continue` or `break` is used in nested loop
