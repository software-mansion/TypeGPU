# WGSIR

WGSIR is an intermediate representation that the shader generator outputs, and that gets flattened into WGSL afterwards. Splitting generation this way should allow:

- a much cleaner `@typegpu/gl`,
- more generation targets (optimized JS, WASM),
- introspection from the user's side (once the IR stops being internal and is user-facing),
- optimizations implemented as passes over the IR.

The IR lives in `src/wgsir/index.ts`. The kind table, generic walkers and the validator live in `src/wgsir/meta.ts`.

## Decisions so far

### Nodes are tuples, kinds are numbers

A node is either a bare number (a node without parameters, like `f32` or `sampler`), or a readonly tuple whose first element is the node's kind (e.g. `[vec3Kind, f32]`).

Kinds are plain numbers rather than string literals. This was benchmarked on a synthetic IR before committing to it:

- `switch` dispatch over node kinds was ~20% faster with numbers in V8.
- Number kinds can be checked with ranges. `isMatrixType` as a range check was ~3x faster than a 9-way `===` chain, which is why related kinds are kept contiguous and in order (there are comments next to each such group).
- Minified + brotli'd output was 20-25% smaller with rolldown and rollup+terser, which inline the constants. esbuild only inlines them when the module defining them is imported directly, not through an `export * as` re-export, so internal code should import `src/wgsir/index.ts` directly. A `#wgsir` subpath import was considered and dropped: it would require bundlers and test runners to support `imports`, and inside the monorepo the built `dist` would resolve it to the source.
- Allocating nodes cost the same either way.

Kinds are grouped into blocks of 32 under a tag: types live in `TAG_TYPE` (256-511), attributes in `TAG_ATTRIBUTE` (512-767), expressions in `TAG_EXPR` (768-1023), statements in `TAG_STMT` (1024-1279), and module-scope declarations and directives in `TAG_DECL` (1280-1535).

Operands that are WGSL tokens (address spaces, access modes, texel formats, builtin names, interpolation types) are kept as strings in their WGSL spelling. They appear once per node, so the benefits above don't really apply to them.

### Schemas expose their node under `'~wgsir'`

Every TypeGPU schema with a WGSL representation carries its type node under the `'~wgsir'` key, readable through `wgsir.nodeOf(schema)`. The key is intentionally left out of the public schema types.

Schemas that only depend on scalars (scalars, vectors, matrices, textures, samplers, buffers) get a plain property. Schemas that depend on other schemas (structs, arrays, atomics, pointers, decorated schemas, loose schemas) get a non-enumerable getter that computes the node on first access and caches it. Computing it lazily means struct names have usually been assigned by then, and caching it means each struct has exactly one node.

Loose schemas get the node of the WGSL type they resolve to (an `unstruct` is a struct, a `disarray` is an array, `unorm8x4` is `vec4<f32>`).

Vector and matrix schemas take their nodes from `vecOf` and `matOf` (`src/wgsir/typeNodes.ts`), and so does the generator when it computes a vector type (a swizzle, a matrix column). Each vector or matrix type is one node, so `nodeOf(d.vec3f)` and the type of `v.xyz` are identical, and an inline `===` settles most type comparisons. The module is separate from the type rules (`typing.ts`), so a schema-only bundle doesn't pull them in.

### Attributes belong to whatever holds a type

There is no "decorated" type in the IR. Attributes aren't part of a type in WGSL, so a decorated schema has the node of its inner type, and its attributes are attached to whatever holds it instead. For now that's struct members (`[name, type, attributes]`), and function parameters and return types will get the same treatment down the road.

### Struct names are hints

Struct nodes are `[structKind, nameHint, members]`. Just like for TypeGPU structs, the name is only a suggestion. Members typed as a struct reference that struct's node directly, and the flattening process replaces each distinct struct node with a unique name of its choosing (ideally based on `nameHint`).

The name hint is read once, when the struct's node is first computed, and the node is cached from then on. Naming a struct after anything has read its node (directly, or through a schema that contains it) doesn't update the hint, including in the nodes of schemas that contain it:

```ts
// An inline struct isn't auto-named
const Particles = d.arrayOf(d.struct({ pos: d.vec3f }), 16);
wgsir.nodeOf(Particles); // also computes, and caches, the node of the struct
Particles.elementType.$name('Particle'); // too late, the hint stays `undefined`
```

Likewise, the members are read once from the props object passed to `d.struct`, so mutating that object afterwards doesn't update the node. Auto-naming happens right where a struct is defined, so in practice only structs named manually after their node was read are affected.

### External names

```ts
// e.g. [externalNameKind, 'LightSource']
export type ExternalNameNode = readonly [typeof externalNameKind, identifier: string];
```

An external name references a definition outside of the IR by its identifier, e.g. a struct or a function declared in raw WGSL that the user brings along. The IR doesn't need to know what's behind it. It's valid in type positions, and down the road anywhere else a definition can be referenced (like calling an already declared function).

Unlike struct names, which are generated, an external name is fixed. Before generating any names, the naming process walks the IR and collects every external name as reserved, so generated names avoid them (a struct hinted as `LightSource` would become `LightSource_1` when an external `LightSource` exists). The same reserved set is a natural place for WGSL keywords, reserved words and builtin function names.

External names are compared by identifier, while struct nodes are compared by node identity. Passes that deduplicate definitions have to handle both.

### Intrinsic types

```ts
// e.g. [intrinsicTypeKind, [structKind, '__frexp_result_f32', [...]]]
export type IntrinsicTypeNode = readonly [typeof intrinsicTypeKind, inner: TypeNode];
```

An intrinsic type node wraps another type, and all it does is signal that the wrapped type is part of the language, so its declaration must never be emitted. The wrapped node carries the full type information, so consumers of the IR (the shader generator, passes, etc.) can type e.g. `r.fract` without any knowledge of their own.

In TypeGPU, these are the `abstruct` schemas for the result structs of `frexp`, `modf` and `atomicCompareExchangeWeak`. They take the type's name in the WGSL spec (e.g. `'__frexp_result_vec2_f32'`, or `'__atomic_compare_exchange_result<i32>'` for the one the spec defines as generic), which becomes the wrapped struct's name hint. Their nodes are computed lazily and cached like other struct nodes.

WGSL doesn't allow these particular types to be spelled out either, so the flattener relies on type inference wherever one would appear (`let r = frexp(x);` with no type annotation), and should throw if it has to spell one out.

### `void`

`voidType` is a bare node for the return type of functions that don't return anything. It isn't a WGSL type, the flattener omits it from function signatures. `d.Void` carries it.

### Schemas without a node

`d.u16` only exists for index buffers and has no WGSL type, so it has no node. `AutoStruct` has no node either, since its members keep being added while a shader is generated. Reading a node early would freeze its member list (`completeStruct` caches itself).

### Types during generation

Two things exist only while the generator runs, and `assertValidNode` rejects both, so no flattener sees them:

- `unknownType` is the type of something whose type isn't known (yet), e.g. a JS value that never reaches the shader. No type rule accepts it.
- An open struct (`openStruct`, `addMember`, `closeStruct` in `typeNodes.ts`) is a struct whose members are still being found, like the inputs of an entry function, known once its body is generated. Structs compare by identity, so expressions can hold the node before it's complete. Only the producer adds members, and it closes the struct before anything outside generation (a flattener, a memo) sees it.

A WGSL struct needs at least one member, so an empty struct doesn't validate either.

## The whole language

Everything below was specified from the WGSL grammar (the grammar summary of the spec), not from what the generator happens to emit. Every kind's doc comment in `index.ts` names the production it covers and gives an example. Parts of the grammar that don't have a kind are covered on purpose:

- Parentheses don't exist. The printer adds them from operator precedence.
- Empty statements (`;`) don't exist.
- A grammar production with two spellings of one thing gets one node. `enable f16, clip_distances;` is two `enableKind` nodes, `case 1, default:` is a case clause with `isDefault`, `var<storage>` always carries its access mode, `@workgroup_size(64)` is `[workgroupSizeKind, 64, 1, 1]`, and `default:` and `case default:` are the same clause.
- Attributes on loop and switch bodies (`loop @diagnostic(...) {`) aren't representable. `@diagnostic` is the only attribute allowed there, and putting it on the statement instead covers the body too.
- `@const` is only for declaring builtin functions, so user code never has it.

### No formatting flags

The IR describes what the code means, never how it was spelled. If a node had two historical spellings (`-sin(a)` and `-(sin(a))`, `&x` and `(&x)`), the IR has one and the printer picks the spelling. There's no blank line statement and no compact signature flag either. Output is allowed to change once, so nothing has to reproduce an old spelling byte for byte.

### Expressions

Every expression is `[kind, type, ...operands]`, so `typeOf(expr) === expr[1]` holds for all of them, references included. The type is never left to inference: `vec2(1, 2)` is `[constructKind, [vec2Kind, abstractInt], [...]]`. To make that possible, vector and matrix types always carry a component type, which can be abstract. There's no vector or matrix node without one.

Type equality (`typesEqual` in `typing.ts`) is structural, except that structs are nominal (node identity), intrinsic structs compare by their spec name, and external names by identifier. Array counts follow WGSL's array type equality: counts known at shader creation compare by value (`array<f32, 4>`, `array<f32, 4u>` and `array<f32, 2 + 2>` are one type), an override count is the same only as the same override (two `array<f32, n>` are one type), and any other override-expression makes a new type wherever it's written (`array<f32, n * 2>` written twice is two types, even when the nodes share the count expression). One array node is always equal to itself.

### Type rules

`typing.ts` has two layers, and one doesn't call into the other's conversions:

- The WGSL rules say what type WGSL gives an expression, or that it's ill-typed: `typesEqual`, `autoConversion` (WGSL's feasible automatic conversions, the same as `conversion(src, dest, false)`), `concretize`, `isConstructible`, `constantInt`, `evaluationStage`, `unarySignature`, `binarySignature`, `constructorSignature` and the access queries. The validator and the parser use only these.
- The TypeGPU calls say which conversions TypeGPU inserts that the user didn't write (scalar casts, references, implicit pointers, struct casts, splatted shift amounts): `conversion(src, dest, true)`, `bestConversion`, `unify`, `addSignature` and the other operator and std families, `castConstructorSignature`. The generator uses these. The operator and constructor ones end by passing their argument types through the WGSL rule, so what they return is well-typed WGSL.

Some WGSL rules depend on when a value is known: an abstract left side of `<<` stays abstract only in a const-expression, and a const declaration needs a const-expression. `evaluationStage` gives the stage from the IR alone (literals and `const` references at shader creation, overrides at pipeline creation, everything else at runtime). Raw code and external values with a concrete type can't be told apart, so they are `STAGE_UNKNOWN`, and rules that depend on the stage accept both readings.

Operands are evaluated in tuple order, which is left to right. A generator that needs a different order (e.g. a struct built from a JS object whose keys aren't in member order, where the arguments have side effects) hoists the operands into `let`s first. Every target then gets the right order without doing anything.

`unaryKind` covers `-`, `!`, `~`, and also `&` and `*`, since the grammar has them as unary operators too. `exprStmtKind` covers both a call statement (`f(x);`) and a phony assignment (`_ = e;`), since both evaluate an expression and drop its value.

### Literals

```ts
// e.g. [literalKind, f32, 1.5], [literalKind, abstractInt, 9007199254740993n]
export type LiteralNode = readonly [typeof literalKind, type: TypeNode, value: number | bigint | boolean];
```

A JS number holds every f64 exactly, so every float literal fits in one, and so does every i32 and u32. An `abstractInt` is a 64-bit integer, so values outside the safe integer range are bigints. Each value has exactly one form: an abstract int is a bigint only when it doesn't fit a safe number. Code doing arithmetic on literals has to check for bigints, and a target that can't handle them throws instead of rounding. Negative values are literals too (the parser folds a minus applied directly to a literal), so `-1` has one form.

### Expression arguments

WGSL takes an expression wherever an attribute takes a number (`@location(LOC)`, `@workgroup_size(BLOCK, 1)`), and an array count can be an override (`array<f32, capacity>`). These slots hold a plain number when the value was spelled as one, and an expression node otherwise. Expressions are always tuples, so a number in one of these slots is never confused with a bare-number node.

### Declarations are referenced by identity

A reference to a value is the node of its declaration, used in expression position. Value declarations (`paramKind`, `overrideKind`, `globalVarKind`, `globalConstKind`, `letKind`, `varKind`, `constKind`) are therefore expressions, and they sit at the end of the expression block. Local declarations are also statements, and the statement kinds start right after them. That makes both `isExpr` and `isStmt` a single range check.

Calls hold the function's declaration node (or an external name). Struct types are declarations discovered through type positions. An alias is only ever a module root, because type positions hold the aliased type.

Raw declarations spell their own name as the bare node `rawSelf` instead of containing themselves, so the IR has no cycles.

### Raw code carries its language

`rawExprKind`, `rawStmtKind` and `rawDeclKind` carry a language tag (`'wgsl'` or `'glsl'`). Only a target for that language can print them, every other consumer has to parse them first. Without the tag, a GLSL target has to guess whether text from `@typegpu/three` is GLSL or WGSL from `tgpu.fn`.

### The module

```ts
export interface Module {
  readonly directives: readonly DirectiveNode[]; // enable, requires, diagnostic
  readonly roots: readonly RootNode[];
  readonly bindings?: ReadonlyMap<GroupAttributeNode | BindingAttributeNode, number>;
}
```

Roots are what was asked for, in order. Everything else is discovered by following references. The `diagnostic` directive reuses the `@diagnostic` attribute node, because both are a `diagnostic_control`.

Facts that belong to one resolve are never written into nodes. Declarations are memoized and reused by later resolves, so a bind group number patched into a shared `@group` node by one resolve would be read by the next. `@group` and `@binding` without an index get theirs from `Module.bindings`, keyed by the attribute node.

### The kind table

`meta.ts` describes every kind with one character per tuple position: `_` for data, lowercase for one child (`t` type, `e` expression, `s` statement, `b` block, ...), uppercase for a list of children. On top of it, `forEachChild` visits children in tuple order, `mapChildren` replaces them copy-on-write (returning the same node when nothing changed), and `assertValidNode` / `assertValidModule` check IR for tests and DEV.

The table is typed as `Record<Kind, string>`, where `Kind` is derived from the numeric exports of `index.ts`. A new kind without an entry is a type error, and a test checks the same at runtime. Walkers only look at the case of a character and at four special ones (`_`, `v`, `R` raw parts, `M` struct members), so most of the table is there for the validator.

Nothing on the resolve path imports `meta.ts` yet. The flattener walks with `forEachChild`, so the table will be on that path once `tgpu.resolve` flattens IR. A walker costs about 2 kB minified (0.8 kB brotli).

### Validation

`assertValidNode` is the cheap check, and it works on any node: kinds, slot categories, required children, holes in lists, data (operators, literal ranges, address spaces and the access modes each one allows, texel formats, interpolation, member names), cycles, generation-only nodes, and the rules one node can check alone (one `default` per switch, the statements a `for` header takes, `break if` last in `continuing`, one stage per function, a runtime-sized array only as the last member). It doesn't look at scope or types, since a node can be checked before the declarations it refers to exist.

`assertValidModule` checks a finished module on top of that: every local and parameter is used inside its function, after its declaration and in its block, and declared once. The type at index 1 of every operator, constructor, access and call is what the WGSL rules give. Initializers, assignments, arguments and returns convert to their destination. The left side of an assignment is a writable reference, `&` doesn't take a vector component, and const-expressions are where WGSL needs them. `break`, `continue`, `break if` and `return` are only where WGSL allows them. Module rules: bindings have a non-negative integer index, resources have both `@group` and `@binding`, address spaces fit their types (override-sized arrays only in workgroup memory), entry points have a valid `@workgroup_size`, and diagnostic directives don't conflict. It walks without recursion across declarations, so a long chain of calls doesn't overflow the stack.

It doesn't check what the IR can't tell: the result types of builtin function calls (the IR has no table of builtin overloads), anything in raw code or behind external names, the value of a `const_assert`, and the behavior and uniformity analyses (that a function with a return type returns on every path, that `discard` is only reached from a fragment shader).

Nothing on a production path calls either function. `package.json` has `"sideEffects": false` and every top-level value in the validator is a literal or marked pure, so a bundle with only `forEachChild` and `mapChildren` doesn't contain any of it (checked with esbuild and rolldown). `assertValidModule` is about 35 kB minified (11 kB brotli) with the type rules and the WGSL word lists it uses, `assertValidNode` alone about 13 kB (4.5 kB brotli).

### Source references live in a side table

```ts
withSource(node, { label: 'main' });
sourceOf(node); // { label: 'main' }
```

A source reference doesn't need a slot. A trailing slot would cost memory on every node of a producer that never sets it, couldn't exist on bare-number nodes, and every walker would have to know about it. A `WeakMap` costs nothing until something is recorded, and is only read when an error is raised. They live in `src/wgsir/source.ts`, and `mapChildren` carries the reference over to the copy.

### Entry-point inputs and outputs

`entryPointOf(fn)` (in `src/wgsir/entryIo.ts`) returns the stage, inputs and outputs of an entry function as a flat list: the type, the IO attributes, the parameter it arrives through, and the struct member if it's one. Targets that lower stages (GLSL `in`/`out` variables, CPU harnesses) read that instead of digging through struct member attributes themselves. It's derived from the function node and cached, so the IR keeps one source of truth.

### Flattening

`src/wgsir/flatten/shared.ts` is the part every target shares: it finds the declarations, orders them (dependencies first, a stable sort by hint among ordinary roots), names them and stages everything in a `FlattenState` layer that's committed only when the whole call succeeded. A linker keeps one state across calls, so a later call only prints what's new. `wgsl.ts` is the WGSL printer on top of it. A target is `{ languageKey, flatten(module, state) }`.

- **Enables come from content.** The flattener derives `f16`, `clip_distances`, `primitive_index`, `dual_source_blending` and `subgroups` from the types, builtins and builtin calls it prints, and reports them per declaration. Producers only put what can't be derived (e.g. enables a raw snippet needs) in `Module.directives`. Each directive is printed once per state.
- **Expression statements.** A call to a function that returns nothing, a user function without `@must_use`, or an atomic read-modify-write builtin prints bare (`atomicAdd(&x, 1u);`). Everything else prints as `_ = e;`.
- **Negative literals.** The smallest i32 prints as `i32(-2147483648)` and the smallest AbstractInt as `(-9223372036854775807 - 1)`, since the positive half of either is out of range. A minus in front of a negative operand gets parentheses (`-(-5i)`, `x - -5i` keeps its space).
- **Bindings.** `Module.bindings` needs an entry for every distinct `@group` and `@binding` node without an index. Sharing one node per group is allowed but not required, and an index written into the node wins over the table.
- **Types that can't be spelled** (`__frexp_result_f32`, abstract types) are never printed. The flattener throws, naming the source reference, when one would have to be.
