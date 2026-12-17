import type * as ir from '../../wgsir/index.ts';
import { getName } from '../../shared/meta.ts';
import { $getNameForward, $internal, $resolve } from '../../shared/symbols.ts';
import type { ResolutionCtx, SelfResolvable } from '../../types.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import { createFnCore } from './fnCore.ts';

/**
 * Shell-less functions are possible because we can infer the signature based solely on the context
 * around the function.
 *
 * ## Arguments
 * The types of the arguments at the call site become the types of the parameters. We only care
 * that they are concrete (we concretize them if they're not). Specializations are cached by
 * argument types (`ShelllessRepository`), so that calls with the same types share one function.
 *
 * ## Return type
 * In shelled functions, the return type is known when generating the body, but in the case of
 * shell-less functions, the types of the `return` values are gathered while generating the body
 * and unified into one type afterwards.
 */
export interface ShelllessImpl extends SelfResolvable {
  readonly resourceType: 'shellless-impl';
  /** `voidType` marks an argument omitted at the call site */
  readonly argTypes: readonly ir.TypeNode[];
  readonly [$getNameForward]: unknown;
}

export function isShelllessImpl(value: unknown): value is ShelllessImpl {
  return (value as ShelllessImpl)?.resourceType === 'shellless-impl';
}

export function createShelllessImpl(
  argTypes: readonly ir.TypeNode[],
  implementation: (...args: never[]) => unknown,
): ShelllessImpl {
  const core = createFnCore(implementation, 'normal');

  return {
    [$internal]: true,
    [$getNameForward]: core,
    resourceType: 'shellless-impl' as const,
    argTypes,

    [$resolve](ctx: ResolutionCtx): ir.FnDecl | ir.RawDecl {
      return core.resolve(ctx, { argTypes, returnType: undefined });
    },

    toString(): string {
      return `fn*:${getName(core) ?? '<unnamed>'}(${argTypes.map(typeName).join(', ')})`;
    },
  };
}
