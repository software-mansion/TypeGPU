# Journal: generator, expressions

## Hurdles / things awkward to express in the IR

- `-sin(a)` in `rotationX4/Y4/Z4` (data/matrix.ts). The snapshots have `-sin(f32(angle))`, but a
  `unaryKind` prints `-(x)` (because `std.neg` printed `-(x)`). Two spellings of the same operation
  existed in the old output, so one of them has to be a raw expression. Used
  `[rawExprKind, f32, ['-', sinCall]]`. From scratch: one canonical unary spelling, and accept the
  snapshot change.
- Logical `&&`/`||`. The old generator printed `(a && b)` (hardcoded parentheses in the
  `logicalExpr` branch; `emitBinaryOp` never actually received `&&`/`||`). The contract table says
  `lhs op rhs` for those, which would break e.g. `let a = (flag_1 && flag);` in resolve.test.ts.
  I emit a plain `binaryKind` with `&&`/`||`; the flattener needs to parenthesize them like every
  other binary op.
- `arrayLength(&arr)` needs the pointer type of `&arr` for the `addressOfKind` node. Derived it from
  the snippet's origin (`createPtrFromOrigin`), falling back to `ptr<storage, T, read>` when the
  origin isn't addressable (runtime-sized arrays can only live in storage). The type is never
  printed, but a non-WGSL consumer would care.
- Unary operators other than `-`, `!`, `~`: the old code printed `${op}${arg}` (so `+x`, `typeof x`
  came out as invalid WGSL). `+x` now returns the operand as is, the rest throw a WgslTypeError.
  `~x` used to print `~x`, now `~(x)` (canonical unary form). No snapshot covers `~`.
- `stringifySnippet` used `String(snippet.value)`, which for resolved snippets was the WGSL code.
  Now it prints a WGSL-ish description of the IR (`describeNode`): literals with suffixes,
  calls/constructors/members/index, declarations by their name hint (not the final unique name, so
  `foo_1` in old messages becomes `foo`). This is a second mini-printer next to the flattener; from
  scratch the flattener should offer a name-hint "describe" mode for error messages.
- `tryConvertSnippet` re-wrapped snippets with `snip(value, ...)`, which silently turned IR into a
  "JS value". Swapped for `withDataType` (keeps the resolved flag). Any `snip(x.value, ...)` copy is
  now a bug, worth a lint rule.
- `schemaWrappingSuggestion(declaration, rhs, value)` skipped the suggestion when `value` was a
  string (i.e. code). IR values are arrays/numbers now, so it can't tell runtime values from JS
  values by the value alone. Callers (statements half) should pass the snippet and use
  `isResolved`.

## Old behavior that depended on strings

- `derefSnippet` of a `RefOperator` used `stitch\`${inner}\`` to resolve the inner snippet eagerly
  (with the inner snippet's own type, so `d.ref(1)` deref'd to `1`, not `1i`). Kept the eager
  resolution with `exprOf(ctx, inner)` and the pointer's inner type on the snippet only.
- `typeInstantiation(schema, [x])` where `x` already has the type: was `stitch\`${x}\``, i.e.
  "resolve and forget". Now `rsnip(exprOf(x), ...)`.
- `_callShellless` wrapped the call in `withResetIndentLevel` because the callee's body was
  generated in the middle of an expression. Not needed anymore, indentation is the flattener's.
- `declareGlobalConst/Var` returned a snippet holding the *name*, and pushed the declaration text
  via `addDeclaration`. Now the declaration node is both the reference and the declaration.

## Simplifications the IR enabled

- `emitBinaryOp`, `emitCall`, `emitTypeAnnotation`, `parenthesizedOps` and `usageToVarTemplateMap`
  are gone. Parenthesization moved to the flattener entirely.
- Assignments return an `assignKind` node in the snippet, directly usable as a statement.
- `numericLiteral` no longer picks between exponent and decimal notation, it just records the value
  and the type.

## Schemas without a node at generation time

- `AutoStruct` object literals: built the `constructKind` with `typeNodeOf(structType.completeStruct)`
  (the AutoStruct itself has no node). Accessing a prop of an AutoStruct-typed snippet builds a
  `memberKind` typed with the allocated prop's schema. Note: reading `completeStruct`'s node freezes
  it, and object literals are generated before all props are known only in theory (completeStruct
  is cached on first access anyway, same as before).
- `UnknownData` never reaches `typeNodeOf` in my code paths: every place that builds a node either
  checked for `UnknownData` first (binary ops, logical ops, ternaries go through
  `convertToCommonType`) or has a concrete schema. If one slips through, `typeNodeOf` throws
  "'unknown' has no WGSL representation" instead of printing garbage.

## Integration (after everything compiled)

- `&&`/`||` parentheses: changed the flattener (`flattenWgsl.ts`, 1 line), its unit test
  expectation (`tests/internal/flattenWgsl.test.ts`, 2 lines) and the contract table in
  `docs/ir-port.md`: `binaryKind` is always `(lhs op rhs)` unless the trailing no-parens flag is set.
  Fixed 4 snapshots in binaryLogicalOps.test.ts.
- `arrayLength(&values)`: `addressOfKind` prints `(&x)`, builtin pointer args never had the
  parentheses. Same answer as the std engineer's `addressOfArg`: a raw `['&', x]` expression typed
  as the pointer. From scratch: let the flattener drop the parentheses of `&x` when it's a direct
  call argument (they're only needed for `(&x).y`-like cases, `(*p).y` being the common one), and
  keep `addressOfKind` structured.
- `schemaWrappingSuggestion` now takes the snippet (skips the suggestion for resolved ones);
  updated its 3 call sites in the statements half (one-word changes).
- Test plumbing: exported `describeNode` (stringifySnippet.ts) through `internal.ts`, and
  `expectSnippetOf` (tests/utils/parseResolved.ts) now compares resolved values by their
  description (`'(*boidRef).pos'`, `'boidVar.pos'`, `'a'`), so memberAccess/letDeclaration tests
  pass unchanged. Ported tests/internal/generationHelpers.test.ts to IR inputs (it fed code strings
  like `snip('foo', ...)` into accessProp/accessIndex; a string is now a comptime JS value, so
  `'foo'[0]` became `'f'`).

### Biggest remaining cross-area issue: declarations as a side effect of resolution

The old generator declared a global the moment it was resolved, in generation order, and kept it
even if the resulting code was thrown away. Snapshots depend on both:

- dropped code still declares: `std.isKnownAtComptime(layout.$.items.length)` keeps
  `var<storage> items` (comptime.test.ts), `std.typeOf(Schema()) === Schema` keeps
  `struct Schema` (typeOf.test.ts).
- order follows generation, not the printed tree: `cond ? RotLut2.$[i] : RotLut3.$[i]` declared
  RotLut2 first although `select(alt, con, cond)` prints RotLut3 first (ternaryOperator.test.ts);
  `source.$[getRuntimeInt()]` declared `index`/`getRuntimeInt` before `source` because the target
  was only stitched after the index was generated (wgslGenerator.test.ts, 2 tests).

None of this is visible in the IR. Proposal: `ctx.resolve` records every global declaration node it
hands out into the current function scope, in order, and `functionDefinition` prepends a `useKind`
statement for each (deduplicated) to the body. The flattener walks those first, so declarations
are named and emitted exactly in resolution order, and discarded ones survive. Costs nothing in
output (`useKind` prints nothing). Needs resolution + statements + a flattener check that `useKind`
of an already-emitted declaration is a no-op. Not done, since none of those files are mine.
