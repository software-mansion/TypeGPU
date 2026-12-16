// Each export here is available as a member on the 'typegpu/~internal' import.

export { abstractInt, abstractFloat } from './data/numeric.ts';
export { makeResolvable } from './tgsl/makeResolvable.ts';
export { makeDereferenceable } from './tgsl/makeDereferenceable.ts';
export { UnknownData, unptr } from './data/dataTypes.ts';
export { concretize } from './tgsl/generationHelpers.ts';
export { getName, setName } from './shared/meta.ts';
export { WgslGenerator } from './tgsl/wgslGenerator.ts';
export {
  snip,
  rsnip,
  isResolved,
  withNode,
  withValue,
  withDataType,
  withSideEffects,
} from './data/snippet.ts';
export { resolveWithGenerator } from './core/resolve/tgpuResolve.ts';
export * as wgsir from './wgsir/index.ts';
export { flattenWgsl, wgslTarget } from './wgsir/flattenWgsl.ts';
export { ClaimedNames, createFlattenState } from './wgsir/target.ts';
export {
  findWgslExternals,
  lowerRaw,
  lowerWgsl,
  parseRawDecl,
  parseRawExpr,
  parseRawStmt,
  parseWgsl,
} from './wgsir/parseWgsl.ts';
export { bannedTokens, builtins, sanitizePrimer, templateEnumerants } from './nameUtils.ts';
export { connectAttributesToShader } from './core/vertexLayout/connectAttributesToShader.ts';
export { createGuardedComputeMain } from './core/root/guardedComputeMain.ts';
export type {
  FlattenedDeclaration,
  FlattenResult,
  FlattenState,
  ShaderTarget,
} from './wgsir/target.ts';
export { typeNodeOf, attributesOf } from './data/wgsirNode.ts';
export { stringifyNode, stringifyObjectProperty } from './shared/tseynit.ts';
export { describeNode } from './tgsl/stringifySnippet.ts';
export { dualImpl } from './core/function/dualImpl.ts';
export { getLogResources } from './core/pipeline/pipelineUtils.ts';
export {
  isNonTransferableResource,
  isTransferableResource,
  restoreResource,
  snapshotResource,
} from './serial/registry.ts';
export type { TgpuResourceSnapshot, TransferableResourceType } from './serial/registry.ts';
export type { RestoreContext } from './serial/types.ts';
export type { LogResources } from './tgsl/consoleLog/types.ts';
export {
  deserializeDataSchema,
  serializeDataSchema,
  type SerializedDataSchema,
} from './serial/schema.ts';

// types
export type { ResolutionCtx, FunctionArgument } from './types.ts';
export type { Snippet, ResolvedSnippet, Origin } from './data/snippet.ts';
export type { AutoStruct } from './data/autoStruct.ts';

export type {
  ShaderGenerator,
  ResolvedStatement,
  ShaderGeneratorClass,
  FunctionDefinitionOptions,
  ConstantDefinitionOptions,
  VariableDefinitionOptions,
} from './tgsl/shaderGenerator.ts';
