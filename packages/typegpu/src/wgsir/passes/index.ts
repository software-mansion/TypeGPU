/**
 * Lowering passes for targets other than WGSL. Each one is a copy-on-write rewrite of a module
 * (see `Rewriter`) that any target can run, plus what it found out, for the target's printer.
 * Nothing here is on the default WGSL path.
 */
export { isGlobalDecl, Rewriter, type PostHook, type PreHook } from './rewrite.ts';
export {
  lowerEntryIo,
  type Direction,
  type EntryIoOptions,
  type IoVariable,
  type LoweredEntryIo,
  type Stage,
} from './entryIo.ts';
export {
  pairTextureSamplers,
  type Handle,
  type PairedSamplers,
  type SamplerPairs,
} from './samplers.ts';
export { removePointers, type RemovedPointers } from './pointers.ts';
export { flattenLowered, originalRecords, trackCopies } from './flattenLowered.ts';
