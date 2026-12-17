import {
  $gpuCallable,
  originOf,
  type Origin,
  type ResolutionCtx,
  type Value,
} from 'typegpu/~internal';
import { tgpu, type TgpuFn } from 'typegpu';

interface Capture {
  node: unknown;
  /** Read while the capturing function's bindings are still in scope */
  origin: Origin;
}

/** Expressions passed to `CAPTURE` in the function being resolved */
let captured: Capture[] | undefined;

// An observation must see the original expression, before any overload materializes it.
export const CAPTURE = Object.assign(<T>(expr: T): T => expr, {
  [$gpuCallable](ctx: ResolutionCtx, [expr]: readonly Value[]): Value {
    const node = ctx.toNode(expr as Value);
    captured?.push({ node, origin: originOf(ctx.fn, node) });
    return node;
  },
});

function capture(fn: TgpuFn | (() => unknown)): Capture[] {
  const outer = captured;
  const current: Capture[] = [];
  captured = current;
  try {
    tgpu.resolve([fn]);
    return current;
  } finally {
    captured = outer;
  }
}

/** Resolves `fn` and returns the IR expression nodes it passed to `CAPTURE`, in order. */
export function captureSnippets(fn: TgpuFn | (() => unknown)): unknown[] {
  return capture(fn).map((c) => c.node);
}

/** Resolves `fn` and returns the origins of the expressions it passed to `CAPTURE`, in order. */
export function captureOrigins(fn: TgpuFn | (() => unknown)): Origin[] {
  return capture(fn).map((c) => c.origin);
}

/** @deprecated Captures are IR nodes now, their type is at index 1. */
export function simplifyType<T>(node: T): T {
  return node;
}
