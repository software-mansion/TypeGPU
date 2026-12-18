# Task `ir-v2-lean-types`: type rules and typed calls

Read `<scratch>/rebase/lean/COMMON.md` first. It holds the goal, the numbers, what you may and may not do, the checks and the report format.
Branch `ir-v2-lean-types` from `ir-v2-small` (`023dc4115`). Report folder `<scratch>/rebase/lean/types/`. Source paths below start at
`packages/typegpu/src/`. Row names are those of the two cost reports; each has a patch of the same name that shows the
lines.

## Your files

`wgsir/typing.ts`, `core/function/{callArguments,dualImpl,signatureFamilies,createCallableSchema,comptime}.ts`,
`std/signatures.ts` and the descriptors in `std/*.ts`, `tgsl/stdLowering.ts`,
`tgsl/gen/{typeName,describe,reflection}.ts`.
Not yours: the walk files in `tgsl/gen` (`ir-v2-lean-walk`), `wgsir/flatten` and `wgsir/{meta,index,layout}.ts`
(`ir-v2-lean-print`).

This is the group that grew most and stays largest after every behaviour is removed: conversions, typed calls,
signatures and std lowering are 20,364 B minified in the app against 5,585 B on `main`, and still 13,222 B with the
behaviours gone. Numeric std shrank by 7.6 kB in exchange, so part of this is rules that moved. Find out which part is
not: what do `typing.ts` and `callArguments.ts` hold that neither `main`'s `conversion.ts` nor its per-function
signatures held, and that no behaviour row explains?

## Known cases

1. **One type formatter** (row "Separate diagnostic type spelling", 1,042 B minified). `typeName.ts` spells types for
   messages, the printer spells them for WGSL, the raw reader has a third table. `describeType` already delegates to the
   printer for part of it. Messages are asserted by tests, so the schema-style names stay in development mode. What is
   only for messages can be `DEV`-only.
2. **Overload error wording** (1,105 B), **typed call arity** (482 B), **constructor shapes** (571 B), the rejecting
   half of **operator and update checks** (1,097 B), **named numbers range** (475 B): these reject. For each one find
   what the invalid program does without the check. Wrong arity or shapes in a WGSL call are rejected by the browser.
   An out-of-range value that would wrap silently is not, so it stays.
3. **Integer expressions** (1,078 B) and **runtime shift result** (484 B): `constantInt` and `evaluationStage` are two
   walks over constant expressions, and the walk has a third (`tgsl/gen/statements.ts` 155–175, which
   `ir-v2-lean-walk` wants to replace with yours: expect a `SHARED:` request for an option that treats builtins and raw
   expressions conservatively). One walk that returns both stage and value.
4. **Abstract composite defaults** (595 B), **extra CPU folds and rounding** (438 B), **exact large decimal literals**
   (346 B): look for a cheaper form. They change output, so they stay.
5. **Std descriptors**: every std function is a descriptor with a name, a signature family and a CPU implementation.
   Look at what is still written per function that a family could say once (argument counts, result rules, the WGSL
   name where it equals the JS name), and at `stdLowering.ts` (2,123 B) for expansions that a descriptor field could
   express.
6. `typesEqual` and `countsEqual` (479 B), `knownValue` and `foldOnCpu` (773 B), schema recovery in `reflection.ts`
   (869 B): the report explains why each is reachable. Check whether two of them answer the same question.
