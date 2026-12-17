import { bufferViewAccepts } from '../../wgsir/layout.ts';
import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { stringifyNode } from '../../shared/tseynit.ts';
import { WgslTypeError } from '../../errors.ts';
import type { ResolutionCtx } from '../../types.ts';
import { type Value, notPorted } from './value.ts';
import { mayHaveSideEffects } from './sideEffects.ts';
import * as expr from './expressions.ts';
import * as calls from './calls.ts';
import * as stmt from './statements.ts';
import { forOfStatement } from '../forOfUtils.ts';
import { describeType, describeValue } from './describe.ts';
import { checkNumber, isBox } from './value.ts';
import { Copy } from './copy.ts';
import { constructFrom } from './construct.ts';
import { callTyped } from '../../core/function/callArguments.ts';
import { signatureFamilies } from '../../core/function/signatureFamilies.ts';
import { callComptime, callSchema } from './schemaCalls.ts';
import { publicSchema } from '../../std/reflection.ts';
import { originOf } from './facts.ts';

/**
 * The walk from a tinyest body to IR (decision 1): one typed walk that returns nodes. It never
 * builds a string of code, never invents an identifier, never indents and keeps no declaration
 * list.
 *
 * This file only dispatches. Each case belongs to an area module, and each area module belongs
 * to one work package:
 *
 * | Module            | Area                                                   | Package    |
 * | ----------------- | ------------------------------------------------------ | ---------- |
 * | `expressions.ts`  | identifiers, literals, access, operators, literals of  | `gen-expr` |
 * |                   | objects and arrays, conditionals                       |            |
 * | `calls.ts`        | calls of every callee kind, conversions                | `gen-expr` |
 * | `statements.ts`   | locals, assignment, control flow, `return`             | `gen-stmt` |
 * | `functions.ts`    | function declarations, parameters, entry points        | `gen-fn`   |
 * | `raw.ts`          | WGSL-implemented functions, templates, `declare`       | `gen-raw`  |
 * | `resources.ts`    | global declarations of resources, bindings             | `resources`|
 *
 * A target never subclasses the generator. Language differences live in the target's printer
 * and lowering passes (see `wgsir/flatten/shared.ts`, `Target`).
 */
export class Generator {
  readonly ctx: ResolutionCtx;
  /** The statements of the statement being generated, where `hoist` puts declarations */
  #out: ir.StmtNode[] | undefined;

  // Access the walker through the generator so callable schemas don't import the kind table.
  mayHaveSideEffects(node: ir.ExprNode): boolean {
    return mayHaveSideEffects(node, this.ctx.fn);
  }
  readonly bufferViewAccepts = bufferViewAccepts;

  // Std functions, operators, callable schemas and comptime functions are descriptors that the
  // generator runs, so that a data-only import does not carry the typed-call path.
  readonly callTyped = callTyped;
  readonly signatureFamilies = signatureFamilies;
  readonly callSchema = callSchema;
  readonly callComptime = callComptime;
  readonly constructFrom = constructFrom;
  readonly publicSchema = publicSchema;

  constructor(ctx: ResolutionCtx) {
    this.ctx = ctx;
  }

  /**
   * The source of call arguments, for error messages: a conversion inside a callee only sees
   * the generated node. Only expressions are recorded, never declarations, which are shared.
   */
  readonly #sources = new WeakMap<ir.ExprNode, tinyest.Expression>();

  /** Records that `value` was generated from `source`, so `describe` can spell it as written */
  noteSource(value: Value, source: tinyest.Expression): void {
    if (!isBox(value) && !ir.isValueDecl(value) && !ir.isRoot(value)) {
      this.#sources.set(value, source);
    }
  }

  /**
   * The arguments of the GPU callable being called and their sources. Unlike `#sources` it also
   * spells shared nodes (a declaration passed as an argument) as written, because it only lives
   * while the callee runs, and only for the calling function's scope.
   */
  #call:
    | { scope: unknown; args: readonly Value[]; sources: readonly tinyest.Expression[] }
    | undefined;

  /** Runs `call` (a GPU callable's implementation) with its arguments' sources known */
  withCallSources<T>(
    args: readonly Value[],
    sources: readonly tinyest.Expression[],
    call: () => T,
  ): T {
    const outer = this.#call;
    this.#call = { scope: this.ctx.fn, args, sources };
    try {
      return call();
    } finally {
      this.#call = outer;
    }
  }

  /** `value` spelled for an error message: as written when known, else with name hints */
  describe(value: Value | ir.TypeNode, source?: tinyest.Expression): string {
    if (source !== undefined) return stringifyNode(source);
    if (isTypeNode(value)) return describeType(value);
    const call = this.#call;
    const arg = call && call.scope === this.ctx.fn ? call.args.indexOf(value) : -1;
    const argSource = arg >= 0 ? call?.sources[arg] : undefined;
    if (argSource !== undefined) return stringifyNode(argSource);
    const written = isBox(value) ? undefined : this.#sources.get(value);
    return written !== undefined ? stringifyNode(written) : describeValue(value);
  }

  expression(node: tinyest.Expression): Value {
    // Check a fold or capture in its enclosing function, before a parent
    // expression can consume the literal and erase a non-finite value.
    const value = this.#expression(node);
    if (!isBox(value) && value[0] === ir.literalKind && typeof value[2] === 'number') {
      checkNumber(value[2], value[1]);
    }
    return value;
  }

  #expression(node: tinyest.Expression): Value {
    if (typeof node === 'string') {
      return expr.identifier(this, node);
    }
    if (typeof node === 'boolean') {
      return expr.booleanLiteral(this, node);
    }
    switch (node[0]) {
      case NODE.identifier:
        return expr.identifier(this, node[1]);
      case NODE.numericLiteral:
        return expr.numericLiteral(this, node);
      case NODE.booleanLiteral:
        return expr.booleanLiteral(this, node[1]);
      case NODE.stringLiteral:
        return expr.stringLiteral(this, node);
      case NODE.nullLiteral:
        return expr.nullLiteral(this, node);
      case NODE.binaryExpr:
        return expr.binary(this, node);
      case NODE.logicalExpr:
        return expr.logical(this, node);
      case NODE.unaryExpr:
        return expr.unary(this, node);
      case NODE.memberAccess:
        return expr.member(this, node);
      case NODE.indexAccess:
        return expr.index(this, node);
      case NODE.arrayExpr:
        return expr.arrayLiteral(this, node);
      case NODE.objectExpr:
        return expr.objectLiteral(this, node);
      case NODE.conditionalExpr:
        return expr.conditional(this, node);
      case NODE.call:
        return calls.call(this, node);
      case NODE.assignmentExpr:
      case NODE.preUpdate:
      case NODE.postUpdate:
        return stmt.assignmentValue(this, node);
      default:
        return notPorted('gen-expr', `expression kind ${(node as readonly unknown[])[0]}`);
    }
  }

  /**
   * `node` generated with `type` as the expected type (struct and array literals take it) and
   * converted to it.
   */
  typedExpression(node: tinyest.Expression, type: ir.TypeNode): ir.ExprNode {
    return this.withExpectedType(type, () =>
      calls.convert(this, this.expression(node), type, node),
    );
  }

  withExpectedType<T>(type: ir.TypeNode, generate: () => T): T {
    const ctx = this.ctx;
    const prev = ctx.expectedType;
    ctx.expectedType = type;
    try {
      return generate();
    } finally {
      ctx.expectedType = prev;
    }
  }

  /**
   * A nested hoist must also sequence any operands already evaluated by the parent, captured by
   * `#capture`. The first `places` of them are written to (an assignment's target). A later
   * operand that is the first one again is its old value, read through the first's capture.
   */
  after<T>(previous: Value[] | Map<string, ir.ExprNode>, generate: () => T, places = 0): T {
    const out = this.#out;
    const start = out?.length ?? 0;
    const result = generate();
    if (out && out.length !== start) {
      const nested = out.splice(start);
      if (Array.isArray(previous)) {
        const first = previous[0];
        for (const [i, value] of previous.entries()) {
          if (!isBox(value)) {
            const read = places && i && value === first ? (previous[0] as ir.ExprNode) : value;
            previous[i] = this.#capture(read, i < places ? 'target' : 'operand', i < places);
          } else if (value.value instanceof Copy) {
            const node = value.value.node;
            const captured = this.#capture(node, 'copy');
            if (captured !== node) previous[i] = captured;
          }
        }
      } else {
        for (const [key, value] of previous) {
          previous.set(key, this.#capture(value, key));
        }
      }
      out.push(...nested);
    }
    return result;
  }

  ordered<T>(items: readonly T[], generate: (item: T, i: number) => Value): Value[] {
    const values: Value[] = [];
    items.forEach((item, i) => values.push(this.after(values, () => generate(item, i))));
    return values;
  }

  inMemberOrder(entries: Map<string, ir.ExprNode>, names: readonly string[]): ir.ExprNode[] {
    const keys = [...entries.keys()];
    if (keys.some((key, i) => names[i] !== key)) {
      const last = keys.findLastIndex((key) =>
        this.mayHaveSideEffects(entries.get(key) as ir.ExprNode),
      );
      for (const key of keys.slice(0, last + 1)) {
        entries.set(key, this.#capture(entries.get(key) as ir.ExprNode, key));
      }
    }
    return names.map((key) => entries.get(key) as ir.ExprNode);
  }

  /**
   * An operand evaluated before a nested hoist, so that it means what it meant there (the rule
   * is in `docs/ir-generation.md`, "Evaluation order"). A value that can't change stays as it
   * is. A place that is written, or can't be copied (an atomic, a runtime-sized array), is kept
   * by reference: its address is saved in a `let` unless it can't change. A pointer whose
   * address can change is saved in a `let`. Anything else is copied into a `let`.
   */
  #capture(value: ir.ExprNode, hint: string, written = false): ir.ExprNode {
    const type = value[1];
    if (isFixed(value)) return value;
    if (typing.isPtr(type)) {
      return isFixedPlace(value) ? value : this.hoist(value, hint);
    }
    if (!written && typing.isConstructible(type)) return this.hoist(value, hint);
    if (isFixedPlace(value)) return value;
    // WGSL can't take the address of a vector component: keep the vector instead
    if (
      (value[0] === ir.swizzleKind || value[0] === ir.indexKind) &&
      typing.isVector(value[2][1])
    ) {
      const vector = this.#capture(value[2], hint, true);
      const lanes = value[0] === ir.indexKind ? this.#capture(value[3], hint) : value[3];
      return [value[0], type, vector, lanes] as ir.ExprNode;
    }
    this.ctx.fn?.markWritten(value);
    const ptr = this.hoist([ir.unaryKind, typing.addressOf(value), '&', value], hint);
    this.ctx.fn?.setOrigin(ptr, originOf(this.ctx.fn, value));
    return [ir.unaryKind, type, '*', ptr];
  }

  /**
   * Declares `let <nameHint> = init;` right before the statement being generated, and returns
   * the declaration (which is also its reference). Used where WGSL would evaluate operands in a
   * different order than JavaScript (decision 11). Throws where the expression is not evaluated
   * exactly once right before the statement: a loop condition, a branch of `&&`, `||` or `?:`.
   */
  hoist(init: ir.ExprNode, nameHint: string): ir.LetDecl {
    const out = this.#out;
    if (!out) {
      throw new WgslTypeError(
        'Arguments with side effects in an order WGSL evaluates differently can only be used in a statement, not in a loop condition, update, address expression or a conditional branch of an expression. Assign them to variables first.',
      );
    }
    const decl: ir.LetDecl = [ir.letKind, typing.concretize(init[1]), nameHint, init];
    out.push(decl);
    return decl;
  }

  /** Runs `callback` where an expression may be skipped or repeated, so nothing can be hoisted */
  withoutHoisting<T>(callback: () => T): T {
    return this.withDestination(undefined, callback);
  }

  withDestination<T>(out: ir.StmtNode[] | undefined, callback: () => T): T {
    const prev = this.#out;
    this.#out = out;
    try {
      return callback();
    } finally {
      this.#out = prev;
    }
  }

  /** Appends the nodes of one statement to `out`. A JavaScript statement can become several. */
  statement(node: tinyest.Statement, out: ir.StmtNode[]): void {
    this.withDestination(out, () => this.#statement(node, out));
  }

  /** A statement of a `for` header, whose temporaries go to `hoisted` (none when undefined) */
  header(node: tinyest.Statement, out: ir.StmtNode[], hoisted?: ir.StmtNode[]): void {
    this.withDestination(hoisted, () => this.#statement(node, out));
  }

  #statement(node: tinyest.Statement, out: ir.StmtNode[]): void {
    if (typeof node === 'string' || typeof node === 'boolean') {
      stmt.expressionStatement(this, node, out);
      return;
    }
    switch (node[0]) {
      case NODE.block:
        stmt.blockStatement(this, node, out);
        return;
      case NODE.return:
        stmt.returnStatement(this, node, out);
        return;
      case NODE.if:
        stmt.ifStatement(this, node, out);
        return;
      case NODE.let:
      case NODE.const:
        stmt.declaration(this, node, out);
        return;
      case NODE.for:
        stmt.forStatement(this, node, out);
        return;
      case NODE.while:
        stmt.whileStatement(this, node, out);
        return;
      case NODE.forOf:
        forOfStatement(this, node, out);
        return;
      case NODE.switch:
        stmt.switchStatement(this, node, out);
        return;
      case NODE.continue:
        stmt.continueStatement(this, node, out);
        return;
      case NODE.break:
        stmt.breakStatement(this, node, out);
        return;
      case NODE.assignmentExpr:
        stmt.assignment(this, node, out);
        return;
      case NODE.preUpdate:
      case NODE.postUpdate:
        stmt.update(this, node, out);
        return;
      default:
        stmt.expressionStatement(this, node, out);
    }
  }

  /** A block with its own scope */
  block(node: tinyest.Block): ir.BlockNode {
    const scope = this.ctx.fn;
    scope?.pushBlock();
    try {
      return [ir.blockKind, stmt.statementsOf(this, node[1])];
    } finally {
      scope?.popBlock();
    }
  }

  /**
   * Statements in the current scope, stopping after one that always ends control flow. A bare
   * `return;` at the end of a function body is left out.
   */
  blockInScope(statements: readonly tinyest.Statement[]): ir.BlockNode {
    const out = stmt.statementsOf(this, statements);
    const last = out[out.length - 1];
    const scope = this.ctx.fn;
    if (
      scope &&
      scope.returnType === undefined &&
      scope.returnTypes.some((t) => t !== ir.voidType) &&
      (last === undefined || !stmt.endsControlFlow(last))
    ) {
      scope.returnTypes.push(ir.voidType);
    }
    if (typeof last === 'object' && last[0] === ir.returnKind && last[1] === undefined) {
      out.pop();
    }
    return [ir.blockKind, out];
  }
}

/** A value no statement can change: a literal, a `let`, `const` or parameter, a texture or sampler */
function isFixed(node: ir.ExprNode): boolean {
  const kind = node[0];
  const type = ir.kindOf(node[1]);
  return (
    kind === ir.literalKind ||
    kind === ir.letKind ||
    kind === ir.constKind ||
    kind === ir.paramKind ||
    kind === ir.globalConstKind ||
    kind === ir.overrideKind ||
    (type >= ir.texture1dKind && type <= ir.samplerComparison)
  );
}

/** A place, or a pointer to one, whose address no statement can change */
function isFixedPlace(node: ir.ExprNode): boolean {
  switch (node[0]) {
    case ir.memberKind:
    case ir.swizzleKind:
      return isFixedPlace(node[2]);
    case ir.indexKind:
      return isFixedPlace(node[2]) && isFixed(node[3]);
    case ir.unaryKind:
      return (node[2] === '&' || node[2] === '*') && isFixedPlace(node[3]);
  }
  return ir.isValueDecl(node);
}

function isTypeNode(value: Value | ir.TypeNode): value is ir.TypeNode {
  return !isBox(value as Value) && ir.isType(value as ir.IRNode);
}
