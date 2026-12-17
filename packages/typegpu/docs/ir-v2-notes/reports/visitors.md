# IR consumers: generic walks, copy-on-write, and what else

Branch `ir-v2-visitors` (from `ir-linker`), head `81e461137`. Not pushed.

## Short answer

Build every v2 walk and rewrite on a **child-slot table** (one short string per node kind), with a
generic `forEachChild`, a copy-on-write `mapChildren`, and a **type-level check that ties the
table to the node types**. Keep the printers as hand-written per-kind switches with a `never`
exhaustiveness check. Add a validator driven by the same table and run it in tests and dev builds.

This buys robustness, not bytes. With three consumers the table is the same size as a hand-written
switch (7,263 vs 7,364 bytes brotli). It is also the same speed. What it changes is which mistakes
can still be made:

- **Missing child.** Leaving the `while` condition out of a hand-written walk went unnoticed. The
  type checker said nothing and all 221 captured modules still printed the same. The same mistake
  in the table fails `tsc`.
- **Shared nodes.** Copy-on-write lowering never writes into its input. The tests freeze the input
  to prove it. Unchanged subtrees keep their identity, so `bindings` keys and references stay
  valid.

The other layouts and techniques I tried gave nothing worth their cost. The numbers are under
[Not worth doing](#not-worth-doing).

## What I built

All under `packages/typegpu/tests/wgsirVisitors/` unless noted.

- **Captured inputs.** I hooked `flattenWgsl` for a moment (reverted) and saved what it receives:
  - the 255-function procedural module, 11,801 distinct arrays, 118,928 WGSL bytes, as in the bench;
  - 220 modules from 61 docs examples, 69,081 nodes.

  They are stored as JSON that keeps shared nodes and cycles (`serialize.ts`, `data.ts`). The data
  lives in `S/visitors/data/`. Speed samples are in `results/speed.json`, and the bench output in
  `results/bundle-visitors-*.json`.
- **Three real consumers, rewritten per design:**
  - Discovery: the global declarations a module reaches, in dependency order.
  - A rewriting lowering pass: read-only storage buffers become data-texture loads. It is a cut-down
    copy of the GL lowering in `storageDomain.ts`. It handles struct, array, vector and matrix
    places, dynamic indices, `arrayLength`, and rejects writes and pointers.
  - A WGSL printer for expressions, statements and declarations.
- **Ten designs** (`designs/d1…d10`), listed in the table below.
- **Child-slot table** `meta.ts`, with a type-level check against `src/wgsir/index.ts`. A missing
  kind, a wrong slot count, or a slot marked data that can hold a node is a compile error that
  names the kind.
- **Validator** `validator.ts`. It is iterative, has a visited set, and is driven by the table.
- **Copy-on-write tests** `cow.test.ts`: 8 tests.
- **Measurement scripts**: `measureSize.mjs`, `measureCore.mjs`, `measureSpeed.ts`,
  `measureLines.mjs`.
- **Real code, in `src`.** The table moved into `packages/typegpu/src/wgsir/children.ts` with
  `forEachChild`, `mapChildren` and the type check. Four v1 walks now use it:
  - `collectDeclarations` in `core/resolve/moduleRoots.ts` (also used by `link.ts` and
    `rawFnParts.ts`);
  - Wasm `discover` in `wgsir/flattenWasm.ts`;
  - `findReadonlyStorage` in `typegpu-gl/src/glsl/storageTextures.ts`;
  - the GL storage lowering's `#isAffected` and `#rewrite`, in the same file.

  I named the file `children.ts`, not `meta.ts`, so it does not collide with the sibling task.

Every design agrees with every other on all 221 modules, measured three ways:

- discovery count, printed text byte for byte, and lowering result, throws included (45 lowered,
  153 untouched, 23 unsupported);
- d4 differs only in 4 error messages that contain its re-encoded kind numbers;
- the d1 printer against v1's `flattenWgsl` under Naga, on 217 distinct outputs: both valid 213
  times, both invalid 4 times, never v1 valid and d1 invalid.

## Baseline: walks in v1 and what they cost

### The walks

Counted with `grep` (`case wgsir.X` labels, `switch` statements, lines):

| Consumer | Style | Cases | Switches | Lines |
|---|---|---:|---:|---:|
| `typegpu-gl` `glsl/flattener.ts` (GLSL printer) | per-kind switch | 109 | 15 | 1,600 |
| `wgsir/flattenWgsl.ts` (WGSL printer, discovery fused in) | per-kind switch | 87 | 11 | 1,606 |
| `typegpu-gl` `glsl/mapKernel.ts` | per-kind switch | 59 | 6 | 726 |
| `wgsir/flattenJs.ts` | per-kind switch | 43 | 5 | 619 |
| `wgsir/wasm/compile.ts` | per-kind switch | 43 | 4 | 687 |
| `typegpu-gl` `glsl/storageTextures.ts` (lowering) | every array element is a child, plus special kinds | 20 | 2 | 657 |
| `wgsir/flattenWasm.ts` `discover` | every array element, plus hooks | 8 | 1 | 232 |
| `wgsir/parseWgsl.ts` `visit` (lowerRaw copies) | every array element, iterative copy-on-write | 3 | 1 | 387 |
| `core/resolve/moduleRoots.ts` `collectDeclarations` | every array element, recursive, no visited set | – | – | 20 |

There are two styles:

- **Printers and `mapKernel`** list every kind by hand.
- **Discovery and lowering** treat every array element as a child. That walks data arrays too:
  directive arguments, struct members as tuples, attribute arguments. It works because nodes and
  data happen to look different. It cannot tell an expression slot from a type slot.

### Bugs from walks in the six v1 review rounds

There were 69 confirmed findings across `reviews/review-1.md` to `review-6.md`. 11 come from
walking or rewriting the IR:

| Class | Findings |
|---|---|
| Walk missed a kind or a child | R1#5 (switch pruning ignored raw code), R2#2 (entry inputs behind snippets), R2#3 (nested snippet break) |
| Shared node or array changed in place | R1#1 (`[groupKind,-1]` patched in place), R4#5 (conversion list changed in place) |
| Copy identity or ownership in a rewrite | R2#9 (reused lowered subtrees bypass the copies map, so `bindings` is keyed by originals), R5#10 (parent enters copies before its dependencies) |
| Two walks of one graph disagree | R3#1 (a cache hit claims only the result; the cold walk claims descendants) |
| Recursion depth | R1#12 (printer overflow on a 3,000-argument `max`), R2#12 (lowerRaw copy walker overflow) |
| Shared subtrees walked again (no visited set) | R1#7 (schema validation, not the IR) |

3 more are **edges that are not in the IR graph**, so no walker can follow them:

- R1#3: a fold drops the only reference to an explicit declaration dependency.
- R4#9 and R5#11: raw text names a global by its literal name.

The orchestrator journal says the same: "mutation-in-place of shared nodes and formatting flags
were the two shortcuts that produced most review findings".

The other 55 findings are about caching, naming, raw text scanning, directives and producer logic.
A better walk does not touch them. **Walks are about one finding in six.**

While writing the ten designs I made three walk bugs of my own:

- d1's hand-written walk forgot struct members. The printer threw on 1 of 221 modules.
- d1's hand-written rebuild sent switch clauses through the node rewriter. It threw on 2 modules.
- d9's fold printer checked the type before the role, so struct declarations printed as their names
  on 163 of 221 modules.

The first two are the "missing child" class, in the hand-written design only.

## The designs

Sizes are minified, then brotli (quality 11), for one bundle exporting `discover`, `lower` and
`print` together. Builds are ESM for the browser with production defines. The first number is
rolldown, the second esbuild. Factory calls at module level are marked `/* @__PURE__ */`, or
tree-shaking keeps them. Without that, d3 looked 2 kB bigger per consumer.

"Walk core" is the generic machinery alone: rolldown, brotli.

Lines are non-blank, non-comment lines after `oxfmt`, for the design plus the shared files it uses.

Times are the median, then min–max, of 9 interleaved repetitions in shuffled design order, in ms:

- procedural: one module, 40 passes per sample;
- examples: all 220 modules, 5 passes per sample.

The machine is shared, so maxima are noisy. For scale, v1 resolves the procedural module in 10.97 ms
(bench README).

| Design | Bytes (rd / es) | Walk core | Lines (own / all) | Discover proc. | Discover ex. | Lower proc. | Lower ex. | Print proc. | Print ex. | What it rules out |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| d1 hand-written switch per consumer | 7,364 / 9,089 | 627 (one walk) | 356 / 998 | 0.20 (0.19–0.36) | 1.75 (1.45–3.29) | 1.17 (1.09–2.35) | 5.68 (5.28–15.0) | 2.03 (1.79–4.50) | 5.69 (4.91–12.3) | nothing beyond the printer's `never` |
| d2 every array element is a child (v1 style) | 6,466 / 8,129 | ~0 | 71 / 713 | 0.30 (0.24–0.54) | 2.26 (1.96–5.78) | 0.93 (0.87–2.13) | 4.52 (3.97–7.95) | 2.13 (1.84–5.11) | 6.40 (5.42–17.5) | missing children and kinds; cannot tell slot roles apart |
| **d3 child-slot table + `forEachChild` + COW `mapChildren`** | 7,263 / 8,978 | 742 | 133 / 1,008 | 0.31 (0.29–0.51) | 2.41 (2.00–4.01) | 1.31 (1.14–2.21) | 6.62 (5.91–10.5) | 2.23 (1.84–3.65) | 6.45 (5.42–11.4) | missing children and kinds (compile time); writes into input; unknown kinds (runtime throw) |
| d4 child layout in the kind number's low bits | 7,268 / 8,855 | 472 | 105 / 852 | 0.23 (0.19–0.44) | 2.14 (1.70–5.40) | 1.14 (0.94–2.55) | 6.33 (5.01–9.82) | 2.21 (1.77–7.22) | 6.91 (5.27–11.0) | as d3, if the constants are generated from a checked table |
| d5 uniform layout `[kind, type, data, ...children]` | 6,728 / 8,445 | 191 | 834 / 939 | 0.19 (0.17–0.34) | 1.68 (1.44–2.64) | 1.21 (1.06–2.04) | 6.36 (5.36–12.4) | 2.32 (1.79–11.3) | 5.86 (4.88–10.1) | missing children by construction; loses per-kind types (17 `any`) and the printer's `never` |
| d6 table turned into an unrolled switch at build time | 7,482 / 9,122 | 1,146 | 9 + 469 generated / 1,225 | 0.35 (0.28–0.51) | 3.09 (2.16–4.50) | 1.42 (1.11–3.35) | 7.53 (6.05–12.3) | 2.24 (1.85–3.91) | 6.43 (5.50–10.4) | as d3 if regenerated; hand edits are unchecked (`@ts-nocheck`) |
| d7 d3 + text templates per kind in the printer | 7,416 / 9,217 | 742 | 316 / 1,042 | 0.31 (0.29–0.47) | 2.55 (2.12–3.43) | 1.27 (1.14–1.95) | 6.81 (5.86–9.73) | 2.29 (2.04–5.52) | 7.44 (6.76–11.8) | as d3; a missing template only fails at runtime |
| d8 d3 + visitor objects (handlers by kind, table fallback) | 7,357 / 9,152 | 1,633 | 325 / 1,051 | 0.35 (0.31–0.61) | 2.96 (2.41–5.68) | 1.38 (1.17–2.41) | 7.68 (6.52–12.7) | 2.25 (2.01–4.08) | 7.38 (6.35–13.0) | as d3; a missing handler falls back to the generic walk, a missing print handler fails at runtime |
| d9 d3 + iterative fold engine (algebras) | 7,711 / 9,593 | 797 | 485 / 1,211 | 0.95 (0.83–1.47) | 6.03 (5.09–9.24) | 2.10 (1.75–3.54) | 10.3 (9.06–18.5) | 3.40 (2.80–6.37) | 12.8 (10.8–24.2) | as d3, plus stack overflow; a missing print case fails at runtime |
| d10 nodes as classes (control) | 7,213 / 8,826 | – | 1,421 / 1,526 | 0.33 (0.28–0.52) | 2.20 (1.89–3.35) | 1.28 (1.00–1.90) | 5.73 (4.73–8.49) | 2.33 (1.95–3.71) | 6.95 (5.91–10.6) | missing methods (abstract); not a missing child inside `forEach` |

More on the walk-core column:

- The table alone (`meta.ts`) is 270 bytes.
- d3's walk core is 549 bytes with `forEachChild` only, 742 with `mapChildren` too, and 1,126 with
  the generic discovery and rewriter on top.
- d1's 627 bytes is one hand-written walk. Every consumer that walks differently pays it again.
- esbuild numbers are higher throughout. It keeps the module-level `Set`s of `nameUtils.ts` that
  `common.ts` imports.

Speed:

- Discovery and lowering cost 0.2–0.35 ms on the procedural module in every design except fold.
  That is 2–3% of a v1 resolve. The table costs about +0.1 ms over the hand-written switch, inside
  the spread.
- Printing is the same across designs within noise.
- Only the fold engine is clearly slower, by 2–3×.

## Robustness by mutation

Each mutation edited one file, ran `tsc` on the prototype folder, and compared all three consumers
on all 221 modules against the unmodified d3 output. The file was restored after each mutation.
Driver: `scripts/mutate.py` and `scripts/check.ts` next to this report; results in
`results/mutations.json`. The new-kind run is `scripts/parenRun.ts`, and the kind coverage count is
`scripts/coverage.ts`.

| Mutation | Design | tsc | 221-module comparison |
|---|---|---|---|
| B: drop the `while` condition from the walk | d1 hand-written walk | — | — (no difference) |
| | d1 hand-written rebuild | — | — |
| | table (d3, d7, d8, d9) | **error, names the kind** | — for d3/d8; d7/d9 print 2 modules differently, without throwing |
| | d6 generated code, edited by hand | — | — |
| | d10 `forEach` | — | — |
| | d10 `map` | — | — |
| C: drop `while` from the walk entirely | d1 walk / rebuild | — | throws on 2 modules |
| | table | **error** | throws on 2 modules |
| | d10 (`forEach` removed) | **error** (abstract method) | throws on 2 modules |
| D: drop `while` from the printer | switch printer with `never` (d1–d4, d6) | **error** | throws on 2 modules |
| | d5 uniform printer | — | throws on 2 modules |
| | d7 template, d8 handler, d9 algebra | — | throws on 2 modules |
| | d10 (`stmt` removed) | **error** | throws on 2 modules |
| A: add an expression kind `[781, type, inner]` to `Expr` | table check, switch printer `never` | **error** | — |
| | v1 `flattenWgsl`, GLSL flattener | error, **by accident**: a cast in an error message stops compiling once the type isn't `never` | — |
| | v1 JS and Wasm targets, `mapKernel`, storage lowering, `collectDeclarations`, `parseWgsl` | — | — |
| | runtime, after wrapping every call in an expression slot (167 modules) | | d1, d3, d6–d9 throw "unknown kind" in discovery and lowering; d2 (every element a child) discovers and lowers correctly; all printers throw; **the validator flags all 167** |

Two things stand out:

- **A missing child goes unnoticed everywhere except the table's type check.** It is the class
  behind R2#2 and R2#3. The captured modules can't catch it: no module reaches a global only through
  a `while` condition.
- **The test data covers kinds thinly.** 28 of 85 kinds never appear in the 221 captured modules:
  `loop`, `break if`, `override`, `alias`, raw expressions and statements, six matrix shapes, and
  more. 10 more appear in at most 5 modules. Comparing outputs over docs examples can't guard a third
  of the kinds, so the guarantees have to come from types.

Also: in v1 the JS and Wasm targets end their expression switches with
`default: return read(place(e), …)`. A new expression kind is read there as a variable, not
rejected.

Not checked: mutations in `mapKernel` or the JS and Wasm targets beyond the new-kind case.

## Copy-on-write against v1's two failures

`cow.test.ts` runs against d3's `lower` and `rewriter`. Every input is deep-frozen, so any write
into a shared node throws.

1. **A declaration shared by two modules is never written.** Module B, which calls a helper shared
   with module A, is lowered. A prints the same before and after.
2. **Nothing is copied that didn't change.** Lowering a module without storage returns the very
   same module object. In a lowered entry point:
   - every node of the untouched helper is in the new tree;
   - the entry's attribute list is the same array;
   - the uniform still prints `@group(0) @binding(1)`, because `bindings` is keyed by attribute
     nodes and those were kept. This is the R2#9 failure.
3. **References are redirected.** A `let` whose initializer reads storage is rebuilt once. Both
   uses in `x + x` point at the new `let`. Every call of the rebuilt helper points at the rebuilt
   helper. Neither original remains in the output.

   It works because a reference *is* the declaration node. The memo keyed by node identity maps the
   declaration and every reference to it to the same new node. No separate redirect step exists.
4. **One session, one copy.** Two modules lowered in one session get the identical rebuilt shared
   helper.
5. **A raw declaration that names itself** gets a copy that names the copy. The input is untouched.
6. **Same, when only its type changed.** This test failed against my first prototype. The patch
   only replaced self-references in lists the rewrite had already copied. When only the type
   changed, the parts list was still the input's own array, so the copy kept naming the original.
   Now the copy always gets a fresh list. v1's GL lowering doesn't have this hole: it registers the
   copy before filling it. My `src` version is fixed the same way as the prototype.
7. **A longer cycle** (A → B → A) throws instead of looping.

As a control, a rewriter that copies every node (v1's "slice" style) fails tests 1, 2 and 3.

## Wired into v1

The four v1 walks in `src` now use `children.ts`:

- `collectDeclarations` got a visited set. It no longer walks data arrays. Callers that passed a
  list (`link.ts`, the template in `moduleOf`) now loop, so a list is never mistaken for a node.
- Wasm `discover` and `findReadonlyStorage` walk by table.
- The GL lowering rebuilds with `mapChildren`. Self-references of a raw declaration are patched in
  the copy only.

Checks run:

| Check | Result |
|---|---|
| `tsc --noEmit` on `typegpu` and `typegpu-gl` | clean |
| `pnpm run test:style` | clean (after fixing lint in my prototypes) |
| Unit tests: `vitest run --project='!browser' --exclude '**/individual-example-tests/**'` | 302 files, 4,904 passed, 2 skipped (includes the 8 new tests) |
| Docs example tests | 64 files passed, 1 skipped; 76 tests passed, 38 skipped, as before |

Bundle (bench `bundle-size.mjs`, "Resolve a lit surface"):

The bench's bundle script was run from a copy outside the repo, as its README says. It ran on this
branch with and without the `src` changes, 3 identical runs each:

| Entry | Bundler | Before (min / brotli) | After (min / brotli) | Change in brotli |
|---|---|---:|---:|---:|
| Resolve | rolldown | 198,059 / 51,845 | 199,397 / 52,200 | +355 |
| Resolve | esbuild | 329,174 / 82,469 | 330,556 / 83,002 | +533 |
| Link | rolldown | 205,776 / 54,126 | 207,123 / 54,490 | +364 |
| All exports | rolldown | 364,987 / 88,524 | 366,334 / 89,003 | +479 |
| Data struct | both | unchanged | unchanged | 0 |

In the resolve path the table and `forEachChild` replace a short recursive loop. So this is the full price
of the table, paid once: a bit over a third of a kilobyte. The next consumer built on it adds only
its own special cases. v2 should therefore move discovery, the lowering passes and the validator onto
the table together, not one at a time.

## Recommendation for v2

**Discovery and lowering passes.** Write them once on `forEachChild` and a memoized copy-on-write
rewriter, `rewriterWith(mapChildren)` in `walkers.ts`:

- The memo is keyed by node identity and kept per link session.
- An in-progress set throws on cycles other than a raw declaration naming itself.
- A pass supplies `before(node)` for the kinds it handles and nothing else. The storage lowering
  domain shrank to its special cases this way.
- Discovery should be **one** function. R3#1 was two discovery paths disagreeing.

**Printers.** Keep one hand-written switch per target over the typed node unions, with
`const unhandled: never = node` in every `default`. That `never` caught the printer mutations at
compile time; template tables, handler objects and folds don't. Printing is per-kind work anyway,
and no alternative saved bytes:

- templates: +153 bytes;
- visitor objects: +94 bytes;
- fold: +448 bytes and 2–3× slower.

v1's printers only catch a new kind by accident, through a cast in an error message. Make the
`never` explicit.

**Validator.** Use `validator.ts` as is. It checks kind, operand count, and the category in every
slot. It is iterative and has a visited set. It takes 0.88 ms on the procedural module, about 8% of
a v1 resolve. Run it in tests and dev builds, not in production. It passes all 221 captured modules
and flags every module containing an unknown kind.

**What the node layout must guarantee:**

1. Operand positions are fixed per kind. Only trailing operands marked data or optional may be left
   out. The validator found 8 kinds whose producers drop trailing operands: `fn`, `comment`,
   `literal`, `unary`, `binary`, `addressOf`, `return`, `interpolate`. The table has to say so.
2. Bare-number nodes are leaves only: scalars, `break`/`continue`/`discard`/blank line, and stage
   attributes (`vertex`, `fragment`, `compute`, `invariant`). They need no entry, but the validator
   and the type check must know them.
3. Lists inside nodes (struct members, switch clauses, directive arguments) are data with a known
   shape, never nodes. Nothing should walk "every array element".
4. A node is never changed after it's handed out. In v1 that rule was broken by the `[groupKind,-1]`
   patch and the let/var flip. Module-level facts (bindings, fixed names) live in maps keyed by
   nodes. Rewrites keep the identity of untouched nodes so those keys stay valid.
5. References are the declaration node itself. The only allowed cycle is a raw declaration naming
   itself.
6. Every dependency is an edge in the graph. Explicit dependencies and raw-text names should become
   `use` statements or parts. This covers R1#3, R4#9 and R5#11, which no walker can fix otherwise.

**Changes I'd make to the child-slot table in `wgsir/meta.ts`:**

- Check it against the node types at compile time, with the `Checked` type in `children.ts`. It is
  types only, zero bytes. It is the only thing that caught a missing child.
- Keep `d` (a reference to a global) separate from containment. Printers print a name there.
  Rewriters still map it, so references follow a rebuilt declaration.
- Say in the table which trailing slots may be absent, and list the bare leaf kinds.
- Give the special shapes their own letters: `c` for switch clauses, `m` for struct members, `p`
  for raw parts. Raw parts mix strings and nodes.
- Look kinds up in an object literal keyed by kind, with no top-level loop building an array, so the
  module tree-shakes. Throw on an unknown kind, with the kind in the message.
- Don't encode the layout in kind numbers. It saves 270 bytes in the walk core but nothing overall,
  because the constants grow from 3–4 digits to 8 digits (`16875525`). It also breaks every range
  check (`isVectorType`, `isValueDecl`, `TAG_*`).

## Not worth doing

All numbers are rolldown, brotli, whole bundle, against d3 (7,263 bytes):

- **Kind bits (d4):** +5 bytes, and every kind is renumbered.
- **Build-time generated walks (d6):** +219 bytes. The generated walk core is 1,146 bytes against
  742. No speed gain: discovery 0.35 ms against 0.31. Hand edits are unchecked.
- **Text templates per kind (d7):** +153 bytes. Kinds with structure (loops, switch, function
  headers, constructors) stay hand-coded, so the interpreter is extra. A missing template only fails
  at runtime.
- **Visitor objects (d8):** +94 bytes, slightly slower. Their one advantage, a missing walk handler
  falling back to the table, is what plain `forEachChild` already gives.
- **Fold engine (d9):** +448 bytes and 2–3× slower everywhere. Discovery on examples: 6.03 ms
  against 2.41.
- **Nodes as classes (d10):** −50 bytes and the same speed. But it needs 1,421 lines against
  133 + 128 for the table. Every producer would have to change. A child left out of `forEach` is
  still invisible.
- **Uniform layout (d5):** −535 bytes, the only real saving. But it loses per-kind types (17 `any`
  in one file) and the printer's exhaustiveness check. The D mutation was not caught at compile
  time. Every operand of every node moves, so every producer and consumer changes, and list children
  need wrapper nodes. Not worth it unless the producing side wants the same layout for its own
  reasons.
- **An iterative walk to avoid stack overflows:** the only iterative design (fold) is 2–3× slower.
  The v1 overflows (R1#12, R2#12) came from 3,000-argument expressions and were fixed on the
  producer side. Not measured further.

## Checks run, and what wasn't checked

Run:

- **Agreement** of all ten designs on 221 modules: discovery, print, lowering.
- **Naga** on the d1 printer against v1.
- **`tsc`** on the prototype folder and on both packages.
- **Mutations**: 16 consumer mutations plus the new-kind mutation, at compile time and at runtime.
- **Validator** on all 221 modules.
- **Unit, docs example and style tests**, listed above.
- **Sizes** with esbuild and rolldown.
- **Speed**: 9 repetitions, interleaved.

Not checked:

- Memory or allocation per design.
- Bun timings.
- Recursion depth limits in the new walks.
- `mapKernel`, the JS and Wasm printers, and `parseWgsl`'s lowerRaw copy walk, which I did not
  convert.
- The browser test project.
- The d10, d4 and d5 designs on producers. Their modules come from converters written for this
  study.

## Hurdles

- Capturing modules took detours. Vitest wouldn't transform the procedural app, so I bundled it with
  esbuild and the plugin. The docs project only worked when run from the repo root.
- Node 26 strips types but rejects parameter properties, so I converted the class design's
  constructors with a small TypeScript-API script. The bench refuses to run from inside the repo; it
  has to be copied out, as its README says.
- Module-level factory calls in my designs (`discoverWith(...)`) were kept by tree-shaking and
  inflated per-consumer sizes by about 2 kB, until marked pure.
- I once reported the prototype folder as type-checking clean when it wasn't: `ir.Node` excludes
  attribute nodes. Fixed before measuring.
- My own patching of self-references had the hole described under test 6. A targeted test found it.

## Where the brief or the plan was wrong

- **The robustness problem is mostly not in the walks.** 11 of 69 confirmed review findings come
  from walking or rewriting, plus 3 from edges missing from the graph. A better visitor addresses
  about one finding in six. The rest is caching, naming and raw text.
- **"Generic child visitor and copy-on-write rewriter" doesn't compress anything.** For three
  consumers the table is within 1% of hand-written code. Against v1's "every element is a child"
  walks it costs bytes. Its value is robustness, and only with the type-level check. A runtime table
  alone doesn't catch a wrong slot either.
- **The uniform layout and kind bits were the candidates for compressibility.** Only the uniform
  layout saved anything (535 bytes), and it costs the type safety that made the table worth having.
- **v1 already rewrote copy-on-write by reachability** in the GL lowering, and registered copies
  before their children. The two v1 failures were an in-place patch of a shared attribute (R1#1)
  and the copies map of the lowerRaw path (R2#9, R5#10). They were not the absence of a COW
  rewriter.
- **Docs examples are a weak oracle for walks.** A third of the kinds never appear in them.
