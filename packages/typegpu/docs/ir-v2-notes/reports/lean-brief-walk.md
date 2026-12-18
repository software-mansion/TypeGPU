# Task `ir-v2-lean-walk`: the walk does each thing once

Read `<scratch>/rebase/lean/COMMON.md` first. It holds the goal, the numbers, what you may and may not do, the checks and the report format.
Branch `ir-v2-lean-walk` from `ir-v2-small` (`023dc4115`). Report folder `<scratch>/rebase/lean/walk/`. Source paths below start at
`packages/typegpu/src/`. Row names are those of the two cost reports; each has a patch of the same name that shows the
lines.

## Your files

`tgsl/gen/{generator,expressions,calls,statements,functions,facts,value,copy,copyExpr,sideEffects,ref,hooks,unroll,construct,templateLiteral}.ts`,
`tgsl/{forOfUtils,accessProp,accessIndex,shellless}.ts`, `data/ref.ts`, `core/unroll/tgpuUnroll.ts`.
Not yours: `wgsir/typing.ts`, `core/function/callArguments.ts`, std signatures (`ir-v2-lean-types`), `tgsl/gen/entry.ts`
and the resource files (`ir-v2-lean-entry`), `tgsl/gen/raw.ts` (`ir-v2-lean-raw`).

In the app the walk is 40,914 B minified against 39,237 B for `main`'s string generator. With the walk's behaviours
removed it is 33,167 B. So the behaviours cost 7.7 kB here, and that is what to make cheaper.

## Known cases

1. **Operand order as one pass** (row "Operand order", 1,616 B minified, 431 B brotli, the most expensive row of both
   reports). Today every place that builds a node with several operands asks the generator to keep earlier operands
   stable when a later one adds statements: `ordered`, `after`, `inMemberOrder`, `#capture`, `hoist`,
   `withoutHoisting` in `generator.ts`, called from expressions, calls, statements, entry. This is the textbook case for
   an IR: let the walk build the expression freely, with a node that carries "these statements, then this value", and
   run one pass per function (or per statement) that floats those statements out and spills the earlier siblings that
   need it, using the child table in `wgsir/meta.ts` to know evaluation order. Prototype it on calls and binary
   operators, measure, then decide. The output must stay byte-identical, including the names and order of the
   temporaries, so look first at how they are numbered today.
2. **One way to find the written local** (≤586 B). `calls.ts` 35–57 and `forOfUtils.ts` 104–123 climb the source tree,
   `FnScope.markWritten` climbs the node chain. The promotions patch shows the first two. Keep the same `var` choices.
3. **One constant-expression walk** (<272 B). `statements.ts` 155–175 repeats `wgsir/typing.ts` 189–225. The typing
   file belongs to `ir-v2-lean-types`: add what you need there in a `SHARED:` commit.
4. **Switch selectors and exits** (889 B minified). Known-match pruning, duplicate selectors and exit inference are
   three walks over the same cases. The duplicate-selector rejection is a check WGSL repeats: a `DEV` candidate.
5. **Multi-lane stores** (478 B), **stable iterables and copied storage** (376 B), **effects in std expansions and
   literal indexing** (525 B): each snapshots a value so that it is evaluated once. If case 1 gives you a general
   "evaluate once" node, these should fall out of it.
6. **`DEV` candidates**: "Call arguments as written" (source tracking that only feeds messages, 497 B), the rejecting
   half of "Reference checks" (677 B), "Early number checks" where the printer still rejects the final value, duplicate
   lanes in swizzle stores only if WGSL rejects the lowered form (check: lowered stores write components one by one, so
   a duplicate lane is probably a valid shader that does something else, and then the check stays).
7. The facts on declarations (`facts.ts`, 1,714 B after the cuts): origins, writes, aliasing, copies. `main` carried the
   same on snippets for 1,175 B. Look for flags that are derivable from the node at the point of use.
