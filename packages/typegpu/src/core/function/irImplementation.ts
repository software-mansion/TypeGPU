import type { BaseData } from '../../data/wgslTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import type * as wgsir from '../../wgsir/index.ts';
import type { SeparatedEntryArgs } from './fnTypes.ts';

const $irBuilder = Symbol('typegpu:irBuilder');

export interface IrSignature {
  readonly nameHint: string | undefined;
  readonly argTypes: readonly BaseData[];
  readonly returnType: BaseData;
  /** Only for entry functions */
  readonly entryInput: SeparatedEntryArgs | undefined;
}

export type IrBuilder = (ctx: ResolutionCtx, signature: IrSignature) => wgsir.FnDecl;

/**
 * An implementation of a function shell (`fn`, `computeFn`, ...) that builds the function's IR
 * directly, for functions that TypeGPU itself provides. The library isn't processed by
 * unplugin-typegpu, so it can't use 'use gpu' functions, and WGSL strings would end up as raw
 * code that only the WGSL target can print.
 *
 * Calling the implementation on the CPU throws.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- assignable to any implementation type
export function irImplementation<T extends (...args: any[]) => any>(build: IrBuilder): T {
  // A new function every time, it carries the builder and the name of the function
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  const impl = () => {
    throw new Error('Functions provided by TypeGPU can only be executed on the GPU.');
  };
  return Object.assign(impl, { [$irBuilder]: build }) as unknown as T;
}

export function irBuilderOf(implementation: unknown): IrBuilder | undefined {
  return typeof implementation === 'function'
    ? (implementation as { [$irBuilder]?: IrBuilder })[$irBuilder]
    : undefined;
}
