# Review fixes in the flattener (#10, #11, #12, #14)

Files: `src/wgsir/flattenWgsl.ts`, `tests/internal/flattenWgsl.test.ts` (new `flattenWgsl (robustness)`
block, 9 tests), `tests/namespace.test.ts` (#10 via the public API), `tests/std/numeric/max.test.ts`
(#12 via the public API). My scratch: `<scratch>`
(`prof/` A/B harness, `naming-bench.mjs`, `rightdeep.mjs`, `fnchain.mjs`, `deepProbe.test.ts`, `revert*.py`).

## Hurdles

- The file was edited concurrently by the #1 owner (`module.bindings`), #8 (`needsInference`, array
  annotations) and #9 (`literal[3]` lexeme). I re-read before each edit and made edits with exact
  string replacement only. The orchestrator committed my work twice mid-way (including a temp repro
  test `tests/_tmp_rf/repro10.test.ts`, which I deleted again, so it shows up as a deletion).
- Phase timings of the whole pipeline (`perf.md` harness, `ab.mjs`) were useless for a change of a few
  % of the flattener: the "before" bundle alone moved 1.159 → 1.042 ms between runs with load 7-9.
  Built my own in-process A/B (`prof/buildflat.mjs` + `flatrun4.mjs`): the procedural workload's IR
  from `resolveToIR`, flattened alternately by a "before" and an "after" flattener in the same process
  (40 alternating batches of 25, median). "Before" = the current file with only my hunks reverted
  (`revert.py`), because git can't give that (others' edits are interleaved, and the orchestrator's
  commits contain half of mine). Same sha of output for both.
- `rm`ing my temp test dir and a `git worktree` of main under my scratch for the deep-chain probes
  (removed afterwards).

## #10 Failed flattening commits names

Root cause: `#nameGlobal` added to `state.takenGlobalNames` and `nameOf` wrote `state.names` as it went.

Fix: names of reached declarations live in a per-flattening `#names` Map (it replaces the old
`#pending` map; pending and finished declarations look the same) and go to `state.names` in
`commit()` after the whole module flattened. Taken global names are still added to the shared Set
right away, but recorded in `#takenNames` and deleted by `rollback()` in a `catch` around the walk.

Alternatives: a full overlay for taken names too (a second `Set.has` in `#isTaken`, the hottest
naming function, on every check) vs. add + undo log (no lookup cost, one push per global). Took
the undo log for taken names; the overlay for `names` is free because it replaces `#pending`.
Lookups are `#names.get ?? state.names.get` (a hit within the same flattening, the common case,
is a Map hit instead of a WeakMap hit).

The GLSL flattener in `@typegpu/gl` (`glsl/flattener.ts`) writes the shared state the same way and
has the same bug; not touched (other package/owner).

## #14 Cubic local naming

Root cause: every local retried suffixes from 1 and every candidate scanned the open locals.

Fix, two parts, same names:
1. Per-function suffix cursor (`#localSuffixes`, created on demand per function, saved/restored in
   `#fn`): "every `base_k` with k <= cursor is taken for this function's locals". The search starts
   at max(cursor, global run). Changes are logged as (index in `#openLocals`, base, previous value)
   and undone in `#closeLocals` when the local that caused them goes out of scope, which restores
   exactly the cursor of the moment the block opened, so sibling blocks still reuse names. Only
   recorded when the search had to skip a candidate (spares most functions the Map).
2. `#openIndex`: name → innermost index in `#openLocals`, plus `#shadowed` to restore on pop. Locals
   check `index >= fnStart`, globals check presence. Only built once 128 locals are open (across
   the whole stack of functions being flattened); below that the old linear scan stays. Dropped
   again under 64 (hysteresis).

Equivalence: a randomized test with a straightforward model of the legacy rule (nested blocks,
params, functions flattened mid-body, deferred globals, 2 modules into one state, hints like
`x`, `x_1`, `x_1_1`, `sin`, `loop`), comparing every name by id. Verified it passed on the old code
first (2000 seeds, 26.6k names) and on every variant after. Large programs (1/4 of the seeds, up to
1000 locals) cover the map mode: 234/2000 seeds go over 128 open locals. The committed test runs
1000 seeds.

Timings (`naming-bench.mjs`, one function, n `let x`, best of 3):

| locals | before | after |
| ---: | ---: | ---: |
| 200 | 4.13 ms | 0.19 ms |
| 400 | 24.7 ms | 0.22 ms |
| 800 | 186 ms | 0.37 ms |
| 5000 | 39,981 ms | 2.5 ms |

Threshold: 32 first. The procedural shader then built the map constantly (open locals accumulate
over ~8 nested functions), costing ~3% of flattening (`#openIndexedLocal`/`#closeIndexedLocals`
in the profile). 128 removes that and keeps the worst case at a 128-element scan.

## #11 Bare expressions

Root cause: `bare` was printed unconditionally.

Fix: bare is a preference. The parent decides: `expr(expr, parens)` gets `parens = true` from
`needsParens(operand, parent, left)`:
- bare binary as an operand of a binary: `fitsBare` follows the WGSL grammar (relational operands
  are shift expressions, `&&`/`||` take relational ones or the same operator on the left, additive
  takes multiplicative or additive on the left, multiplicative only itself on the left, shift and
  bitwise take nothing except `a & b & c` on the left),
- under a prefix operator (`-x`, `~x`, `&x`, `*x`): never (`-a + b`),
- as the object of `.x`/`[i]`: never, nor a bare unary/`~`/bare `&` (`(-x).y`),
- everywhere else (statements, args, indices, initializers, `for` headers, raw parts): honored.
Token glue: a bare `-` whose operand text starts with `-` prints `-(...)`; an `&` whose operand
starts with `&` wraps the operand (found a bug in my first version: `(&&x)`, wrapping the outer node
doesn't help). Non-bare `-(x)` before `.y` stays as it was printed (`-(v).x`): same values for
component-wise ops, and legacy output.
No snapshot changed. Raw parts keep bare nodes bare (tried nothing else; they're top-level
positions as far as the IR knows).

## #12 Long chains

Root cause: the flattener recursed through `max(max(max(...)))`, made iteratively by `variadicBuiltin`
(the generator side is a loop already, checked).

Fix: `#chain` walks down the first operands of operations/calls/builtins/constructors with an
explicit stack (`#links`, reused), spelling `bitcast<T>`/`bufferView<T>` heads on the way down (they
were spelled before the arguments), then flattens upward, passing the already flattened first
operand (`expr(..., first, builtinHead)`, `#withArgs(..., first)`). The first operand of such a node
is never deferred, so it's always flattened first: same names and order (test with helpers and a
deferred global in a 100-link chain).

Only chains of >= 64 links use it (`isLongChain`). First version used it for every chain: +2.4% of
flattening in `#chain` alone, since `(a + b) + c` is everywhere.

Also: the first version put `#chain`/`#link` between every `expr` recursion, which cut the
right-nested limit from 8,896 to 3,264 frames. Merged the link printing back into `expr`
(the chain passes `first`), now 6,208 (`a + (b + ...)`) and 3,264 (`max(a, max(b, ...))`) vs 8,896
and 3,888 before: `expr`'s frame is bigger. Both stay above what generation can produce through the
public API (below).

## Deep chains, main vs branch

Probe: `deepProbe.test.ts` (vitest, same config on both), binary search for the first depth that
throws a stack overflow. `main` = 26b847dc5 in a temporary worktree.

| shape (public API) | main | branch (after) |
| --- | ---: | ---: |
| fn calls fn calls fn ... (TGSL) | 129 | 139 |
| `x + x + ... + x` (left-deep, JS) | 1,016 | 2,032 |
| `x + (x + (...))` | 700 | 2,832 |
| `std.max(x, std.max(x, ...))` | 740 | 2,192 |
| `std.max(x, x, ...)` variadic | 117,760 | 118,784 (was RangeError at 3,000) |

The call-chain limit is set by generation (resolutionCtx recursion), on both branches. The flattener
alone (direct IR, `fnchain.mjs`) handles 511 nested functions; making that iterative would need a
continuation-style rewrite of `nameOf`/`#fn` to keep the legacy order, not worth it while generation
stops at 139. 4,000+ deep call chains work on neither branch.

## Hot path cost

In-process A/B, procedural IR (119 kB WGSL, 255 functions), same output sha:

| variant | flatten |
| --- | ---: |
| before | 0.386 ms |
| first full version (map from 32, chain always) | +7..11% |
| + map threshold 128, `mayBeBare` guard before `needsParens` in binaries, chain only >= 64 | +1.6..2.5% (0.394 ms) |

What's left: `commit()` (moved WeakMap writes, net equal with the removed `#pending` delete),
`needsParens` on member/index objects, `isChainLink` checks. About 9 µs per procedural resolve
(~0.1% of a 9-10 ms resolve).

## Leftovers / notes for others

- `@typegpu/gl`'s flattener has #10 too.
- `flattenWgsl.ts:1092` (comment statement) isn't oxfmt-formatted; not my line, left for the
  release-checks pass.
