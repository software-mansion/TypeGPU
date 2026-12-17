# WGSIR

WGSIR is an intermediate representation that the shader generator outputs, and that gets flattened into WGSL afterwards. Splitting generation this way should allow:

- a much cleaner `@typegpu/gl`,
- more generation targets (optimized JS, WASM),
- introspection from the user's side (once the IR stops being internal and is user-facing),
- optimizations implemented as passes over the IR.

The IR lives in `src/wgsir/index.ts`. The kind table, generic walkers and the validator live in `src/wgsir/meta.ts`. How TypeGPU generates it (values, facts on bindings, typed calls, the memo and its effects, module assembly, targets) is in `docs/ir-generation.md`.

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

The node's name hint is read once, when the struct's node is first computed, and the node is cached from then on. Naming a struct after anything has read its node (directly, or through a schema that contains it) doesn't update the hint, including in the nodes of schemas that contain it:

```ts
// An inline struct isn't auto-named
const Particles = d.arrayOf(d.struct({ pos: d.vec3f }), 16);
wgsir.nodeOf(Particles); // also computes, and caches, the node of the struct
Particles.elementType.$name('Particle'); // too late, the hint stays `undefined`
```

At module assembly, generation reads the current names of structs reachable through `schemaReadProbe`. It records changes in `Module.structNames`, keyed by the original struct node. The shared flattener uses these hints for root order and naming. Renaming a schema leaves already assembled modules and memoized nodes untouched.

The members are read once from the props object passed to `d.struct`, so mutating that object afterwards doesn't update the node. Auto-naming happens right where a struct is defined, so in practice only structs named manually after their node was read are affected.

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
- A block can have a trailing list of attributes, as can the body of a switch. This keeps `loop @diagnostic(...) {` distinct from an attribute on the entire loop. The scope matters for the selector of a switch and for a `continuing` block ending in `break if`.
- `@const` is only for declaring builtin functions, so user code never has it.

### No formatting flags

The IR describes what the code means, never how it was spelled. If a node had two historical spellings (`-sin(a)` and `-(sin(a))`, `&x` and `(&x)`), the IR has one and the printer picks the spelling. There's no blank line statement and no compact signature flag either. Output is allowed to change once, so nothing has to reproduce an old spelling byte for byte.

### Expressions

Every expression is `[kind, type, ...operands]`, so `typeOf(expr) === expr[1]` holds for all of them, references included. In a closed module the type is never left to inference. `vec2(1, 2)` is `[constructKind, [vec2Kind, abstractInt], [...]]`. To make that possible, vector and matrix types always carry a component type, which can be abstract. There's no vector or matrix node without one.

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

WGSL takes an expression wherever an attribute takes a number (`@location(LOC)`, `@workgroup_size(BLOCK, 1)`), an array count can be an override (`array<f32, capacity>`), and a buffer can have a symbolic byte size (`buffer<N * 2>`). These slots hold a plain number for an unsuffixed non-negative integer in the safe range, and an expression node otherwise. Expressions are always tuples, so a number in one of these slots is never confused with a bare-number node.

### Declarations are referenced by identity

A reference to a value is the node of its declaration, used in expression position. Value declarations (`paramKind`, `overrideKind`, `globalVarKind`, `globalConstKind`, `letKind`, `varKind`, `constKind`) are therefore expressions, and they sit at the end of the expression block. Local declarations are also statements, and the statement kinds start right after them. That makes both `isExpr` and `isStmt` a single range check.

Calls hold the function's declaration node (or an external name). Struct types are declarations discovered through type positions. An alias is only ever a module root, because type positions hold the aliased type.

Raw declarations spell their own name as the bare node `rawSelf` instead of containing themselves, so the IR has no cycles.

### Raw code carries its language

`rawExprKind`, `rawStmtKind` and `rawDeclKind` carry a language tag (`'wgsl'` or `'glsl'`). Only a target for that language can print them, every other consumer has to parse them first. Without the tag, a GLSL target has to guess whether text from `@typegpu/three` is GLSL or WGSL from `tgpu.fn`.

When a host supplies a raw reference such as a Three.js varying, the expression carries the address space and access mode declared by the host. The generator uses them to type pointers and the validator uses them to check writes. A raw expression without this information is a value.

In a TGSL function, a free identifier in a WGSL snippet refers to the nearest shader local or parameter in scope at the use site. Generation replaces that token with a node hole, so a renamed local keeps all its references. The rule also applies to statement snippets. An unmatched identifier stays literal and reserves its spelling against generated globals. A raw function spells its own parameters and locals in text, so a snippet pasted there sees those bindings directly.

IR producers supply holes for local references in both raw expressions and raw statements. A name hint alone never introduces a binding in the flattener. Discovery remains per declaration, including when two functions use the same snippet.

### The module

```ts
export interface Module {
  readonly disabledExtensions?: ReadonlySet<string>;
  readonly directives: readonly DirectiveNode[]; // enable, requires, diagnostic
  readonly roots: readonly RootNode[];
  readonly structNames?: ReadonlyMap<StructTypeNode, string>;
  readonly bindings?: ReadonlyMap<GroupAttributeNode | BindingAttributeNode, number>;
}
```

Roots are what was asked for, in order. Everything else is discovered by following references. The `diagnostic` directive reuses the `@diagnostic` attribute node, because both are a `diagnostic_control`.

Facts that belong to one resolve are never written into nodes. Declarations are memoized and reused by later resolves, so a bind group number patched into a shared `@group` node by one resolve would be read by the next. `@group` and `@binding` without an index get theirs from `Module.bindings`, keyed by the attribute node.

### The kind table

`meta.ts` describes every kind with one character per tuple position: `_` for data, lowercase for one child (`t` type, `e` expression, `s` statement, `b` block, ...), uppercase for a list of children. On top of it, `forEachChild` visits children in tuple order, `mapChildren` replaces them copy-on-write (returning the same node when nothing changed), and `assertValidNode` / `assertValidModule` check IR for tests and DEV.

The table is typed as `Record<Kind, string>`, where `Kind` is derived from the numeric exports of `index.ts`. A new kind without an entry is a type error, and a test checks the same at runtime. Walkers only look at the case of a character and at four special ones (`_`, `v`, `R` raw parts, `M` struct members), so most of the table is there for the validator.

The flattener walks with `forEachChild`, so the resolve path includes the kind table. A walker costs about 2 kB minified (0.8 kB brotli).

### Validation

`assertValidNode` is the cheap check, and it works on any node: kinds, slot categories, required children, holes in lists, data (operators, literal ranges, address spaces and the access modes each one allows, texel formats, interpolation, member names), cycles, generation-only nodes, and the rules one node can check alone (one `default` per switch, the statements a `for` header takes, `break if` last in `continuing`, one stage per function, a runtime-sized array only as the last member). It doesn't look at scope or types, since a node can be checked before the declarations it refers to exist.

`assertValidModule` checks a finished module on top of that: every local and parameter is used inside its function, after its declaration and in its block, and declared once. The type at index 1 of every operator, constructor, access and call is what the WGSL rules give. Initializers, assignments, arguments and returns convert to their destination (an argument may also pass a pointer to a fixed-size buffer for a pointer to a smaller or runtime-sized one, WGSL's buffer_view conversion). The left side of an assignment is a writable reference or, with `=` only, a swizzle of one (WGSL's swizzle_assignment), `&` doesn't take a vector component, and const-expressions are where WGSL needs them. `break`, `continue`, `break if` and `return` are only where WGSL allows them. Module rules: bindings have a non-negative integer index, resources have both `@group` and `@binding` (only for WGSL: the second argument names the target language, and GLSL binds uniforms by name), address spaces fit their types (override-sized arrays only in workgroup memory), entry points have a valid `@workgroup_size`, and diagnostic directives don't conflict. A repeated directive is fine, WGSL allows redundant enables and the flattener prints each directive once. Raw code may hold types, expressions, declarations, attributes and uses, which is what the WGSL printer fills. It walks without recursion across declarations and along chains of builtin calls (`max(max(a, b), c)`), so a long chain of calls doesn't overflow the stack. Each Vitest project installs it through `INTERNAL_setModuleHook` before the test file loads. This covers resolves, pipelines and linker requests even in tests that never import `typegpu-testing-utility`.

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

- **Enables come from content.** The flattener derives `f16`, `clip_distances`, `primitive_index`, `dual_source_blending` `subgroups` and `subgroup_size_control` from the types, builtins and builtin calls it prints, and reports them per declaration. Producers only put what can't be derived (e.g. enables a raw snippet needs) in `Module.directives`. Each directive is printed once per state. `Module.disabledExtensions` records negative feature queries. An inferred or explicit enable that contradicts one fails before commit. For a linker the unit of this check is a projected output, since its catalogue can include unrelated shaders.
- **Expression statements.** A call to a function that returns nothing, a user function without `@must_use`, or an atomic read-modify-write builtin prints bare (`atomicAdd(&x, 1u);`). Everything else prints as `_ = e;`.
- **Negative literals.** The smallest i32 prints as `i32(-2147483648)` and the smallest AbstractInt as `(-9223372036854775807 - 1)`, since the positive half of either is out of range. A minus in front of a negative operand gets parentheses (`-(-5i)`, `x - -5i` keeps its space).
- **Bindings.** `Module.bindings` needs an entry for every distinct `@group` and `@binding` node without an index. Sharing one node per group is allowed but not required, and an index written into the node wins over the table.
- **Types that can't be spelled** (`__frexp_result_f32`, abstract types) are never printed. A `let` or `var` whose type can't be spelled is left to inference (`let r = frexp(1.0);` gives the concrete `__frexp_result_f32`); that the inferred type is the declared one is up to typing. Anywhere else the flattener throws, naming the source reference. Whether a declaration needs a type annotation uses `typesEqual` from `typing.ts`, so the printer and typing can't disagree on what's the same type.
- **Expression statements without a value** print bare whatever the expression is (a raw `proc()` too), since `_ = e;` needs a value.

#### Discovery is per declaration

Each declaration is walked on its own. Local declarations (parameters, `let`, `var`, `const`) are walked once per declaration that reaches them, not once per flattening, so a node two functions share (a parameter, a `let` and its initializer, any expression) counts for both: its global references, enables and fixed identifiers belong to each function. The local names of a function avoid the names of exactly those globals, so a shared `let value = rate;` can't be captured by a local `rate` in the second function. The random modules share `let`s and parameters between functions, and put a local named like a referenced global (with another type) in front of shared ones, so a capture is a Naga error. They also check every record against a separate walk.

#### Records and what a linker can rely on

Every declaration a flattening emits comes back as `{ node, name, code, deps, enables }`.

- `deps` is every declaration the node reaches without passing through another declaration: references, calls, struct types in any type position, attributes (`@size(N)`, `@workgroup_size(n)`), array counts, override initializers, raw holes and `use`. It lists them in the order the node holds them (tuple order, the order of `forEachChild`: source order, except that a function's attributes come after its body), each once, never the declaration itself. Then come declarations that earlier flattenings into the same state generated a name for and that raw text spells. Nothing else. Declarations emitted by earlier flattenings are included, so a linker record links to the earlier record.
- `inferredTypes` marks struct edges in `deps` that the printer never names and no `use` requests. A linker can omit these edges from a public record when another dependency already brings the type into scope (for example the result type of a call).
- A host can supply `module.namePriority` to give its requested declarations first choice of their names. Reservation of fixed identifiers still comes first, and printing stays dependency-first.
- `use` is the only way to make a dependency that nothing spells (a raw prelude that declares `n`, read through an external `n`). The generator emits `use` for those. An identifier that raw text spells is only matched to a declaration when an earlier flattening generated that name; a generator never relies on that for declarations of the same flattening.
- Raw text is scanned conservatively, so a raw local that happens to be spelled like an earlier generated name adds that declaration to `deps`. That only costs emitting it.
- The linker takes the closure of a record over `deps` to know what a root needs, and orders the closure dependencies first, `deps` order breaking ties. `enables` per record is what that record's code needs, so a closure's enables are the union over it.

#### Transactions

A flattening opens a layer on the state, stages everything there and commits at the end. A flattening that throws commits nothing, so the state is as it was. A layer commits only if its parent didn't change since the layer was opened: a flattening started from inside a printer callback into the state that is being printed into commits first, and the outer one then throws instead of committing a second copy of a name. A layer whose parent was committed can't commit. A later flattening into a committed state prints nothing that was printed before and renames nothing.

A `diagnostic` directive sets one rule to one severity per state. A second severity for the same rule throws before anything is committed, also across flattenings. A linker shares names across separate modules. Its request layer uses `commit({ directives: false })` so diagnostic settings and other directives belong only to the outputs that select them.

#### Lexical boundaries

Raw text is lexed with the one WGSL tokenizer (`tokenize.ts`), for identifiers to reserve and for comment boundaries. Where the printer joins pieces of code, these rules keep the joint from changing what WGSL reads:

- **Template lists.** WGSL reads an identifier followed by `<` as a template list when a `>` follows at the same nesting level before `;`, `{`, `:`, `&&`, `||`, `=` or a closing bracket. A comma doesn't stop it. So an expression that leaves a `<` open (a `<` comparison, `&&` or `||` with one on the right, raw text that isn't obviously one primary expression) is parenthesized in a comma separated list unless it's the last item, and the right side of `<` is parenthesized when it's a `>>`. Inside a template list (an array count), only primary, unary, multiplicative, additive and bitwise forms stay bare: a shift or comparison could close or open a list, and `&&` or `||` would end it.
- **Holes.** A raw hole that isn't a primary expression is parenthesized, so nothing in it joins the text around it (`0.0-(-2f)`, not `0.0--2f`). Holes replace identifier tokens, so the text around them already separates them.
- **Comments.** A comment node is split at every WGSL line break (`\n`, `\r\n`, `\r`, `\v`, `\f`, U+0085, U+2028, U+2029), each line its own `//` comment. Raw expression text that ends in a line comment gets a line break after it. Raw text that ends inside a block comment throws: it would swallow the code after it. Raw text is lexed as one piece with holes as separators, so a block comment around a hole is fine.

### Parsing WGSL

The optional entry points are `src/wgsir/parse.ts` and `src/wgsir/lowerRaw.ts`. Import them directly in a target that needs structured WGSL. The normal WGSL path can keep raw parts as text.

```ts
const module = parseWgsl(source, scope);
const fn = parseFunction('fn twice(x: f32) -> f32 { return x * 2; }');
const expr = parseExpression('twice(1)', new Map([['twice', fn]]));
const body = parseFunctionBody('{ return x * 3; }', { params: fn[3], returnType: fn[1] });
const structured = lowerRaw(module, scope);
```

- The optional last argument implements `get(name): Node | undefined`. A `Map<string, Node>` works. Local declarations shadow module declarations, then supplied bindings, then builtins. The body parser uses parameter hints as source names and returns a block referring to the supplied parameter nodes.
- A translation unit has all declarations as roots in source order. The parser indexes their token ranges before typing their contents. An alias declares a spelling for its underlying type. References to functions, structs and values share the declaration node.
- Free WGSL names become `externalNameKind` or `externalValueKind`. The unspellable `unresolvedType` marks a result whose type depends on missing information. Bind free names before running a target that needs concrete types. A void call has `voidType`. Parsing infers types and checks grammar. It does not replace shader validation.
- WGSL literals with an explicit float suffix round to that precision. Abstract floats use f64 and wide abstract integers use bigint. A constructor retains the types of its operands. For example, in `vec2i(vec2(1.5))` the inner vector has abstract floating-point components.
- Keep the raw front end responsible for TypeGPU substitutions, including header structs. A header binds a struct of the shell only where it spells the struct's own name (main removed inferring other spellings in c11cef31e). Supply a complete WGSL declaration as parts, with `rawSelf` for its generated name. Use node holes for dependencies with generated names. Their hints do not enter lexical scope. A `useKind` hole adds a dependency without emitting any characters.
- `lowerRaw` indexes literal declarations across WGSL fragments, expands multiple declarations and collects directives. Nested snippets in a raw function see the function's parameters and locals. An expression statement holding a void snippet uses the statement grammar. A raw statement supplies its own terminators. GLSL stays raw.
- Lowering shares unchanged subgraphs, including binding keys, and keeps the original module usable. Memoization is local to one invocation. A fully structured input returns unchanged. A linker that needs stable identities for changed declarations across calls should reuse the lowered module within the same binding context.
