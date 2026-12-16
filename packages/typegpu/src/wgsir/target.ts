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
  /** Lowering can give one claimed declaration several separately named roots. */
  claimSource?(decl: GlobalDecl): { original: GlobalDecl; key: object } | undefined;
  /**
   * Names given to declarations that are claimed (see `claims`) but haven't been emitted yet.
   * The resolution that claimed them emits them under that name. Created on first use.
   */
  reserved?: WeakMap<object, string> | undefined;
  /**
   * The declarations claimed by each resolution of this namespace that is still generating,
   * outermost first. A `tgpu.resolve` nested in another one (e.g. in a `tgpu.comptime`) only
   * names the declarations an enclosing resolution has already reached, without emitting them:
   * they belong to the enclosing resolution's output, with its bind group indices.
   */
  readonly claims: Claim[];
}

/** The declarations a resolution in progress has reached so far, see `FlattenState.claims` */
export interface Claim {
  readonly decls: ReadonlySet<unknown>;
  /**
   * Claimed declarations that a nested flattening has named. The resolution that claimed them
   * emits them even if its own module ends up not referencing them, since the nested output
   * refers to them.
   */
  readonly named: GlobalDecl[];
}

export function createFlattenState(strategy: 'strict' | 'random'): FlattenState {
  return { strategy, takenGlobalNames: new Set(), names: new WeakMap(), claims: [] };
}

/** Reservations made during one flattening. Publish them only if the flattening succeeds. */
export class ClaimedNames {
  readonly #pending = new Map<object, { name: string; claim: Claim; original: GlobalDecl }>();
  readonly #state: FlattenState;
  readonly #makeName: (decl: GlobalDecl) => string;

  constructor(state: FlattenState, makeName: (decl: GlobalDecl) => string) {
    this.#state = state;
    this.#makeName = makeName;
  }

  lookup(decl: GlobalDecl) {
    const source = this.#state.claimSource?.(decl);
    const original = source?.original ?? decl;
    const key = source?.key ?? decl;
    const reserved = this.#pending.get(key)?.name ?? this.#state.reserved?.get(key);
    const claim = this.#state.claims.find((c) => c.decls.has(original));
    if (!claim) return { claimed: false, name: reserved } as const;

    // The enclosing resolution emits the original, with its own bindings and lowering pass.
    const name = reserved ?? this.#makeName(decl);
    if (reserved === undefined) this.#pending.set(key, { name, claim, original });
    return { claimed: true, name } as const;
  }

  commit(): void {
    for (const [key, { name, claim, original }] of this.#pending) {
      (this.#state.reserved ??= new WeakMap()).set(key, name);
      claim.named.push(original);
    }
  }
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
