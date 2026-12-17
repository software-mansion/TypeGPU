/**
 * What flattenings into one output stream share: the names of the declarations they emitted, the
 * names they took, and the directives they printed. A fresh state per `tgpu.resolve`, one kept
 * across calls by a linker.
 *
 * `begin()` opens a layer that reads through to its parent and keeps its own changes until
 * `commit()`. A layer that is never committed leaves no trace, so flattening again (e.g. after
 * fixing what made it throw) gives the names a first attempt would have. Layers nest: a linker
 * request that spans several flattenings begins its own layer, and each flattening begins one on
 * top of it.
 *
 * A layer commits only if its parent didn't change since the layer was opened. Two layers open
 * side by side can't see each other's names, so the second commit would duplicate what the first
 * took: it throws instead (e.g. a flattening started from inside a printer callback, into the
 * state of the flattening that is printing). A layer whose parent was committed can't be
 * committed either.
 */
export class FlattenState {
  readonly #parent: FlattenState | undefined;
  /** Emitted global declarations, '' for those that declare no name of their own */
  readonly #names: Map<object, string> | WeakMap<object, string>;
  /** Generated global names, and the declaration that took each */
  readonly #taken = new Map<string, object>();
  /** Identifiers the IR spells itself: external names and values, identifiers in raw text */
  readonly #fixed = new Set<string>();
  /** The next suffix to try for each base name */
  readonly #counters = new Map<string, number>();
  /** Printed directives, e.g. 'enable f16' */
  readonly #directives = new Set<string>();
  /** Kept by targets that have state of their own, staged like everything else */
  readonly #data = new Map<unknown, unknown>();
  /** Bumped on every change, so that a layer can tell whether its parent changed */
  #version = 0;
  /** The parent's version when this layer was opened */
  readonly #base: number;
  #closed = false;

  constructor(parent?: FlattenState) {
    this.#parent = parent;
    this.#base = parent ? parent.#version : 0;
    // The root outlives the IR it named, a layer is short-lived and has to be iterated on commit
    this.#names = parent ? new Map() : new WeakMap();
  }

  begin(): FlattenState {
    this.#check();
    return new FlattenState(this);
  }

  /** Moves everything this layer added into its parent. The layer can't be used afterwards. */
  commit(options?: { directives?: boolean }): void {
    this.#check();
    const parent = this.#parent;
    if (!parent) {
      throw new Error('Only a layer opened with begin() can be committed');
    }
    this.#closed = true;
    parent.#check();
    if (parent.#version !== this.#base) {
      throw new Error(
        'The flatten state changed while this layer was open (e.g. by a flattening started from inside another one)',
      );
    }
    parent.#version++;
    for (const [decl, name] of this.#names as Map<object, string>) parent.#names.set(decl, name);
    for (const [name, decl] of this.#taken) parent.#taken.set(name, decl);
    for (const name of this.#fixed) parent.#fixed.add(name);
    for (const [base, next] of this.#counters) parent.#counters.set(base, next);
    // A linker shares names between modules, while each output selects its own directives.
    if (options?.directives !== false) {
      for (const directive of this.#directives) parent.#directives.add(directive);
    }
    for (const [key, value] of this.#data) parent.#data.set(key, value);
  }

  #check() {
    if (this.#closed) {
      throw new Error('This flatten state was already committed');
    }
  }

  nameOf(decl: object): string | undefined {
    return this.#names.get(decl) ?? this.#parent?.nameOf(decl);
  }

  setName(decl: object, name: string): void {
    this.#version++;
    this.#names.set(decl, name);
  }

  isTaken(name: string): boolean {
    return this.#taken.has(name) || (this.#parent?.isTaken(name) ?? false);
  }

  /** The declaration that took a generated name */
  ownerOf(name: string): object | undefined {
    return this.#taken.get(name) ?? this.#parent?.ownerOf(name);
  }

  take(name: string, decl: object): void {
    this.#version++;
    this.#taken.set(name, decl);
  }

  isFixed(name: string): boolean {
    return this.#fixed.has(name) || (this.#parent?.isFixed(name) ?? false);
  }

  fix(name: string): void {
    this.#version++;
    this.#fixed.add(name);
  }

  counter(base: string): number {
    return this.#counters.get(base) ?? this.#parent?.counter(base) ?? 0;
  }

  setCounter(base: string, next: number): void {
    this.#version++;
    this.#counters.set(base, next);
  }

  hasDirective(directive: string): boolean {
    return this.#directives.has(directive) || (this.#parent?.hasDirective(directive) ?? false);
  }

  addDirective(directive: string): void {
    this.#version++;
    this.#directives.add(directive);
  }

  /** Target data. Values are replaced, never mutated in place, so that a dropped layer is undone. */
  getData(key: unknown): unknown {
    return this.#data.has(key) ? this.#data.get(key) : this.#parent?.getData(key);
  }

  setData(key: unknown, value: unknown): void {
    this.#version++;
    this.#data.set(key, value);
  }
}
