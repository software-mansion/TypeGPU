> Copied from the task's scratch folder. Links to logs, bundles and scripts point at files that stayed there.

# ir-v2-below-heavier

Branch `ir-v2-below-heavier`, from `ir-v2-small` `fe2c9d06f`. Head `86ed398ed`. Four commits.

## 1. What changed

The typical app went from 286,273 / 77,072 B (minified / brotli) to 284,922 / 76,776 B (−1,351 / −296). The
resolve entry went from 152,727 / 46,261 B to 152,389 / 46,027 B (−338 / −234). The corpus is byte-identical after
every step. 113 source lines fewer.

Each step removes a second implementation of a job `main` does once:

- **Auto-struct returns go through `objectLiteral`** (`1a27b8743`). `main` builds the output object of a shell-less
  entry function in its one object-literal case (`structType instanceof AutoStruct`). Here `entry.ts` had its own
  copy, `autoReturnValue`: property normalization, computed keys, duplicates, missing members, member order. It is
  now `objectLiteral(g, node, autoOut)`. The open-struct branch of `objectLiteral` was dead (a probe throwing in it
  passed all 5,406 tests): an auto-struct's node has no members until `complete()`, and nothing else opens a struct.
  It is gone.
- **`forEachChild` walks through `mapChildren`** (`6fd0f43a9`). Both read the same layout table with the same rules.
  Visiting is mapping every child to itself, which copies nothing.
- **One location assignment** (`71249e8da`). `withLocations` (shells) and `AutoStruct.complete` (shell-less entries)
  each implemented: own location first, then the matched-up one, then the next free number, flat interpolation of
  integers, duplicate locations in development. Both now call `assignLocations` on IO attributes.
  `locationOf` moved to `ioSchema.ts`.
- **`argumentType` where it was spelled out** (`86ed398ed`). `letLocal`, `derefImplicit` and the shell-less argument
  type each tested the implicit-pointer flag by hand. `convertNode` already reads an implicit pointer through.

Behaviour notes, all on invalid programs:

- An automatic entry output now reports a duplicate key with both properties, as every other object literal does
  (`'a: 1' and '[k]: 2'`, before: `'a'`). A computed key that isn't a string is rejected with "Object property keys
  must be strings" (before: converted with `String`, then rejected by `validateProp` as an invalid key).
- In production only, `{ $position: a, position: b }` as a vertex output no longer throws "Duplicate object property
  key found: 'position'." in the walk. The development check "causes naming clashes" still throws first in
  development. In production the IR validator rejects it ("the member 'position' is declared twice") and without
  the validator Naga 30.0.1 does: "redefinition of `position`". The test is already on the production list.
- `withLocations` looks up `locations[key]` with `Object.hasOwn`, as `AutoStruct` did. A member named `constructor`
  no longer reads `Object.prototype.constructor` as its location.

## 2. Steps

App and resolve are Rolldown production. Lines are net source lines removed.

| Commit | What | App min | App br | Resolve br | Lines removed |
| --- | --- | ---: | ---: | ---: | ---: |
| `fe2c9d06f` | start | 286,273 | 77,072 | 46,261 | |
| `1a27b8743` | auto-struct returns through `objectLiteral` | 285,391 | 76,989 | 46,197 | 67 |
| `6fd0f43a9` | `forEachChild` through `mapChildren` | 285,124 | 76,819 | | 23 |
| `71249e8da` | one location assignment | 284,989 | 76,835 | | 16 |
| `86ed398ed` | `argumentType` instead of hand-written checks | 284,922 | 76,776 | 46,027 | 7 |
| | total | −1,351 | −296 | −234 | 113 |

`71249e8da` is +16 B brotli, inside the ±50 B noise, and −135 B minified. It stays because it removes a second copy of
the rules and 16 lines. Resolve was measured at the first step and at the end.

## 3. Behind `DEV`

Nothing new. The duplicate-location check moved with the code into `assignLocations`. It was `DEV`-only on both
paths already and stays so.

## 4. Job by job against `main`

"Row" names a row of `reports/cost-front.md` or `reports/cost-back.md`.

### The walk, case by case against `wgslGenerator.ts`

| Case | `main` | Here | What the extra code does |
| --- | --- | --- | --- |
| identifier | `_identifier` | `identifier` | Same job. Scope lookup, externals named on first use, refs from outside rejected, `undefined`. |
| numeric literal | `numericLiteralToSnippet` | `numericLiteral` | Row "Exact large decimal literals" (BigInt below 2⁶³). |
| member | `accessProp` + `Swizzle` class | `accessProp` | Same job without the `Swizzle` class (−1,642 B). Extra: copies (`Copy` boxes, row "Stable iterables and copied storage"), JS vector components typed by their schema (`knownComponent`), the `arrayLength` pointer taken from the origin. |
| index | `accessIndex` | `index` + `accessIndex` | Row "Effects in std expansions / literal indexing" (`[a, b][i]` picks an element). Matrix columns indexed at runtime and string swizzles are in both. |
| binary | `_binaryOrAssignmentExpression` | `binary` | Same messages. Operators go through `callTyped` (rows "Operator and update checks", "Extra CPU folds"). Operand order: `g.ordered` (row "Operand order"). |
| logical | inline case | `logical` | Same job. `withoutHoisting` for the right side (row "Operand order"). |
| unary | `unaryOpCodeToCodegen` | `unary` | `!` of a constant vector, matrix, struct or array folds to `false`, as in JS. Otherwise typed-call checks (row "Operator and update checks"). |
| call | inline case + `call` | `calls.ts` | `ordered` arguments (row "Operand order"), comptime arguments (row "Call arguments as written", DEV since the walk round), typed arity (row "Typed call arity"). |
| object literal | inline case, AutoStruct branch included | `objectLiteral` | `inMemberOrder` instead of the source-order warning (row "Operand order"). The second copy for auto-structs is gone (step 1). |
| array literal | inline case | `arrayLiteral`, `arrayOfValues`, `checkedArray` | `checkedArray` rejects a reference to memory in an array (row "Reference checks"). |
| conditional | inline case | `conditional` | Same rules (`select`, no effects, no references). |
| declarations | `_emitVarDecl`, `tryMarkModified` | `constLocal`, `letLocal`, `declaration` | Rows "Local const and cast spelling", "Conservative var promotion", "Named numbers". |
| assignment | inline, `validateSnippetMutation` | `assignment`, `assertWritable`, `store` | Rows "Multi-lane stores", "Operator and update checks" (compound results), "Operand order" (`target` capture). |
| `if` | inline | `ifStatement` | Same job (a known condition prunes). |
| loops | inline | `forStatement`, `whileStatement`, `loopBody` | Header temporaries (`g.header`, row "Operand order"), unrolling depth for exits (row "Switch selectors and exits"). |
| `switch` | `_emitSwitchStatement` | `switchStatement` | Row "Switch selectors and exits". |
| `return` | inline + `ctx` return types | `returnValue`, `inferReturnType` | Row "Inferred returns and void calls". The reference checks are `main`'s. |
| `for...of` | `forOfUtils.ts` | `forOfUtils.ts` | Rows "Stable iterables and copied storage", "Conservative var promotion". `lengthOf` repeats `accessProp`'s array length (see 5). |

I found no case where the walk does `main`'s job with more code apart from the auto-struct return (step 1). The rest
is the listed rows plus the IR's own bookkeeping (`facts.ts`, `value.ts`, `copy.ts`: row "Binding and expression
metadata").

### The other jobs of the brief

- **Automatic entry IO structs** (`autoStruct.js` 1,540 → 3,253). Two copies removed (steps 1 and 3). What is left:
  members are IR nodes with attributes (varyings are read off the vertex function's nodes, `AutoMember`), an open
  struct node that expressions hold before members are known, the guard against adding members after `complete()`.
- **Shell-less functions** (2,113 → 2,649). `argumentTypeOf` builds known values with `constructKnown` and words the
  illegal-argument error, as `main` does. Simplified in step 4.
- **Externals** (2,031 → 2,756). Rows "Pasted snippet scope", "External path hints", "Signature struct binding".
- **`console.log`** (2,195 → 2,860). One writer per data declaration (`WeakMap`) and the log use reported as a probe,
  so a memoized function replays its logs. The byte limit check moved here from the serializers, which shrank by
  3,897 B. Same job, organized around the memo.
- **Entry functions**. `entry.ts` is the cost-back pipeline row "Entry lowering", plus rows "Live entry parameters"
  (`referencedParams`) and "Entry validation" (`checkEntryIo`, `DEV`).
- **Resources, bindings**. Row "Reachable resources". Measured below.
- **Conversions and overloads**. `typing.ts` and `callArguments.ts` carry most front rows (integers, constructors,
  overloads, arity, precision, folds). I found no second implementation of a job there.
- **Schema to shader type**. `data/halfBits.js` (1,064 B) is `main`'s `data/numeric.js` half-precision code moved to
  its own module, not new code. `std/packing.js` (580 → 4,223 B in the table) is only in the unminified bundle: the
  minified app holds none of the pack/unpack implementations, only their names in the builtin list.

## 5. Tried, did not pay

- **One base class for `AutoVertexFn` and `AutoFragmentFn`.** −278 B minified, +153 B brotli. The two classes are
  near-identical text, which brotli stores almost for free. Reverted. The same holds generally: merging copies of
  the same text pays in minified bytes and costs brotli; only removing distinct logic pays.
- **Reachable resources from discovery.** `reachableResources` walks every node again after generation; the
  flattener's discovery walks the same nodes. Upper bound, with the walk simply removed from the resolve path:
  −635 B minified, −135 B brotli. A replacement needs a numbering hook after discovery (the printer reads binding
  indices lazily, so this is possible), and the linker calls `reachableResources` too. Net likely −70 B brotli. Not
  built.
- **`lengthOf` in `forOfUtils` through `accessProp(…, 'length')`.** About 150 B minified, under 60 B brotli, and
  proving the runtime-sized case byte-identical needs the two `arrayLength` paths compared. Not built.
- **A structural clone search** (every function minified, identifiers normalized, equal shapes grouped). It finds
  only the type guards and buffer accessors `main` has too. The extra code is not copy-paste.
- **Operand order as one pass (the open hypothesis).** The machinery in `Generator` is about 1.2 kB minified:
  `after` ~350, `#capture` 298, `hoist` ~250, `inMemberOrder` ~200, `ordered` 103. A pass that runs after the operands
  of a statement were generated could replace the per-site `after` wrappers, but it still needs `#capture` (places
  keep their indices captured, copies get their own `let`), `hoist`, and a hint per operand for the names of
  temporaries (`operand`, `copy`, `target`, member keys). The site names are known only at the site, so each site
  would still pass something. I put the saving at the call-site wrappers, a few hundred bytes minified, under
  100 B brotli. Step 1 already removed two of the call sites (`entry.ts`). Not prototyped further. The walk task's
  argument holds for a pass over finished IR; it does not hold for a pass at the end of each statement, but that
  pass saves little.

## 6. For the maintainer to decide

- **`autoInterpolateIntegers` on `withLocations` and `createIoSchema`.** No caller passes it since automatic IO stopped
  going through schemas. Two internal tests (`tests/internal/ioSchema.test.ts`, "interpolates integers" and
  "interpolates when location was given") are its only users. After step 3 the logic is shared, so removing the
  parameter saves only its glue in `withLocations` (one `interpolate` call). Deleting those two tests is the price.
  A user notices nothing.
- **Operand order**, still the largest row: 431 B brotli in `cost-front.md`. Dropping it changes generated code
  where a later operand hoists a temporary.
- **Reachable resources** (row, 286 B brotli at the time). See 5 for the share a merge with discovery could take.

## 7. Checks

All at the head, `86ed398ed`.

| Check | Result |
| --- | --- |
| Corpus byte-identical | Yes, after every step (captures `c1` to `c4` in this folder, `diff -r` against `<lean>/print/before` prints nothing). |
| Suite, development | 5,406 passed, 0 failed, 1 expected fail. Once the `probability` example timed out at 5 s under load 23; it passes alone. |
| Suite, production | 5,161 passed, 246 failed: the 129 + 115 known, plus `jitPreference.lazyProbe` "probes eval on the first write in auto mode" and "does not probe eval on import …". Both pass when the file runs alone (load was 45). No new failure, none gone. |
| `pnpm run test:types` | Clean. |
| `pnpm run test:style` | Clean. |
| `pnpm run test:circular-deps` | Clean. |
| Resolve time (`inter3.mjs` against `wl/final`) | No slowdown. 12 rounds: particles −6.0 %, procedural +2.1 % (range −7.6 to +13.6, load 23). 24 rounds: particles −7.7 %, procedural −12.4 %. Allocation is up: particles 0.54 → 0.57 MB, procedural 15.6–16.0 → 16.3–16.8 MB. The closure `forEachChild` passes to `mapChildren` is one allocation per call. |
| Linker, parser, GLSL target, JS target, IR validator | Their tests are in the suite and pass. |

## 8. Hurdles, and where the brief was wrong

- The module table overstates what the minified app holds. `std/packing.js` (+3,643 B there) is absent from the
  minified bundle, and `data/halfBits.js` is `main`'s code moved. The per-function list in `fn-head-all.txt` also
  differs from `main` by rolldown's `$1` renames (`dataWriters` +442 B is only renames).
- Brotli rewards textual repetition, so "make one thing do the job of two" pays only when the two differ in logic.
  Three of the brief's jobs (`AutoStruct`, auto-returns, `forEachChild`) did; the auto entry classes did not.
- The walk is not where `main` is beaten on size: the walk is even with `main` in brotli (15,149 against 15,448 B
  attributed). The gap is in the type rules and conversions (+4.4 kB brotli), the printer (+3.8 kB), discovery
  (+2.2 kB), the raw reader (+1.9 kB) and the IR tables (+1.5 kB), almost all of it listed rows.
- The machine ran at a load of 20–45 throughout. Timing tests failed under it and passed alone.
