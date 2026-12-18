import { rawEntry } from '../../tgsl/gen/raw.ts';
import { entryFunction } from '../../tgsl/gen/entry.ts';
import type * as ir from '../../wgsir/index.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { getName, isNamable, setName } from '../../shared/meta.ts';
import { $getNameForward, $internal, $resolve } from '../../shared/symbols.ts';
import type { ResolutionCtx, ShaderStage } from '../../types.ts';
import { createFnCore } from './fnCore.ts';
import type { Implementation, SeparatedEntryArgs } from './fnTypes.ts';
import { stripTemplate } from './templateUtils.ts';

/**
 * The return type and inputs an entry function is generated with, found on each resolve (they can
 * depend on the varying locations of the pipeline, a slot). `name` is the function's name.
 */
export type EntrySignature = (
  ctx: ResolutionCtx,
  name: string | undefined,
) => [returnType: BaseData, entryInput: SeparatedEntryArgs];

/**
 * The shell of an entry function of any stage: `header` (the shell's public description) and a
 * function that, given an implementation, creates the entry function. The stages differ only in
 * their header and in `signature`. A fragment function names its `outputType` after itself.
 */
export function entryShell<T extends { readonly entryPoint: ShaderStage }>(
  header: T,
  signature: EntrySignature,
  outputType?: unknown,
): T & ((arg: Implementation | TemplateStringsArray, ...values: unknown[]) => unknown) {
  const stage = header.entryPoint;
  const call = (arg: Implementation | TemplateStringsArray, ...values: unknown[]) => {
    const implementation = stripTemplate(arg, ...values);
    const core = createFnCore(
      implementation,
      stage,
      rawEntry,
      (header as { workgroupSize?: number[] }).workgroupSize,
      entryFunction,
    );
    const result: Record<PropertyKey, unknown> = {
      shell: header,

      $uses(newExternals: Record<string, unknown>) {
        core.setExternals('userProvided', newExternals);
        return this;
      },

      [$internal]: true,
      [$getNameForward]: core,
      $name(newLabel: string) {
        setName(this, newLabel);
        if (isNamable(outputType)) {
          outputType.$name(`${newLabel}_Output`);
        }
        return this;
      },

      [$resolve](ctx: ResolutionCtx): ir.FnDecl | ir.RawDecl {
        const [returnType, entryInput] = signature(ctx, getName(this));
        if (typeof implementation === 'string' && stage !== 'compute') {
          core.setExternals('out', { Out: returnType });
        }
        return ctx.withShaderStage(stage, () => core.resolve(ctx, { returnType, entryInput }));
      },

      toString() {
        return `${stage}Fn:${getName(core) ?? '<unnamed>'}`;
      },
    };
    if (outputType) {
      result.outputType = outputType;
    }
    return result;
  };
  return Object.assign(call, header);
}
