/**
 * The IR of `runtime()` functions: tinyest, plus the nodes JS needs that shaders don't.
 * Everything tinyest can already express uses tinyest's own nodes, so whatever reads
 * tinyest only has to learn the additions below.
 */

import type { Block, Expression as TinyestExpression, Statement } from 'tinyest';

export const JsNodeTypeCatalog = {
  /** A value from outside of the function, by the name it has there */
  captured: 200,
  func: 201,
  /** An object literal with spreads, methods or accessors. Plain ones are tinyest's `objectExpr` */
  object: 202,
  spread: 203,
  await: 204,
  new: 205,
  throw: 206,
  try: 207,
  /** A link of an optional chain: `a?.b`, `a?.[b]`, `a?.()`, or the plain links after one */
  chain: 208,
  sequence: 209,
  /** Declarations tinyest's `let` and `const` can't hold: many at once, or destructuring */
  declare: 210,
  objectPattern: 211,
  arrayPattern: 212,
  defaultPattern: 213,
  restPattern: 214,
  bigint: 215,
  regex: 216,
  this: 217,
  forIn: 218,
  doWhile: 219,
  empty: 220,
  /** A missing element of an array literal, `[1, , 2]` */
  hole: 221,
  /** Made at build time, by a captured function that's given the variables it uses */
  gpuFunction: 222,
} as const;

type JS = typeof JsNodeTypeCatalog;

export const FuncFlag = { arrow: 1, async: 2 } as const;

/** The nodes below nest in tinyest's nodes and the other way around, which its types don't know of */
export type Expr = TinyestExpression | JsExpression;
export type Stmt = Statement | JsStatement;

export type Func = readonly [
  JS['func'],
  name: string | null,
  params: Pattern[],
  body: Block | Expr,
  flags: number,
  /** Such as `worklet`. Left out when there are none */
  directives?: string[],
];

export type ObjectMember =
  | readonly [kind: 'p', key: string | Expr, computed: boolean, value: Expr]
  | readonly [kind: 'm' | 'g' | 's', key: string | Expr, computed: boolean, value: Func]
  | readonly [kind: '...', value: Expr];

export type JsExpression =
  | readonly [JS['captured'], name: string]
  | Func
  | readonly [JS['object'], ObjectMember[]]
  | readonly [JS['spread'], Expr]
  | readonly [JS['await'], Expr]
  | readonly [JS['new'], callee: Expr, args: Expr[]]
  | readonly [JS['chain'], kind: 'm', object: Expr, optional: boolean, member: string]
  | readonly [JS['chain'], kind: 'i', object: Expr, optional: boolean, index: Expr]
  | readonly [JS['chain'], kind: 'c', callee: Expr, optional: boolean, args: Expr[]]
  | readonly [JS['sequence'], Expr[]]
  | readonly [JS['bigint'], string]
  | readonly [JS['regex'], pattern: string, flags: string]
  | readonly [JS['this']]
  | readonly [JS['hole']]
  | readonly [JS['gpuFunction'], captured: string, uses: string[]];

export type Pattern =
  | string
  | Expr
  | readonly [
      JS['objectPattern'],
      props: (readonly [key: string | Expr, computed: boolean, value: Pattern])[],
      rest: Pattern | null,
    ]
  | readonly [JS['arrayPattern'], (Pattern | null)[]]
  | readonly [JS['defaultPattern'], Pattern, Expr]
  | readonly [JS['restPattern'], Pattern];

export type JsStatement =
  | JsExpression
  | readonly [JS['declare'], kind: 'let' | 'const' | 'var', (readonly [Pattern, Expr | null])[]]
  | readonly [JS['throw'], Expr]
  | readonly [
      JS['try'],
      block: Stmt,
      param: Pattern | null,
      handler: Stmt | null,
      finalizer: Stmt | null,
    ]
  | readonly [JS['forIn'], left: Stmt, right: Expr, body: Stmt]
  | readonly [JS['doWhile'], body: Stmt, test: Expr]
  | readonly [JS['empty']];
