// Each export here is available as a member on the 'typegpu/~internal' import.

export { abstractInt, abstractFloat, concretize } from './data/numeric.ts';
export { makeResolvable } from './tgsl/makeResolvable.ts';
export { makeDereferenceable } from './tgsl/makeDereferenceable.ts';
export { UnknownData, unptr } from './data/dataTypes.ts';
export { getName, setName } from './shared/meta.ts';
export { Box, box, isBox, NotPortedError } from './tgsl/gen/value.ts';
export { Generator } from './tgsl/gen/generator.ts';
export { recordDirectives, recordReturnsVoid } from './core/resolve/link.ts';
export { INTERNAL_setModuleHook } from './core/resolve/moduleHook.ts';
export { assertValidModule } from './wgsir/meta.ts';
export * as wgsir from './wgsir/index.ts';
export * as wgsirTyping from './wgsir/typing.ts';
export { sourceOf } from './wgsir/source.ts';
export { entryPointOf } from './wgsir/entryIo.ts';
export { flattenWith, describe as describeIrNode } from './wgsir/flatten/shared.ts';
import {
  LayeredFlattenState,
  type FlattenState as FlattenStateInterface,
} from './wgsir/flatten/state.ts';
/** The layered state a linker keeps across calls. As a type, what every target takes. */
export const FlattenState = LayeredFlattenState;
export type FlattenState = FlattenStateInterface;
export { lowerRaw } from './wgsir/lowerRaw.ts';
export { resourceNode } from './tgsl/gen/resources.ts';
export { originOf } from './tgsl/gen/facts.ts';
export * from './wgsir/passes/index.ts';
export { snip, withValue, withDataType, withSideEffects } from './data/snippet.ts';
export { stringifyNode, stringifyObjectProperty } from './shared/tseynit.ts';
export { $gpuCallable } from './shared/symbols.ts';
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

export type { Value, WorkPackage } from './tgsl/gen/value.ts';
export type {
  Target,
  Printer,
  PrintContext,
  NamingRules,
  FlattenResult,
  FlattenedDeclaration,
} from './wgsir/flatten/shared.ts';
export { createJsTarget, jsTarget } from './wgsir/js/target.ts';
export { compileJs } from './wgsir/js/compile.ts';
export { jsRuntime } from './wgsir/js/runtime.ts';
