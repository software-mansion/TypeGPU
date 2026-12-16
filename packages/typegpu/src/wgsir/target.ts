import type { GlobalDecl, Module } from './index.ts';

/**
 * A single module-scope declaration, as flattened to the target language.
 *
 * @property name - The unique identifier the declaration declares (a fn, struct, var or const
 *   name), or `undefined` for declarations that don't declare a single identifier (e.g.
 *   `tgpu['~unstable'].declare`).
 * @property code - The code of the declaration in the target language.
 */
export interface FlattenedDeclaration {
  name: string | undefined;
  code: string;
}

export interface FlattenResult {
  /** The whole module in the target language */
  code: string;
  /**
   * The module-scope declarations emitted by this flattening, in emission order
   * (dependencies before dependents).
   */
  declarations: FlattenedDeclaration[];
}

/**
 * Naming state that outlives a single flattening. It lives in a `tgpu.namespace()`, so that
 * modules flattened into the same namespace never produce clashing identifiers, and
 * declarations that were already emitted for a previous module aren't emitted again.
 */
export interface FlattenState {
  readonly strategy: 'strict' | 'random';
  /** Identifiers taken by global declarations */
  readonly takenGlobalNames: Set<string>;
  /**
   * The unique name of each global declaration node that has been emitted.
   * Nodes without a name of their own (e.g. raw declarations that declare nothing) map to ''.
   */
  readonly names: WeakMap<object, string>;
  /** Name already emitted for the other representation of a raw or lowered declaration. */
  aliasName?(decl: GlobalDecl): string | undefined;
  /** WGSL extensions committed by successful flattenings in this namespace. */
  enabled?: Set<string>;
  /** Literal names and the boundary between caller options and parsed enables. */
  lowered?: WeakMap<
    Module,
    { fixedNames: ReadonlyMap<GlobalDecl, string> | undefined; optionCount: number }
  >;
}

export function createFlattenState(strategy: 'strict' | 'random'): FlattenState {
  return { strategy, takenGlobalNames: new Set(), names: new WeakMap() };
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * A language that the IR can be flattened to. Flattening is the only step of shader generation
 * that knows about the target language: its syntax, its reserved words and its formatting.
 */
export interface ShaderTarget {
  /** e.g. 'wgsl' or 'glsl' */
  readonly languageKey: string;
  /**
   * Optional pass after generation, including for resolveToIR. Targets that need
   * structured WGSL can supply lowerWgsl from typegpu/~internal. The default
   * WGSL target accepts raw text and has no dependency on the parser.
   */
  lowerRaw?(module: Module, state: FlattenState): Module;
  flatten(module: Module, state: FlattenState): FlattenResult;
}
