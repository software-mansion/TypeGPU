import type { IRNode, Node } from './index.ts';

/** Where a node came from, for error messages. Whatever the producer can say cheaply. */
export interface SourceRef {
  /** e.g. the name of the function being generated, or 'raw WGSL' */
  readonly label: string;
  /** Offsets into the producer's source text, when there is one */
  readonly start?: number | undefined;
  readonly end?: number | undefined;
}

// A side table rather than a slot: nothing is allocated when no producer records a source, bare
// nodes and shared type nodes stay as they are, and walkers don't need to know about it.
export const sources = new WeakMap<object, SourceRef>();

export function withSource<T extends Node>(node: T, source: SourceRef): T {
  if (typeof node === 'object') {
    sources.set(node, source);
  }
  return node;
}

export function sourceOf(node: IRNode): SourceRef | undefined {
  return typeof node === 'object' ? sources.get(node) : undefined;
}
