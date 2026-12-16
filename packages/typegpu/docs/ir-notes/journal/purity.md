# IR purity journal

## Baseline (before any change)
- `pnpm vitest run --project='!browser'` (repo root): 25 failed | 4384 passed | 2 skipped (4411), 10 failed files.
  All failures in @typegpu/gl (22) and @typegpu/three typegpu-node.test.ts (3, WebGL backend; brief said 2).
- `tsc --noEmit -p packages/typegpu/tsconfig.json`: clean.

## Inventory (grep `stitch|rawExprKind|rawStmtKind|rawDeclKind` in packages/typegpu/src, outside wgsir/)
`stitch` itself already had zero callers when I started (only its definition + the `rsnip` type fill-in).

User-authored (keep):
- core/function/fnCore.ts        rawDeclKind  `tgpu.fn` with a WGSL string body (+ useKind markers for externals inside its parts)
- core/declare/tgpuDeclare.ts    rawDeclKind  `tgpu.declare`
- core/rawCodeSnippet/...        rawExprKind  `rawCodeSnippet`
- core/resolve/moduleRoots.ts    rawStmtKind  `tgpu.resolve` template

Internally generated (convert):
1. std/codegen.ts `addressOfArg`  `&x` for atomics, workgroupUniformLoad, bufferLength (`pointerBuiltin`)
2. tgsl/accessProp.ts             `arrayLength(&x)` for `.length` of runtime-sized arrays
3. std/bufferView.ts              `bufferView<T>(&buf, off)` / `bufferArrayView<T>(&buf, off, size)`
4. data/matrix.ts `trig`          `-sin(a)` in rotation helpers
5. tgsl/wgslGenerator.ts `expressionStatementOf`  `[rawStmtKind, [expr, ';']]`
6. tgsl/consoleLog/logGenerator.ts  `/* console.log() */` fallback (resolve without a pipeline)
7. tgsl/consoleLog/serializers.ts   library-written WGSL-string `tgpu.fn`s (log functions + serializers) -> rawDeclKind
   (not found by the grep, found by reading the console.log path)
Already structured: isCloseTo (uses `bare` binary flag).
8. core/root/init.ts            `mainCompute` of createGuardedComputePipeline, a WGSL-string computeFn (found by the docs count)
9. common/fullScreenTriangle.ts `common.fullScreenTriangle`, a WGSL-string vertexFn (found by the docs count)

## Decisions

### `&x` (atomics, workgroupUniformLoad, bufferLength, `.length`, bufferView)
- (a) structural rule "address-of directly inside a builtin call prints bare": REJECTED. `std.arrayLength(arr)` and
  for-of over a runtime array print `arrayLength((&values))` while `.length` prints `arrayLength(&values)`.
  Identical IR (builtinCall arrayLength [addressOf(globalVar)]), so no rule over structure can tell them apart.
- (b) other shape: none, WGSL has no other spelling of address-of.
- (c) CHOSEN: optional trailing `bare` flag on addressOfKind, mirroring `binaryKind`'s. Set only by std's
  `addressOfArg` and accessProp's `.length`.
- Side effect on name order: `isDeferred` unwraps address-of, so a bare `&global` arg would now be named after the
  other args. The legacy `stitch` resolved `&${x}` on the spot, so `isDeferred` returns false for a bare address-of.
  No snapshot depended on it either way (tested both), kept because it's the faithful legacy order.

### `-sin(a)` in rotation helpers
- (a) "unary minus over a call prints bare": REJECTED, user code `mat2x2f(cos(a), -(sin(a)), ...)` (jelly-slider,
  vaporrave, caustics) is the same structure (unary '-' over builtin sin, directly in a matrix/vector constructor).
- (b) `sin(-a)` prints differently; `-1 * sin` too.
- (c) CHOSEN: optional trailing `bare` flag on unaryKind.

### `bufferView<T>` / `bufferArrayView<T>`
- CHOSEN: builtinCallKind whose template argument is derived from the node's type (pointee of the ptr result type),
  like `bitcast`. Why not a dedicated node: the WGSL parser (`parse/parser.ts`) already produces exactly this shape
  for parsed `bufferView<T>(...)` calls, so the generator and the parser now agree; a new kind would force every
  flattener to add a case for something that is semantically just a call. Downside: the flattener special-cases two
  more names (it already special-cases bitcast).

### Comptime expression statements (`[rawStmtKind, [expr, ';']]`)
- New node `exprStmtKind` = 1044, `[exprStmtKind, expr]` -> `expr;`. Calls stay bare statements.

### `/* console.log() */;` (console.log without a pipeline)
- (a) none; (b) a plain `commentKind` prints `// console.log()`.
- (c) CHOSEN: optional trailing `block` flag on `commentKind`, printed `/* text */;`. The snippet's value is
  now a statement node; console.log is void, so it can't appear inside an expression anyway.

### stitch
- No callers left -> deleted `core/resolve/stitch.ts` and the "fill in the type of a typeless raw expr" branch in
  `rsnip`. `rawCodeSnippet` (the only producer of a typeless raw expr) now fills the type itself.

### Library WGSL-string functions (mainCompute, fullScreenTriangle, console.log)
- The library isn't run through unplugin-typegpu, so it can't use 'use gpu'. Hand-writing tinyest ASTs was
  considered: deterministic but the 'use gpu' printing differs (`if (any((id >= size)))`, no blank lines), so
  byte-identity would still need flags, plus a fragile hand-written AST.
- CHOSEN: `irImplementation(build)` (core/function/irImplementation.ts): a function implementation marked with a
  symbol; fnCore calls `build(ctx, { nameHint, argTypes, returnType, entryInput })` and wraps the FnDecl. The shell
  (computeFn / vertexFn / fn) stays the same object, so pipelines, `.with`, `.$name` work unchanged.
- Hurdle: both functions were named by unplugin's autonaming of the library source in tests/docs (the variable name).
  The IR versions are named explicitly with `.$name(...)`.

### console.log serializers (log fn, compound/struct/array serializers, 23 base serializers, nextByteIndex)
- Rebuilt with `irImplementation` on the same `fn` shells (so `.with(dataBufferSlot, ...)` memoization,
  `.$name`, per-log identities all stay as before).
- Hurdle 1, declaration order: WGSL-string functions declared their externals (text order) before anything else.
  The structured log fn would name `indexBuffer` (assignment value goes first when the target is a deferred global)
  before `dataBlockIndex`. Fixed with a leading `[useKind, dataBlockIndex]`. Everything else naturally lines up.
- Hurdle 2, signatures: raw-fn headers spelled types without whitespace (`array<u32,4>`), covered by consoleLog and
  log-test snapshots. No structural rule can apply (a 'use gpu' fn with an array param prints `array<u32, 4>`).
  CHOSEN (c): `compactSignature` flag at index 7 of fnKind.
- Hurdle 3, text: `if (dataBlockIndex >= N)` and `dataByteIndex + 1u` were unparenthesized -> `bare` binary.
- Hurdle 4, `fn log1serializer() {\n\n}` (empty compound) -> body `[blankLineStmt]`.
- KNOWN TEXT CHANGE (no snapshot covers it): f16 / vec3h serializers print `vec2f(f32(n), 0.)` instead of
  `vec2f(f32(n), 0.0)`. Abstract-float literal 0 is canonically `0.`; the old text was a literal string. Same value.
  Verified all 23 base serializers' bodies against the old templates by script: 21 identical, these 2 differ.

### Optional cleanups
- trailing `return;`: tried removing the flattener's strip (generator already pops a top-level bare return).
  All snapshot tests still passed, but `tests/internal/flattenWgsl.test.ts` (flattener owner) asserts the
  flattener strips it ("drops a trailing `return;`", "flattens every kind of statement"). Restored it. Recommendation:
  keep it in the generator only (IR states intent; every target benefits) and drop the flattener unit-test
  expectation, decided by the flattener owner. NOTE: the removal was briefly swept into commit 70c51c73d by the
  orchestrator; it's restored in the working tree.
- arrayLength of fixed-size arrays: the node is `[literalKind, abstractInt, n]` while dualImpl concretizes the
  snippet to i32. Making the literal i32 prints `4i` (text change: snapshots expect `4`); leaving the snippet
  abstract changes conversions at use sites (e.g. `i < arrayLength(arr)`). Not fixable without a text change or a
  flag. Left as is.
- describeNode: the flattener's `expr` names (and emits!) declarations as a side effect, describeNode must not.
  Reusing it needs a side-effect-free "describe" mode in the flattener (hints instead of names). Note that
  stringifySnippet already imports `stringifyType` from flattenWgsl.ts, so bundle-wise the flattener is already
  pulled in wherever error messages are. Not done (flattener-owned).

## Docs examples (apps/typegpu-docs/tests/individual-example-tests), counted with a temporary walk at the end of
`generate()` (resolutionCtx.ts, removed afterwards; it got swept into commit 703769a7d and is deleted in the tree)
- before: 269 raw nodes over 228 generate() calls, 23/63 examples raw-free.
  169 console.log serializers (log-test), ~85 `mainCompute` (guarded pipelines) + `fullScreenTriangle`,
  plus user WGSL.
- after: 7 raw nodes, 61/63 raw-free. Remaining, all user-written:
  function-visualizer: 3x `interpolatedFunction` (tgpu.fn WGSL string) + 3x rawCodeSnippet (user's math text)
  xor-dev-runner: 1x `mod` (tgpu.fn WGSL string)

## Final state
- tsc clean. Full suite: 354 files passed, 4620 tests passed, 2 skipped, 0 failed.
