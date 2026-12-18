> Copied from the task's scratch folder. Links to logs and scripts point at files that stayed there.

# ir-v2-lean-walk

Branch `ir-v2-lean-walk`, from `023dc4115`. Head `381da4c29`. Ten commits, one of them `SHARED:`.

## 1. What changed

The typical app went from 306,010 / 81,938 B (minified / brotli) to 302,689 / 81,002 B (−3,321 / −936). The resolve entry went from
163,620 / 48,540 B to 160,308 / 47,735 B (−3,312 / −805). The generated corpus is byte-identical after every step.

Most of the saving comes from `DEV` gates. Some gates cover checks that WGSL repeats, so the browser rejects the shader
anyway. The others cover code that only words an error that production still throws. The rest comes from merging code
that did one job in two places:

- Call-argument sources (the `'someVec'` in "Cannot convert 'someVec' …") are now recorded only in development. The
  record moved out of `Generator` into module-level functions in `value.ts` (`noteSource`, `withCallSources`,
  `sourceOf`), so the bundler drops it. `Generator` no longer carries a sources map or a call stack.
- The switch statement checks for non-constant and duplicate selectors only in development. WGSL rejects both.
- `typing.evaluationStage` takes an `operatorsOnly` flag (`SHARED:` commit `787bf8f45`). `statements.ts` no longer has
  its own constant-expression walk.
- Local facts. `FnScope` stored five flags per local. It now stores one, `IMPLICIT_PTR`. `ALIAS`, `OWNS_COPY` and
  `BORROWED` were never read in a way the node could not answer. `MUTATED` is replaced by `markMutated(decl)`, which
  patches `let` into `var` at the one place that needs it. `forOfUtils.isNamedPlace` is replaced by
  `calls.rootIdentifier`, the same source climb `markMutated` uses.
- Assignment checks that WGSL repeats run only in development. These are assignment through a nested swizzle and
  assignment through a read-only pointer.
- Destructured parameters (`({ a, b }) => …`) go through `accessProp`, like any other member access. This replaced a
  hand-written lookup of struct fields and vector lanes.
- One `sharesMemory(ctx, node, copied)` helper replaces four copies of the "non-scalar reference that was not copied"
  test (`let`, assignment, array literal, ternary). `returnValue` and `callArguments` use `g.withExpectedType` instead
  of a hand-written save and restore.
- Wording-only code runs only in development. This covers the "Try 'd.ref(…)'" suggestions, the immutability reasons,
  the recorded origin of a constant, the Math and console method hints, the unsupported binary operator hints, the
  component-wise hint and the `std.not` hint. Production throws at the same point, with the general message.
- `unroll.ts` reads elements with `accessIndex` instead of its own `elementOf`. `construct.ts` builds matrix, struct and
  array parts in one loop. The switch statement's development checks sit in one block.

## 2. Steps

Sizes are from `appsize.mjs` (typical app, Rolldown production) and `bundle-size.mjs` (resolve entry, brotli). Lines
are net source lines removed (negative means added).

| Commit | What | App min | App br | Resolve br | Lines removed |
| --- | --- | ---: | ---: | ---: | ---: |
| `023dc4115` | base | 306,010 | 81,938 | 48,540 | |
| `678cee024` | call-argument sources only in `DEV` | 305,513 | 81,796 | 48,508 | −15 |
| `f7125b619` | switch selector checks only in `DEV` | 305,194 | 81,786 | | −5 |
| `787bf8f45` | `SHARED:` `evaluationStage(expr, operatorsOnly)` | — | — | | −4 |
| `a8bab85b7` | the walk asks typing for const-expressions | 304,995 | 81,721 | | 18 |
| `264c73c1a` | locals carry one flag | 304,727 | 81,615 | | 34 |
| `8a0bf1c7a` | write checks WGSL repeats only in `DEV` | 304,485 | 81,596 | | −2 |
| `5e45d33aa` | destructured parameters through `accessProp` | 304,354 | 81,456 | | −4 |
| `df124295a` | one `sharesMemory`, one `withExpectedType` | 304,285 | 81,476 | | 10 |
| `ba35b86e7` | wording-only code only in `DEV` | 302,849 | 81,024 | | −8 |
| `381da4c29` | unroll, construct and switch reuse the walk | 302,689 | 81,002 | 47,735 | 25 |
| | total | −3,321 | −936 | −805 | 49 |

`787bf8f45` changes only typing. It is measured together with `a8bab85b7`, which uses it. Resolve was measured at the
first step and at the end, not after every step. Brotli moves about ±50 B between builds of the same code, so
`df124295a` (+20 B brotli, −69 B minified) is within the noise. It stays because it removes four copies of one rule.

## 3. Behind `DEV`

Every gate below either keeps a check that WGSL repeats, or keeps only the wording of an error that production still
throws. The Naga checks used Naga 30.0.1 on the WGSL the walk emits with the gate off.

| Gate | What it checks or adds | In production | Confirmed |
| --- | --- | --- | --- |
| `noteSource`, `withCallSources`, `sourceOf` (`value.ts`) | the source text of a call argument, for "Cannot convert 'x' …" | the same error, naming the argument by its WGSL (`'&someVec'`, `'array<i32, 3>(1i, 23i, 3i)'`) | tests `tgslFn` pointer parameter, `wgslGenerator` init errors, `bufferView` buffers only to parameters |
| switch, non-constant selector (`statements.ts`) | "All of switch tests must be constant." | the IR validator rejects it ("a case selector must be a const-expression"); without the validator, Naga rejects it | Naga: "switch case selector must be a scalar integer const expression", for a `let` and for an `override` |
| switch, duplicate selector | "Duplicate switch selector 1." | Naga rejects it | Naga: "Multiple `switch` cases for I32(1)", also when the selector is a named `const` |
| assignment through a nested swizzle (`assertWritable`) | `v.xy.x = 1` | Naga rejects it | Naga: "invalid left-hand side of assignment" for `v.xy.x = 1f`; `v.x = 1f` passes |
| assignment through a read-only pointer (`assertWritable`) | writing through `ptr<storage, T, read>` or a uniform | the IR validator rejects it in tests ("the left side is read-only"); without the validator, Naga rejects it | Naga: "doesn't relate to a valid destination for a store" |
| recorded origin of a constant (`assertWritable`) | says "a tgpu.const" instead of what the node tells | the same error, with the origin read from the node | tests below |
| immutability reasons (`assertWritable`) | the reason a value can't be assigned ("arguments are immutable", …) | the same error, "the left side is not a reference to an existing value" | tests below |
| `suggestion()` (`expressions.ts`) | "Try using or defining a schema … 'const t = Schema(arr)'" and "Try 'd.ref(vec2u(…))'" | the same error without the suggestion | tests below |
| Math and console method lookup (`callValue`) | "Unsupported Math functionality 'Math.log1p()'. Use an std alternative …" and the console equivalent | the walk still throws at the same point, with the general error: "Function 'Math.log1p' is not marked with the 'use gpu' directive and cannot be used in a shader" | `jsMath`, `consoleLog` tests |
| `unsupportedBinary` (`binary`) | which std function replaces an operator on vectors | the same error, without the suggestion | `binaryLogicalOps` "suggests std function" |
| component-wise and `std.not` hints | ". For component-wise negation, use 'std.not'." | the same error, without the hint | `wgslGenerator` unary `!` test |

`propertyOf` in `functions.ts` also checks one thing only in development: destructuring a lane the vector does not
have, such as `({ w }: vec2f)`. In production the walk emits `p.w`. Naga rejects it with "invalid field accessor `w`".
No test asserts that message.

### New production-mode failures

At `023dc4115` production mode has 129 failures, all on `<lean>/prod-base-failures.txt`. At the head it has
183 failures. 54 are new, and none of the base failures went away. Every new one asserts an error message
or a snapshot of one. None compares generated code. By gate:

- **Immutability reasons and the recorded origin** (`assertWritable`). There are 34 such tests. Each still throws at the
  same point, with "the left side is not a reference to an existing value" in place of the reason.
  - `bufferBindings`: four tests, readonly and uniform, props and whole values.
  - `constant`: five tests.
  - `immediates`: mutating an immediate variable.
  - `gen/seams`: two tests, swizzle assignment to a constant.
  - `swizzleAssignment`: ten tests, immutable vectors and argument swizzles.
  - `tgsl/argumentOrigin`: six tests.
  - `tgsl/shellless`: three tests, omitted and default parameters.
  - `typegpu-three` `typegpu-node`: three tests, TSL storage buffers.
- **Read-only pointer** (`assertWritable`). One test: `std/bufferView` "keeps views of read-only buffers read-only".
  Production throws from the IR validator: "the left side is read-only".
- **Duplicate switch selector**. One test: `review-c1.control` F29. Production resolves it to `case 1i` twice, and Naga
  rejects that: "Multiple `switch` cases for I32(1) are present".
- **Non-constant switch selector**. One test: `switch` "disallows runtime tests". Production throws from the IR validator:
  "a case selector must be a const-expression".
- **Call-argument sources**. Four tests: `tgslFn` "resolves a function with a pointer parameter", `std/bufferView`
  "passes buffers only to parameters of the same or a smaller size", and `tgsl/wgslGenerator` "throws error when
  incorrectly initializing function" and "throws error when initializing vec4f with an array". Each throws the same
  error and names the argument by its WGSL.
- **`suggestion()`**. Eight tests, each throwing the same error without the "Try …" part:
  - `array` untyped external array
  - `ref`: three tests
  - `std/typeOf` "assigned to a variable throws"
  - `tgslFn` "disallows assigning template literals to variables"
  - `tgsl/typeInference`: two tests
- **Math and console lookups**. Two tests: `jsMath` "throws a readable error when unsupported Math feature is used" and
  `tgsl/consoleLog` "Throws when using an unsupported feature".
- **Unsupported binary operator hint**. Two tests: `tgsl/binaryLogicalOps` "suggests std function", comptime and
  runtime.
- **`std.not` hint**. One test: `tgsl/wgslGenerator` unary `!` "provides info about std.not".

That makes 34 + 1 + 1 + 1 + 4 + 8 + 2 + 2 + 1 = 54.

## 4. Tried, did not pay

- **Operand order as one pass (known case 1).** I did not prototype it. The walk names each temporary after its site:
  `operand`, `copy` for a copy box, `target` and the place name for assignments, member keys for object literals and
  entry outputs (`let operand = state`, `let copy = arg`, `let target_1 = &values[tick()]`). It also captures operands
  before a callee converts its arguments. A post-pass on IR only sees nodes. By then, whether a value was a copy box
  is gone, and so are the site names. Keeping the output identical would mean a new node kind that carries the hint,
  in `meta.ts` and the validator, which are another task's files. The pass would replace `after`, `ordered`,
  `inMemberOrder`, `#capture` and `hoist`, but it would need the same naming rules again, so I expect no saving.
- **One way to find the written local (known case 2), fully node-based.** It would change output. `d.ref(arr.length)`
  makes `arr` a `var` today, and a node-based climb does not see it. `d.ref(true ? a : b)` and ternaries with a known
  condition differ too. Only the source climb was shared (`rootIdentifier`). `refCall` already calls `markWritten`
  itself.
- **`DEV` on checks where production would emit a valid shader that does something else.** These stay:
  - early number checks (`checkNumber`)
  - repeated swizzle lanes
  - `break` and `continue` in an unrolled loop
  - duplicate object keys
  - the default-parameter check in shelled functions (without it the parameter is dropped silently)
  - assignment to an explicit pointer
  - `constantRoot` and `isReference` in `refCall`, which decide the output
  - switch fallthrough
- **`toNodeOrNull` in the switch.** It could fall back to `toNode` in production. That saves tens of bytes for one more
  `DEV` branch, so I left it.

## 5. For the maintainer

- **Short production messages throughout the walk.** The walk still ships its full error texts in production.
  Examples are "Switch statement cannot have non-trivial fallthrough …" and "All of switch tests must be constant …",
  which print the whole statement. The journal puts messages across the app at about 8 kB brotli. The walk's share is
  my rough estimate of 1.5–2 kB. Replacing them with short codes in production is a policy change, so I did not do it.
- **Destructured parameters now accept more.** `({ length }) => …` on an array parameter and `({ $ }) => …` on a pointer
  parameter used to throw "Cannot destructure". They now work like `param.length` and `param.$`. No test covered
  them, and the corpus does not contain them.
- **The production error for a call argument names the WGSL, not the source.** An example is
  `'array<i32, 3>(1i, 23i, 3i)'` instead of `'[1, 23, 3]'`. It is still specific, but it differs.

## 6. Checks

All checks ran at the head, `381da4c29`. The corpus, dev and prod runs used a clean detached worktree at that commit.

| Check | Result |
| --- | --- |
| Corpus byte-identical | Yes. Identical to the `023dc4115` capture after every step, 415 test files. |
| Suite, development | 5,406 passed, 0 failed, 1 expected fail (2 skipped, 1 todo). |
| Suite, production | 5,224 passed, 183 failed. 129 are on the base list, 54 are new and listed above, 0 no longer fail. |
| `pnpm run test:types` | Clean (exit 0). |
| `pnpm run test:style` | Clean: oxlint 0 warnings and 0 errors, prettier and oxfmt clean. |
| `pnpm run test:circular-deps` | Clean: dpdm finds no cycle. |
| IR validator | Zero rejections in the development suite. In production mode it rejects only two invalid programs whose checks are now `DEV`-only: `switch` "disallows runtime tests" and `bufferView` "keeps views of read-only buffers read-only". |
| Resolve time (`inter3.mjs`, against `wl/final`) | No slowdown. Run 1, paired median: particles −7.4 %, procedural +2.4 % (range −5.9 to +25.9 %, load ~20). Run 2, 24 rounds: particles −9.4 %, procedural −16.1 %. Allocation is lower in both workloads (0.55 → 0.51 MB, 15.6 → 15.2–15.5 MB). |
| Linker, parser, GLSL target, JS target | Their tests are in the suite and pass in both modes, apart from the base list. |

During the s8 checks one development run lost the `probability` example test to its 5 s timeout, at a load of about
45. It passes alone and at s9.

## 7. Hurdles, and where the brief was wrong

- The esbuild numbers in `appsize.mjs` barely move on `DEV` gates, so esbuild does not drop them there. Only the
  Rolldown number shows the gates.
- Putting the source record in `generator.ts` made import cycles (`generator` → `expressions`, `generator` → `calls`).
  It lives in `value.ts`.
- The machine ran at a load of 40–47 for long stretches. Example tests (gravity, probability) hit the 5 s timeout, and
  so did the 5,000-name timing test. Corpus captures ran with `--testTimeout=30000`. Records that were still missing
  were captured again at 60 s before diffing. A dev-suite failure that only appears under that load is listed in
  section 6.
- My first baseline capture overlapped my first edits. I took the baseline again in a clean worktree at `023dc4115`.
- The brief lists the duplicate swizzle lane as "probably stays". It stays. A multi-lane store is split into one
  store per lane, so without the check `v.xx = vec2f(1, 2)` would become a valid shader that writes `v.x` twice.
- Known case 3 needed one flag on `evaluationStage`, not a second walk in typing.
