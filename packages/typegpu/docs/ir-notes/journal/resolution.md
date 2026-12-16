# Resolution journal

## Hurdles

- **Multi-root resources.** `tgpu.resolve([a, b])` and pipelines used to resolve their items for the side effect of `addDeclaration` and return `''`. With no declaration list, they need to hand several roots back through a single cached snippet. I encoded that as a block of `[useKind, decl]` statements (plus a trailing `rawStmtKind` for the template), unpacked into `Module` by `moduleOf` (src/core/resolve/moduleRoots.ts). Works with memoization, but it's an abuse of statement nodes. From scratch: let `$resolve` return a list of roots, or have a "module fragment" node kind.
- **Types as roots.** `tgpu.resolve([d.arrayOf(Boid, 4)])` used to declare `Boid` as a side effect. Now roots are collected by walking the resolved node for global declarations (stopping at intrinsic types).
- **Raw WGSL functions.** `extractArgs` and friends parse text, but externals are now nodes. I put nodes back into the text as private-use-character markers (`<idx>`), parse, then split the pieces back into parts (src/core/function/rawFnParts.ts). Cheap and keeps the old parser, but it's a hack: a real parser over parts (or parsing WGSL into IR, which `src/wgsir/parse` seems to be heading for) is the proper fix.
- **Side-effect declarations of externals.** Externals in a raw fn were declared the moment they were replaced, before the header types were resolved, and even if they sat in text that is dropped from the output (`declaration () {...}`, where `declaration` is a `tgpu.declare`). To reproduce both the order and the dependency, the raw decl gets a `[useKind, decl]` part for every external right after its own name. Raw parts accepting statements made this a 5-line fix.
- **Header type spelling.** Raw headers print JS-side types without whitespace (`array<u32,4>`), with structs as nodes, so I needed a parts-producing type printer next to the flattener's `stringifyType`.
- **Type checks in raw headers.** Old check compared resolved names as text. Now: compare `stringifyType` text (structs print their hint), and additionally require the structs found in both to be the same nodes in the same order. A struct written by name in the WGSL without being an external is now a mismatch (it used to pass if the generated name happened to match).
- **Auto-struct parameters.** A param's type node is needed when the param node is created (before the body), but an `AutoStruct` only completes after the body. The param node gets `undefined` as its type and is patched after `functionDefinition` returns.
- **Test utilities that swap the generator.** `parseResolved.ts` and `typegpu-testing-utility` subclassed `WgslGenerator` and passed it through `unstable_shaderGenerator`, which is gone. Added an internal `resolveWithGenerator` export in `typegpu/~internal` rather than keeping a public option.
- `IndentController` test (`tests/internal/indentController.test.ts`) deleted along with the class.

## Old behavior that depended on strings / name generation

- `ResolvableString` (`in.position` → `position` in raw entry functions) was a self-resolvable that produced a code string. Now it's plain text spliced in by `replaceExternalsInWgsl`.
- Bind group indices were `#BIND_GROUP_LAYOUT_n#` / `#CATCHALL#` placeholders replaced in the code and, separately, in every declaration. Now one shared `[groupKind, -1]` node per group, patched once. Nice simplification.
- Entry functions with raw WGSL checked positional arg names against banned tokens through the ctx; now directly against `bannedTokens`.

## Simplifications

- Resource `$resolve`s lost their `makeUniqueIdentifier` calls, they just pass `nameHint: getName(this)`.
- `resolveData.ts` is gone, schemas resolve to `typeNodeOf(schema)`; only its validation survived (`assertRepresentable`).
- The ctx has no indentation or naming state at all, so `withResetIndentLevel` workarounds in calls disappeared.

- **Declarations that nothing references.** Old resolution declared whatever was resolved, even if the generated code then dropped it (`isKnownAtComptime(items.$.length)` still declared `items`). Declarations are now discovered by reachability, so these vanished. Fix in `ResolutionCtxImpl`: every global decl resolved while a function scope is active is recorded in the scope (`resolvedDeclarations`), and `resolveFunction` appends a `[useKind, decl]` for each to the end of the body. Referenced ones are no-ops, unreferenced ones get emitted right after the body's own dependencies. Didn't change any other snapshot. From scratch I'd rather make "declared but unused" explicit (or just stop emitting them).
- **Validation and error traces for schemas.** `resolveData` threw inside the resolution of the schema, so traces ended in `buffer(6): ...`. With `typeNodeOf` called directly, the trace was lost and the check moved to the flattener. Plumbing edit in the generator's `declareGlobalVar`/`declareGlobalConst` (not my file, 2 lines, logged here): they use `this.ctx.resolve(options.dataType).value` instead of `typeNodeOf(...)`, which goes through `assertRepresentable` and memoization.
- **Entry input router snippet.** It used to be `snip('N/A', router)`, a string pretending to be code. The generator's new comptime-indexing path (`asComptime(target)`) indexed into that string. The router now marks itself `runtimeOnly` and is its own snippet value.
- Ported `tests/makeResolvable.test.ts` and `tests/makeDereferenceable.test.ts` stubs (they called `makeUniqueIdentifier`/`addDeclaration`) to `ctx.gen.declareGlobalVar`; snapshots untouched.

## Can't be reproduced (by design)

- `tests/resolve.test.ts > should allow for nested use with a shared namespace`: a comptime function calls `tgpu.resolveWithContext` with the outer resolution's namespace in the middle of generating `foo`, and expects `FLAG` to already be named `flag_1` (avoiding the local `flag` taken in an enclosing block). Names only exist after the outer module is flattened, so a nested resolve can't observe them. A from-scratch design should either drop this guarantee or offer a way to ask for "the name this will get" lazily (a placeholder node).

## Things outside my area seen during integration

- Generator emits bare value decls (`level.$;` → `globalVarKind`) and `rawDeclKind` (`declaration.$;`) in statement position; the flattener throws "Not a statement". ~50 tests (immediates, commandEncoder). Should probably become nothing, or `[useKind, decl]`.
- Unstruct declarations used to have an extra blank line before `}` (quirk of old `resolveUnstruct`). The IR doesn't know a struct came from `d.unstruct`, so the flattener can't reproduce it (3 snapshots in resolve.test.ts).
- `std.typeOf(Schema()) === Schema` used to declare `Schema` (the old generator resolved the struct when generating the call). The new generator never calls `ctx.resolve(Schema)` on that path, so even the `resolvedDeclarations` trick doesn't see it (tests/std/typeOf.test.ts).
- Old resolution order for calls: the callee was resolved *before* arguments that were still unresolved JS values (e.g. `uniform.$.rgb`), but *after* arguments that were already generated expressions. The flattener's "operands before the callee" rule only matches the second case (vaporrave example: `sphereColorUniform` named too early). The IR can't tell the two apart anymore.
- `select(alt, cons, cond)` from a ternary: old resolved the consequent first, the flattener walks args in order (tests/tgsl/ternaryOperator.test.ts).
- `discard;;` in several docs examples (std discard emitted its own `;` before).
- `tests/internal/generationHelpers.test.ts > accessProp` built snippets like `snip('foo', MyStruct)` (strings as code), which the contract removes.
