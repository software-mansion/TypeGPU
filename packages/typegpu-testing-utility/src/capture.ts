import { dualImpl } from 'typegpu/~internal';
import { tgpu, type TgpuFn } from 'typegpu';

/** Nodes of the expressions passed to `CAPTURE` in the function being resolved */
let captured: unknown[] | undefined;

export const CAPTURE = dualImpl({
  name: 'CAPTURE',
  signature: (arg) => ({ argTypes: [arg], returnType: arg }),
  normalImpl: <T>(expr: T): T => expr,
  codegenImpl: (_ctx, [expr]) => {
    captured?.push(expr);
    return expr as never;
  },
  noComptime: true,
  sideEffects: false,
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
