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
 * Naming state of a flattening. A fresh one for a one-off resolution, or, for a namespace of the
 * user's, one that reads through to the names earlier flattenings committed (see `SharedNames`).
 */
export interface FlattenState {
  readonly strategy: 'strict' | 'random';
  /** For a flattening into a namespace: the state of the namespace it commits to */
  readonly scope?: object;
  /** Identifiers taken by global declarations */
  readonly takenGlobalNames: { has(name: string): boolean; add(name: string): unknown };
  /**
   * The unique name of each global declaration node that has been emitted.
   * Nodes without a name of their own (e.g. raw declarations that declare nothing) map to ''.
   */
  readonly names: {
    get(decl: object): string | undefined;
    has(decl: object): boolean;
    set(decl: object, name: string): unknown;
  };
  /** Name already emitted for the other representation of a raw or lowered declaration. */
  aliasName?: ((decl: GlobalDecl) => string | undefined) | undefined;
  /** WGSL extensions printed by earlier flattenings (only in a namespace of the user's) */
  enabled?: { has(extension: string): boolean; add(extension: string): unknown };
  /** Literal names and the boundary between caller options and parsed enables. */
  lowered?: WeakMap<
    Module,
    { fixedNames: ReadonlyMap<GlobalDecl, string> | undefined; optionCount: number }
  >;
  /**
   * Set by a link for one flattening (see `core/resolve/link.ts`). Called once for every
   * declaration the flattening emits, after its dependencies, with the declarations its code
   * references directly (possibly itself, and ones that earlier flattenings into the same state
   * emitted). Called last with `decl` undefined, for the module itself: the text of its template,
   * and what its roots and its template reference. Flatteners skip the bookkeeping without it.
   * `source` is the declaration of the module that `decl` stands for, when the target rewrote it.
   */
  record?:
    | ((
        decl: object | undefined,
        entry: FlattenedDeclaration,
        deps: readonly object[],
        source?: object,
      ) => void)
    | undefined;
  /**
   * Kept per state by targets that have state of their own (the helpers of GLSL, its rewritten
   * storage buffers). A link stages what a flattening adds, and keeps it if the flattening
   * succeeds.
   */
  targetData?: Map<unknown, unknown> | undefined;
}

/** A fresh state, for flattenings whose names aren't shared with later ones */
export function createFlattenState(strategy: 'strict' | 'random'): FlattenState & {
  readonly takenGlobalNames: Set<string>;
  readonly names: Map<object, string>;
} {
  return { strategy, takenGlobalNames: new Set(), names: new Map() };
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
