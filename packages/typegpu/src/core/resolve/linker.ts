import type { ResolvedSnippet } from '../../data/snippet.ts';
import { generate } from '../../resolutionCtx.ts';
import { $internal, $resolve } from '../../shared/symbols.ts';
import type { ResolvableObject, SelfResolvable } from '../../types.ts';
import { wgslTarget } from '../../wgsir/flattenWgsl.ts';
import type * as wgsir from '../../wgsir/index.ts';
import { createFlattenState, type FlattenState, type ShaderTarget } from '../../wgsir/target.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import { collectDeclarations, rootsSnippet } from './moduleRoots.ts';
import { type Namespace, namespace } from './namespace.ts';

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * One module-scope declaration, as linked by a {@link Linker}.
 */
export interface DeclarationRecord {
  /** The declaration's IR node. Stable for the linker's whole life. */
  readonly id: object;
  /** Its final identifier, or `undefined` for declarations that don't declare one */
  readonly name: string | undefined;
  /** The declaration alone, in the linker's target language */
  readonly code: string;
  /** The declarations its code references directly, each of them before this one */
  readonly deps: readonly DeclarationRecord[];
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 */
export interface LinkDescription {
  /** The record of the described item's own declaration */
  readonly entry: DeclarationRecord;
  /**
   * The roots of the item's module: the entry, and declarations that are part of it even if
   * nothing references them (`tgpu['~unstable'].declare`). Installing these and their
   * dependencies installs everything the entry needs.
   */
  readonly roots: readonly DeclarationRecord[];
  /** WGSL extensions the code needs (`enable` directives for the host's header) */
  readonly enables: readonly string[];
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 */
export interface LinkerOptions {
  /**
   * The language declarations are flattened to.
   * @default WGSL
   */
  target?: ShaderTarget | undefined;
  /** @default 'strict' */
  names?: 'strict' | 'random' | undefined;
  enableExtensions?: WgslEnableExtension[] | undefined;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * An append-only catalogue of linked declarations, for hosts that assemble a shader out of
 * pieces they learn about over time. Every declaration is named once, the first time it's
 * linked, and keeps the name for the linker's life. The linker never decides what's installed
 * where: that belongs to the host (e.g. one canonical code node per record).
 */
export interface Linker {
  readonly target: ShaderTarget;
  /**
   * Generates `item` if needed, links what it needs, and returns the records. Idempotent:
   * describing an item again (or one that was first linked as someone's dependency) returns the
   * same records. A describe that fails commits nothing. A describe that starts while another
   * one is generating (e.g. from a host callback) completes and commits first.
   */
  describe(item: ResolvableObject): LinkDescription;
  /** The record of a declaration node, if it has been linked */
  record(id: object): DeclarationRecord | undefined;
}

class LinkerImpl implements Linker {
  readonly target: ShaderTarget;
  readonly #enableExtensions: WgslEnableExtension[] | undefined;
  /** Generation cache (and shell-less identity). Its own naming state is never used. */
  readonly #namespace: Namespace;
  /** Naming state of the linker. Never has claims, see rule 5 in the design notes. */
  readonly #state: FlattenState;
  readonly #records = new WeakMap<object, DeclarationRecord>();
  #linking = false;

  constructor(options: LinkerOptions | undefined) {
    const names = options?.names ?? 'strict';
    this.target = options?.target ?? wgslTarget;
    if (this.target.lowerRaw) {
      throw new Error('Targets that lower raw code are not supported by the linker yet.');
    }
    this.#enableExtensions = options?.enableExtensions;
    this.#namespace = namespace({ names });
    this.#state = createFlattenState(names);
  }

  record(id: object): DeclarationRecord | undefined {
    return this.#records.get(id);
  }

  describe(item: ResolvableObject): LinkDescription {
    if (this.#linking) {
      throw new Error('Cannot describe an item while the linker is linking.');
    }

    let entryDecl: wgsir.GlobalDecl | undefined;
    const wrapper: SelfResolvable = {
      [$internal]: true,
      [$resolve](ctx): ResolvedSnippet {
        const value = ctx.resolve(item).value;
        collectDeclarations(value, (decl) => {
          entryDecl ??= decl;
        });
        return rootsSnippet([value]);
      },
      toString: () => '<root>',
    };

    // Generation runs host code, which may describe other items. Those complete (and get
    // their names) first.
    const generated = generate(wrapper, {
      namespace: this.#namespace,
      minify: false,
      enableExtensions: this.#enableExtensions,
      target: this.target,
    });
    if (generated.usedBindGroupLayouts.length > 0 || generated.usedImmediate) {
      throw new Error('Bindings and immediates are not supported by the linker yet.');
    }
    const module = generated.module;

    const pending: [
      decl: object,
      record: { -readonly [K in keyof DeclarationRecord]: DeclarationRecord[K] },
      deps: readonly object[],
    ][] = [];
    const state = this.#state;
    state.record = (decl, name, code, deps) => {
      pending.push([decl, { id: decl, name, code, deps: [] }, deps]);
    };
    this.#linking = true;
    try {
      this.target.flatten(module, state);
    } finally {
      state.record = undefined;
      this.#linking = false;
    }

    // Committed only now: a failed flattening leaves neither names nor records
    const records = this.#records;
    for (const [decl, record] of pending) {
      records.set(decl, record);
    }
    for (const [decl, record, deps] of pending) {
      const direct = new Set<DeclarationRecord>();
      for (const dep of deps) {
        const depRecord = dep === decl ? undefined : records.get(dep);
        if (depRecord) direct.add(depRecord);
      }
      record.deps = [...direct];
    }

    const roots: DeclarationRecord[] = [];
    for (const root of module.roots) {
      const record = records.get(root);
      if (record && !roots.includes(record)) roots.push(record);
    }
    const entry = entryDecl && records.get(entryDecl);
    if (!entry) {
      throw new Error('The described item does not resolve to a declaration.');
    }
    return { entry, roots, enables: module.enables };
  }
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Creates a {@link Linker}.
 */
export function linker(options?: LinkerOptions): Linker {
  return new LinkerImpl(options);
}
