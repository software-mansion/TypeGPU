import type { ExecMode, ResolutionCtx } from './types.ts';

/**
 * Used to track if the code we're currently
 * executing is inside an executing TypeGPU function.
 *
 * Helpful for providing better error messages.
 */
let insideTgpuFn = false;

export function provideInsideTgpuFn<T>(callback: () => T): T {
  if (insideTgpuFn) {
    return callback();
  }
  try {
    insideTgpuFn = true;
    return callback();
  } finally {
    insideTgpuFn = false;
  }
}

export function isInsideTgpuFn(): boolean {
  return insideTgpuFn;
}

let resolutionCtx: ResolutionCtx | undefined;

/**
 * Used to mock the context before all tests. For normal use-cases, use `provideCtx`
 */
export function INTERNAL_setCtx(ctx: ResolutionCtx | undefined) {
  resolutionCtx = ctx;
}

export function provideCtx<T>(ctx: ResolutionCtx, callback: () => T): T {
  if (resolutionCtx === ctx) {
    return callback();
  }

  const prevCtx = resolutionCtx;
  resolutionCtx = ctx;
  try {
    return callback();
  } finally {
    resolutionCtx = prevCtx;
  }
}

export function getResolutionCtx(): ResolutionCtx | undefined {
  return resolutionCtx;
}

/** 'normal' outside of any execution-altering APIs */
export function getExecMode(): ExecMode {
  return resolutionCtx?.mode ?? 'normal';
}

export function inCodegenMode() {
  return resolutionCtx?.mode === 'codegen';
}
