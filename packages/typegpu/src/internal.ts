// Each export here is available as a member on the 'typegpu/~internal' import.

export { abstractInt, abstractFloat } from './data/numeric.ts';
export { makeResolvable } from './tgsl/makeResolvable.ts';
export { makeDereferenceable } from './tgsl/makeDereferenceable.ts';
export { UnknownData, unptr } from './data/dataTypes.ts';
export { concretize } from './tgsl/generationHelpers.ts';
export { getName, setName } from './shared/meta.ts';
export { buildOnly } from './shared/buildOnly.ts';
export { WgslGenerator } from './tgsl/wgslGenerator.ts';
export { snip, withValue, withDataType, withSideEffects } from './data/snippet.ts';
export { stringifyNode, stringifyObjectProperty } from './shared/tseynit.ts';
export { dualImpl } from './core/function/dualImpl.ts';
export { getLogResources } from './core/pipeline/pipelineUtils.ts';
export { INTERNAL_createResolvedComputePipeline as createResolvedComputePipeline } from './core/pipeline/computePipeline.ts';
export { INTERNAL_createResolvedRenderPipeline as createResolvedRenderPipeline } from './core/pipeline/renderPipeline.ts';
export { INTERNAL_createResolvedGuardedComputePipeline as createResolvedGuardedComputePipeline } from './core/root/init.ts';
export { calculateOffsets } from './data/dataIO.ts';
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
  BinaryOperator,
  ShaderGeneratorClass,
  FunctionDefinitionOptions,
  FunctionDeclarationOptions,
  ConstantDefinitionOptions,
  VariableDefinitionOptions,
} from './tgsl/shaderGenerator.ts';
