import type { Block, FuncParameter } from 'tinyest';
import type { Snippet } from '../data/snippet.ts';
import type { BaseData } from '../data/wgslTypes.ts';
import type { FunctionScopeLayer, StackLayer } from '../types.ts';
import type { AccessPath } from './accessPath.ts';

/**
 * A variable of an enclosing function that's used by a nested function,
 * and gets passed to it as an additional argument.
 */
export interface Capture {
  readonly name: string;
  readonly owner: FunctionScopeLayer;
  /** The variable, as seen by `owner` */
  readonly source: Snippet;
  readonly sourceCode: string;
  /** The variable, as seen by the nested function */
  readonly inner: Snippet;
  /** Only final after the whole body has been generated */
  readonly byPointer: boolean;
  readonly writes: AccessPath['steps'][];
}

export interface ClosureVariant {
  readonly id: string;
  readonly argTypes: BaseData[];
  readonly returnType: BaseData;
  readonly captures: readonly Capture[];
}

/**
 * A function nested in another function. Each call signature becomes a separate
 * global function, generated the first time it's called.
 */
export class Closure {
  readonly params: FuncParameter[];
  readonly body: Block;
  readonly enclosingScopes: readonly StackLayer[];
  readonly variants: ClosureVariant[] = [];
  name: string | undefined;
  instantiating = false;

  constructor(params: FuncParameter[], body: Block, enclosingScopes: readonly StackLayer[]) {
    this.params = params;
    this.body = body;
    this.enclosingScopes = enclosingScopes;
  }

  toString(): string {
    return `fn*:${this.name ?? '<unnamed>'}`;
  }
}
