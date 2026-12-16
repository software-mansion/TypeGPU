import { stripSourceMap, type Block, type SourceMap } from 'tinyest';
import { getAttributesString } from '../../data/attributes.ts';
import { undecorate } from '../../data/dataTypes.ts';
import { type ResolvedSnippet, rsnip, type Snippet } from '../../data/snippet.ts';
import { exprOf } from '../../tgsl/irBuilders.ts';
import { typeNodeOf } from '../../data/wgsirNode.ts';
import { type BaseData, isWgslData, isWgslStruct, Void } from '../../data/wgslTypes.ts';
import { validateIdentifier } from '../../nameUtils.ts';
import { getFunctionMetadata, getName } from '../../shared/meta.ts';
import { $getNameForward } from '../../shared/symbols.ts';
import type { ResolutionCtx, ShaderStage } from '../../types.ts';
import {
  type ExternalMap,
  replaceExternalsInWgsl,
  mergeFunctionExternals,
} from '../resolve/externals.ts';
import { ResolvableString } from '../resolve/resolvableString.ts';
import { extractArgs } from './extractArgs.ts';
import {
  checkAndReturnType,
  describeMarked,
  bindSpelledNames,
  isArgUsedInBody,
  markParts,
  pushParts,
  unmark,
} from './rawFnParts.ts';
import * as wgsir from '../../wgsir/index.ts';
import { collectDeclarations } from '../resolve/moduleRoots.ts';
import type { Implementation, SeparatedEntryArgs } from './fnTypes.ts';
import { irBuilderOf } from './irImplementation.ts';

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

export interface FnCore {
  setExternals: (key: keyof FnExternals, newExternal: ExternalMap) => void;
  resolve(
    ctx: ResolutionCtx,
    /**
     * The argument types can be AutoStruct if they're determined based on usage
     * (like in auto-entry functions).
     */
    argTypes: BaseData[],
    /**
     * The return type of the function. If undefined, the type should be inferred
     * from the implementation (relevant for shellless functions).
     */
    returnType: BaseData | undefined,
    /**
     * For entry functions: positional args and optional data struct.
     * When provided, takes precedence over `argTypes` for WGSL header generation.
     */
    entryInput?: SeparatedEntryArgs,
  ): ResolvedSnippet;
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

    resolve(
      ctx: ResolutionCtx,
      argTypes: BaseData[],
      returnType: BaseData | undefined,
      entryInput?: SeparatedEntryArgs,
    ): ResolvedSnippet {
      const irBuilder = irBuilderOf(implementation);
      if (irBuilder) {
        const signature = {
          nameHint: getName(this),
          argTypes,
          // oxlint-disable-next-line typescript/no-non-null-assertion -- library functions have shells
          returnType: returnType!,
          entryInput,
        };
        return rsnip(irBuilder(ctx, signature), returnType ?? Void, /* origin */ 'runtime');
      }

      if (typeof implementation === 'string') {
        if (!returnType) {
          throw new Error('Explicit return type is required for string implementation');
        }

        let attributes = '';
        if (functionType === 'compute') {
          attributes = `@compute @workgroup_size(${workgroupSize?.join(', ')}) `;
        } else if (functionType === 'vertex') {
          attributes = `@vertex `;
        } else if (functionType === 'fragment') {
          attributes = `@fragment `;
        }

        if (entryInput) {
          for (const arg of entryInput.positionalArgs) {
            const result = validateIdentifier(arg.schemaKey);
            if (!result.success) {
              throw new Error(
                `Invalid argument name "${arg.schemaKey}"${result.error ? `: ${result.error}` : ''}`,
              );
            }
            if (ctx.isIdentifierBanned(arg.schemaKey)) {
              throw new Error(
                `Invalid argument name "${arg.schemaKey}", the identifier is a reserved keyword.`,
              );
            }
          }

          this.setExternals('args', {
            in: Object.fromEntries(
              entryInput.positionalArgs.map((a) => [
                a.schemaKey,
                new ResolvableString(a.schemaKey),
              ]),
            ),
          });
        }

        // The declaration references itself wherever its name is spelled out
        const parts: (string | wgsir.Node)[] = [];
        const node: wgsir.RawDecl = [
          wgsir.rawDeclKind,
          typeNodeOf(returnType),
          getName(this),
          parts,
        ];

        const spelled = new Map<string, wgsir.Node>();
        pushParts(parts, `${attributes}fn `, node);
        // Externals used to be declared the moment they were replaced in the code, before the
        // types in the header were resolved. Text before the parameter list (usually the
        // function's name) is also dropped from the output, but what it references still has
        // to be declared.
        const replacedImpl = markParts(
          replaceExternalsInWgsl(
            ctx,
            mergeFunctionExternals(externals),
            implementation,
            (key, external) => {
              collectDeclarations(external, (decl) => pushParts(parts, [wgsir.useKind, decl]));
              if (
                functionType === 'normal' &&
                typeof external === 'object' &&
                external[0] === wgsir.structKind &&
                !key.includes('.')
              ) {
                // Only explicit externals substitute everywhere. Automatic aliases can
                // also be field names, parameters or locals, so bind them in context.
                spelled.set(key, external);
                return !!externals.userProvided && Object.hasOwn(externals.userProvided, key);
              }
              return true;
            },
          ),
        );

        if (functionType !== 'normal' && entryInput) {
          const { dataSchema, positionalArgs } = entryInput;
          const params: (string | wgsir.Node)[][] = [];
          if (dataSchema && isArgUsedInBody('in', replacedImpl)) {
            params.push(['in: ', ctx.resolve(dataSchema).value]);
          }
          for (const a of positionalArgs) {
            const argName = a.schemaKey;
            if (isArgUsedInBody(argName, replacedImpl)) {
              params.push([
                `${getAttributesString(a.type)}${argName}: `,
                ctx.resolve(a.type).value,
              ]);
            }
          }

          pushParts(parts, '(');
          for (const [i, param] of params.entries()) {
            pushParts(parts, ...(i === 0 ? param : [', ', ...param]));
          }
          pushParts(parts, ')');

          if (returnType !== Void) {
            const returnTypeNode = ctx.resolve(returnType).value;
            if (isWgslStruct(returnType)) {
              pushParts(parts, ' -> ', returnTypeNode, ' ');
            } else {
              const returnAttributes = isWgslData(returnType)
                ? getAttributesString(returnType)
                : '';
              pushParts(
                parts,
                ` -> ${returnAttributes !== '' ? returnAttributes : '@location(0)'} `,
                returnTypeNode,
                ' ',
              );
            }
          } else {
            pushParts(parts, ' ');
          }

          pushParts(parts, ...unmark(replacedImpl, replacedImpl.text));
        } else {
          const providedArgs = extractArgs(replacedImpl.text);

          if (providedArgs.args.length !== argTypes.length) {
            throw new Error(
              `WGSL implementation has ${providedArgs.args.length} arguments, while the shell has ${argTypes.length} arguments.`,
            );
          }

          pushParts(parts, '(');
          for (const [i, argInfo] of providedArgs.args.entries()) {
            // An external can share its key with a parameter, and was always replaced in the
            // parameter's name too (the name becomes the external's)
            pushParts(
              parts,
              i === 0 ? '' : ', ',
              ...unmark(replacedImpl, argInfo.identifier),
              ': ',
              ...checkAndReturnType(
                ctx,
                replacedImpl,
                `parameter ${describeMarked(ctx, replacedImpl, argInfo.identifier)}`,
                argInfo.type,
                ctx.resolve(argTypes[i]).value as wgsir.TypeNode,
                spelled,
              ),
            );
          }
          pushParts(parts, ')');

          if (returnType === Void) {
            pushParts(parts, ' ');
          } else {
            pushParts(
              parts,
              ' -> ',
              ...checkAndReturnType(
                ctx,
                replacedImpl,
                'return type',
                providedArgs.ret?.type,
                ctx.resolve(returnType).value as wgsir.TypeNode,
                spelled,
              ),
              ' ',
            );
          }

          pushParts(
            parts,
            ...bindSpelledNames(
              unmark(replacedImpl, replacedImpl.text.slice(providedArgs.range.end)),
              spelled,
              providedArgs.args,
            ),
          );
        }

        return rsnip(node, returnType, /* origin */ 'runtime');
      }

      // get data generated by the plugin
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

      const { node, returnType: actualReturnType } = ctx.resolveFunction({
        functionType,
        nameHint: getName(this),
        workgroupSize,
        argTypes,
        entryInput,
        params: ast.params,
        returnType,
        body,
        externalMap: mergeFunctionExternals(externals),
      });

      return rsnip(node, actualReturnType, /* origin */ 'runtime');
    },
  };

  return core;
}

/**
 * A call to a function resource (`tgpu.fn`, a shell-less function, ...). Resolving the callee
 * makes its declaration part of the module.
 */
export function callNode(
  ctx: ResolutionCtx,
  callee: unknown,
  args: readonly Snippet[],
): wgsir.CallNode {
  const resolved = ctx.resolve(callee);
  return [
    wgsir.callKind,
    typeNodeOf(resolved.dataType),
    resolved.value as wgsir.FnDecl | wgsir.RawDecl,
    args.map((arg) => exprOf(ctx, arg)),
  ];
}
