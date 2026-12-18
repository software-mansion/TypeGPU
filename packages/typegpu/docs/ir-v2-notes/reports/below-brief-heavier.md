# Task `ir-v2-below-heavier`: where this branch does the same job as `main` with more code

Read `<scratch>/below/COMMON.md`
first: goal, rules, checks, tools, report. Branch: `ir-v2-below-heavier`. Your folder: `<below>/heavier/`.

The last round looked at this branch alone. You compare it with `main`, job by job. `<main>` holds `main`'s source
(`<main>/packages/typegpu/src`), `<below>/modules-main-vs-head.txt` the module sizes of both app bundles. For each job
both sides do, read both implementations and explain the difference in bytes: a behaviour `main` lacks (then it is in
`reports/cost-front.md` or `cost-back.md`, leave it), or simply more code for the same result (then cut it).

Start with the modules that exist on both sides and are larger here, and the jobs that moved:

| Job | `main` | Here (unminified bytes in the app bundle) |
| --- | --- | --- |
| Automatic entry IO structs | `data/autoStruct.js` 1,540 | `data/autoStruct.js` 3,253 |
| `for...of` | `tgsl/forOfUtils.js` 2,435 | `tgsl/forOfUtils.js` 3,449 |
| Property and index access | `tgsl/accessProp.js` 1,845, `accessIndex.js` 2,199, `swizzle.js` 1,642 | `accessProp.js` 2,703, `accessIndex.js` 2,492 |
| Shell-less functions | `tgsl/shellless.js` 2,113 | 2,649 |
| Externals | `core/resolve/externals.js` 2,031 | 2,756 |
| `console.log` generator | `tgsl/consoleLog/logGenerator.js` 2,195 | 2,860 |
| Entry functions | `tgpuVertexFn`, `tgpuFragmentFn`, `tgpuComputeFn`, `fnCore.js` 4,310, `entryInputRouter.js` 733, `extractArgs.js` 2,830 | the same three plus `entryFn.js`, `fnCore.js` 2,025, `tgsl/gen/entry.js` 6,376, `tgsl/gen/functions.js` 6,250 |
| Resources, bindings | inside `resolutionCtx.js` 21,910 | `resolutionCtx.js` 10,340, `tgsl/gen/moduleResources.js` 2,352, `resources.js` 1,287, `core/resolve/bindingTable.js` 1,139 |
| Conversions and overloads | `tgsl/conversion.js` 8,636, `infixDispatch.js` 800, signatures inside `std/numeric.js` 10,216 and `std/operators.js` 6,687 | `wgsir/typing.js` 17,317, `core/function/callArguments.js` 9,008, `std/numeric.js` 4,627, `std/operators.js` 2,911, `tgsl/stdLowering.js` 3,288, `std/signatures.js` 1,224, `signatureFamilies.js` 1,188 |
| Schema to shader type | `core/resolve/resolveData.js` 1,576 | `data/wgsirNode.js` 1,510, `wgsir/layout.js` 1,829, `std/reflection.js` 1,167, `tgsl/gen/typeName.js` 1,259, `wgsir/typeNames.js` |
| The walk | `tgsl/wgslGenerator.js` 50,859 (prints text as it goes) | `tgsl/gen/{statements 18,794, expressions 15,718, generator 6,427, calls 4,496, facts 2,773, construct 2,181, ref 2,920, value 1,150, schemaCalls 1,002}.js` (prints nothing) |

The walk is the largest and the most telling: it no longer builds text, indentation or names, and it is larger than
`main`'s. Go through `main`'s `wgslGenerator.ts` case by case (identifier, member, index, binary, logical, unary,
call, object and array literals, conditional, declarations, assignment, `if`, loops, `return`) against the function
here that handles the same syntax. For each, write down in your notes what the extra code here does. Where it is a
listed behaviour, name the row. Where it is not, it is your target.

One open hypothesis you may test if the comparison leaves time: JavaScript operand order (`Generator.after`,
`ordered`, `inMemberOrder`, `#capture`, `hoist` and their call sites in `expressions.ts`, `statements.ts`, `calls.ts`,
`entry.ts`) costs 1,616 B minified / 431 B brotli as a habit repeated at every site. The last round's walk task did
not attempt to make it one pass over nodes and argued the names of temporaries depend on the site. Prototype before
believing either side; the output must stay byte-identical, temporaries included.
