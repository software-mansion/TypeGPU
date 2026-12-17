import type * as ir from '../../wgsir/index.ts';
import { generateFunction } from '../../tgsl/gen/functions.ts';
import { AutoStruct } from '../../data/autoStruct.ts';
import { rawFunction } from '../../tgsl/gen/raw.ts';
import { notPorted } from '../../tgsl/gen/value.ts';
import { stripSourceMap, type Block, type SourceMap } from 'tinyest';
import { undecorate } from '../../data/dataTypes.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { getFunctionMetadata, getName } from '../../shared/meta.ts';
import { $getNameForward } from '../../shared/symbols.ts';
import type { ResolutionCtx, ShaderStage } from '../../types.ts';
import { type ExternalMap, mergeFunctionExternals } from '../resolve/externals.ts';
import type { Implementation, SeparatedEntryArgs } from './fnTypes.ts';

export type FnExternals = {
  /**
   * Externals provided by calling `$uses()`.
   */
  userProvided?: ExternalMap;
  /**
   * Externals provided by unplugin-typegpu via function metadata.
   */
  pluginProvided?: ExternalMap;
  /**
   * Function arguments, for example `{ S: Schema }` in `tgpu.fn([Schema])('(arg: S) => {}')`,
   * or { in: { position: 'position' } } in `fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f, })('...')`
   */
  args?: ExternalMap;
  /**
   * Function return type, for example `{ Out: ... }` in both rawWgsl entrypoint functions and `vertexFnShell(in, Out)`.
   */
  out?: ExternalMap;
};

/** What a function is generated for: the parameter types, the return type, entry inputs */
export interface FnCoreSignature {
  /**
   * Parameter types as nodes. Given for shell-less functions (the types at the call site, with
   * `voidType` for an omitted argument). Otherwise derived from `argSchemas`.
   */
  readonly argTypes?: readonly ir.TypeNode[] | undefined;
  /**
   * The shell's parameter schemas. They can be AutoStructs if they're determined based on usage
   * (like in auto-entry functions).
   */
  readonly argSchemas?: readonly BaseData[] | undefined;
  /**
   * The return type of the function. If undefined, the type is inferred from the
   * implementation (shell-less functions).
   */
  readonly returnType: BaseData | undefined;
  /**
   * For entry functions: positional args and optional data struct.
   * When provided, takes precedence over the parameter types.
   */
  readonly entryInput?: SeparatedEntryArgs | undefined;
}

export interface FnCore {
  setExternals: (key: keyof FnExternals, newExternal: ExternalMap) => void;
  resolve(ctx: ResolutionCtx, signature: FnCoreSignature): ir.FnDecl | ir.RawDecl;
}

export function createFnCore(
  implementation: Implementation,
  functionType: 'normal' | ShaderStage,
  workgroupSize?: number[],
): FnCore {
  /**
   * External application has to be deferred until resolution because
   * some externals can reference the owner function which has not been
   * initialized yet (like when accessing the Output struct of a vertex
   * entry fn).
   */
  const externals: FnExternals = {};

  const core = {
    // Making the implementation the holder of the name, as long as it's
    // a function (and not a string implementation)
    [$getNameForward]: typeof implementation === 'function' ? implementation : undefined,

    setExternals(key: keyof FnExternals, newExternal: ExternalMap): void {
      if (key === 'userProvided' && 'userProvided' in externals) {
        throw new Error(
          "Cannot call '$uses' multiple times. If you wish to override dependencies, use slots or accessors instead.",
        );
      }
      externals[key] = newExternal;
      if (externals.userProvided && externals.pluginProvided) {
        throw new Error(
          "Cannot call '$uses' on functions whose metadata was provided by unplugin-typegpu.",
        );
      }
    },

    resolve(ctx: ResolutionCtx, signature: FnCoreSignature): ir.FnDecl | ir.RawDecl {
      const { argSchemas, returnType, entryInput } = signature;
      if (
        functionType === 'compute' &&
        (!workgroupSize ||
          workgroupSize.length < 1 ||
          workgroupSize.length > 3 ||
          Array.from(workgroupSize).some((n) => !Number.isInteger(n) || n < 1 || n > 0xffff_ffff))
      ) {
        throw new Error('workgroupSize must contain one to three positive 32-bit integers.');
      }
      if (typeof implementation === 'string') {
        return rawFunction(ctx, implementation, {
          name: getName(this),
          functionType,
          workgroupSize,
          argTypes: argSchemas ?? [],
          returnType,
          entryInput,
          externalMap: mergeFunctionExternals(externals),
        });
      }

      const pluginData = getFunctionMetadata(implementation);
      const pluginExternals = pluginData?.externals();
      if (pluginExternals) {
        this.setExternals('pluginProvided', pluginExternals);
      }

      const ast = pluginData?.ast;
      if (!ast) {
        throw new Error(
          "Missing metadata for tgpu.fn function body (either missing 'use gpu' directive, or misconfigured `unplugin-typegpu`)",
        );
      }
      const [body, _] = stripSourceMap(ast.body) as [Block, SourceMap];

      // If an entrypoint implementation has a second argument, it represents the output schema.
      // We look at the identifier chosen by the user and add it to externals.
      const maybeSecondArg = ast.params[1];
      if (maybeSecondArg && maybeSecondArg.type === 'i' && functionType !== 'normal') {
        this.setExternals('out', {
          // oxlint-disable-next-line typescript/no-non-null-assertion -- entry functions cannot be shellless
          [maybeSecondArg.name]: undecorate(returnType!),
        });
      }

      return generateFunction(ctx, {
        functionType,
        name: getName(this),
        workgroupSize,
        argTypes:
          signature.argTypes ??
          (argSchemas ?? []).map((schema) =>
            schema instanceof AutoStruct ? schema.node : ctx.resolveType(schema),
          ),
        argSchemas,
        params: ast.params,
        returnType,
        body,
        externalMap: mergeFunctionExternals(externals),
        entryInput,
      });
    },
  };

  return core;
}
