# F4. Raw code, resources and pipelines

Branch `ir-v2-fix-f4`, head `5c0fb4691ff02b217df41c15c15a9fc8a9eca19b`. Started at `be931ffe6`. Merged `ir-v2` through `f7a739ac9` with rerere disabled. No changes to `moduleResources.ts`, R03 or R04. No inline snapshots changed.

## R01. A raw snippet can refer to a local

**Cause.** The lexer had the exact free token positions. The TGSL caller used the same cached text everywhere. The flattener treated every surviving name as external and moved the intended local away from it.

**Rule and fix.** At each TGSL use, a free token denotes the nearest shader binding visible then. `bindRawLocals` reads the existing `rawScopeProbe` metadata and current function scope. It copies parts only on a match, substitutes the node in a hole and removes the bound spelling from the copy's fixed names. The same fragment stays usable elsewhere. An unmatched name still reserves the spelling against new globals. Explicit externals were already holes. A raw function already has literal parameter names and a lexical shadowing check. No second lexer pass was needed. For a statement snippet (`d.Void`), a referenced local is conservatively considered possibly written. This can produce a WGSL var for a read-only use. Hand-built IR producers still supply local references in holes for raw statements and expressions.

**Does discovery remain per declaration?** Yes. Each function discovers only its own surviving fixed names and follows its own node holes. A previously printed global named x is a dependency of the unbound occurrence alone. The tests inspect both linker records. The flattener's naming and discovery code did not change. Both IR docs describe the rule.

**Tests.** `review-c2.raw.test.ts` covers the two review failures, a statement that is the only write, a raw function's own parameter, one snippet used with and without a matching parameter in both orders, a previously emitted global, an actual global/local clash and a nested shadowing initializer. Naga 30.0.1 validates the generated WGSL, including the combined linker output. The unmatched standalone case supplies a host constant to Naga.

## R02. Texture names in shell errors

**Cause.** The diagnostic formatter fell through to the numeric kind. **Rule and fix.** Look up the spelling in the parser and header reader's existing `simple` and `textures` tables on the error path. Print sampled types with their component, storage types with format and access, and depth and external textures by name. No new name table. **Tests.** The sampled mismatch and the added storage and depth mismatch assertions pass.

## R05. Vertex buffer locations

**Cause.** The descriptor advanced a counter past each pin. The shell reserved all pins first and filled holes from zero. **Rule and fix.** Both shelled paths now call `withLocations` in `ioSchema.ts`. The descriptor reads the resulting locations. Shell-less functions already pass an assigned map from `entryPointOf`. Raw vertex functions do not have a structured function node, so reading only those nodes would miss them. I checked F3's entry pruning changes before editing. There is no change to function generation or pruning.

**Tests.** The original pipeline case puts b at 0 after a pin at 5. A raw vertex pipeline with a later pin at 0 gives the first field 1. Three existing connector assertions expected the old bug and now check the shader's 1 or 2 instead of 4 or 5. The six connector tests and both pipeline tests pass. Pipeline checks use the mock device.

## Extension checks

**Cause.** At `f68ea99c7`, `std/extensions.ts` queried the caller's options and `resolutionCtx.ts` emitted those options. The old generator did not infer enables from typed uses. The new flattener inferred enables after generation had already selected a branch.

**Rule and fix.** Caller options or pipeline device features determine the answer, independent of order. An unqueried extension can still be inferred from use. A negative query commits the output to leaving that feature disabled. If a surviving use or raw directive requires it, resolution throws with the extension name and the remedy. This preserves existing automatic enables while preventing contradictory successful outputs. Retrying generation could execute user comptime effects twice. Mutating the extension slot during generation would make traversal order observable.

`disabledExtensionProbe` records negative answers through memo replay. Standalone WGSL modules carry the set to directive emission, checked before the flattener commits. A linker can describe disjoint outputs together. It checks the selected closure against its own directives at `output` time. Its header catalogue alone is not a module. JS and GLSL targets do not emit WGSL enables. Opaque WGSL bodies still need users to supply any directives that cannot be inferred from node holes.

**Tests.** `review-c2.extensions.test.ts` exercises both orders for f16 and subgroups with and without explicit configuration. It checks raw enables, separate and combined linker outputs, standalone cross-root conflicts and CPU execution of the f16 example. Existing feature pruning and linker auto-enable tests also pass.

## Stable descriptions, group errors and replay

- **Descriptions.** A lazy getter used the linker's latest table. It now captures the request's immutable table and passes it through catch-all selection. Laziness matters because disjoint items may legitimately share an index and only a combined read should fail. A delayed read of the vertex description stays vertex-only after a fragment uses the same fixed resource.
- **Group conflicts.** When a collision includes the catch-all, the new message names the manual layout, tells the caller to choose a different index before linking and states that the automatic group cannot be pinned. Two-manual-layout diagnostics stay unchanged. A test forces the collision with `groupsPer: 'item'`.
- **Probe replay.** Transforming an unstaged binding use created a new object on every hit. A weak map on the generation memo reuses one payload per original use and shader stage. The existing sets then deduplicate by identity. Six resolutions across three stage scopes produce two uses. All three checks in `review-c2.link.test.ts` pass.

## Verification

The full command was `timeout 900 node_modules/.bin/vitest run --project='!browser' --exclude '**/individual-example-tests/**' --reporter=json --outputFile=...`. I compared file path and Vitest full name as a multiset. The named lists below are the intersection followed by the before-only failures. The after list is the intersection. No names were added to the failure list.

| Run | Total | Passed | Failed | Pending | Todo |
| --- | ---: | ---: | ---: | ---: | ---: |
| Before | 4,999 | 4,411 | 585 | 2 | 1 |
| F4 before JS target merge | 5,012 | 4,428 | 581 | 2 | 1 |
| Final | 5,033 | 4,449 | 581 | 2 | 1 |

The four failures removed were R01 twice, R02 and R05. All 13 added F4 tests pass. The JS target merge added 21 tests. The four R03 and R04 tests still fail here and belong to F2. Both JSON results sit next to this report. The focused F4 run passed all 17 tests. Other focused runs passed both R02 cases, 8 vertex checks, 66 raw and flattening checks, 46 linker/resource checks and 28 extension/linker checks. The final CPU addition passed all 3 extension tests.

`timeout 600 node_modules/.bin/tsc --noEmit -p packages/typegpu` still reports three TS2339 errors on the removed origin property in `tests/switch.test.ts:248` and `tests/tgsl/shellless.test.ts:1024,1108`. No changed file has a type error. Changed TypeScript files pass oxlint and oxfmt. `git diff --check` passes. No browser, real device, corpus comparison, linker fuzzer, bundle measurement or timing benchmark was run. Subgroup checks inspect the directive and branch result without Naga.

## Hurdles

The offline pnpm store lacked a tarball. The frozen install worked. The sandboxed pnpm wrapper tried to reinstall and stopped for lack of a TTY, so I ran the installed binaries directly. The original C2 pipeline mock exposed a zero-argument call tuple to TypeScript. Reading the same mock through `vi.mocked` restored the WebGPU descriptor types. Early type checks also caught the schema narrowing and optional fixed-name type, both corrected. One new shadowing assertion initially missed the printer's parentheses around a hole. The JS target landed during verification, so I limited the standalone check to WGSL and ran the suite again.

A final merge of the size and speed work conflicted in `std/extensions.ts`. I retained the pure annotation on the factory call and F4's report of disabled features. The diff against the size branch shows only the new import and the changed return path there.

F2 edits the same `withShaderStage` region and resource assembly in `resolutionCtx.ts`. In a merge, keep its stage slot and reachable resource collection along with F4's staged payload identity and disabled feature set. F4 did not merge other fix branches.

## Where the design made these defects likely

Decision 9 described fixed names and explicit holes but left out lexical binding at a TGSL use. Caching a fragment made the distinction matter. The typed shell, diagnostic formatter and pipeline each had independent ways to spell or assign facts already known elsewhere. A late flattener could infer features without seeing earlier branch decisions. The memo contract captured positive requirements but omitted negative ones. Finally, a transaction protected the linker's writes while deferred reads could still see a later transaction. The brief's per-declaration discovery rule held up. The missing rules concerned the producer's bindings, the output's feature constraints and the lifetime of a returned description.

## Before and after by test name


### packages/typegpu-sdf/tests/shapes.test.ts

```text
sdgHexagon2d resolves to WGSL
```

### packages/typegpu/tests/abstractCast.test.ts

```text
abstract numeric casts generates a valid u32 bitwise operation
abstract numeric casts should warn about implicit abstract conversions in conditional expressions
```

### packages/typegpu/tests/accessor.test.ts

```text
tgpu.accessor allows for arbitrarily nested access functions
tgpu.accessor allows zero-argument dualFn
tgpu.accessor can provide a constant
tgpu.accessor can provide a runtime-sized array
tgpu.accessor can provide parts of a bind group layout
tgpu.accessor resolves in tgsl functions, using .$
tgpu.accessor with runtime-sized array schema accepts a GPU function returning a statically-sized array
tgpu.accessor with runtime-sized array schema accepts a buffer usage returned from a function
tgpu.accessor with runtime-sized array schema accepts a runtime-sized bind group layout entry
tgpu.accessor with runtime-sized array schema accepts a statically-sized array schema instance
tgpu.accessor with runtime-sized array schema accepts a statically-sized buffer usage
tgpu.accessor with runtime-sized array schema accepts a statically-sized tgpu.const
tgpu.accessor with runtime-sized array schema accepts a statically-sized uniform usage
tgpu.accessor with runtime-sized array schema accepts a statically-sized variable
tgpu.accessor with runtime-sized array schema accepts an array literal
tgpu.accessor with runtime-sized array schema accepts an array returned from tgpu.comptime
tgpu.accessor with runtime-sized array schema throws when a GPU function returns a mismatched array
tgpu.accessor with runtime-sized array schema throws when a buffer has a mismatched element type
tgpu.mutableAccessor validation accepts a private variable
tgpu.mutableAccessor validation accepts a statically-sized mutable buffer for a runtime-sized schema
tgpu.mutableAccessor validation throws when the element type does not match
```

### packages/typegpu/tests/array.test.ts

```text
array allows picking among references using comptime-known indices
array array expressions can be indexed into with a comptime-known index
array array expressions can be indexed into with a runtime-known index
array generates correct code when array expression with reference element type clone is used
array generates correct code when complex array clone is used
array prunes definitions in array expressions accessed with comptime-known index
array throws when trying to resolve an untyped external array
array throws when using argument refs in arrays
array throws when using refs in arrays
array.length arrayLength returns the length of a dynamic array
array.length arrayLength returns the length of a static array
array.length works for dynamically-sized arrays in TGSL
array.length works for statically-sized arrays in TGSL
```

### packages/typegpu/tests/bindGroupLayout.test.ts

```text
TgpuBindGroupLayout takes a pointer to layout.$... if assigned to a const variable
```

### packages/typegpu/tests/constant.test.ts

```text
tgpu.const allows accessing constants in TypeGPU functions through .$
tgpu.const can be passed directly to shellless functions (as arguments cannot be mutated anyway)
tgpu.const can infer array length for partially-applied array schema
tgpu.const forbids assignment to runtime-known consts
tgpu.const looses its `constant` origin when indexing with runtime value
tgpu.const should inject const declaration when used in shelled WGSL functions
```

### packages/typegpu/tests/data/alignmentOf.test.ts

```text
d.alignmentOf can be called at comptime in a shader function
```

### packages/typegpu/tests/data/sizeOf.test.ts

```text
d.sizeOf can be called at comptime in a shader function
```

### packages/typegpu/tests/declarationNames.test.ts

```text
declaration names does not name a declaration after a template enumerant
```

### packages/typegpu/tests/externalPropAccess.test.ts

```text
external prop access supports console.log
external prop access supports private property access
external prop access supports private property access in anonymous class
external prop access supports props containing #
```

### packages/typegpu/tests/function.test.ts

```text
tgpu.fn preserves nominal struct identities and pointer storage types
tgpu.fn preserves raw WGSL callbacks and their externals when reusing a shell
tgpu.fn reuses a shelled callback on the CPU and when generating WGSL
tgpu.fn reuses independently constructed equivalent array argument and return types
```

### packages/typegpu/tests/immediates.test.ts

```text
tgpu.immediateVar resolution allows aliasing a struct immediate in a variable declaration
tgpu.immediateVar resolution allows aliasing a vector immediate in a variable declaration
tgpu.immediateVar resolution allows using the same immediate variable in multiple functions
tgpu.immediateVar resolution throws when two different immediate variables are used in one shader
```

### packages/typegpu/tests/internal/capturedSnippets.test.ts

```text
CAPTURE is a no-op in regular resolves
```

### packages/typegpu/tests/internal/metadata.test.ts

```text
meta correctly handles ident node
meta correctly handles invalid identifiers
meta normalization correctly parses deferred externals v1
meta normalization correctly parses deferred externals v2
meta normalization correctly parses externals v1
meta normalization throws a readable error when metadata is missing
meta normalization throws a readable error when metadata version is not recognized
```

### packages/typegpu/tests/internal/renderPipeline.test.ts

```text
locations both IO structs use matched locations (shelled/shelled)
locations both IO structs use matched locations (shelled/shellless)
locations both IO structs use matched locations (shellless/shelled)
locations both IO structs use matched locations (shellless/shelled, different key order)
locations both IO structs use matched locations (shellless/shelled, location 0)
locations does not use locations in shellless vertex in
locations throws when fragment in duplicates locations
locations throws when vertex out and fragment in mix up locations
locations throws when vertex out duplicates locations
```

### packages/typegpu/tests/internal/review-a.integration.test.ts

```text
I05 Validation overflows on an acyclic chain the flattener supports
```

### packages/typegpu/tests/internal/review-a.typing.test.ts

```text
T02 Boolean XOR has no WGSL overload
T03 Boolean vectors are accepted as numeric operands
T04 A scalar cannot be added to a matrix
T05 WGSL unary negation has no matrix overload
T06 Equal nonnumeric types pass the scalar path even for atomic multiplication
T07 Struct identity is insufficient to make struct equality an operator
T08 WGSL binary overload selection silently inserts a concrete signedness cast
T10 Mixed vector components cannot change concrete element type in a constructor
T11 Matrix columns of the right height but different element types pass unchecked
T12 A runtime-sized array has no zero constructor
T13 A workgroup array sized by an override has no zero constructor
T15 A struct containing an atomic has no value constructor
T16 Equal creation-time array counts compare unequal across signedness and spelling
T17 Sharing a non-identifier override expression conflates distinct array types
T18 Automatic conversions omit the language-defined abstract modf result ranks
T20 The length of an abstract float is prematurely forced to f32
T21 A common f16 vector type depends on argument order in distance
T22 Variadic min/max reports a signature even when no common type exists
T23 Deduplicating candidates changes the reported index of the winner
T24 The implicit pointer mask for operand zero leaks to operand 32
T25 An implicit dereference cannot also perform an unrelated struct conversion
T26 Buffer views can turn a read-only pointer into a writable one
T27 Layout mistakes a named constant count for an override
T28 Bare handles are assigned a fictitious four-byte layout
T29 A scalar zero constructor for an abstract type has no WGSL spelling
T30 An inferred abstract array cannot be built from concrete boolean elements
```

### packages/typegpu/tests/internal/review-a.validation.test.ts

```text
V01 A back edge is mistaken for a second visit to a valid node
V02 Sparse lists bypass the required child category checks
V03 The validator accepts a statement in a raw hole the printer cannot fill
V04 An arbitrary interpolation sampling mode passes the data check
V05 A binding resolved from the side table bypasses numeric index validation
V08 A keyword is accepted verbatim as a struct member name
V09 Multiple members can declare the same name
V10 A uniform pointer may claim read_write access that the printer discards
V11 Storage buffers accept the texture-only write access mode
V12 Storage textures accept arbitrary strings as texel formats
V13 An expression can claim a different result type and erase the binding annotation
V14 The return type is unchecked against the enclosing function
V15 A declaration in a different function counts as an in-scope reference
V16 A local can be used before its declaration
V17 Break is accepted without a loop or switch
V18 Break-if is accepted before the end of continuing
V19 A return statement passes as a for-loop initializer
V20 Switch permits multiple default selectors
V21 A swizzle beyond the vector width passes validation
V22 The address of a vector component is accepted as a pointer
V23 A floating-point index passes as an integer subscript
V24 An assignment accepts a let declaration as its writable target
V25 Calls to a known function need not supply its parameters
V26 A workgroup size expression can be boolean
V27 Diagnostic directives can give conflicting severities for the same rule
V28 An override-sized array can escape the workgroup address space
V29 A runtime array can precede another member in a struct
V30 Multiple stage attributes make entry-point classification ambiguous
```

### packages/typegpu/tests/jsMath.test.ts

```text
Math works with detached methods
```

### packages/typegpu/tests/lazy.test.ts

```text
TgpuLazy allows access to value in tgsl functions through the .$ property 
TgpuLazy can return dynamic schemas, which can be used in function bodies
```

### packages/typegpu/tests/link.test.ts

```text
tgpu.link: outputs within the limits each pipeline fits alone rejects two layouts with one index that are used together later
tgpu.link: projections exposes records with identity and direct dependencies
tgpu.link: projections produces one complete module per pipeline, agreeing on names and bindings
tgpu.linker: catalogue commits a nested describe first, and the outer one finds its names
tgpu.linker: catalogue links each declaration once, with its direct dependencies
tgpu.linker: incremental linking keeps group numbers given earlier (V23)
tgpu.linker: incremental linking reserves later raw declarations in a single resolve and a link
tgpu.linker: incremental linking reserves names from nested raw declarations before generating their callers
tgpu.linker: incremental linking reserves template declarations before naming items and puts only the body in the tail
tgpu.linker: the rules together gives complete outputs of a linker that grew over time
tgpu.linker: the rules together includes a declaration whose name was asked for during generation
```

### packages/typegpu/tests/minification.test.ts

```text
minification whitespaces handles |
```

### packages/typegpu/tests/mutabilityTracking.test.ts

```text
mutability tracking d.ref and pointers resolves a referenced reference
mutability tracking d.ref and pointers resolves a struct with its prop referenced
mutability tracking d.ref and pointers resolves an array with its element referenced
mutability tracking d.ref and pointers resolves d.ref to a struct prop
mutability tracking d.ref and pointers resolves for..of on a referential array
mutability tracking d.ref and pointers resolves pointed variable
mutability tracking d.ref and pointers resolves tgpu.unroll() on a referential element
mutability tracking d.ref and pointers resolves the weird unroll case
mutability tracking resolves modified to var resolves conditionally reassigned primitive let
mutability tracking resolves modified to var resolves deeply nested struct modification
mutability tracking resolves modified to var resolves for loops
mutability tracking resolves modified to var resolves index-accessed reference const
```

### packages/typegpu/tests/numeric.test.ts

```text
TGSL bool throws when argument datatype is not numeric and boolean
TGSL bool throws when argument datatype is unknown
TGSL bool works with scalars
TGSL works for default constructors
```

### packages/typegpu/tests/pipeline-resolution.test.ts

```text
resolve can resolve a compute pipeline
resolve can resolve a render pipeline
```

### packages/typegpu/tests/ref.test.ts

```text
d.ref allows updating a number from another function
d.ref allows updating a struct property from another function
d.ref allows updating a vector component from another function
d.ref allows updating a whole struct from another function
d.ref dereferences a d.ref created from a non-ref value
d.ref fails when implicitly passing a non-ref value to a function expecting a pointer
d.ref fails when passing a reference of a value to a function expecting a pointer
d.ref fails when returning a ref
d.ref fails when taking a reference of a tgpu.const
d.ref fails when taking a reference of a value of unknown type
d.ref fails when taking a reference of an naturally ephemeral piece of tgpu.const
d.ref rejects passing d.ref created from non-refs directly into functions
d.ref turns an implicit pointer into an explicit one
```

### packages/typegpu/tests/renderPipeline.test.ts

```text
render pipeline behavior resolve automatically uses flat interpolation for inferred integer varyings
render pipeline behavior resolve does not flat interpolate integer vertex inputs or fragment outputs
render pipeline behavior resolve keeps explicit interpolation of integer varyings in shells
render pipeline behavior resolve keeps explicit interpolation when a vertex shell is paired with a shellless fragment
render pipeline behavior resolve resolves with correct locations when pairing up a vertex and a fragment function
render pipeline behavior resolve resolves with correct locations when pairing up a vertex and a fragment function with rawFn implementation
root.createRenderPipeline accepts entry functions with no attributes or varyings
root.createRenderPipeline concretizes data types
root.createRenderPipeline derefs implicit pointers in the vertex and fragment outputs
root.createRenderPipeline generates a struct that matches a shell-less vertex return value
root.createRenderPipeline generates a struct that matches the access pattern for shell-less fragments
root.createRenderPipeline generates a struct that matches the access pattern for shell-less fragments (only builtins)
root.createRenderPipeline generates a struct that matches vertex attributes
root.createRenderPipeline generates proper vertex layout for shell-less attributes
root.createRenderPipeline throws when using a prop that was not provided
```

### packages/typegpu/tests/resolve.test.ts

```text
tgpu resolve - nesting should allow for nested use of a linker
```

### packages/typegpu/tests/review-c1.control.test.ts

```text
F25 rejects nontrivial fallthrough even when pruning empties the selected case
F26 accepts a case with no fallthrough when both arms return
F27 skips unreachable statements in a case after folding a return
F28 skips unreachable statements after a pruned switch returns
F29 rejects duplicate runtime case selectors after constant folding
F30 rejects a value-returning function that falls off the end
F46 skips later case expressions after a known match
```

### packages/typegpu/tests/review-c1.entries.test.ts

```text
F31 drops a destructured builtin used only on a pruned path and its enable
F32 evaluates an auto-output read before a later field mutates it
F33 rejects new fields that would invalidate an earlier output constructor
F34 accepts a varying whose key is inherited from Object.prototype
F35 rejects two live parameters with the same builtin
F36 requires a position builtin even for nonempty vertex output
F37 rejects a zero workgroup dimension
F38 rejects a fourth workgroup dimension instead of silently dropping it
F42 preserves a user varying key containing a dollar sign between stages
F47 excludes a pruned vertex attribute from the pipeline buffer list
```

### packages/typegpu/tests/review-c1.evaluation.test.ts

```text
F01 keeps default initializer temporaries in the callee on a linker replay
F02 infers helper locals independently of the caller and the cache order
F03 preserves a left operand read before a hoisted call writes the same global
F04 rejects hoisting a repeated while condition into the loop preheader
F05 rejects hoisting a for condition that reads the loop index out of scope
F06 rejects unsupported **= instead of evaluating its index twice
F07 preserves the side effect in a discarded copy
F08 emits a void tail call as a statement
F41 rejects a void call as a default initializer
F45 evaluates the callee getter once when deciding whether a local owns a copy
```

### packages/typegpu/tests/review-c1.iteration.test.ts

```text
F17 unrolls all elements of a zero-initialized array
F18 snapshots scalars in an unrolled array literal before the first iteration
F19 reads an unrolled array element before the body changes it
F20 selects the iterable once even if the body changes the index
F21 accepts a switch-local break inside an unrolled loop
F22 unrolls an array reached through a pointer parameter
F23 rejects an in-place non-scalar copy instead of unrolling writes into its source
F24 checks side effects inside boxed unroll elements before duplicating them
F44 rejects a range whose final update would wrap and loop forever
```

### packages/typegpu/tests/review-c1.ownership.test.ts

```text
F09 allows an explicit copy of an argument in a typed return
F10 rejects returning a global reference through an implicit pointer
F11 keeps ownership of a copy selected by a known condition
F12 keeps a live alias on the old object across whole-variable reassignment
F13 aliases a pointer parameter without taking the address of a pointer
F14 destructures a multi-component vector swizzle
F15 lowers floating point increments without WGSL integer-only ++
F16 lowers a multi-component write without assigning to a WGSL swizzle
F39 destructures a struct through a pointer parameter
F40 rejects a second binding of a stored ref instead of emitting a pointer to a pointer
F43 rejects destructuring a component beyond the input vector width
F48 rejects returning the address of a function-local vector
```

### packages/typegpu/tests/review-c2.resources.test.ts

```text
R03 a layout used only by folded code takes no group in a pipeline (std.arrayLength)
R03 a layout used only by folded code takes no group in a resolve (std.isKnownAtComptime)
R04 a fixed buffer only inspected with std.typeOf takes no automatic binding
R04 an immediate only inspected with std.typeOf does not conflict with the one used
```

### packages/typegpu/tests/slot.test.ts

```text
tgpu.slot allows access to value in tgsl functions through the .$ property 
tgpu.slot allows comptime strings
tgpu.slot throws error when no default nor value provided
```

### packages/typegpu/tests/std/atomic.test.ts

```text
atomic std builtins loads workgroup values through refs and pointer parameters
```

### packages/typegpu/tests/std/bitcast.test.ts

```text
bitcast in shaders works for primitives
```

### packages/typegpu/tests/std/boolean/isCloseTo.test.ts

```text
isCloseTo does not duplicate any of its sides
```

### packages/typegpu/tests/std/bufferView.test.ts

```text
buffer views keeps views of read-only buffers read-only
buffer views packs differently typed data at runtime offsets
buffer views passes buffers only to parameters of the same or a smaller size
buffer views reads ragged records
buffer views reinterprets bytes as another type
buffer views views uniform buffers and pointer parameters
```

### packages/typegpu/tests/std/comptime.test.ts

```text
isKnownAtComptime returns false for the length of a runtime-sized array
isKnownAtComptime unrolls a loop over a fixed-size array, but keeps a loop for a runtime-sized one
```

### packages/typegpu/tests/std/copy.test.ts

```text
std.copy on the GPU cannot be used in d.ref
std.copy on the GPU produces a mutable result for const
std.copy on the GPU works for array element access
std.copy on the GPU works for arrays
```

### packages/typegpu/tests/std/range.test.ts

```text
on the GPU std.range - valid for of iterable
passed into comptime functions receives a range created from comptime-known expressions
passed into comptime functions receives a range created outside of the shader
passed into comptime functions receives the range as an array, along with its metadata
passed into comptime functions receives the underlying range when wrapped in tgpu.unroll
passed into comptime functions throws when an unrolled runtime-known iterable is passed in
```

### packages/typegpu/tests/std/transpose.test.ts

```text
std.transpose generates call to builtin transpose() function
```

### packages/typegpu/tests/std/typeOf.test.ts

```text
std.typeOf assigned to a variable throws
std.typeOf of UnknownData
std.typeOf of a scalar argument
std.typeOf of a struct
std.typeOf of an abstruct can be compared at comptime
std.typeOf of an abstruct of a field access returns the field type
```

### packages/typegpu/tests/struct.test.ts

```text
struct generates correct code when complex struct clone is used
struct resolves struct casts for entry IO
struct throws a descriptive error when it cannot resolve struct casts for entry IO
struct throws a descriptive error when resolving fails
struct uses the name given to a nested struct after its parent was resolved
```

### packages/typegpu/tests/switch.test.ts

```text
switch statement in 'use gpu' functions adds default to switches without a default
switch statement in 'use gpu' functions allows break in a block
switch statement in 'use gpu' functions allows comptime tests
switch statement in 'use gpu' functions allows const tests
switch statement in 'use gpu' functions allows continue
switch statement in 'use gpu' functions allows declarations in switch statements
switch statement in 'use gpu' functions allows empty fallthrough
switch statement in 'use gpu' functions allows empty fallthrough to default
switch statement in 'use gpu' functions allows non-comptime const tests
switch statement in 'use gpu' functions allows return
switch statement in 'use gpu' functions allows switch statements
switch statement in 'use gpu' functions allows weird order of cases
switch statement in 'use gpu' functions casts to i32 when discriminant is i32
switch statement in 'use gpu' functions casts to u32 when discriminant is u32
switch statement in 'use gpu' functions comptime pruning allows string values if pruned
switch statement in 'use gpu' functions comptime pruning does not cause variable clashes
switch statement in 'use gpu' functions comptime pruning does not prune default fallback
switch statement in 'use gpu' functions comptime pruning does not prune fallback
switch statement in 'use gpu' functions comptime pruning does not prune switch statement
switch statement in 'use gpu' functions comptime pruning does not prune when any of the values is not comptime-known
switch statement in 'use gpu' functions comptime pruning does not strip when a snippet used by raw code in the remaining case may break
switch statement in 'use gpu' functions comptime pruning does not strip when discriminant has side effects
switch statement in 'use gpu' functions comptime pruning does not strip when it should not strip
switch statement in 'use gpu' functions comptime pruning does not strip when raw code in the remaining case may break
switch statement in 'use gpu' functions comptime pruning strips the entire switch if 'break' is not present
switch statement in 'use gpu' functions comptime pruning strips the entire switch if 'break' is only as the last statement
switch statement in 'use gpu' functions correctly recognizes scopes
switch statement in 'use gpu' functions does not inline arrayOf index access
switch statement in 'use gpu' functions does not prune wrong breaks
switch statement in 'use gpu' functions handles empty switch statement
switch statement in 'use gpu' functions handles nested switch statement
```

### packages/typegpu/tests/swizzleAssignment.test.ts

```text
Swizzle assignment GPU allows for string indexed swizzle assignment
Swizzle assignment GPU allows for swizzle +=
Swizzle assignment GPU correctly infers origin of a non-assigned lhs swizzle
Swizzle assignment GPU disallows assignment to immutable vectors runtime
Swizzle assignment GPU disallows assignment to immutable vectors runtime-immutable-def
Swizzle assignment GPU disallows string injection
```

### packages/typegpu/tests/tgpuGenericFn.test.ts

```text
TgpuGenericFn - shellless callback wrapper allows .pipe to be called at comptime
TgpuGenericFn - shellless callback wrapper allows .with to be called at comptime
TgpuGenericFn - shellless callback wrapper allows for overloads
TgpuGenericFn - shellless callback wrapper can be passed into .createGuardedComputePipeline
TgpuGenericFn - shellless callback wrapper does not duplicate the same function
TgpuGenericFn - shellless callback wrapper generates one function even when .with is called multiple times with the same arguments
TgpuGenericFn - shellless callback wrapper generates only one definition when both original and wrapped function are used
TgpuGenericFn - shellless callback wrapper shellfull vs shellless
TgpuGenericFn - shellless callback wrapper supports .with for slot bindings on generic functions
```

### packages/typegpu/tests/tgsl/accessIndexOrigin.test.ts

```text
index access origin on arrays preserves array origin when indexed with a constant local-def
index access origin on arrays preserves array origin when indexed with a runtime index local-def
index access origin on matrix columns preserves matrix origin when indexed with a constant argument
index access origin on matrix columns preserves matrix origin when indexed with a constant local-def
index access origin on matrix columns preserves matrix origin when indexed with a constant mutable
index access origin on matrix columns preserves matrix origin when indexed with a constant private
index access origin on matrix columns preserves matrix origin when indexed with a constant readonly
index access origin on matrix columns preserves matrix origin when indexed with a constant uniform
index access origin on matrix columns preserves matrix origin when indexed with a constant workgroup
index access origin on matrix columns preserves matrix origin when indexed with a runtime index argument
index access origin on matrix columns preserves matrix origin when indexed with a runtime index local-def
index access origin on matrix columns preserves matrix origin when indexed with a runtime index mutable
index access origin on matrix columns preserves matrix origin when indexed with a runtime index private
index access origin on matrix columns preserves matrix origin when indexed with a runtime index readonly
index access origin on matrix columns preserves matrix origin when indexed with a runtime index uniform
index access origin on matrix columns preserves matrix origin when indexed with a runtime index workgroup
index access origin on vectors preserves vector origin when indexed with a constant local-def
index access origin on vectors preserves vector origin when indexed with a runtime index local-def
```

### packages/typegpu/tests/tgsl/argumentOrigin.test.ts

```text
function argument origin tracking should fail on mutation of destructured primitive arguments
```

### packages/typegpu/tests/tgsl/binaryLogicalOps.test.ts

```text
binaryLogicalOps operator && runtime operands handles boolean operands
binaryLogicalOps operator && runtime operands handles ref
binaryLogicalOps operator && runtime operands throws when both operands are not boolean
binaryLogicalOps operator || runtime operands handles boolean operands
binaryLogicalOps operator || runtime operands handles ref
binaryLogicalOps operator || runtime operands throws when both operands are not boolean
binaryLogicalOps relational runtime equality comparison handles boolean operands
binaryLogicalOps relational runtime handles numeric
binaryLogicalOps relational runtime throws when both operands are not numeric
binaryLogicalOps short-circuit evaluation inside condition throws when comptime-known rhs is not convertible to bool
binaryLogicalOps short-circuit evaluation inside condition throws when rhs cannot be converted to boolean
binaryLogicalOps short-circuit evaluation inside condition throws when rhs cannot be converted to boolean
binaryLogicalOps short-circuit evaluation outside condition operator && returns runtime rhs if lhs is true
binaryLogicalOps short-circuit evaluation outside condition operator || returns runtime rhs if lhs is false
```

### packages/typegpu/tests/tgsl/codeGen.test.ts

```text
codeGen vectors handles member access for local vectors
```

### packages/typegpu/tests/tgsl/comptime.test.ts

```text
comptime receives array expressions as plain arrays
comptime receives comptime-known matrix columns as an array of vectors
comptime receives nested array expressions with comptime-known elements
comptime throws when an array expression contains runtime-known elements
comptime throws when called with runtime-known values
comptime throws when infix operators on runtime-known values are passed in
comptime throws when runtime-known matrix columns are passed in
```

### packages/typegpu/tests/tgsl/consoleLog.test.ts

```text
WgslGenerator with console.log Generates an overload for a function used on both stages
WgslGenerator with console.log Ignores console.log in a fragment shader resolved without a pipeline
WgslGenerator with console.log Ignores console.logs in vertex shaders
WgslGenerator with console.log Parses a single console.log in a compute pipeline
WgslGenerator with console.log Parses a single console.log in a render pipeline
WgslGenerator with console.log Parses console.log in a stray function to a comment and warns
WgslGenerator with console.log Parses console.logs with more arguments in a compute pipeline
WgslGenerator with console.log Parses console.logs with nested arrays/structs pipeline
WgslGenerator with console.log Parses two console.logs in a compute pipeline
WgslGenerator with console.log Works for shellless entry functions
WgslGenerator with console.log works with detached methods
WgslGenerator with console.log works with implicit pointers
```

### packages/typegpu/tests/tgsl/conversion.test.ts

```text
convertToCommonType automatically converts on index access
convertToCommonType maps values requiring implicit casts and warns
convertToCommonType performs implicit casts and warns
convertToCommonType returns undefined if any type is UnknownData
convertToCommonType throws on missing property
```

### packages/typegpu/tests/tgsl/entryFnParamPruning.test.ts

```text
entry function parameter pruning prunes subgroup builtins from compute header when subgroups is disabled
```

### packages/typegpu/tests/tgsl/handleAliases.test.ts

```text
handle aliases aliases a fixed sampler and a fixed texture view
handle aliases aliases a handle const used multiple times
handle aliases aliases both texture and sampler used in textureSample
```

### packages/typegpu/tests/tgsl/infixOperators.test.ts

```text
WgslGenerator correctly casts types
WgslGenerator resolves mul infix operator on a function return value
WgslGenerator resolves mul infix operator on a runtime variable
WgslGenerator resolves mul infix operator on a struct property
WgslGenerator resolves mul infix operator on external
WgslGenerator resolves mul infix operator on uniform vector
```

### packages/typegpu/tests/tgsl/letDeclaration.test.ts

```text
let declarations concretizes an abstract int to i32
let declarations initializes a local definition with a scalar value
```

### packages/typegpu/tests/tgsl/memberAccess.test.ts

```text
Member Access derefs access to local variables with proper address space
Member Access derefs access to storage with proper address space
Member Access should access member properties of variables
```

### packages/typegpu/tests/tgsl/multiplication.test.ts

```text
multiplying i32 with a float literal should implicitly convert to an f32
multiplying u32 with a float literal should implicitly convert to an f32
multiplying u32 with an i32 should implicitly convert to an i32
```

### packages/typegpu/tests/tgsl/nameClashes.test.ts

```text
duplicate names across function scopes
should allow duplicate name after block end
should differentiate parameter names from existing declarations
should give declarations new names if they clash with a name in a function scope the declaration is meant to be referenced in
should give different names to global declaration accessed inside nested function and argument of wrapping function
should give different names to global declaration accessed inside nested function and local variable of wrapping function
should give new global declarations a unique name if it would clash with a parameter name
should give new names to functions that collide with predeclared types
should give variables new names if they clash with a global declaration already used in the scope
should give variables new names if they collide with predeclared types
```

### packages/typegpu/tests/tgsl/operatorOverloads.test.ts

```text
+= refOfVec3f
vec3f() %
vec3f() *
vec3f() +
vec3f() -
vec3f() /
```

### packages/typegpu/tests/tgsl/shellless.test.ts

```text
shellless allows d.ref as optional type
shellless allows default parameters capturing
shellless binds a memory-backed default param value with `argument` origin
shellless can be resolved directly if every parameter has a default value
shellless can call function as the default param value
shellless can omit parameter in the middle
shellless declares default values of omitted parameters at the top of the function body
shellless declares omitted non-scalar parameters as immutable
shellless declares runtime default values in the function body
shellless does not allow reassigning omitted parameters, just like passed ones
shellless does not treat default values as comptime-known
shellless errors when a texture is assigned to a default param value
shellless folds comparisons of runtime values against undefined
shellless generates private pointer params when passing a private variable ref to a function
shellless generates uniform pointer params when passing a fixed uniform ref to a function
shellless handles fully abstract cases
shellless handles refs and generates pointer arguments for them
shellless is callable from shelled function
shellless is generic based on arguments
shellless should cache shellless implementations across the requests of a linker
shellless supports default values referencing other parameters
shellless treats externals holding undefined like undefined
shellless treats omitted optional parameters as comptime-known undefined
shellless treats undefined arguments as omitted
```

### packages/typegpu/tests/tgsl/sideEffects.test.ts

```text
code without side-effects bound texture access
code without side-effects external texture access
code without side-effects fixed texture access
code without side-effects sampler access
```

### packages/typegpu/tests/tgsl/ternaryOperator.test.ts

```text
ternary operator should generate select() for runtime condition with function params
ternary operator should generate select() when branches are vector constructors
ternary operator should generate select() when branches contain side-effect free array indexing
ternary operator should handle bit shift in branch with function param
ternary operator should handle buffer layout access in ternary branches
ternary operator should handle const array indexing in branches
ternary operator should handle nested runtime ternaries
ternary operator should handle subtraction in branches with function params
ternary operator should resolve nested operators
ternary operator should resolve to one of the branches
ternary operator should throw when condition cannot be converted to bool
```

### packages/typegpu/tests/tgsl/typeInference.test.ts

```text
wgsl generator js type inference coerces argument to a struct
wgsl generator js type inference coerces structs
wgsl generator js type inference enforces length of array literal when expecting a specific array type
wgsl generator js type inference infers correct numeric array type
wgsl generator js type inference is generic over number of arguments
wgsl generator js type inference throws when creating an empty untyped array
wgsl generator js type inference throws when no info about what to coerce to
wgsl generator type inference coerces argument to a struct
wgsl generator type inference converts float to int implicitly with a warning
wgsl generator type inference does not suggest wrapping a string with a schema
wgsl generator type inference does not suggest wrapping null with a schema
wgsl generator type inference enforces length of array literal when expecting a specific array type
wgsl generator type inference infers correct numeric array type
wgsl generator type inference rejects bare undefined because it has no WGSL type
wgsl generator type inference throws when for condition is not boolean
wgsl generator type inference throws when if condition is not boolean
wgsl generator type inference throws when returning a value from void function
wgsl generator type inference throws when returning an unconvertible value
wgsl generator type inference throws when while condition is not boolean
```

### packages/typegpu/tests/tgsl/wgslGenerator.test.ts

```text
WgslGenerator block externals are injected correctly
WgslGenerator block externals are respected in nested blocks
WgslGenerator block externals do not override identifiers
WgslGenerator calculates pow at comptime when possible
WgslGenerator casts unsigned integer bases before lowering odd powers
WgslGenerator computed object properties resolves builtin and inferred AutoStruct keys
WgslGenerator computed object properties throws a descriptive error when an AutoStruct property has a value of unknown type
WgslGenerator creates correct code for "for ... of ..." nested statements
WgslGenerator creates correct code for "for ... of ..." nested statements that use the same variable name
WgslGenerator creates correct code for "for ... of ..." statement using array function argument
WgslGenerator creates correct code for "for ... of ..." statement using array of non-primitives
WgslGenerator creates correct code for "for ... of ..." statement using runtime size array
WgslGenerator creates correct code for "for ... of ..." statements using lazy and comptime iterables
WgslGenerator creates correct code for "for ... of ..." statements using pointer iterables
WgslGenerator creates correct code for "for ... of ..." statements using vector iterables
WgslGenerator declares a runtime-indexed constant as let constant-immutable-def matrix column
WgslGenerator declares a runtime-indexed constant as let constant-immutable-def vector
WgslGenerator generates correct code for array expressions
WgslGenerator generates correct code for array expressions with lazy elements
WgslGenerator generates correct code for array expressions with struct elements
WgslGenerator generates correct code for complex array expressions
WgslGenerator generates correct code for conditional with else
WgslGenerator generates correct code for conditionals block
WgslGenerator generates correct code for pointer value assignment
WgslGenerator generates correct code for while loops with single statements
WgslGenerator generates correct code when accessing matrix elements through .columns
WgslGenerator generates correct resources for nested struct with atomics in a complex expression
WgslGenerator handles "for ... of ..." internal index variable when "i" is the buffer returned from accessor
WgslGenerator handles "for ... of ..." internal index variable when "i" is the buffer used later
WgslGenerator handles "for ... of ..." internal index variable when "i" is the loop variable
WgslGenerator handles "for ... of ..." internal index variable when "i" is used by user
WgslGenerator handles "for ... of ..." over `std.range`
WgslGenerator handles unary operator ! and respects its precedence
WgslGenerator handles unary operator ! chain
WgslGenerator handles unary operator ! works with boolean runtime-known operand
WgslGenerator handles unary operator - throws on unsigned integer vector operands passed to std.neg
WgslGenerator keeps negative bases out of pow for integer powers written with **
WgslGenerator parses correctly "for ... of ..." statements
WgslGenerator prunes comptime if/else
WgslGenerator prunes comptime if/else without blocks
WgslGenerator renames "for ... of ..." loop variable name when it is not correct in WGSL
WgslGenerator renames items that would result in invalid WGSL
WgslGenerator renames parameters that would result in invalid WGSL
WgslGenerator resolves when accessing matrix elements through .columns
WgslGenerator throws a descriptive error when returning a reference
WgslGenerator throws a readable error when encountering NaN or Infinity
WgslGenerator throws an error with inner datatype when assigning an explicit pointer type
WgslGenerator throws error when incorrectly initializing function
WgslGenerator throws error when initializing translate4 function
WgslGenerator throws error when initializing vec4f with an array
WgslGenerator throws when if statement condition is not convertible to bool
WgslGenerator unrolls a descending range ending at zero
WgslGenerator warns when an excess property with side effects is omitted
WgslGenerator warns when struct constructor reorders properties with side effects
```

### packages/typegpu/tests/tgslFn.test.ts

```text
TGSL tgpu.fn function allows accessing the output struct as second argument in fragmentFn
TGSL tgpu.fn function allows destructuring any struct argument
TGSL tgpu.fn function allows destructuring the input argument in fragmentFn
TGSL tgpu.fn function allows destructuring the input struct argument
TGSL tgpu.fn function correctly coerces type of destructured aliased input arguments
TGSL tgpu.fn function resolves a function with a pointer parameter
TGSL tgpu.fn function resolves fragmentFn
TGSL tgpu.fn function resolves its header based on the shell, not AST, allowing passing function accepting a subset of arguments
TGSL tgpu.fn function resolves its header based on the shell, not AST, allowing passing function with no arguments
TGSL tgpu.fn function resolves linear compute builtins
tgsl fn when using plugin allows .with to be called at comptime
tgsl fn when using plugin can be invoked for a constant with "use gpu" directive
tgsl fn when using plugin can be invoked for inline function with no directive
tgsl fn when using plugin can reference function defined below
tgsl fn when using plugin does not accidentally shadow std
tgsl fn when using plugin does not name externals that shouldn't be named
tgsl fn when using plugin names used externals
tgsl fn when using plugin names used nested externals
tgsl fn when using plugin throws when it detects a cyclic dependency (when using lazy)
tgsl fn when using plugin throws when it detects simple recursion
```

### packages/typegpu/tests/unroll.test.ts

```text
tgpu.unroll allows for emulating dynamic dispatch
tgpu.unroll called inside the gpu function but outside of forOf returns passed iterable
tgpu.unroll can be conditionally applied
tgpu.unroll indexes an entry function's input with unrolled keys
tgpu.unroll stops generating blocks when an early return is encountered
tgpu.unroll unrolls a range
tgpu.unroll unrolls array expression of complex types
tgpu.unroll unrolls array expression of pointers
tgpu.unroll unrolls array expression of primitives
tgpu.unroll unrolls array expression of struct field names - (complex)
tgpu.unroll unrolls array expression of struct field names - (simple)
tgpu.unroll unrolls buffer iterable
tgpu.unroll unrolls correctly when loop variable is overridden
tgpu.unroll unrolls correctly when loop variable is overriding
tgpu.unroll unrolls ephemeral vector - (instance)
tgpu.unroll unrolls ephemeral vector - (string)
tgpu.unroll unrolls external comptime iterable
tgpu.unroll unrolls external comptime iterable of vectors
tgpu.unroll unrolls named iterable of complex types
tgpu.unroll unrolls named iterable of primitives
tgpu.unroll unrolls named iterable of vectors
tgpu.unroll unrolls tgpu.const arrays
tgpu.unroll unrolls when `continue` or `break` is used in nested loop
```

### packages/typegpu/tests/variable.test.ts

```text
tgpu.privateVar|tgpu.workgroupVar allows accessing variables in TGSL through .$
tgpu.privateVar|tgpu.workgroupVar should inject variable declaration when used in functions
tgpu.privateVar|tgpu.workgroupVar should properly resolve variables
```

### packages/typegpu/tests/wgslBuffer.test.ts

```text
d.buffer allows buffers only in storage, uniform and workgroup variables
d.buffer does not shadow the buffer view built-ins
d.buffer needs f16 for sizes that are not a multiple of 4
d.buffer resolves to the WGSL buffer type
```

## Before only


### packages/typegpu/tests/review-c2.pipeline.test.ts

```text
R05 (pre-existing) vertex buffer locations agree with the shader when one input pins a location
```

### packages/typegpu/tests/review-c2.raw.test.ts

```text
R01 a raw snippet that spells a local of the calling function keeps referring to it
R01 a raw snippet that spells a parameter of the calling function keeps referring to it
R02 a raw header that disagrees with the shell names the texture type in the error
```

