# Task `ir-v2-small-typing`: type rules as data, and only the rules the default path needs

Common rules: `<scratch>/rebase/small/COMMON.md`. Read them first. Branch `ir-v2-small-typing`. Report folder
`<scratch>/rebase/small/typing/`.

## Your part

The largest single cost of the branch, Rolldown minified:

| Module | `main` | `ir-v2` |
| --- | ---: | ---: |
| `wgsir/typing.js` | 0 | 13,777 |
| `core/function/callArguments.js` (the typed-call choke point) | 0 | 4,998 |
| `wgsir/layout.js` | 0 | 1,535 |
| `data/assignInfixOperators.js`, `wgsir/typeNodes.js` | 372 | 1,095 |
| `tgsl/conversion.js`, `tgsl/infixDispatch.js` (deleted on `ir-v2`) | 5,495 | 0 |
| Sum | 5,867 | 21,405 |

**Target: this group at 9 kB or less**, about 5 kB brotli off the resolve entry. `main` does the part of this job it does in
5.9 kB. The new code is stricter and follows WGSL, which is worth bytes, but not 15 kB of them.

## Direction

`report.html` ("Typing on nodes", and step 6 of the plan) says how the module came to be: one module answers every type
question, in two layers. The WGSL layer says what type WGSL gives an expression or that it is ill-typed, and the parser and
the validator use only that. The TypeGPU layer inserts the casts the generator wants and ends in the WGSL rule. The module
"knows all of WGSL's rules because the parser and the validator need them too". Both of those are outside the resolve
entry, and the resolve entry pays for them.

- **Split by client.** Find out, per exported function and per rule, who calls it on the default path. `attr.mjs` and a
  function-level parse of the plain bundle tell you what is actually in the resolve bundle. Rules that only the validator
  or the parser ask (for example: is this expression well typed, when the generator built it and knows) move to a module
  the default path does not import.
- **Rules as data.** Overload families of builtins, operators and constructors are now code, or tables of JavaScript
  objects. A family can be a short string in a small signature language, decoded on first use
  (for example `"T,T->T|vecN<T>,T->vecN<T>"` with class letters for scalar classes). 138 std functions share a few dozen
  families (`core/function/signatureFamilies.ts`). Measure one family as a string against its current form before
  converting the rest. Conversion ranks are a small matrix. Type names for error messages are derived from nodes.
- **`callArguments.ts`** decides arity, overload, conversion, folding and the result node for every std function, operator
  and constructor. Its rule for printing conversions was written four times on this branch
  (`ir-v2-notes/reports/fix-f1.md`, `fix-f5.md`, `fix-d-numbers.md`). Do not change what it decides. Look at how it is
  written: the same decision made per call site, error text assembled eagerly, closures per call.
- **`layout.ts`** is on every resolve because the raw signature reader builds buffer types through it (`size-2.md` section
  4). If the default path can do without it, that is 1.5 kB.
- The check for constants that do not fit (`fix-d-numbers.md`) and the f32/f16 folding stay exactly as they are in effect.

What the type rules must still do, with tests that pin it: `packages/typegpu/tests/gen/precision.test.ts`,
`tests/review-d.numbers.test.ts`, `tests/internal/wgsirTyping*.test.ts`, and the 208 recorded disagreements with the old
schema rules that now follow WGSL (report, "What it is for").

Files you own: `wgsir/typing.ts`, `wgsir/typeNodes.ts`, `wgsir/layout.ts`, `wgsir/builtinTypes.ts`,
`core/function/callArguments.ts`, `core/function/signatureFamilies.ts`, `data/assignInfixOperators.ts`. Std descriptor
files (`std/*`) are another task's only where the merge touches them: change the encoding of a descriptor's signature
there if your design needs it, in small commits.
