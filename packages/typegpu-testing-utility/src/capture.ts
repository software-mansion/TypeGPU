import { dualImpl, originOf, type Origin, type wgsir } from 'typegpu/~internal';
import { tgpu, type TgpuFn } from 'typegpu';

interface Capture {
  node: unknown;
  /** Read while the capturing function's bindings are still in scope */
  origin: Origin;
}

/** Expressions passed to `CAPTURE` in the function being resolved */
let captured: Capture[] | undefined;

export const CAPTURE = dualImpl({
  name: 'CAPTURE',
  signature: (arg) => ({ argTypes: [arg], returnType: arg }),
  normalImpl: <T>(expr: T): T => expr,
  codegenImpl: (ctx, [expr]) => {
    captured?.push({ node: expr, origin: originOf(ctx.fn, expr as wgsir.ExprNode) });
    return expr as never;
  },
  noComptime: true,
  sideEffects: false,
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
