import * as tinyest from 'tinyest';
import { unroll } from '../core/unroll/tgpuUnroll.ts';
import { _ref } from '../data/ref.ts';
import type { Snippet } from '../data/snippet.ts';
import { isNaturallyEphemeral } from '../data/wgslTypes.ts';
import { stringifyNode } from '../shared/tseynit.ts';
import type { FunctionScopeLayer, ResolutionCtx } from '../types.ts';
import { failResolution } from './failResolution.ts';
import {
  extractId,
  getFunctionScope,
  getObjectProperties,
  isExplicitPtr,
  isId,
} from './generationHelpers.ts';

const { NodeTypeCatalog: NODE } = tinyest;

/** A place in memory, relative to a variable */
export interface AccessPath {
  readonly variable: Snippet;
  /**
   * Property names, with `ANY_INDEX` in place of indices. Writes that overwrite the contents
   * of an object (instead of replacing it with another one) end with `CONTENTS`
   */
  readonly steps: readonly string[];
}

const ANY_INDEX = '[]';
const CONTENTS = '$';

export function getAccessPath(
  ctx: ResolutionCtx,
  node: tinyest.Expression,
): AccessPath | undefined {
  if (isId(node)) {
    const variable = ctx.getById(extractId(node));
    return variable
      ? (getFunctionScope(ctx).aliases.get(variable) ?? { variable, steps: [] })
      : undefined;
  }

  if (typeof node === 'boolean') {
    return undefined;
  }

  const chosenBranch = getFunctionScope(ctx).chosenBranches.get(node);
  if (chosenBranch !== undefined) {
    return getAccessPath(ctx, chosenBranch);
  }

  if (node[0] === NODE.memberAccess) {
    const target = getAccessPath(ctx, node[1]);
    const prop = extractId(node[2]);
    return target && prop !== '$' ? extendPath(target, prop) : target;
  }

  if (node[0] === NODE.indexAccess) {
    return getElementPath(ctx, node[1]);
  }

  if (node[0] === NODE.call && node[2][0] && isId(node[1])) {
    const callee = ctx.getById(extractId(node[1]))?.value;
    return callee === _ref || callee === unroll ? getAccessPath(ctx, node[2][0]) : undefined;
  }

  return undefined;
}

/** The path of any element of the iterable at `node` */
export function getElementPath(
  ctx: ResolutionCtx,
  node: tinyest.Expression,
): AccessPath | undefined {
  const target = getAccessPath(ctx, node);
  return target && extendPath(target, ANY_INDEX);
}

/**
 * If the value at `node` was captured from an enclosing function, notes down that it has been modified.
 * @param throughRef Whether `node` is an explicit reference, which can be used to overwrite the value
 */
export function recordWrite(ctx: ResolutionCtx, node: tinyest.Expression, throughRef = false) {
  if (getFunctionScope(ctx).captures.length === 0) {
    return;
  }

  const path = getAccessPath(ctx, node);
  if (!path) {
    return;
  }

  const overwritesContents =
    throughRef ||
    (Array.isArray(node) && node[0] === NODE.memberAccess && extractId(node[2]) === '$');
  recordPathWrite(ctx, overwritesContents ? extendPath(path, CONTENTS) : path);
}

export function recordPathWrite(ctx: ResolutionCtx, { variable, steps }: AccessPath) {
  const { captures } = getFunctionScope(ctx);
  captures.find(({ inner }) => inner.value === variable.value)?.writes.push(steps);
}

type Steps = AccessPath['steps'];

const isAffectedBy = {
  /** The object stays the same, but its contents change */
  value: (operand: Steps, written: Steps) =>
    operand.length < written.length && startsWith(written, operand),

  /** The operand leads to a different object */
  target: (operand: Steps, written: Steps) => startsWith(operand, written),

  /** Any part of what the operand reads changes */
  early: (operand: Steps, written: Steps) => {
    const read = withoutComponents(operand);
    const write = withoutComponents(written);
    return startsWith(read, write) || startsWith(write, read);
  },
};

/**
 * Operands of an expression that got evaluated, but not used yet.
 *
 * JS reads the contents of an object after evaluating every other operand, while WGSL reads them
 * right away. The results differ if one of those operands calls a nested function that modifies
 * the object, so such expressions are rejected.
 */
export class PendingOperands {
  readonly #ctx: ResolutionCtx;
  readonly #operands: {
    node: tinyest.Expression;
    usage: keyof typeof isAffectedBy;
    writesBefore: number;
  }[] = [];
  #closureWrites: FunctionScopeLayer['closureWrites'] | undefined;

  constructor(ctx: ResolutionCtx) {
    this.#ctx = ctx;
  }

  addValue(node: tinyest.Expression, snippet: Snippet): Snippet {
    if (isExplicitPtr(snippet.dataType)) {
      this.#add(node, 'target');
    } else if (!isNaturallyEphemeral(snippet.dataType)) {
      this.#add(node, 'value');
    }
    return snippet;
  }

  /** Adds an operand, a part of which is going to be accessed or written to */
  addTarget(node: tinyest.Expression) {
    this.#add(node, 'target');
  }

  /** Adds an operand that WGSL evaluates before the other ones, even though JS does it after */
  addEarly(node: tinyest.Expression) {
    this.#add(node, 'early');
  }

  #add(node: tinyest.Expression, usage: keyof typeof isAffectedBy) {
    this.#closureWrites ??= getFunctionScope(this.#ctx).closureWrites;
    this.#operands.push({ node, usage, writesBefore: this.#closureWrites.length });
  }

  validate(expression: tinyest.AnyNode) {
    const closureWrites = this.#closureWrites;
    if (!closureWrites?.length) {
      return;
    }

    for (const { node, usage, writesBefore } of this.#operands) {
      for (const place of usage === 'early' ? findReads(node) : [node]) {
        const operand = getAccessPath(this.#ctx, place);
        const conflict =
          operand &&
          closureWrites
            .slice(writesBefore)
            .find(
              ({ path }) =>
                path.variable.value === operand.variable.value &&
                isAffectedBy[usage](operand.steps, path.steps),
            );

        if (conflict) {
          const { name } = conflict.closure;
          const placeStr = stringifyNode(place);
          failResolution(
            `'${stringifyNode(expression)}' is invalid, because '${name}' modifies '${placeStr}' before the expression gets to use it.`,
            expression,
            [`- Try calling '${name}' in a separate statement, or using a copy of '${placeStr}'.`],
          );
        }
      }
    }
  }
}

/** Swizzles can refer to the same component in many ways, so vectors are treated as a whole */
function withoutComponents(steps: Steps): Steps {
  return /^([xyzw]{1,4}|[rgba]{1,4}|\$)$/.test(steps.at(-1) ?? '') ? steps.slice(0, -1) : steps;
}

/** Finds the parts of `node` that refer to a variable */
function findReads(node: tinyest.Expression): tinyest.Expression[] {
  if (isId(node)) {
    return [node];
  }
  if (typeof node === 'boolean') {
    return [];
  }

  switch (node[0]) {
    case NODE.memberAccess:
    case NODE.indexAccess: {
      const nested = findReads(node[1]);
      const reads = nested[0] === node[1] ? [node, ...nested.slice(1)] : nested;
      return node[0] === NODE.indexAccess ? [...reads, ...findReads(node[2])] : reads;
    }
    case NODE.call: {
      // e.g. `v` in `v.mul(2)`
      const callee = node[1];
      const target = Array.isArray(callee) && callee[0] === NODE.memberAccess ? [callee[1]] : [];
      return [...target, ...node[2]].flatMap(findReads);
    }
    case NODE.binaryExpr:
    case NODE.logicalExpr:
      return [node[1], node[3]].flatMap(findReads);
    case NODE.unaryExpr:
      return findReads(node[2]);
    case NODE.conditionalExpr:
      return [node[1], node[2], node[3]].flatMap(findReads);
    case NODE.arrayExpr:
      return node[1].flatMap(findReads);
    case NODE.objectExpr:
      return getObjectProperties(node).flatMap(([_, value]) => findReads(value));
    default:
      return [];
  }
}

function startsWith(steps: Steps, prefix: Steps): boolean {
  return (
    steps.length >= prefix.length &&
    prefix.every((step, i) => step === steps[i] || step === ANY_INDEX || steps[i] === ANY_INDEX)
  );
}

function extendPath({ variable, steps }: AccessPath, step: string): AccessPath {
  return { variable, steps: [...steps, step] };
}
