# Review D

Branch `ir-v2-review-d`, commit `19c333bc6` (on top of `ba707c886`). Five new test files, 12 tests, 10 findings:

- `packages/typegpu/tests/review-d.numbers.test.ts`
- `packages/typegpu/tests/review-d.hoisting.test.ts`
- `packages/typegpu/tests/review-d.copies.test.ts`
- `packages/typegpu/tests/review-d.js.test.ts`
- `packages/typegpu-gl/tests/review-d.test.ts`

`timeout 900 node_modules/.bin/vitest run --project='!browser'`: 12 failed, 5160 passed. The 12 are these tests and nothing else.
Both packages type-check and the files pass `oxfmt --check` and `oxlint`.

"Old" means `f68ea99c7`. I ran every test against a checkout of it, except the JS test, because `typegpu/cpu` doesn't exist there.

## Findings

| id  | severity | what goes wrong | old generator | test |
| --- | --- | --- | --- | --- |
| D01 | invalid | A named negative constant next to a u32 is printed bare: `const a = -1; return x + a;` gives `x + a`, and Naga rejects it ("u32 cannot represent -1"). The same happens with comparisons, `max`, `select`, ternaries, array elements, `x + -a`, `x + (a - b)`, `%` and `x & ~a`. | No, regression. Old printed `u32(i32(x) + a)`, which is valid. | `D01 a named negative constant added to a u32 gives valid WGSL`, `D01 a u32 compared with a named negative constant gives valid WGSL` |
| D02 | invalid | A named constant that the destination type can't hold is passed through bare. Examples are `const a = -1; return a;` as u32, a struct field, an argument, an assignment, a compound assignment, a vector component, or `3e9` as i32. The same value written as a literal is wrapped, with a warning. | Yes, old printed the same invalid code. | `D02 a named negative constant returned as u32 gives valid WGSL like the literal does` |
| D03 | message | An f32 or f16 value that overflows at generation time (`d.f32(3e38) * 10`, `x * 1e39`, `d.f16(65504) * 2`) throws a plain `Error` from the WGSL printer: "…out of range for f32, in 'kind 1280'". There's no resolution trace, and the name of the function is lost. | Partly. Old printed the invalid literal `3.000000005497756e+39f` and didn't throw, so it was invalid instead. | `D03 an f32 product that overflows at generation time is reported with the resolution trace` |
| D04 | message | A folded infinity that is implicitly converted to i32 silently becomes `0`. For example, `id(d.i32(1) / d.i32(0))` prints `id(0i)`, and returning it from an i32 function prints `return 0i`. | No, regression. Old threw the Finite Math error. | `D04 an infinite folded quotient passed to an i32 parameter is rejected, not turned into 0` |
| D05 | invalid | An atomic operand captured before a reordered struct literal is copied: `let operand = counter; atomicAdd(&operand, …)`. An atomic can't be declared locally, and the add would hit a copy anyway. | No, regression. Old was valid and kept the original order, with a warning. | `D05 an atomic operand before a reordered struct literal stays the atomic variable` |
| D06 | crash | `p.a = Pair({ b: tick(), a: tick() }).b` is rejected with "Arguments with side effects in an order WGSL evaluates differently can only be used in a statement…". It is a statement, and the contract's reject list doesn't include member assignment. | No, regression. Old resolved it, with a warning. | `D06 a reordered struct literal on the right of a member assignment resolves` |
| D07 | crash | `bump(local, Pair({ b: tick(), a: tick() }).a)` with `local = d.ref(0)` throws "Cannot hoist side effects across a pointer argument." A pointer to a function-local `var` can be held in a `let`. | No, regression. Old resolved it. | `D07 a d.ref argument before a reordered struct literal resolves` |
| D08 | wrong | `for (const e of std.copy(arr.$)) { e.x = 1; … }` over a private array iterates `let e = &arr[i]`, so it writes into `arr`. The JavaScript writes into a copy. | No. Old rejected the loop ("for...of loops only support std.range or iterables stored in variables"). The new generator accepts it and prints a valid program with a different meaning. | `D08 writing the element of a for-of over std.copy of a private array leaves the array alone` |
| D09 | wrong | GLSL and JS: `const e = arr.$[i.$]; i.$ = 2; e.x = 1;` writes `arr[2]` instead of `arr[0]`. The JS target returns 10 where 1 is right. WGSL is correct (`let e = &(*arr)[*i]`). | GLSL: no. Old printed WGSL pointer syntax into GLSL, which was invalid. JS: no, the target is new. | `D09 GLSL keeps the element a pointer alias chose before its index pointer changed`, `D09 the JS target writes the element a pointer alias chose before its index pointer changed` |
| D10 | invalid | A `d.ptrUniform` parameter is printed as `inout S s`, and ANGLE rejects the call: "l-value required (can't modify a uniform)". | Yes, it was invalid in a different way. Old printed `ptr<uniform, S>` into GLSL. The test passes on old only because it checks for `inout`. | `D10 a pointer parameter into uniform memory is not printed as inout` |

By severity:

- wrong: 2 (D08, D09)
- invalid: 4 (D01, D02, D05, D10)
- crash: 2 (D06, D07)
- message: 2 (D03, D04)
- cosmetic: 0

Regressions against old: D01, D04, D05, D06, D07. D08 is a new wrong program where old gave an error.

## Five to fix first

**D09, `removePointers` treats a by-reference parameter as stable** (`packages/typegpu/src/wgsir/passes/pointers.ts:22`). A pointer `let` becomes an alias, and `hoist` saves an index into its own `let idx` only when `isStable(index)` is false. `isStable` accepts `paramKind`, and also `unaryKind` of anything stable. So `*i`, where `i` is a pointer parameter, counts as stable. After the pass, `i` is a by-reference parameter and a read of `*i` is a read of memory that a later statement changes. The alias `arr[*i]` is then evaluated at each use, after `i = 2u`. WGSL is right because it keeps the pointer. A deref (`*`) of a parameter, or any by-reference parameter, has to count as unstable. Both GLSL and JS go through this pass, so one fix covers both.

**D08, `for … of` drops the copy marker** (`packages/typegpu/src/tgsl/forOfUtils.ts:94`). `std.copy(arr.$)` returns a box holding a `Copy`. The for-of path turns every box into a node with `g.ctx.toNode(iterable)` before it checks anything, and that strips the `Copy`. What's left is the private variable `arr`. Its origin isn't a value origin, so the "stored in variables" check at line 100 passes, and `stableIterable` hoists `&arr` (line 170). The elements are then `&arr[i]`. The loop should either iterate a `var` copy, like `const c = std.copy(arr.$)` would, or reject the copy the way old did.

**D01, an abstract name is handed to WGSL to convert** (`packages/typegpu/src/core/function/callArguments.ts:372`). For `ACTION_ABSTRACT_CAST`, a literal goes through `castLiteral`, which wraps it and warns. Any other abstract node is returned as is ("WGSL converts by itself"). WGSL does convert constant expressions, but only when the value fits, and the generator never checks. `const a = -1` is `abstractInt`, the peer rule (`inferredFromPeer`, line 152) picks u32 from `x`, and the printed `x + a` is rejected. Old avoided this by making the named constant concrete (`i32`) and converting the other side. The cause is the same in every operator, so one change covers D01. The same bare return covers D02, so that one change likely fixes both. Whatever the fix, it needs the constant's value, either by evaluating the name, or by giving a named abstract const a concrete type the way old did.

**D05 and D07, `Generator.after` captures operands without regard to what they are** (`packages/typegpu/src/tgsl/gen/generator.ts:172`). When a later operand hoists a statement, every earlier operand that isn't a box goes through `#capture`, which turns it into `let operand = <value>`. A pointer-typed value throws (line 181), which is D07. That covers `&local` too, even though a pointer to a function `var` is a valid `let`. A value that is a reference to memory, like an atomic or a whole array, is copied, which is D05. An atomic can't be copied, and an argument meant for `&counter` then points at the copy. The capture should depend on the operand: keep stable places (a variable, a pointer to one) as they are, take the address of a place that becomes an argument by reference, and only copy plain values.

**D06, a member assignment's right side runs without hoisting** (`packages/typegpu/src/tgsl/gen/statements.ts:470`). The right side of an assignment is generated with `g.withoutHoisting(read)` unless the left side is a plain variable (`ir.isValueDecl(lhs)`). That makes `p.a = <reordered literal>` an error, though it is a statement and nothing in the target depends on the right side. Only targets whose address has side effects need this. The same check rejects compound assignment and `for` initialisers. Those are listed in the contract, so I didn't file them, but they come from the same line.

## Looked at and found sound

- **Numbers.** Integer folds wrap like a GPU and print valid literals, where old printed `2147483648i` and `-1u`. `-0f` is fine. Ternaries with mixed types are fixed. `d.u32(5) > -1` folds to false with a warning, which follows the F1 rule. `a + b == 0.3f` is true on the GPU and false in JavaScript, in both generators. I checked shifts, compound assignment, vectors and matrices with scalars, f16/f32 rounding boundaries, and the smallest i32. Naga accepts all of them. A named i32 constant out of range is invalid in both old and new (D02 class).
- **The JS target.** I generated about 55 functions with `compileToJs` and compared the result with running the JavaScript directly. Everything matched except D09. f32→i32 clamps as WGSL does.
- **Hoisting.** Hoisting into `else if`, a `switch` discriminant, a ternary condition and nested operands keeps the right order. Texture and sampler operands captured into `let` are accepted by Naga.
- **Copies.** Member, index, nested ternary, array, a return without a shell, and a constructor argument all copy.
- **Names and bindings.** `_arg_<i>` and roots-first names are fine. Bindings behind `true ? b : a` and `false && …` are pruned and numbered correctly.
- **Default parameters.** One specialised function is generated per call shape, and evaluation order is kept. A `-1` default used as u32 is the D01 class again.
- **GLSL.** I compiled and linked all 42 vertex and fragment programs from the corpus with ANGLE: 42 out of 42 pass on new, 39 on old, no regressions. Names (`texture_1`, `a__b` → `a_b`) and keywords are fixed compared with old.
- **The ledger.** 744 rows. I checked samples by hand from `top-bare-expression`, `rest-unroll`, `pkg-three-glsl`, `tgsl-test-input`, `tgsl-log-linker`, `top-varyings-per-assignment` and the `pkg-gl` garbageCollection rows. Each matches its class. A scan of bindings, locations, entry points and numeric literals across all rows flagged only changes the ledger explains. All 92 `tgsl-unreachable` rows and the 3 `rest-reflection` rows remove code and change nothing else. Two `top-unreachable` rows differ only in blank lines. Of the WGSL entries Naga newly rejects, all 7 come from new tests or test artifacts outside the ledger (`buffer<>` syntax, a test helper `fn read_1() -> f32 {}`, R01's unmatched `x`).

One judgement call I didn't file: passing a private scalar or array element to a `d.ptrPrivate(d.i32)` parameter now throws "cannot take a reference to a scalar value", where old printed `incr(&g)`. It reads as a decided rule, not an accident.

## Not looked at

- Anything on a real GPU, and the browser test project.
- The `samplers` pass and entry point I/O in GLSL beyond what the corpus covers. My ANGLE harness compiles every entry as a fragment shader, so vertex-only builtins can't be checked that way.
- The linker, raw WGSL, and the `three` and `sdf` packages, except where the ledger rows touch them.
- `std` beyond numeric functions, texture functions in particular.
- Function isolation and reachability numbering were only lightly probed, through the cases above.

## What the design still invites

1. **Abstract values left for WGSL to convert.** `convertNode` prints a non-literal abstract expression bare and lets WGSL's constant evaluator convert it, but WGSL refuses values that don't fit (D01, D02). The CPU folder, on the other hand, keeps a promoted double for f32 and checks only that it is finite, not that it fits (D03, D04). Any new operator, builtin or destination that lets an abstract name or a fold through will produce the next invalid shader. The rule should be one function that knows the value and the destination and decides between converting, wrapping and throwing.
2. **`Generator.after` captures operands it doesn't understand.** Hoisting captures everything that came earlier into a `let`, and decides what it holds by a single "is it a pointer" check. References, atomics, arrays that a builtin wants by address, `d.ref` locals and textures each need a different answer (D05, D07). The next builtin that takes an argument by address, or a new resource kind, will hit this.
3. **Lowering passes that keep a node and change what it means, and acceptance by index.** `removePointers` keeps `paramKind` nodes but makes some of them by-reference, and `isStable` still reads them as values (D09). Any later pass that reasons about "stable", "pure" or "can be repeated" on the lowered module has the same trap. The acceptance comparison also matches captures by index, so one inserted or removed capture shifts the rest into whatever class absorbs it (seen in the `pkg-gl` garbageCollection rows, indices 1–3). I found nothing hidden that way, but the check wouldn't catch it.
