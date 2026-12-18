# Task `cost-front`: what the walk and the typed calls do beyond `main`, and what each costs

Common rules: `<scratch>/rebase/small/COST-COMMON.md`. Read them first. Report folder `<scratch>/rebase/small/cost-front/`.
A second task, `cost-back`, does the same for the raw WGSL front end, the printer, the flattening pass, resources and
entry-function IO. Stay out of those.

## Your part

Everything between a `'use gpu'` function's syntax tree and the IR nodes of its body, plus the type rules. In the app
bundle, Rolldown minified:

| Here | Bytes | On `main` | Bytes |
| --- | ---: | --- | ---: |
| `tgsl/gen/statements.js` | 11,996 | `tgsl/wgslGenerator.js` (walk, conversion calls, text) | 32,894 |
| `tgsl/gen/expressions.js` | 9,701 | `tgsl/conversion.js` | 5,585 |
| `tgsl/gen/generator.js` | 4,267 | `tgsl/swizzle.js` | 1,062 |
| `tgsl/gen/functions.js` (not the entry IO in `entry.js`) | 3,961 | `data/snippet.js` | 1,175 |
| `tgsl/gen/calls.js` | 2,785 | `tgsl/generationHelpers.js` | 1,432 |
| `tgsl/gen/ref.js`, `facts.js`, `construct.js`, `value.js`, `copy.js`, `schemaCalls.js` | 6,400 | `data/ref.js` | 2,158 |
| `wgsir/typing.js` | 10,648 | `tgsl/infixDispatch.js` | 517 |
| `core/function/callArguments.js` | 5,488 | `std/numeric.js` | 6,607 |
| `core/function/signatureFamilies.js`, `std/signatures.js` | 1,385 | `std/operators.js` | 4,325 |
| `tgsl/stdLowering.js` | 2,123 | `std/boolean.js` | 1,840 |
| `tgsl/gen/typeName.js`, `std/reflection.js` | 1,641 | `data/vectorOps.js` | 3,007 |
| `std/numeric.js`, `operators.js`, `boolean.js`, `data/vectorOps.js`, `data/numeric.js` | 10,452 | `data/numeric.js` | 2,298 |
| `tgsl/forOfUtils.js`, `accessProp.js`, `accessIndex.js`, `shellless.js` | about 7,500 | the same four | about 6,000 |

About 78 kB here against about 69 kB on `main`. The walk on `main` also writes the text, so at equal behaviour this part
should be smaller here than there.

## Items to look for (none verified, the journal and the `fix-*` reports list more)

- Evaluation order: `Generator.after`, `ordered`, `inMemberOrder`, the capture rule, `hoist`, `withoutHoisting`,
  `withDestination`, `sideEffects.ts`, and every call site that threads operands through them.
- The numeric rule: abstract integer and float types on nodes, `checkMaterialization`, `inferredFromPeer`, the block in
  `callTyped` that concretizes literals beside abstract names, `castLiteral` with f16 rounding (`data/halfBits.ts`),
  `checkNumber`, the BigInt literals, `operandTypes`.
- Constant evaluation in the type rules: `evaluationStage`, `constantInt`, `evaluateInt`, `binaryInt`, and who needs them
  in a shipped path (switch selectors, array counts, shifts).
- Places and references: origins derived from nodes (`facts.ts`), implicit pointers, `ALIAS`, `OWNS_COPY`, `copy.ts`,
  `ref.ts`, the `let` that is patched into a `var`, `assertWritable` and its reasons, swizzle stores split into component
  stores, compound assignment through a captured address.
- `switch`: pruning at generation time, fallthrough analysis, duplicate selectors, `mayBreak`.
- Default and omitted parameters of shell-less functions, return type inference with converted returns.
- Struct casts, struct and array literals taking the expected type, `constructKnown`.
- Implicit conversion warnings and "as written" error text: `noteSource`, `withCallSources`, `describe`, `typeName`,
  `diagnosticType`, and `shared/tseynit.ts` (the JavaScript stringifier, 3.6 kB, on `main` too: say how much of it each
  branch needs).
- Folding on the CPU (`foldOnCpu`, `knownValue`, the `cpu` functions the operators carry).
- Imitations of `main`: `refersToLocalConst`, messages worded to match, anything commented as matching the old generator.
- `stdLowering.ts`: which std functions need more than a builtin name and why.

For each, read what `main` does in the same situation (`<scratch>/rebase/main/packages/typegpu/src/tgsl/wgslGenerator.ts`,
`conversion.ts`, `std/*`).
