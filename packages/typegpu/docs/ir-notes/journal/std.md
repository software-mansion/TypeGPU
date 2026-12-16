# Standard library port (src/std/**, core/function/dualImpl.ts)

## What changed

- `dualImpl`'s `codegenImpl` returns a `wgsir.Node` and the result is wrapped with `rsnip`
  (someone had already done the minimal type change + `rsnip` swap before I started; I built on it).
- New: `codegenImpl` may be a **string**, the name of a WGSL builtin called with every converted
  argument (omitted optional ones skipped, via `builtinCall`). 133 of the ~160 std codegenImpls are now
  just `codegenImpl: 'sin'`. That's std functions declared as data (name + signature), see the
  "from scratch" section.
- `src/std/codegen.ts` (new, 78 lines): `infix(op)`, `variadicBuiltin(name)` (max/min),
  `pointerBuiltin(name)` + `addressOfArg` (atomics, workgroupUniformLoad, bufferLength). All
  factories are `/*#__NO_SIDE_EFFECTS__*/`.
- `tests/internal/dualImpl.test.ts`: test *code* (not snapshots) updated, the test functions
  returned WGSL strings from `codegenImpl`. Now `'fallback'` / `binaryOp(...)`.
- Removed: `compactSnippetArgs` (texture.ts), `variadicStitch` (numeric.ts), all `ctx.gen.emitCall`,
  `ctx.gen.emitBinaryOp`, `ctx.gen.typeInstantiation`, `coerceToSnippet(returnType)` for bitcast.
- Rough size: 15 files, +353/-273 lines, but most of the + is oxfmt wrapping and the isCloseTo
  expansion (below). Every one-liner like `codegenImpl: (_ctx, [value]) => stitch\`sin(${value})\``
  became `codegenImpl: 'sin'`, which also drops one closure per function from the bundle.

## Sites that are still raw code (and why)

1. **`&x` as a builtin argument** (`addressOfArg` in std/codegen.ts, used by every atomic,
   `workgroupUniformLoad`, `bufferLength`, `bufferView`). Snapshots have `atomicAdd(&counter, 1u)`,
   `bufferLength(&buffer_1)`, `workgroupUniformLoad(&(*pointer))`, no parens. `addressOfKind` prints
   `(&x)`, and it must keep doing so elsewhere (`arrayLength((&arr))` comes from an implicit pointer
   conversion, `clearEntity((&entity))` from `d.ref`). So it's `[rawExprKind, ptrType, ['&', x]]`:
   the call itself is a structured `builtinCallKind`, only the `&` is raw.
   Fix options: a `bare` flag on `addressOfKind` like the one `binaryKind` got, or one IR shape for
   "pointer argument of a builtin" that the flattener prints without parens.
2. **`bufferView<T>(&buf, offset[, size])` / `bufferArrayView<T>(...)`**: builtin calls can't carry
   a template argument other than `bitcast`'s (which is the node's own type; here the node's type is
   `ptr<space, T>`, T is the pointee). Kept as one raw expression whose parts hold the type node
   (so the struct gets discovered) and the expressions. Fix: let the flattener spell
   `bufferView`/`bufferArrayView` with `<pointee of the node's type>`, same trick as bitcast, plus (1).

No `stitch` call is left in src/std.

## Shapes that needed a non-canonical node

- **`isCloseTo`** printed `(abs(f32(a) - f32(b)) <= p)` and `all(abs(a - b) <= vec2f(p))`: the
  subtraction, and in the vector case the comparison, have no parens. Used the new trailing `bare`
  flag of `binaryKind` (`[binaryKind, t, '-', a, b, true]`). The comment in wgsir/index.ts says only
  `for ... of` uses it, that's no longer true. The flattener handles the flag now, and the isCloseTo
  snapshots pass.
- **`arrayLength` of a fixed-size array** used to return the text `16` in a snippet typed `i32`
  (concretized `abstractInt`). Now `[literalKind, abstractInt, 16]` inside an `rsnip(..., i32)`, so
  the node's type and the snippet's type disagree. Printing matches; a real fix would be to return a
  comptime snippet (dualImpl can't do that from `codegenImpl`, see below).
- **`discard`** returns `wgsir.discardStmt` (a statement in a resolved snippet). The old code
  returned the string `'discard;'`; whoever turns expression statements into statements has to
  accept a statement node there.
- **Barriers** are `builtinCallKind` with type `voidType` (string shorthand + `returnType: Void`).
- **`pow` operator (`**`)** composes nodes directly; `x ** 2` reuses the same base node twice
  (`[binaryKind, t, '*', base, base]`). Node sharing seems fine for the WGSL flattener, but a pass
  that mutates nodes in place would see it twice.
- **bitShiftLeft/Right** with a scalar rhs: `construct(vecNu, [rhs])` resolved before `lhs`, same
  order as the old `typeInstantiation`-as-argument.

## Things that relied on strings

- `select`'s error message embedded the emitted call text (`'select(a, b, c)' is invalid`). Now
  built from `stringifySnippet` of the arguments (no test covers it). Type names in errors use
  `stringifyType(typeNodeOf(schema))` from flattenWgsl.ts (select, bufferView: `cannot view 'Counter'`).
  For structs that prints the *hint*, which matches the snapshots but isn't the final name.
- `bufferView` used `ctx.resolve(schema).value` both as the template argument and for error
  messages, and the resolve call was also what emitted the struct declaration. Now the type node goes
  into the raw parts, and the flattener discovers the struct from there.

## Target-specific branching

- None left in std apart from `environment.ts` (`getTargetShaderLanguage`), left to resolution as
  agreed. The `ctx.gen.emitCall` indirection that the WebGL fallback intercepted is gone entirely;
  `inverseSqrt`, `saturate`, `dpdx`, `fwidth`, packing (`unpack4x8unorm`, ...) were the ones
  routed through it, now plain builtin calls that a GLSL flattener can rename/polyfill by name.

## From scratch

- **Declare std functions as data.** After the port, ~80% of std is
  `{ name, signature, normalImpl, codegenImpl: '<wgsl name>' }`. A table of
  `[jsName, wgslName, signature, cpuImpl]` would be smaller and let other targets map builtins by
  name without touching codegen. Only ~15 functions need real codegen (pow operator, isCloseTo,
  allEq, bitshifts with scalar rhs, arrayLength, pointer builtins, bufferView, select's checks).
- **The JS name and the builtin name are almost always the same**: the string shorthand could default
  to `name`, but a couple differ (`powOperator` → `pow`, the deprecated `bitcastU32toF32` → `bitcast`,
  `neg`/`add`/... are operators), so I kept it explicit.
- **`codegenImpl` can't return a comptime value.** `arrayLength` of a sized array wants to return
  `snip(16, abstractInt)` but has to return a node. Letting `codegenImpl` return a `Snippet` would fix
  that and the type mismatch above.
- **Pointer arguments**: the IR has one `addressOfKind`, but WGSL output had two spellings depending
  on who produced the `&` (std vs. conversions/`d.ref`). Making that a formatting rule ("`&` directly
  inside a call argument is bare") would have broken the `(&arr)` snapshots, so the spelling depends
  on history, not structure. A from-scratch flattener should pick one spelling.
- **Template-argument builtins** (`bitcast<T>`, `bufferView<T>`, `bufferArrayView<T>`) want a
  `templateArgs` operand on `builtinCallKind` instead of the special case on the name.

## Integration status

- `tests/std`: 519/526 pass. The 7 failures aren't caused by std code:
  - `typeOf` (3) and `typeOf of an abstruct` (2): `&&`/`||` come out bare (`t1 && t2 && t3`), the
    snapshots have `(((t1 && t2) && t3) && t4)` and `result = (result || true)`. Spelling of logical
    operators is the generator's / flattener's call (the contract table says bare, the snapshots
    say otherwise for these).
  - `typeOf of a struct` and `isKnownAtComptime ... runtime-sized array`: the old generator emitted
    declarations as a side effect of resolving them (`Schema()` → `struct Schema`, `items.length` →
    `var<storage> items`) even when std threw the value away (the comparison folds to `true`,
    `isKnownAtComptime` drops its argument). With the IR, declarations are only reachable by
    reference, so they're gone. Reproducing it would need a `useKind` for every global resolved while
    generating a function, which is resolution's/generator's decision, not something std should do
    per function.
  - `intdiv with u32 mixed with i32`: the snippet snapshot now has an enumerable `resolved: false`
    field (`SnippetImpl.resolved` in data/snippet.ts). Making it non-enumerable (or a symbol) would fix
    this and the `CAPTURE` snapshot's extra field.
- Whole package: 94 failed / 3311 passed when I last ran it. I went through the diffs and none
  point at std (pipelines throwing `Not a statement: 1284`, `makeUniqueIdentifier`, declaration
  order, error trace shapes, snippet values being nodes in `CAPTURE`/memberAccess tests).
