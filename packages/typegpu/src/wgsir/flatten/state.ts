/**
 * What flattenings into one output stream share: the names of the declarations they emitted, the
 * names they took, and the directives they printed. A fresh state per `tgpu.resolve`, one kept
 * across calls by a linker.
 *
 * `begin()` opens a layer that reads through to its parent and keeps its own changes until
 * `commit()`. A layer that is dropped instead leaves no trace, so flattening again (e.g. after
 * fixing what made it throw) gives the names a first attempt would have. Layers nest: a linker
 * request that spans several flattenings begins its own layer, and each flattening begins one on
 * top of it.
 */
export class FlattenState {
  readonly #parent: FlattenState | undefined;
  /** Emitted global declarations, '' for those that declare no name of their own */
  readonly #names: Map<object, string> | WeakMap<object, string>;
  /** Generated global names */
  readonly #taken = new Set<string>();
  /** Identifiers the IR spells itself: external names and values, identifiers in raw text */
  readonly #fixed = new Set<string>();
  /** The next suffix to try for each base name */
  readonly #counters = new Map<string, number>();
  /** Printed directives, e.g. 'enable f16' */
  readonly #directives = new Set<string>();
  /** Kept by targets that have state of their own, staged like everything else */
  readonly #data = new Map<unknown, unknown>();
  #closed = false;

  constructor(parent?: FlattenState) {
    this.#parent = parent;
    // The root outlives the IR it named, a layer is short-lived and has to be iterated on commit
    this.#names = parent ? new Map() : new WeakMap();
  }

  begin(): FlattenState {
    this.#check();
    return new FlattenState(this);
  }

  /** Moves everything this layer added into its parent. The layer can't be used afterwards. */
  commit(): void {
    this.#check();
    const parent = this.#parent;
    if (!parent) {
      throw new Error('Only a layer opened with begin() can be committed');
    }
    for (const [decl, name] of this.#names as Map<object, string>) parent.#names.set(decl, name);
    for (const name of this.#taken) parent.#taken.add(name);
    for (const name of this.#fixed) parent.#fixed.add(name);
    for (const [base, next] of this.#counters) parent.#counters.set(base, next);
    for (const directive of this.#directives) parent.#directives.add(directive);
    for (const [key, value] of this.#data) parent.#data.set(key, value);
    this.#closed = true;
  }

  #check() {
    if (this.#closed) {
      throw new Error('This flatten state was already committed');
    }
  }

  nameOf(decl: object): string | undefined {
    for (let s: FlattenState | undefined = this; s; s = s.#parent) {
      const name = s.#names.get(decl);
      if (name !== undefined) {
        return name;
      }
    }
    return undefined;
  }

  setName(decl: object, name: string): void {
    this.#names.set(decl, name);
  }

  isTaken(name: string): boolean {
    for (let s: FlattenState | undefined = this; s; s = s.#parent) {
      if (s.#taken.has(name)) {
        return true;
      }
    }
    return false;
  }

  take(name: string): void {
    this.#taken.add(name);
  }

  isFixed(name: string): boolean {
    for (let s: FlattenState | undefined = this; s; s = s.#parent) {
      if (s.#fixed.has(name)) {
        return true;
      }
    }
    return false;
  }

  fix(name: string): void {
    this.#fixed.add(name);
  }

  counter(base: string): number {
    for (let s: FlattenState | undefined = this; s; s = s.#parent) {
      const next = s.#counters.get(base);
      if (next !== undefined) {
        return next;
      }
    }
    return 0;
  }

  setCounter(base: string, next: number): void {
    this.#counters.set(base, next);
  }

  hasDirective(directive: string): boolean {
    for (let s: FlattenState | undefined = this; s; s = s.#parent) {
      if (s.#directives.has(directive)) {
        return true;
      }
    }
    return false;
  }

  addDirective(directive: string): void {
    this.#directives.add(directive);
  }

  /** Target data. Values are replaced, never mutated in place, so that a dropped layer is undone. */
  getData(key: unknown): unknown {
    for (let s: FlattenState | undefined = this; s; s = s.#parent) {
      if (s.#data.has(key)) {
        return s.#data.get(key);
      }
    }
    return undefined;
  }

  setData(key: unknown, value: unknown): void {
    this.#data.set(key, value);
  }
}
