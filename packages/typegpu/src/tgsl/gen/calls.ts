import type * as tinyest from 'tinyest';
import type * as ir from '../../wgsir/index.ts';
import { convertNode } from '../../core/function/callArguments.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import { isGPUCallable } from '../../types.ts';
import type { Generator } from './generator.ts';
import { isBox, notPorted, type Value } from './value.ts';
import { callShellless } from './functions.ts';

// Work package `gen-expr`: calls of every kind of callee. Std functions, operators, schemas
// (constructors) and TypeGPU functions are `GPUCallable`, and the typed ones go through the
// choke point in `core/function/callArguments.ts`. Ported: calls of `GPUCallable` boxes.

export function call(g: Generator, node: tinyest.Call): Value {
  const callee = g.expression(node[1]);
  if (!isBox(callee)) {
    return notPorted('gen-expr', 'calling a value computed in the shader');
  }
  const fn = callee.value;
  const args = node[2].map((arg) => g.expression(arg));
  if (isGPUCallable(fn)) {
    return fn[$gpuCallable](g.ctx, args);
  }
  if (typeof fn === 'function') {
    const result = callShellless(g, fn as (...args: never[]) => unknown, args, node[2]);
    if (result !== undefined) {
      return result;
    }
  }
  return notPorted('gen-expr', `calling ${String(fn)}`);
}

/** A value converted to `type`. Conversion rules live in the choke point (`convertNode`). */
export function convert(g: Generator, value: Value, type: ir.TypeNode): ir.ExprNode {
  return convertNode(g.ctx, g.ctx.toNode(value), type);
}
