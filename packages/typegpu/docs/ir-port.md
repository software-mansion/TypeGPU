# Porting TypeGPU to the IR (working contract)

This is the working contract for everyone porting a part of TypeGPU to the IR-based architecture. It complements `docs/ir.md`, which explains the IR itself.

## Target architecture

```
tinyest AST + resources  ──(generation: src/tgsl, src/core, src/std)──►  IR module  ──(flattening: src/wgsir/flattenWgsl.ts)──►  WGSL
                                                                                    └─(other targets: GLSL, JS, WASM)
```

- **Generation** produces IR nodes (`src/wgsir/index.ts`) and nothing else. It never builds strings of code, never invents identifiers, never indents anything, and it doesn't keep a list of declarations.
- **Flattening** turns a module into text. It owns names (uniqueness, reserved words, sanitizing), formatting (indentation, parentheses, literal spelling), and the order of declarations.
- The only strings of code left in generation are the ones the user gave us (WGSL function bodies, `tgpu.resolve` templates, `tgpu.declare`, `rawCodeSnippet`). Those become raw nodes (`rawExprKind`, `rawStmtKind`, `rawDeclKind`), whose `parts` alternate between literal text and IR nodes.

## The IR in one screen

Read `src/wgsir/index.ts`, every kind has a comment with an example. The essentials:

- A node is a bare number or a tuple `[kind, ...operands]`. Compare kinds with `===` against the exported constants, and use the range helpers (`isExpr`, `isValueDecl`, `isLocalDecl`, `isType`, ...).
- Expressions are `[kind, type, ...operands]`. The type node is always at index 1 (`typeOf(expr)`).
- **References are node identity.** A use of a local variable, parameter, global variable or constant is the declaration node itself in expression position. A call's callee is the function's declaration node. A struct type is the struct's node. Nobody but the flattener deals with names. `nameHint`s are suggestions.
- A module (`Module`) is only its roots. Declarations are discovered by following references, so there is no `addDeclaration`.
- Nodes are mutable while generation runs (they're plain arrays, the `readonly` in the types is for consumers). A `letKind` local is patched in place into a `varKind` when it turns out to be modified.
- Bind group numbers belong to a module, not to the declarations in it (declarations are cached in a namespace and can end up in modules of several resolutions). Variables of a bind group layout share one `[groupKind, -1]` node per layout, automatic bindings get `[groupKind, -1]`/`[bindingKind, -1]` nodes, and `Module.bindings` maps those nodes to the module's indices. Resolution collects the layouts and automatic bindings a module uses through probes (`layoutUseProbe`, `bindingUseProbe`), since probes are replayed when a cached item is reused.

## Caching: generation is a function of its inputs plus replayable effects

A resolved item is memoized in the namespace (per slot values) and returned as is by later resolutions, even nested ones and ones with other options, without generating it again. So **generation of a memoized item is a pure function of its inputs (the item and the slot values it read) plus a list of replayable effects.** Anything generation would otherwise write to the resolution context or to global state has to be one of:

- a probe payload (`ctx.report`), which is recorded with the cached item and reported again on every cache hit; whatever depends on it is computed from the root probe frame at the end of `generate`, or checked in `ctx.report` when it has to fail eagerly,
- or part of the cache key, when the cached code itself depends on it.

| Effect | How |
| --- | --- |
| Bind group layouts used | `layoutUseProbe`, numbered in `generate` |
| Catch-all bindings used | `bindingUseProbe`, numbered in `generate` |
| `tgpu['~unstable'].declare` roots | `explicitRootProbe`, extra module roots |
| Schemas whose nodes were read (struct name hints) | `schemaReadProbe` reported by the node getter (`readNodesInto`), the nodes are read again at the end of `generate` |
| The immediate variable | `immediateUseProbe`, the at-most-one check runs in `ctx.report`. A link checks it for each of its outputs instead (`manyImmediates`) |
| `console.log` IDs and metadata | `logUseProbe`; the log generator (one per namespace and root, or the placeholder one) is part of the cache key, since the cached code calls its buffers. Such items are cached per generator (`NamespaceInternal.loggingResolves`), so they go away with the root even if the item outlives it. The serializers (shared functions specialized per data buffer) resolve the buffer through a reference that reports a log use, so their specializations are cached with the generator too |
| Declarations described while an item is being generated (a `describe` nested in a request of the same linker) | `explicitRootProbe`, reported by the linker in the frame of the item being generated, so every request that reuses the item lists them in its `roots` |
| WGSL extensions (`std.extensionEnabled`) | one slot per extension (`extensionSlots`), bound at the bottom of the context's stack for the enabled ones, so reading one makes it part of the key |
| The target language (`std.getTargetShaderLanguage()`) | `targetLanguageSlot`, bound at the bottom of the context's stack when it isn't `'wgsl'`, so reading it makes it part of the key (also from a lazy or comptime) |
| Varying locations (`ctx.varyingLocations`, read by vertex and fragment functions) | `varyingLocationsSlot`, bound by the render pipeline (`withVaryingLocations`). Each pipeline makes a fresh assignment object, so the slot compares by content: a pipeline with the same assignment reuses the entry functions, one with another assignment (e.g. its fragment function puts a varying at a custom location) generates them again |

Nested resolutions claim nothing. A resolution that starts while another one of the same linker (or namespace) is generating runs to completion and commits its names first. The outer one then finds those declarations named and doesn't emit them again. A linker records them as roots of the outer request (the row above), since the outer code may spell out a name it asked for. A namespace doesn't, so text that pastes the output of a nested resolve gets its declarations wherever it was pasted.

### What a linker adds

A linker (`unstable_linker`, `core/resolve/link.ts`) is the same name table and item cache as a namespace, with these rules on top. A namespace keeps none of them.

- **A request is a transaction.** `describe` generates and flattens against an overlay of the name table. Names, target data (`FlattenState.targetData`) and records are committed only when the request succeeds. A failed request leaves the linker as it was.
- **Requirements are read off declarations.** The linker keeps no requirement set per request. Bind group layouts, catch-all bindings, the immediate and log uses of an output are computed from the declarations in its closure (group and binding attributes, the linker's declaration maps for immediates and logs). A record reached from two requests therefore reports the same requirements in both.
- **Includes are dependencies.** Roots reported while an item is generated (the row above, and `tgpu.declare`) are stored for the declaration being generated (`includedWith` in `moduleRoots.ts`) and listed in its record's `deps`. An output that contains the record contains what it pasted.
- **A specialization committed by a nested request is reused.** `_getOrInstantiate` checks the cache again after generating, since a nested `describe` of the same item can commit it first.
- **Numbers are fixed at first commit.** Group and binding numbers live in one `BindingTable` per linker (`bindingTable.ts`). With `groupsPer: 'link'` (the default) every layout gets its own index. With `groupsPer: 'item'` a layout is numbered apart only from layouts some item uses together, and an output that mixes two layouts with one index throws. A pin (`$idx`) that moves an already numbered layout throws.
- **Only reachable variables are numbered.** The numbering callback gets the unnumbered module and walks it from the roots, stopping at committed declarations, so a binding that generation probed and then dropped takes no number.
- **The catch-all group is per output.** `output()` builds a group from the automatic bindings its declarations use, at the link-wide binding numbers, with `null` for the ones it skips.
- **Names in text are reserved.** Literal declaration names in templates and in `tgpu.declare` text are reserved before naming, by the rules of the target language. `reservedNames` adds names of the host (Three's).
- **One root, one target, one set of enables per linker.** The root is checked after generation, including resources captured by closures. Targets that lower raw code (`lowerRaw`) are rejected.

### Where results are memoized, and what a reuse has to bring back

Every place that hands out a result computed earlier has to replay (or be keyed by) every effect its computation had. Columns are effects, `-` means the computation can't have it.

| Memoized | Key | Probes (layouts, bindings, immediate, logs, roots, schema reads) | Slots, stage, language, extensions, varying locations | Log generator |
| --- | --- | --- | --- | --- |
| Items (`memoizedResolves`) | item, slot values | replayed (`#reportAll`) | key | partition (`loggingResolves`) |
| Lazies (`memoizedLazy`) | lazy, slot values | collected while it computes and replayed on a hit (a lazy can call a nested `describe`, which reports roots) | key | - |
| Comptime results | not memoized, runs on every call | goes to the item calling it | same | same |
| Shell-less repository | function, argument types | - (creating the shell-less function generates nothing, it's resolved as an item) | - | - |
| Schema nodes (`$cachedNode`) | schema, global | `schemaReadProbe` from the getter, name hints refreshed in `generate` | - (language independent) | - |
| Conversions (`getBestConversion`) | types, target type or list | - (pure) | - | - |
| `.$` proxies | resource | - (transient, resolve the resource as an item) | - | - |
| Log generators | namespace, root | - | - | it's the key |

An item whose probes include a log use goes into the partition of the context's log generator, so that another root's resolution doesn't reuse it and get the first root's log ids.

Two things are read outside the key on purpose: the null log generator reads `ctx.languageKey` for a DEV-only warning, which doesn't change the cached code, and `opts.generator` (a test-only shader generator override) isn't part of the key. Nothing enforces that generation reads options only through slots.

Everything else the context keeps (scopes, slot bindings including the varying locations, modes, the expected type) is scoped and restored before the item's resolution returns. Recursion detection looks at functions whose generation is in progress, not at what's cached: reusing a cached specialization is never recursion, and generating a function again while it's in progress is, unless a slot it has read so far has another value now (another specialization, e.g. `fn.with(flag, false)` called by `fn.with(flag, true)`). Schema validation (`assertRepresentable`) only runs when a schema is first resolved in a namespace; its only option-dependent part (`d.buffer` sizes without `f16`) is checked again by the flattener.

## Snippets

- `snip(value, dataType, origin, sideEffects)` holds a **JS value** (comptime-known, or something that still has to be resolved). Strings are never code anymore.
- `rsnip(node, dataType, origin, sideEffects)` holds **IR**. `isResolved(snippet)` tells them apart, `asComptime` relies on it. Use `withNode(node, snippet)` to swap the node of a snippet.
- `ctx.resolve(item, schema?)` and `ctx.resolveSnippet(snippet)` return resolved snippets:
  - numbers and booleans → `literalKind` nodes (through `ctx.gen.numericLiteral`),
  - comptime-known vectors, matrices, structs and arrays → `constructKind` nodes,
  - schemas → their type node (`typeNodeOf(schema)` from `src/data/wgsirNode.ts`, which is what to call directly when you just need the type),
  - functions → their `fnKind` (or `rawDeclKind`) node, variables and constants → their declaration node, which doubles as the reference.
- Code that TypeGPU generates itself is always structured IR, raw nodes only ever hold code the user wrote (`tests/internal/irPurity.test.ts` checks it). Functions that the library provides (e.g. `common.fullScreenTriangle`, the entry function of guarded compute pipelines, the `console.log` serializers) can't be 'use gpu' functions, since the library isn't processed by unplugin-typegpu, and can't be WGSL strings either. They build their IR with `irImplementation` (`src/core/function/irImplementation.ts`) instead. `src/tgsl/irBuilders.ts` has snippet-level builders (`builtinCall`, `binaryOp`, `unaryOp`, `construct`, `exprOf`).

## Flattening rules that generation can rely on

The WGSL flattener prints nodes canonically. Generation shapes the IR, it never asks for a particular formatting.

| Node | WGSL |
| --- | --- |
| `builtinCallKind` | `name(a, b)`, `bitcast<T>(a)` with `T` being the node's type, `bufferView<T>(a, b)` and `bufferArrayView<T>(a, b, c)` with `T` being what the node's pointer type points to |
| `constructKind` | `T(a, b)` |
| `binaryKind` | `(lhs op rhs)`, including `&&` and `\|\|` (the old generator hardcoded those parentheses), `lhs op rhs` when flagged `bare` |
| `unaryKind` | `-(x)`, `!(x)`, `~x`, and `-x` when flagged `bare` |
| `memberKind`, `swizzleKind` | `obj.name` |
| `indexKind` | `obj[index]` |
| `addressOfKind`, `derefKind` | `(&x)`, `(*x)`, and `&x` when the address-of is flagged `bare` |
| `callKind` | `name(a, b)` |
| `literalKind` | same spelling as the old `numericLiteral` (`1f`, `2u`, `3i`, `1.5`, `1e-7f`, `true`) |

The old code printed `-(x)` (`std.neg`) and `!(x)` (`std.not` and the `!` operator), so that's the canonical form of unary operators.

Formatting flags exist only to reproduce legacy text, nothing else should set them:
- `bare` on `binaryKind`, `unaryKind` and `addressOfKind`: `-sin(a)` in the rotation helpers, `&x` in pointer arguments that std passes to builtins, the conditions of `for ... of` loops and `isCloseTo`, and the library functions that used to be WGSL strings (guarded compute pipelines, `console.log`).
- `block` on `commentKind`: the `/* console.log() */;` placeholder.
- `compactSignature` on `fnKind`: the `console.log` serializers, whose signatures were spelled `array<u32,4>`.

Statements are printed one per line with 2-space indentation, blocks as `{` ... `}`. Locals are printed without a type annotation (`let x = init;`).

The old single-pass generator at commit `7036dcd12` (`git show 7036dcd12:packages/typegpu/src/tgsl/wgslGenerator.ts`, same for `resolutionCtx.ts`, `core/resolve/resolveData.ts`, `core/function/fnCore.ts`) is the specification for both the text that has to come out and the order in which names are handed out. **The existing inline snapshots are the acceptance test, don't update them (`vitest -u` is off limits).** If a snapshot can't be reproduced, write down why in your journal instead.

### Name order

Names used to be handed out during resolution, in the order resources were first resolved, and locals avoided every global name taken *so far*. To reproduce that, the WGSL flattener is a demand-driven depth-first walk from the roots that does what resolution used to do, in the same order:

- A global declaration gets its name the moment the walk first reaches a reference to it. The walk then flattens that declaration completely (so its own dependencies get named and emitted first), pushes it to the output, and returns to where it was.
- Within an expression, operands are walked before the operation's own references (the arguments of a call are walked before its callee is named).
- Inside a function: the name of the function, then the body (statement by statement), then the parameter types, then the return type.
- Locals keep their hint when it's a valid identifier that isn't banned, isn't a global name taken so far, and isn't taken by a visible block of the same function. Otherwise they get a suffix (`x_1`), same as the old `makeUniqueIdentifier(primer, 'block')`.

## Who owns what

Several people are porting in parallel in the same checkout. Stay inside your files. If you need a change in somebody else's file, make it only if it's a few lines of obvious plumbing, use small targeted edits (never rewrite a whole file you don't own), and log it in your journal.

| Area | Files |
| --- | --- |
| Flattener | `src/wgsir/flattenWgsl.ts` (new), `src/wgsir/target.ts`, `tests/internal/flattenWgsl.test.ts` (new) |
| Generator, expressions | `src/tgsl/wgslGenerator.ts` from the top through `emitBinaryOp` (identifiers, calls, `_expression`, global const/var declarations, `typeInstantiation`, `numericLiteral`, binary and assignment expressions), `src/tgsl/{accessProp,accessIndex,accessStructProp,swizzle,conversion,generationHelpers,infixDispatch,stringifySnippet,jsPolyfills,makeDereferenceable,makeResolvable,shellless,irBuilders}.ts`, `src/data/**` |
| Generator, statements | `src/tgsl/wgslGenerator.ts` from `_return` to the end, plus `_block`, `_omittedParams`, `_blockStatement`, `refVariable`, `_emitVarDecl`, `_emitSwitchStatement`, `functionDefinition`, `src/tgsl/forOfUtils.ts`, `src/core/unroll/**`, `src/tgsl/consoleLog/**` |
| Resolution | `src/resolutionCtx.ts`, `src/types.ts`, `src/core/resolve/**`, `src/core/function/**`, `src/core/{variable,constant,declare,rawCodeSnippet,buffer,texture,sampler,slot,immediate,pipeline,root,simulate}/**`, `src/tgpuBindGroupLayout.ts`, `src/internal.ts`, `tests/utils/**`, `packages/typegpu-testing-utility/**` |
| Standard library | `src/std/**` |

`packages/typegpu-gl` is out of scope for now (it will be rewritten as a flattener afterwards), it's expected not to compile.

## Working agreements

- Type-check with `pnpm exec tsc --noEmit -p packages/typegpu/tsconfig.json` from the repo root. The tree starts with ~400 errors, your part is done when none of them are in your files.
- Run tests from the repo root: `pnpm vitest run --project=!browser packages/typegpu/tests/<file>` (the whole suite takes ~20 s: `pnpm vitest run --project=!browser`). Tests only start passing once the flattener, the generator and resolution are all ported, so type errors or failures coming from files you don't own may just mean they're still being ported. Wait a few minutes and re-run rather than fixing them yourself.
- Follow the code style of the repo. Comments explain the non-obvious *why*, in plain language, no AI-sounding prose. No leftover commented-out code.
- Don't commit, don't push, don't run `git stash` / `git checkout` / `git reset` (others have uncommitted work in this checkout).
- Keep a journal of hurdles and surprises (things that were hard to express in the IR, old behavior that depended on strings, places where the IR made things simpler, anything that should be designed differently in a from-scratch implementation) in the file you were given. Keep entries short and concrete.
