/** A map, or a set kept as a map to `true`: one of the things a flatten state keeps */
export interface Store<K, V> {
  get(key: K): V | undefined;
  has(key: K): boolean;
  set(key: K, value: V): unknown;
}

/**
 * What flattenings into one output stream share: the names of the declarations they emitted, the
 * names they took, and the directives they printed. `createStandaloneState` is plain maps, for a
 * flattening nothing else shares (a `tgpu.resolve`, a pipeline). `LayeredFlattenState` stages
 * changes in layers, for a linker that keeps one state across calls.
 */
export interface FlattenState {
  /** Emitted global declarations, '' for those that declare no name of their own */
  readonly names: Store<object, string>;
  /** Generated global names, and the declaration that took each */
  readonly taken: Store<string, object>;
  /** Identifiers the IR spells itself: external names and values, identifiers in raw text */
  readonly fixed: Store<string, true>;
  /** The next suffix to try for each base name */
  readonly counters: Store<string, number>;
  /** Printed directives, e.g. 'enable f16' */
  readonly directives: Store<string, true>;
  /** Kept by targets that have state of their own. Values are replaced, never mutated in place. */
  getData(key: unknown): unknown;
  setData(key: unknown, value: unknown): void;
  /** A layer that keeps its own changes until `commit()` */
  begin(): FlattenState;
  commit(options?: { directives?: boolean }): void;
}

/**
 * The state of one standalone flattening. Nothing else reads it and it is dropped when the
 * flattening throws, so it has no layers: `begin()` returns itself and `commit()` does nothing.
 */
export function createStandaloneState(): FlattenState {
  return new StandaloneState();
}

class StandaloneState implements FlattenState {
  readonly names = new Map<object, string>();
  readonly taken = new Map<string, object>();
  readonly fixed = new Map<string, true>();
  readonly counters = new Map<string, number>();
  readonly directives = new Map<string, true>();
  readonly #data = new Map<unknown, unknown>();

  getData(key: unknown): unknown {
    return this.#data.get(key);
  }

  setData(key: unknown, value: unknown): void {
    this.#data.set(key, value);
  }

  begin(): this {
    return this;
  }

  commit(): void {}
}

/** One store of a layer: reads through to the parent layer, keeps its own changes */
class Layer<K, V> implements Store<K, V> {
  readonly own: Map<K, V>;
  readonly #parent: Layer<K, V> | undefined;
  readonly #changed: () => void;

  constructor(parent: Layer<K, V> | undefined, changed: () => void, own: Map<K, V>) {
    this.#parent = parent;
    this.#changed = changed;
    this.own = own;
  }

  get(key: K): V | undefined {
    return this.own.has(key) ? this.own.get(key) : this.#parent?.get(key);
  }

  has(key: K): boolean {
    return this.own.has(key) || (this.#parent?.has(key) ?? false);
  }

  set(key: K, value: V): this {
    this.#changed();
    this.own.set(key, value);
    return this;
  }

  /** Moves this layer's changes into `parent` */
  commitTo(parent: Layer<K, V>): void {
    for (const [key, value] of this.own) parent.own.set(key, value);
  }
}

/**
 * A flatten state that a linker keeps across calls. `begin()` opens a layer that reads through to
 * its parent and keeps its own changes until `commit()`. A layer that is never committed leaves no
 * trace, so flattening again (e.g. after fixing what made it throw) gives the names a first
 * attempt would have. Layers nest: a linker request that spans several flattenings begins its own
 * layer, and each flattening begins one on top of it.
 *
 * A layer commits only if its parent didn't change since the layer was opened. Two layers open
 * side by side can't see each other's names, so the second commit would duplicate what the first
 * took: it throws instead (e.g. a flattening started from inside a printer callback, into the
 * state of the flattening that is printing). A layer whose parent was committed can't be
 * committed either.
 */
export class LayeredFlattenState implements FlattenState {
  readonly #parent: LayeredFlattenState | undefined;
  readonly names: Layer<object, string>;
  readonly taken: Layer<string, object>;
  readonly fixed: Layer<string, true>;
  readonly counters: Layer<string, number>;
  readonly directives: Layer<string, true>;
  /** Kept by targets that have state of their own, staged like everything else */
  readonly #data: Layer<unknown, unknown>;
  /** Bumped on every change, so that a layer can tell whether its parent changed */
  #version = 0;
  /** The parent's version when this layer was opened */
  readonly #base: number;
  #closed = false;

  constructor(parent?: LayeredFlattenState) {
    this.#parent = parent;
    this.#base = parent ? parent.#version : 0;
    const changed = () => {
      this.#version++;
    };
    // The root outlives the IR it named, a layer is short-lived and has to be iterated on commit
    this.names = new Layer(
      parent?.names,
      changed,
      parent ? new Map() : (new WeakMap() as unknown as Map<object, string>),
    );
    this.taken = new Layer(parent?.taken, changed, new Map());
    this.fixed = new Layer(parent?.fixed, changed, new Map());
    this.counters = new Layer(parent?.counters, changed, new Map());
    this.directives = new Layer(parent?.directives, changed, new Map());
    this.#data = new Layer(parent && parent.#data, changed, new Map());
  }

  begin(): LayeredFlattenState {
    this.#check();
    return new LayeredFlattenState(this);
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
    this.names.commitTo(parent.names);
    this.taken.commitTo(parent.taken);
    this.fixed.commitTo(parent.fixed);
    this.counters.commitTo(parent.counters);
    // A linker shares names between modules, while each output selects its own directives.
    if (options?.directives !== false) {
      this.directives.commitTo(parent.directives);
    }
    this.#data.commitTo(parent.#data);
  }

  #check() {
    if (this.#closed) {
      throw new Error('This flatten state was already committed');
    }
  }

  nameOf(decl: object): string | undefined {
    return this.names.get(decl);
  }

  isTaken(name: string): boolean {
    return this.taken.has(name);
  }

  fix(name: string): void {
    this.fixed.set(name, true);
  }

  getData(key: unknown): unknown {
    return this.#data.get(key);
  }

  setData(key: unknown, value: unknown): void {
    this.#data.set(key, value);
  }
}
