# Generation on the IR

How TypeGPU turns `'use gpu'` functions and resources into a `Module` (`docs/ir.md`), which a target then flattens into text. This is the contract every part of the generator follows.

```
tinyest AST + resources ──(generation: tgsl/gen, core, std)──► Module ──(Target.flatten)──► WGSL, GLSL, ...
```

Generation never builds a string of code, never invents an identifier, never indents and keeps no declaration list. A module is its roots, declarations are found by reachability.

## Values

Generating an expression returns a `Value` (`tgsl/gen/value.ts`):

- an IR expression node, whose type is the type node at index 1, or
- a `Box`: one small class holding a JavaScript value that isn't shader code (a captured object, a schema, a function, a slot, a resource, a vector or struct known at generation time, a string, `undefined`).

There is no wrapper around nodes. Tell the two apart with `isBox` (an `instanceof` check), never by shape: a JavaScript array can look like a tuple, and a bare number can look like a kind. A number or boolean known at generation time is a literal node, so folding reads the value at index 2 and needs no box for scalars.

A template literal is a box of its parts (`TemplateLiteral` in `tgsl/gen/templateLiteral.ts`). Its value is known at generation time when every part is. Otherwise `console.log` prints its parts as separate arguments. The parameter of an entry function that receives its inputs is not a value either: reading a field or destructuring works, using the whole parameter throws.

`ctx.valueOf(js)` turns a JavaScript value into a `Value`: numbers and booleans become literals, an object with its own node (the `.$` proxy of a buffer usage, `[$ownSnippet]`) becomes that node, everything else is boxed. `ctx.toNode(value)` turns a `Value` into an expression node: resources resolve to their declaration, values known at generation time are constructed.

## Facts on bindings

A node carries its type and nothing else. Facts that a node can't carry are kept per function being generated, on the binding of a declaration (`FnScope` in `tgsl/gen/facts.ts`). A reference is its declaration node, so `scope.flags(expr)` works on a reference directly.

| Fact | Where |
| --- | --- |
| Origin of globals, parameters, members, indexing, single-component swizzles | derived from the node (`originOf`) |
| Origin of a local | recorded on its binding (`setOrigin`) |
| An explicit copy, an alias, a borrowed parameter | bits on the binding (`OWNS_COPY`, `ALIAS`, `BORROWED`) |
| A pointer used as its pointee | `IMPLICIT_PTR` on the binding, passed to the typing functions as an argument |
| Written after its declaration | `MUTATED` on the binding |
| Possible side effects | asked where an expression is omitted, duplicated or reordered (`mayHaveSideEffects` in `tgsl/gen/sideEffects.ts`, kept apart so the kind table stays off the call path): std builtins by their effect bit recorded on the current function scope, user functions and raw code count as effectful, references stop the walk |

JavaScript `let` is a `var` local from the start, `const` a `let`. No node is patched after it was built, except inside the function still being generated.

## Evaluation order

WGSL constructs a struct in member order. If this differs from source order and a member may have side effects, evaluate the source prefix through the last such member into local `let`s. Include reads, since a later call can change their values. Use the same rule for automatic entry outputs. If a nested operand needs temporaries, capture preceding operands of the enclosing expression before those temporaries, working out to the enclosing statement.

How an operand is captured depends on what it is (`Generator.#capture`, the only place that decides):

- A value no statement can change stays as it is: a literal, a `let`, `const`, parameter or override.
- A value that can be copied and isn't written is copied into a `let`, reads of variables included.
- Anything else stays a place: an assignment's target, an atomic, a runtime-sized array, a texture, a pointer. The indices in it are captured by the same rule, and the pointers it reads through (`*p`), so `a[f()] = e` becomes `let i = f(); … a[i] = e`. No address is saved, so a vector component needs no special case.

An assignment's target is an operand evaluated before the right side. A compound assignment also reads its target before the right side: when the right side needs temporaries, `t op= e` becomes `t = old op e`, where `old` is the target's value captured before them.

The destination is immediately before the current statement in its block, or before the current default binding in its function prologue. A temporary may only move there if its inputs are in scope and evaluation happens exactly once there. Reject a required hoist in repeated loop tests or updates, runtime short-circuit operands and ternary arms, and in the index of an access (`a[i]`). A `for` initializer runs once before the loop, so its temporaries go before the loop. A branch selected at generation time inherits its enclosing destination. A called function always starts with its own destination and no expected type.

## Types

Types are type nodes. Every type question goes to `wgsir/typing.ts`. Schemas stay only where JavaScript semantics need them: constructing values, `std.typeOf`, attributes that belong to a holder (member, parameter, result), loose and vertex-format layout, auto-structs under construction. There is no map from type node back to schema. `ctx.resolveType(schema)` is how generation reads a schema's node, because the read is an effect (below).

## Typed calls

Std functions, operators and constructors go through one choke point, `callTyped` in `core/function/callArguments.ts`. It takes the argument values, chooses the overload (`Signature` on type nodes, families in `wgsir/typing.ts`), folds on the CPU when every argument is known, converts the arguments (`convertNode`) and builds the node: `[builtinCallKind, type, name, args]` for a builtin name, or whatever the descriptor's lowering returns. No call site supplies a result type or converts arguments on its own. Operators are std functions too, so `a + b` is `std.add[$gpuCallable](ctx, [a, b])`.

## What `ctx.resolve` returns

`ctx.resolve(item)` returns the node that stands for an item (`ResolvedNode` in `types.ts`):

| Item | Node |
| --- | --- |
| schema | its type node |
| `tgpu.fn`, entry function, shell-less function | `FnDecl` |
| function implemented in WGSL | `RawDecl` |
| buffer usage, laid-out buffer, variable, constant, texture view, sampler, immediate | its global declaration, which is also the reference |
| `tgpu['~unstable'].declare` | `RawDecl`, also reported as an explicit root |
| slot, lazy, accessor, providing | what its value resolves to |
| number, boolean | `LiteralNode` with an abstract type |
| vector or matrix instance | `ConstructNode` |

Anything else throws. Self-resolvable items are memoized.

## User WGSL (decision 9)

`rawSource` tokenizes a fragment once. Explicit external references become holes, directives become module directives and declared names are reserved before naming. The memoized fragment keeps its free tokens by part index. At each TGSL use of a raw expression or statement, `bindRawLocals` looks up those names in the current function scope. A matching local or parameter becomes a node hole in a copy of the parts. Unmatched names stay reserved against generated globals. In a raw function the source already spells the local names, so pasting a snippet preserves lexical shadowing there. No use changes the cached fragment.

## Memo and effects

Memoized generation is a pure function of its inputs plus recorded effects. An entry is the item, the slot values it read (its key), the node, and the effects generating it reported. Effects are replayed into the current frame on every hit, lazies included. Generation reads and writes nothing else: no names, no counters, no declaration lists, no binding numbers.

| Effect or input | Kind | Reported or read by |
| --- | --- | --- |
| Bind group layout used | effect | `layoutUseProbe`, a laid-out resource's resolve |
| Automatic (catch-all) binding used | effect | `bindingUseProbe`, a fixed resource's resolve |
| The immediate variable | effect | `immediateUseProbe`, at most one per module, checked at assembly |
| `console.log` use | effect | `logUseProbe` |
| Explicit root (`declare`, a nested linker request) | effect | `explicitRootProbe` |
| Directive a raw snippet needs | effect | `directiveProbe`, from `rawSource` |
| Raw fragment directives, declarations and free names | effect | `rawScopeProbe`, so each caller can bind its own header structs in a memoized snippet |
| Provider name or first path to an anonymous external | effect | `externalHintProbe`, a hint for this module only |
| Schema whose node was read | effect | `schemaReadProbe`, `ctx.resolveType` |
| Slot values | key | `ctx.unwrap`, `ctx.readSlot` |
| Shader stage | key | `shaderStageSlot` (stage queries and log generation) |
| Target language | key | `targetLanguageSlot` (`std.getTargetShaderLanguage`) |
| Enabled extensions | key | `extensionsSlot` (`std.extensionEnabled`) |
| Extension observed to be disabled | effect | `disabledExtensionProbe`, checked per WGSL output |
| Varying locations | key | `varyingLocationsSlot` (vertex and fragment functions) |
| Log generator | key | `logGeneratorSlot` (an item with a log use) |

Each function gets a fresh scope, including bindings, return facts, control flow and the builtin effect names its descriptors report. These facts and its statement destination never enter the memo key. Expected types are local to the conversion that requests them. Function generation restores the caller's context even on failure. Execution mode selects generation or CPU evaluation, and does not specialize shader code.

The table is in code in `core/resolve/effects.ts`. Recursion is detected on items whose generation is in progress, never on what's cached.

## Extension checks

`std.extensionEnabled` reads the caller's `enableExtensions` (the enabled device features for a pipeline). Its answer is independent of generation order. WGSL can infer an enable for a feature the shader uses without querying it. Once a query returned false, the same output cannot enable that feature, even through a raw directive. Such a conflict is an error. Enable the feature explicitly or guard every use. The linker checks each output separately, since two records can be described together and emitted separately.

## Module assembly

`generateModule(items, options)` in `resolutionCtx.ts` generates the items with a fresh context, then reads the effects reported at the root:

- **roots**: the nodes of the items that are declarations, in order, then explicit roots.
- **directives**: `enable` for each extension in the options, then directives raw snippets asked for. Enables that content needs are derived by the flattener.
- **bindings**: `Module.bindings` maps each layout's shared `@group` node (`groupOf(layout)` in `tgsl/gen/resources.ts`) to the layout's `$idx` or the next free index. A layout's `@binding` carries the entry's index, which belongs to the layout. Fixed resources share one catch-all `@group` node and get `@binding` nodes without an index, numbered per module. Only the global variables reachable from the roots count (`reachableResources` in `tgsl/gen/moduleResources.ts`, shared with the linker): a use is reported when a resource is generated, also inside an expression that is folded away afterwards (`[u1.$, u2.$][1]`). The same holds for layouts and the immediate.

`tgpu.resolve` and pipelines generate a module and flatten it with a fresh `FlattenState`. A linker keeps one state and one memo, and commits per request (`wgsir/flatten/state.ts`). Tests validate every generated module with `assertValidModule` through `INTERNAL_setModuleHook`, which each Vitest project installs in a setup file. The validator stays out of production bundles.

## Targets

A target is a `Target` (`wgsir/flatten/shared.ts`): a language key and `flatten(module, state)`. Nothing subclasses the generator. A target that needs lowering passes (GLSL: entry-point inputs and outputs as globals, texture-sampler pairing) runs them inside `flatten`, as copy-on-write rewrites (`mapChildren`) of the module, and then `flattenWith(itsPrinter, lowered, state)`. Generation reads the language only through `targetLanguageSlot`. `tgpu.resolve` takes `unstable_target`. Roots and linkers take the same option once the `resolution` package has ported them, and `@typegpu/gl`'s `glLinkOptions()` returns `{ unstable_target: glslTarget() }`. The name `main` is reserved in GLSL output: `glslTarget(stage)` prints that stage's entry function as `main`, and any other function called `main` gets a suffix (`main_1`). `glslTarget()` without a stage leaves entry functions and their input and output variables out. `glslProgramTarget()` also reports the program's vertex inputs with their locations (`vertexInputs`), which `@typegpu/gl` checks against `MAX_VERTEX_ATTRIBS`.

## Not ported yet

Every path that isn't on the IR yet throws `NotPortedError` naming its work package, e.g. `Not ported to the IR yet [gen-raw]: tgpu.resolve templates`.
