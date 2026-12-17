import { $gpuCallable, type ResolutionCtx, type Value } from 'typegpu/~internal';
import { tgpu, type TgpuFn } from 'typegpu';

/** Nodes of the expressions passed to `CAPTURE` in the function being resolved */
let captured: unknown[] | undefined;

// An observation must see the original expression, before any overload materializes it.
export const CAPTURE = Object.assign(<T>(expr: T): T => expr, {
  [$gpuCallable](ctx: ResolutionCtx, [expr]: readonly Value[]): Value {
    const node = ctx.toNode(expr as Value);
    captured?.push(node);
    return node;
  },
});

/** Resolves `fn` and returns the IR expression nodes it passed to `CAPTURE`, in order. */
export function captureSnippets(fn: TgpuFn | (() => unknown)): unknown[] {
  const outer = captured;
  captured = [];
  try {
    tgpu.resolve([fn]);
    return captured;
  } finally {
    captured = outer;
  }
}

/** @deprecated Captures are IR nodes now, their type is at index 1. */
export function simplifyType<T>(node: T): T {
  return node;
}
