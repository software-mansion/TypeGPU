# Acceptance of `packages/typegpu/tests/tgsl/` (acc-tgsl)

Branch `ir-v2-acc-tgsl`, head `77b323814` (it merges ir-v2 at 9a0f7c883 and acc-top at 85f93dca2).
Compared with the old generator's corpus (`corpus-3/base`, f68ea99c7) in `cmp-final2.json`.

## Counts

| | Start (0c8a692be) | End (77b323814) |
|---|---|---|
| Different modules | 119 | 0 unexplained besides F5's 2 |
| Different record groups | 2 | 0 (both in `tgsl-log-linker`) |
| Role change | 1 | 0 |
| Missing | 5 | 1 (the renamed test, `tgsl-hoist`) |
| Failing tests in the area | 147 in 18 files | 2 in 2 files (F5's rows) |

At the end, by row: 223 identical, 87 equivalent, 45 equivalent under the canonical rules, 112 accepted in the ledger, 12 added, and 2 unexplained (F5, below). Naga: no new rejections, and 9 rows are now valid where they were not.

Gate (`check.py cmp-final2.json '--area=^packages/typegpu/tests/tgsl/' --list`) exits 1. The two rows left are F5's own decisions, which the brief says not to fix or ledger:

- multiplication.test.ts, 'multiplying u32 with a float literal should implicitly convert to an f32' #0: `0.01f` became `0.010000000474974513f`.
- extensionEnabled.test.ts, 'should include extension code when the feature is used' #0: `6.599609375f` became `6.6015625f`.

The F5 report (`docs/ir-v2-notes/reports/fix-f5.md`) keeps both. acc-rest left its F5 rows unexplained in the same way, so I did the same. The brief asks for exit 0 here and also says not to touch F5's rows, so I couldn't satisfy both.

Whole suite (`--project='!browser'`): 421 failing at the first merged head, then 6 at the end, with no test newly failing because of my commits. Most of the drop is from the other tasks' merges.

## Defects fixed

All are in SHARED commits; tsc and oxlint are clean, and the whole suite has no new failures.

- 351cdce21 `SHARED:` comptime callees get their array-literal arguments as JS arrays and runtime arguments as a `RuntimeArgument` that prints its source. `MatrixColumnsAccess` exposes the columns of a known matrix to comptime code. `tests/std/range.test.ts` gets its old message back ('tgpu.unroll(values)').
- 034f04784 `SHARED:` error messages as specific as the string generator's:
  - call arguments are described as written;
  - the Finite Math Assumption error is raised again for non-finite values;
  - a struct or array passed to a composite cast gives "Cannot convert ...";
  - the "Default value ... is invalid" error is back for module-scope variable defaults;
  - "property ... in object literal is of unknown type" is back;
  - writability is checked against the origin a `const` was recorded with;
  - assigning an explicit pointer to a non-pointer gives "references cannot be assigned ... Try ...".
  
  `tests/std/numeric/intdiv.test.ts`'s warnings (`d.u32(101)` and others) are as at f68ea99c7 again.
- 3739e722f `SHARED:` the implicit-conversion warning for a binary operand prints the source (`d.i32(1): i32`) again, where it printed the folded node (`1i: i32`).
- bc726e8dc `SHARED:` a GPU callable's arguments are spelled as written in its errors, declarations too. While a callee runs, the generator holds the call's argument sources, tied to the calling function's scope. `d.ref` errors read `d.ref(myConst.$)`, `d.ref(myConst.$.x)` and `d.ref(Math.sin)` again. ref.test.ts is back to the f68ea99c7 text; acc-top's a3423fa6b had accepted the less specific `myConst`, `myConst.x` and `sin`.
- Tests (30a422dd8):
  - letDeclaration compares IR facts.
  - consoleLog's shellless entry vertex returns `$position`, because the old shader was invalid WGSL and F36 rejects it.

## Rules added

None. I merged the other tasks' wgsl-equiv rules: c444cb504, ba9f51ca6, 22fe579e3, and bc16d7883 together with its revert 139faf1e9.

## Ledger classes (112 rows)

Each class's sentence is in `ledger-acc-tgsl.json`. I checked these rows by hand:

- **tgsl-unreachable (92)**: 54 in accessIndexOrigin, 25 in sideEffects, 8 in wgslGenerator, 4 in memberAccess and 1 in conversion. `unreach.py` dropped the declarations nothing uses from each old module. All 92 are then identical to the new module.
  - sideEffects 'impure accessor call' #0: only `impuritySource` and `impureInt` disappear, because the test inspects the effect flag in JS.
  - accessIndexOrigin '...indexed with a constant > uniform' #0.
  - wgslGenerator 'warns when an excess property with side effects is omitted' #0: the warning is still asserted and passes.
  
  In no test file is the vanished declaration the test's subject. accessIndexOrigin and memberAccess check origins and snippets, sideEffects the effect flag, wgslGenerator types and the excess-property warning, and conversion the data type.
- **tgsl-test-input (5)**:
  - wgslGenerator 'creates correct resources for numeric literals' #0 to #3: the old helper rewrote the inspected function into `fn item() {}`. The new one returns `12`, `12.5`, `-259084288i` and `0.0012`.
  - consoleLog 'Works for shellless entry functions' #0: the test input was changed (see above).
- **tgsl-log-linker (3)**: consoleLog 'generates logs for a pipeline after describing its helper without a root' #0, #2 and #3. The pipeline now logs, where the old one reused the no-op helper. The old test was `it.fails`, so this is a fix.
- **tgsl-fold (3)**:
  - nameClashes 'predeclared types' #0: `mat4x4f(0,…)[0i].x` becomes `0f`.
  - wgslGenerator 'pow for integer powers' #0: `let k = 1f` becomes `const k = 1f`.
  - wgslGenerator 'd.arrayOf origin should be constant' #0.
- **tgsl-let-address-taken (2)**: binaryLogicalOps '&& returns runtime rhs' and '|| returns runtime rhs'. The new output is a `var`; the old took `&` of a `let`, which WGSL rejects.
- **tgsl-required-enable (2)**: typeInference 'infers correct numeric array type', in both the wgsl and the js describe blocks. `enable f16;` is added; the old output was invalid.
- **tgsl-unroll (2)**: wgslGenerator 'block externals do not override identifiers' (`let x = list[0u];`, then the block's own `x_1`) and 'block externals are respected in nested blocks'.
- **tgsl-fixed-binding-order (1)**: handleAliases 'aliases a fixed sampler and a fixed texture view'. The two bindings swap, and the bind group comes from the same table. This is consistent with acc-top's `top-automatic-group-order`.
- **tgsl-default-copy (1)**: shellless 'binds a memory-backed default param value with `argument` origin'.
- **tgsl-hoist (1)**: the missing row 'warns when struct constructor reorders properties with side effects'. It was renamed 'evaluates struct properties with side effects in source order' (added row). It asserts the hoisted `let second`/`let first` order and that no warning is printed.

The 12 added rows are:

- the renamed test above;
- ten more captures in the consoleLog rootless-helper test, because it logs now;
- shellless 'allows default parameters capturing' #1, because the test resolves twice to read origins and nodes.

## Snapshot files

Updated, one file per command, each diff read:

- argumentOrigin, codeGen, conversion, entryFnParamPruning (4bc448a23)
- binaryLogicalOps, comptime, handleAliases, typeInference (6a6de6d99)
- consoleLog (ed6b79074)
- infixOperators, nameClashes, operatorOverloads (58cf4565c)
- shellless (67f225e43)
- wgslGenerator (e8b522d78)
- multiplication: only the two tests that differ in parentheses (dd701f28e)

Not updated:

- extensionEnabled.test.ts and multiplication.test.ts's 'u32 with a float literal': these are F5's rows.
- The other files in the area had no shader snapshot to change.

Tests I edited beyond `-u`:

- letDeclaration and multiplication compare IR facts where they compared old snippet objects. The asserted values are unchanged (`'a', f32, 'local-def'`; `0.001, f32, 'constant'`).
- shellless 'allows default parameters capturing': `-u` would have stored a raw IR dump, so it compares facts (type, origin, side effects, expression) again. The facts are now `abstractInt`/`constant` where they were `i32`/`argument`. The shader is the same in both generators (`const a = 3;`), so the new facts match what is emitted.
- wgslGenerator: the hoisting test is rewritten (above), and the stale `gen-stmt` marks are removed.

## Failing tests at the end (whole suite: 6)

- tgsl/multiplication 'u32 with a float literal' and tgsl/extensionEnabled: F5's decisions, as above.
- Outside my area, failing before my work and not touched by it:
  - tgslFn 'resolves a function with a pointer parameter'
  - std/bitcast 'works for primitives'
  - std/bufferView 'passes buffers only to parameters of the same or a smaller size'
  - docs clouds example 'should produce valid code'

## Changes a user can see

- Error and warning text:
  - Trace frames name argument types in WGSL spelling (`Foo` for `struct:Foo`, `ptr<function, vec3f>` for `ptr<function, vec3f, read-write>`).
  - A tgpu.fn argument conversion error gains the callee's frame (`fn:internalTestFn`).
  - Calling translate4 with no arguments says 'translate4 expects 2 arguments, got 0.' where it used to crash.
  - binaryLogicalOps' non-bool rhs error names the expression and its type.
- `console.log`:
  - In a rootless describe it leaves no `/* console.log() */;` line.
  - Log helpers are named `serialize`, `logSerializer` and `log_1` with parameter `arg` (they were `serializeU32`, `log1serializer`, `log1` and `_arg_0`).
  - A pipeline linked after a rootless describe now logs.
- Unrolled loops lose their `// unrolled iteration #N` and `// ---` comments.
- Locals get names unique within a function (`i_1`, `temp_2`).
- A parameter is renamed only when its function also uses the global it would shadow.
- A raw snippet ending in a line comment puts its `;` on the next line, where it used to sit inside the comment.
- Struct construction with side effects keeps source order and no longer warns.
- f16 shaders start with `enable f16;`.
- A local whose address is taken is a `var`.

## For a human to decide

1. The two F5 rows, and with them whether the gate may exit 1 for this area.
2. nameClashes 'should differentiate parameter names from existing declarations': bar's parameter is still called `foo` next to `fn foo`. That is valid WGSL because bar never calls `foo`, and the next test covers the case where it does. The test's title no longer describes its snapshot. Should the title change, or the namer?
3. The log helper names, and the removed unroll and `console.log()` comments. These are cosmetic but show up in shaders users read.
4. a3423fa6b (acc-top) had accepted less specific `d.ref` messages. I restored them in ref.test.ts, outside my area, after the shared fix. acc-top may want to know.

## Hurdles, and where the brief was wrong

- sideEffects.test.ts has no hoisting and no warning. The reorder warning test is in wgslGenerator.test.ts.
- The area has 24 test files, not 18. 18 was the number of files with failing tests.
- Running vitest outside CI fills an empty inline snapshot. Use `CI=1` for checking runs.
- My earlier cherry-pick of ba9f51ca6 is not in the branch, but the commit arrived through ir-v2.
- The earlier cherry-pick of bc16d7883 conflicted with `pointer-roundtrip`. It is in through acc-top's merge, together with its revert.
