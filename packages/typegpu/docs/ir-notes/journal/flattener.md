# Flattener journal

Files: `src/wgsir/flattenWgsl.ts`, `tests/internal/flattenWgsl.test.ts` (31 tests). `target.ts` unchanged.

## Design

- One `WgslFlattener` instance per `flattenWgsl` call. Global names go to `state.names` only once a
  declaration is pushed; while a declaration is being flattened its name lives in a local `#pending`
  map, so self-references (raw functions) resolve, and a throw half-way doesn't leave `state`
  claiming something was emitted that never was (only `takenGlobalNames` gets polluted, same as the
  old code).
- Dispatch: one `switch` over the numeric kind per category (`typeName`, `attributes`, `#stmt`,
  `expr`, `nameOf`), range checks for matrices/sampled textures (index arithmetic into small
  string tables) and for raw parts (`kind < TAG_ATTRIBUTE` → type, `< TAG_STMT` → expr, ...).
- Strings: plain concatenation, indentation from a lazily grown `INDENTS` array, statements are
  returned without a trailing newline and `''` means "emits nothing" (same contract as the old
  `ResolvedStatement.code`), so blocks just skip empty lines.
- Locals: a single `#openLocals: string[]` for all functions being flattened, plus `#fnStart`.
  Entering a block remembers the length, leaving truncates. "Taken by a visible block of this
  function" = `lastIndexOf(name) >= fnStart`, "taken in the call stack" (what globals avoid) =
  `indexOf(name) !== -1`. Considered a `Map<string, count>` with an undo log, but local counts are
  tiny and the array needs no bookkeeping; linear scans beat hashing at these sizes.
- Identifier checks: `validateIdentifier`/`sanitizePrimer` are regex based, so there's an ASCII fast
  path (`isPlainIdentifier`) that falls back to them. Careful: the fast path must also agree with
  `sanitizePrimer`, which strips non-ASCII letters, so globals use `isPlainIdentifier(hint) ? hint :
  sanitizePrimer(hint)` while locals use `validateIdentifier` semantics (non-ASCII hints are kept
  for locals, sanitized for globals, exactly like before).
- `stringifyType` and the flattening type printer are one function with an optional flattener
  argument (`fl ? fl.nameOf(struct) : hint`), so there's a single spelling table.

## Old formatting quirks mirrored (and where they live now)

- `numericLiteral`: shorter of `toExponential()` / decimal, `1.` for integral abstract floats.
- Declarations joined with `\n\n`, the template appended with **no** separator
  (`}fn foo() {...}` in resolve.test.ts), enables as `enable x;\n...\n\n` before everything.
- Empty function body `{}`, empty `if`/`for`/`while` body `{}`, empty nested block prints nothing,
  empty `else` is dropped, `else if` of JS printed as `else {\n  if ...}` (the generator wraps the
  nested `if` in a block; the flattener prints a real `IfNode` in `otherwise` as `else if`, which
  the parser round trip needs).
- Trailing bare `return;` in a function body is dropped (old regex on the body text).
- `for (init; cond; update)` with missing parts prints `for (; ; )`.
- Switch: `case a, b: {\n<lines joined by \n>\n    }`, an empty case prints a blank line, and
  statements that emit nothing still take up a (blank) line inside cases (old `join('\n')`).
- `~x` has no parentheses (it never went through the std codegen path), `-(x)` and `!(x)` do.
  `&&`/`||` ARE parenthesized like every other binary op (the contract table said otherwise;
  someone fixed it in my file before I noticed, snapshots like
  `if (((sampleMask > 0u) && (pos.x > 0f)))` confirm it).
- Pointers: `ptr<storage, T, access>` but `ptr<function, T>` (access only for storage).
- Struct members end with `,\n`, attributes are `@name(args) ` each with a trailing space.

## Biggest surprise: the old name order was not "operands first"

The old generator stitched most expressions to strings right away, but snippets whose value was
still a resource object (references to global vars/consts/overrides, `d.ref(x.$)` pointers to
them, and `Swizzle` objects over them) were only resolved when the *enclosing* stitch ran. So when
operands are combined, the old order was: eager operands, then whatever the template puts first
(callee name, constructed struct, local name), then the lazy operands in text order. Visible in
`wgslBuffer.test.ts` (`let mesh = (&mesh_1);`: the local takes `mesh` before the global is
named, and `fill` is emitted before `packet` in `fill((&packet))`), in
`wgslGenerator.test.ts` (`source[getRuntimeInt()]` emits `getRuntimeInt` first), uniformity
(`seed_1 = ...` emits the rhs's functions first) and vaporrave (`sphereColorUniform.rgb`).
Implemented as `isDeferred(expr)` (global value ref, possibly under swizzle/&/*), applied in
calls, builtin calls, constructors, binary ops, index, assignments, local declarations (name
before a deferred init) and switch (deferred case selectors after all bodies, deferred switch
selector last). The contract's "operands before the operation's own references" is the eager half
of this rule only.

## Failures I can't fix in the flattener (state at the end of my session)

**Update 02:46:** all of these now pass. Other engineers fixed them in the generator/IR, with no snapshot edits. Final run: `pnpm vitest run --project=!browser packages/typegpu` gave 223 files / 3528 tests passing. The only failures left in the whole repo are the GLSL ones in `@typegpu/gl` and `@typegpu/three` (WebGL backend), which are out of scope for the WGSL flattener. Others also added to flattenWgsl.ts: block comments (`/* */;`), `exprStmtKind`, a `bare` flag on unary and address-of, and `bufferView<T>` builtins.

What follows is the original note, kept for history:

- `resolve.test.ts` unstruct x3: the old `resolveUnstruct` printed an extra `\n` before the closing
  `}` (`position2d: vec2f,\n\n}`). An unstruct's IR node is a plain struct node, so the flattener
  can't tell. Fix options: a 4th `loose` element on `StructTypeNode` set by `d.unstruct` (2-line
  change in `index.ts` + `data/unstruct.ts`, plus 1 line here), or accept the snapshot change
  (the blank line is a bug). Needs an owner decision.
- `ternaryOperator.test.ts > const array indexing in branches`: a ternary becomes
  `select(alt, con, cond)` but the old code *evaluated* `con` before `alt`, so `RotLut2Gpu` (in
  `con`) was emitted first. `std.select(f, t, cond)` called directly evaluated `f` first, and the
  IR of both is the same `builtinCall`, so the flattener can't know. Needs either an IR marker on
  the ternary select or accepting the order change.
- `discard;;` in 3 docs examples (appjs-venue, box-raytracing, gravity): old `std.discard`
  produced the expression `discard;` and the statement added another `;`. Now `std.discard`
  returns `discardStmt`. Reproducing it is a std/generator decision (e.g. a raw expression
  `discard;` as an expression statement would give `discard;;`); printing `discardStmt` as
  `discard;;` would break the parser round trip.
- `std/typeOf.test.ts` (struct `Schema` emitted although unused) and earlier
  `comptime.test.ts` (unused `items` buffer emitted): the old code emitted declarations of
  things it merely resolved at comptime. Generator needs a `useKind` for those.
- `resolve.test.ts > nested use with a shared namespace`: `getGeneratedName` called during
  generation, before flattening hands out names. Resolution-side.
- `wgslBuffer.test.ts` f16 check: the flattener throws the same message, but without the
  resolution trace (`- buffer(6): ...`). The check has to happen during generation to get the trace;
  the flattener keeps it as a safety net. (Passing now, so someone moved it.)

## Integration fixes made in the flattener

1. Switch: removed trailing-`break` dropping and default-clause injection. The generator already
   does both, and more carefully (`does not prune wrong breaks` keeps a break the old code kept).
2. Generalized deferral from calls/constructors/locals to binary, index, builtin calls,
   assignments, swizzles.
3. `~x` without parentheses.
4. New IR kinds added mid-session by others: `arrayExprKind`, `attributeKind`, bare binaries,
   `externalValueKind`, `constAssertKind` (stmt and module scope), `attributedStmtKind`,
   `aliasKind`, `directiveKind`, abstract-typed module `const` without annotation,
   `blankLineStmt` (that one was added to my file by the statements engineer).

## Performance

Synthetic module, 50 chained functions x 40 locals (2300 lines, 65 kB), Node 26:
0.72 ms per flatten at first, 0.50 ms (~130 MB/s) after two fixes found with `--cpu-prof`:
- `openLocals.lastIndexOf(name) >= fnStart` scanned the whole stack, including the locals of every
  calling function (deep call chains made it quadratic). Now a loop that stops at `fnStart`.
- `literal` called `toExponential()` for every float. An exponential spelling is at least 4
  characters, so it's only computed when the decimal is longer than that.
Pathological case: 40 locals sharing one hint in a function → 5.4 ms (suffix search is quadratic,
same algorithm as the old `makeUniqueIdentifier`; a per-base counter would break "smallest free
suffix" once blocks close, so left as is).

## Other notes

- Others edited `flattenWgsl.ts` concurrently (&&/|| parens, blankLineStmt, switch comment). It
  worked out, but a file with an owner that gets edited by 3 people at once needs a heads-up
  channel; I only noticed through "file changed on disk" notices.
- External names are not pre-reserved (ir.md says generated names should avoid them). That would
  need a full pre-walk of the module on the hot path, and the old code never did it either.
  Reserving on reach is possible but would change names vs. the old output; left out.
- Statement nodes inside raw parts print like a `for` header part (no indentation, no `;`).
- `group` index still `-1` at flatten time throws, to catch generation bugs early.

## From scratch, I'd do differently

- Make evaluation order explicit instead of reproducing the lazy-snippet accident: e.g. name
  globals in a separate pre-pass in a documented order, then print. The deferred/eager split is
  the least obvious part of the flattener and exists only for snapshot compatibility.
- Don't encode formatting decisions (blank lines, `discard;;`, unstruct's extra newline, bare `<`
  in for-of loops) in the IR. Accept a one-time snapshot churn when moving to an IR.
- Give the IR a "loose struct"/"origin" escape hatch only if really needed; otherwise drop quirks.
- A name-hint validity cache per hint string would make naming O(1) for repeated hints; the ASCII
  fast path was enough here.
