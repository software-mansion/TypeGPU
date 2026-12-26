/**
 * Splits a function between build time and runtime (partial evaluation). It's interpreted at build
 * time from its IR, with parameters standing for values that aren't known yet. What's known is
 * evaluated, such as creating pipelines, and what isn't becomes the code of a residual function.
 *
 * Whatever a call would create anew stays that way: objects are made by the residual code, and GPU
 * resources that pipelines or bind groups hold on to are a template, instantiated for each call.
 */

import { NodeTypeCatalog as N } from 'tinyest';
import { d, std, tgpu } from 'typegpu';
import { getName, setName } from 'typegpu/~internal';
import { type Expr, type Func, FuncFlag, JsNodeTypeCatalog as J } from '../ir/nodes.ts';
import {
  type CaptureSource,
  markerKind,
  metaOf,
  type RuntimeFunctionMeta,
} from '../runtimeFunction.ts';

type Node = readonly unknown[] | string | boolean;
type Key = string | number;
/** Fields by name, or by symbol, as in `[Symbol.dispose]` */
type Fields = Map<string | symbol, unknown>;

/** A value known only at runtime, as the code that reads it, and what it comes from for diagnostics */
class Dyn {
  readonly expr: Expr;
  readonly from: string;
  /** Members known at build time anyway, such as the element type of an array of any length */
  known: ReadonlyMap<string, unknown> | undefined;
  constructor(expr: Expr, from: string) {
    this.expr = expr;
    this.from = from;
  }
}
/** An object made while staging, with something in it known only at runtime */
class Rec {
  readonly fields: Fields;
  /** An object of the residual code with the fields that aren't in `fields`, when it can't be told which ones */
  readonly rest: Dyn | undefined;
  constructor(fields: Fields, rest?: Dyn) {
    this.fields = fields;
    this.rest = rest;
  }
}
/** A field of a `Rec` that has a getter or a setter */
class Accessor {
  readonly get: Closure | undefined;
  readonly set: Closure | undefined;
  constructor(get: Closure | undefined, set: Closure | undefined) {
    this.get = get;
    this.set = set;
  }
}
/** As `Rec`, for arrays */
class Arr {
  readonly items: unknown[];
  constructor(items: unknown[]) {
    this.items = items;
  }
}
class Closure {
  readonly node: Func;
  readonly env: Env;
  readonly unit: Unit;
  readonly self: unknown;
  constructor(node: Func, env: Env, unit: Unit, self: unknown) {
    this.node = node;
    this.env = env;
    this.unit = unit;
    this.self = self;
  }
}
/** An argument or item that spreads something known only at runtime */
class Spread {
  readonly value: Dyn;
  constructor(value: Dyn) {
    this.value = value;
  }
}

/** Code that runs under a condition, many times, or later */
interface Region {
  readonly parent: Region | undefined;
  readonly kind: 'once' | 'loop' | 'deferred';
  readonly code: unknown[];
  /** The one it became a part of */
  merged?: Region;
  /** Where TypeGPU calls functions of the staged code from, which can't have any code */
  readonly isNative?: true;
}

const UNSET = Symbol('unset');
class Var {
  readonly name: string;
  readonly region: Region;
  value: unknown;
  /** The variable that holds it in the residual code */
  residual: string | undefined;
  /** Whether residual code may have changed it since */
  isStale = false;
  /** Whether a GPU function was made with the value it had */
  isTaken = false;
  /** Whether functions see each other's changes to it */
  isShared = false;
  /** A loop's variable, or the copy an iteration has of it */
  readonly isLoop: boolean;
  constructor(name: string, region: Region, value: unknown = UNSET, isLoop = false) {
    this.name = name;
    this.region = region;
    this.value = value;
    this.isLoop = isLoop;
  }
}

class Env {
  readonly vars = new Map<string, Var>();
  readonly parent: Env | undefined;
  constructor(parent?: Env) {
    this.parent = parent;
  }
  find(name: string): Var | undefined {
    return this.vars.get(name) ?? this.parent?.find(name);
  }
}

/** The function something is in, which knows what it captures */
interface Unit {
  readonly meta: RuntimeFunctionMeta;
}

interface Frame {
  readonly unit: Unit;
  readonly node: Func;
  readonly self: unknown;
  readonly region: Region;
  /** Whether it's a function in the residual code, instead of evaluated in place */
  readonly residual: boolean;
  readonly loops: {
    region: Region;
    residual: boolean;
    isSwitch: boolean;
    onContinue?: () => void;
  }[];
  result: unknown;
}

type Completion = 'return' | 'break' | 'continue' | 'throw' | undefined;

/** Something from outside of a region has to be a part of the residual code before the region starts */
class Restart {
  readonly target: object;
  readonly region: Region;
  constructor(target: object, region: Region) {
    this.target = target;
    this.region = region;
  }
}
/** A function evaluated in place returns under a condition known only at runtime */
class EarlyReturn {
  readonly frame: Frame;
  constructor(frame: Frame) {
    this.frame = frame;
  }
}

/** An object that's being made is needed to make what's in it */
class Cycle {
  readonly target: object;
  constructor(target: object) {
    this.target = target;
  }
}

export class StageError extends Error {}

/**
 * Whether something a runtime function uses is left an import: functions of modules that have nothing
 * to do with TypeGPU, or objects of them, like `mat4` of `wgpu-matrix`
 */
export function staysImport(source: CaptureSource, value: unknown): boolean {
  const own = (item: unknown) => typeof item === 'function' && !metaOf(item) && !d.isData(item);
  return (
    !!source.import &&
    !source.import.gpu &&
    !/^typegpu(\/|$)/.test(source.import.source) &&
    (own(value) || (isPlain(value) && valuesOf(value).some(own)))
  );
}

export type StagedCapture = { value: unknown } | { source: CaptureSource; name: string };

export interface Staged {
  ir: Func;
  captures: Map<string, StagedCapture>;
  /** GPU resources each call has its own of */
  resources: { buffers: Set<object>; textures: Set<object>; guarded: Set<object> };
  /** Whether code of libraries is a part of it, which may use some things just at build time */
  usesLibraries: boolean;
}

/** What staged functions of one capture assumed of the objects around them */
export interface StageAssumptions {
  /** Objects read at build time, which have to stay as they are */
  readonly read: Map<object, string>;
  /** Objects changed by residual code */
  readonly written: Set<object>;
}

/** Globals that give the same results at build time. Anything else, like `Date`, is left for runtime */
const PURE_GLOBALS: Record<string, unknown> = {
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  JSON,
  Error,
  TypeError,
  RangeError,
  WeakMap,
  BigInt,
  Symbol,
  Map,
  Set,
  Float32Array,
  Float64Array,
  Uint8Array,
  Uint16Array,
  Uint32Array,
  Int8Array,
  Int16Array,
  Int32Array,
  parseInt,
  parseFloat,
  isNaN,
  isFinite,
};
const CONSTRUCTED = new Set<unknown>([
  Map,
  Set,
  WeakMap,
  Float32Array,
  Float64Array,
  Uint8Array,
  Uint16Array,
  Uint32Array,
  Int8Array,
  Int16Array,
  Int32Array,
  Array,
]);
const IMPURE_STATICS = new Set<unknown>([
  Math.random,
  Object.assign,
  Object.defineProperty,
  Object.defineProperties,
  Object.setPrototypeOf,
  Object.freeze,
  Object.seal,
  Symbol,
  Symbol.for,
]);
/** Code for reading a value of the environment */
const GLOBAL_CODE = new Map<unknown, Expr>();
for (const [name, value] of Object.entries(PURE_GLOBALS)) {
  GLOBAL_CODE.set(value, name);
  if (value === Math || value === JSON || typeof value === 'function') {
    for (const key of Object.getOwnPropertyNames(value)) {
      const item = (value as Record<string, unknown>)[key];
      if (
        (typeof item === 'function' || typeof item === 'symbol') &&
        !GLOBAL_CODE.has(item) &&
        key !== 'constructor'
      ) {
        GLOBAL_CODE.set(item, [N.memberAccess, name, key] as unknown as Expr);
      }
    }
  }
}

const MUTATORS = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
]);
const CALLBACK_METHODS = new Set(['map', 'forEach', 'flatMap']);
/** Methods with a callback that only answers yes or no */
const PREDICATE_METHODS = new Set(['filter', 'find', 'findIndex', 'some', 'every']);

/** Methods of TypeGPU objects that only describe things, so they can run at build time */
const BUILDERS = new Set([
  'createComputePipeline',
  'createRenderPipeline',
  'createGuardedComputePipeline',
  'with',
  'pipe',
  'createSampler',
  'createComparisonSampler',
  'createBindGroup',
  'createBuffer',
  'createUniform',
  'createMutable',
  'createReadonly',
  'createTexture',
  'createView',
  '$usage',
  '$addFlags',
  '$name',
  '$idx',
  'as',
  'unwrap',
]);
const PIPELINE_BUILDERS = /^create(Compute|Render|GuardedCompute)Pipeline$/;
/** What runtime functions may import from `typegpu`, as the pruned runtime has its own version of it */
export const RUNTIME_COUNTERPARTS = new Set([
  'isTexture',
  'isPipeline',
  'readFromArrayBuffer',
  'writeToArrayBuffer',
]);
const RESOURCE_BUILDERS = /^create(Buffer|Uniform|Mutable|Readonly|Texture)$/;

/** A GPU function that uses variables defined after it, made once something reads it */
class Lazy {
  readonly make: () => unknown;
  made: { value: unknown } | undefined;
  constructor(make: () => unknown) {
    this.make = make;
  }
}

const isAbstract = (value: unknown) =>
  value instanceof Dyn ||
  value instanceof Rec ||
  value instanceof Arr ||
  value instanceof Closure ||
  value instanceof Accessor;
const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';
const isVector = (value: unknown): value is number[] & { kind: string } =>
  Array.isArray(value) && typeof (value as { kind?: unknown }).kind === 'string';
const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
/** Functions of TypeGPU, which modules may have under other names, as in `const shell = tgpu.vertexFn` */
const OF_TYPEGPU = new Set<unknown>(
  [tgpu, d, std].flatMap((namespace) =>
    Object.values(namespace).filter((item) => typeof item === 'function'),
  ),
);
const isContainer = (value: unknown): boolean =>
  isPlain(value) ||
  Array.isArray(value) ||
  value instanceof Map ||
  value instanceof Set ||
  ArrayBuffer.isView(value);
/** What changes when an object does: typed arrays may share their memory with others */
const stateOf = (object: object): object => (ArrayBuffer.isView(object) ? object.buffer : object);
/** The type of elements that a partially applied `d.arrayOf(T)` or `d.disarrayOf(T)` was given */
function elementOf(sized: unknown): unknown {
  if (typeof sized !== 'function' || d.isData(sized)) {
    return undefined;
  }
  try {
    const one = (sized as (count: number) => Record<string, unknown> | undefined)(1);
    return /^(dis)?array$/.test(String(one?.type)) ? one?.elementType : undefined;
  } catch {
    return undefined;
  }
}
/** What an object holds, without running its getters */
const valuesOf = (value: object): unknown[] =>
  value instanceof Map
    ? [...value].flat()
    : value instanceof Set
      ? [...value]
      : ArrayBuffer.isView(value)
        ? []
        : Object.values(Object.getOwnPropertyDescriptors(value)).flatMap((property) =>
            property.enumerable && 'value' in property ? [property.value] : [],
          );
const hasAccessors = (value: object): boolean =>
  isPlain(value) &&
  Object.values(Object.getOwnPropertyDescriptors(value)).some(({ get, set }) => get || set);
/** Objects list integer keys first, in order. `Map`s don't, so entries are sorted for them */
const isIndex = (key: string | symbol) =>
  typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) && Number(key) < 2 ** 32 - 1;
const inKeyOrder = <K extends string | symbol, T>(
  entries: (readonly [K, T])[],
): (readonly [K, T])[] =>
  entries.some(([key]) => isIndex(key))
    ? [
        ...entries.filter(([key]) => isIndex(key)).toSorted(([a], [b]) => Number(a) - Number(b)),
        ...entries.filter(([key]) => !isIndex(key)),
      ]
    : entries;
const typeOf = (node: unknown) => (Array.isArray(node) ? (node[0] as number) : undefined);
const block = (code: unknown[]) => [N.block, code];

/** Names that code assigns, not counting declarations */
function assignedIn(code: unknown, names = new Set<string>()): Set<string> {
  const targets = (pattern: unknown): void => {
    if (typeof pattern === 'string') {
      names.add(pattern);
    } else if (Array.isArray(pattern)) {
      pattern.slice(1).forEach(targets);
    }
  };
  if (Array.isArray(code)) {
    if (code[0] === N.assignmentExpr) {
      targets(code[1]);
    } else if (code[0] === N.preUpdate || code[0] === N.postUpdate) {
      targets(code[2]);
    }
    code.forEach((item) => assignedIn(item, names));
  } else if (typeof code === 'object' && code !== null) {
    Object.values(code).forEach((item) => assignedIn(item, names));
  }
  return names;
}

const sharedCache = new WeakMap<object, Set<string>>();
/** Names a function assigns that functions within it use, so that either has to see what the other does */
function sharedNames(fn: Func): Set<string> {
  const cached = sharedCache.get(fn);
  if (cached) {
    return cached;
  }
  const nested = new Set<string>();
  const visit = (node: unknown, inNested: boolean): void => {
    if (typeof node === 'string') {
      if (inNested) {
        nested.add(node);
      }
    } else if (Array.isArray(node)) {
      // GPU functions aren't included, as they take the value once
      const isNested = inNested || node[0] === J.func;
      if (node[0] !== J.gpuFunction) {
        node.forEach((item) => visit(item, isNested));
      }
    } else if (typeof node === 'object' && node !== null) {
      Object.values(node).forEach((item) => visit(item, inNested));
    }
  };
  fn.slice(2, 4).forEach((item) => visit(item, false));
  const shared = new Set([...assignedIn(fn)].filter((name) => nested.has(name)));
  sharedCache.set(fn, shared);
  return shared;
}

/** Whether a function's `return` is anywhere but at the end of it */
function returnsEarly(fn: Func): boolean {
  const visit = (node: unknown): boolean =>
    Array.isArray(node)
      ? node[0] === N.return || (node[0] !== J.func && node.some(visit))
      : typeof node === 'object' && node !== null && Object.values(node).some(visit);
  const body = fn[3] as unknown as [number, unknown[]];
  return (
    typeOf(body) === N.block && body[1].some((node) => typeOf(node) !== N.return && visit(node))
  );
}

/** Whether there's a `continue` of the loop with this body */
function continues(body: unknown): boolean {
  if (!Array.isArray(body)) {
    return false;
  }
  const own = body[0] as number;
  return (
    own === N.continue ||
    (![J.func, N.for, N.while, N.forOf, J.forIn, J.doWhile].includes(own as never) &&
      body.some(continues))
  );
}

export class Stager {
  /** Why functions of libraries only work at build time */
  readonly buildOnly = new Set<string>();
  readonly #root: object;
  readonly #assumed: StageAssumptions;
  readonly #captures = new Map<string, StagedCapture>();
  readonly #captureIds = new Map<unknown, string>();
  readonly #resources: Staged['resources'] = {
    buffers: new Set(),
    textures: new Set(),
    guarded: new Set(),
  };
  /** Where static functions were captured from, for those that stay imports */
  readonly #origins = new Map<unknown, { source: CaptureSource; name: string }>();
  /** The regions objects were made in */
  readonly #made = new Map<object, Region>();
  readonly #outer = new WeakSet();
  readonly #gpu = new WeakSet();
  /** Objects that are a part of the residual code now */
  readonly #residual = new Map<object, Dyn>();
  readonly #pending = new Set<object>();
  readonly #given = new WeakSet();
  readonly #active: Func[] = [];
  #region: Region = { parent: undefined, kind: 'once', code: [] };
  #frame!: Frame;
  #names = 0;
  #usesLibraries = false;
  #steps = 0;

  constructor(root: object, assumed: StageAssumptions) {
    this.#root = root;
    this.#assumed = assumed;
  }

  stage(fn: Function): Staged {
    const meta = metaOf(fn);
    if (!meta?.ir) {
      throw new StageError(
        `${meta?.location}: ${meta?.error ?? 'there is no IR of this function'}`,
      );
    }
    const node = meta.ir;
    const { params, body } = this.#residualFunction(
      new Closure(node, this.#ownEnv(fn, node), { meta }, undefined),
    );
    // Code that was worked out and then dropped has used some too
    const used = new Set<string>();
    const visit = (code: unknown): void => {
      if (Array.isArray(code)) {
        if (code[0] === J.captured) {
          used.add(code[1] as string);
        }
        code.forEach(visit);
      } else if (isObject(code)) {
        Object.values(code).forEach(visit);
      }
    };
    visit([params, body]);
    return {
      ir: [J.func, null, params as never, block(body) as never, node[4]],
      captures: new Map([...this.#captures].filter(([id]) => used.has(id))),
      resources: this.#resources,
      usesLibraries: this.#usesLibraries,
    };
  }

  /** Where a function of a module runs. An expression with a name can use it to call itself */
  #ownEnv(fn: Function, node: Func): Env {
    const env = new Env();
    if (node[1] !== null) {
      env.vars.set(node[1], new Var(node[1], this.#region, fn));
    }
    return env;
  }

  // Diagnostics

  #fail(message: string): never {
    throw new StageError(`${this.#frame.unit.meta.location}: ${message}`);
  }

  /** What makes a value known only at runtime, for messages */
  #from(given: unknown): string {
    const value = this.#now(given);
    if (value instanceof Dyn) {
      return value.from;
    }
    if (value instanceof Spread) {
      return value.value.from;
    }
    const items =
      value instanceof Rec
        ? [...value.fields.values()]
        : value instanceof Arr
          ? value.items
          : isPlain(value) || Array.isArray(value)
            ? valuesOf(value)
            : [];
    const found = items.find((item) => !this.#isKnown(item));
    return found === undefined ? 'a function' : this.#from(found);
  }

  // Regions

  #resolve(region: Region): Region {
    let current = region;
    while (current.merged) {
      current = current.merged;
    }
    return current;
  }

  /** Whether the code runs any number of times, instead of at most once per call */
  #repeats(): boolean {
    for (let region: Region | undefined = this.#region; region; region = region.parent) {
      if (region.kind !== 'once') {
        return true;
      }
    }
    return false;
  }

  /** Whether something made in `region` is used from code that runs later, when it may have changed */
  #isLater(made: Region): boolean {
    const target = this.#resolve(made);
    for (let region: Region | undefined = this.#region; region; region = region.parent) {
      if (region === target) {
        return false;
      }
      if (region.kind === 'deferred') {
        return true;
      }
    }
    return false;
  }

  #inRegion<T>(kind: Region['kind'], run: () => T): { value: T; code: unknown[]; region: Region } {
    const outer = this.#region;
    const frame = this.#frame;
    for (;;) {
      const region: Region = { parent: outer, kind, code: [] };
      this.#region = region;
      const loops = frame?.loops.length;
      const active = this.#active.length;
      try {
        return { value: run(), code: region.code, region };
      } catch (error) {
        this.#frame = frame;
        this.#active.length = active;
        if (frame) {
          frame.loops.length = loops;
        }
        if (!(error instanceof Restart) || this.#resolve(error.region) !== outer) {
          throw error;
        }
        this.#region = outer;
        this.#demote(error.target);
      } finally {
        this.#region = outer;
      }
    }
  }

  #demote(target: object): void {
    if (target instanceof Var) {
      const variable = target;
      if (variable.value === UNSET) {
        this.#fail(`'${variable.name}' is used before it is defined`);
      }
      const value = this.#code(variable.value);
      variable.residual = this.#name(variable.name);
      this.#emit([N.let, variable.residual, value]);
    } else {
      this.#code(target);
    }
  }

  #emit(node: unknown): void {
    if (++this.#steps > 100_000) {
      this.#fail('this takes too long to work out at build time');
    }
    this.#region.code.push(node);
  }

  #name(hint: string): string {
    return `${hint.replace(/[^\w$]/g, '_').replace(/^\d/, '_') || 't'}$${this.#names++}`;
  }

  #bind(expr: unknown, from: string, hint = 't'): Dyn {
    const name = this.#name(hint);
    this.#emit([N.const, name, expr]);
    return new Dyn(name, from);
  }

  // Objects

  /** What a value is now, as objects may have become a part of the residual code */
  #now(given: unknown): unknown {
    const value = given instanceof Lazy ? (given.made ??= { value: given.make() }).value : given;
    const closure = typeof value === 'function' ? this.#closures.get(value) : undefined;
    return (isObject(value) && this.#residual.get(closure ?? value)) || (closure ?? value);
  }

  /** Whether a value is known in full, so that code of TypeGPU can use it at build time */
  #isKnown(value: unknown, seen = new Set<unknown>()): boolean {
    if (isAbstract(value) || (isObject(value) && this.#residual.has(value))) {
      return false;
    }
    if (!isObject(value) || seen.has(value) || !isContainer(value)) {
      return true;
    }
    seen.add(value);
    return valuesOf(value).every((item) => this.#isKnown(item, seen));
  }

  /** Marks an object, and what's in it, as from outside of the function */
  #fromOutside<T>(value: T): T {
    if (isObject(value) && !this.#outer.has(value) && !this.#made.has(value)) {
      this.#outer.add(value);
      if (isContainer(value) && !d.isData(value)) {
        valuesOf(value).forEach((item) => this.#fromOutside(item));
      }
    }
    return value;
  }

  /** Marks an object as made here, along with what's in it that wasn't there before */
  #fromHere<T>(value: T): T {
    if (
      isObject(value) &&
      !this.#outer.has(value) &&
      !this.#made.has(value) &&
      !this.#isGpu(value) &&
      isContainer(value)
    ) {
      this.#made.set(value, this.#region);
      if (isPlain(value) || (Array.isArray(value) && !isVector(value))) {
        Object.values(value).forEach((item) => this.#fromHere(item));
      }
    }
    return value;
  }

  /** Marks objects TypeGPU was given, which it may read again later */
  #give(value: unknown): void {
    if (isObject(value) && isContainer(value) && !this.#given.has(value) && !this.#isGpu(value)) {
      this.#given.add(value);
      valuesOf(value).forEach((item) => this.#give(item));
    }
  }

  #object<T extends Rec | Arr | Closure>(value: T): T {
    this.#made.set(value, this.#region);
    return value;
  }

  #isGpu(value: unknown): boolean {
    return (
      isObject(value) &&
      (value === this.#root ||
        this.#gpu.has(value) ||
        OF_TYPEGPU.has(value) ||
        d.isData(value) ||
        // Such as GPU functions, which are plain objects otherwise
        (isPlain(value) &&
          Object.getOwnPropertySymbols(value).some(({ description }) =>
            /^typegpu:.*\$internal$/.test(description ?? ''),
          )) ||
        typeof (value as { resourceType?: unknown }).resourceType === 'string')
    );
  }

  /** The code of a value, making it a part of the residual code */
  #code(given: unknown): Expr {
    const value = this.#now(given);
    if (value instanceof Dyn) {
      return value.expr;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 0 || Object.is(value, -0)) {
        return Object.is(value, -0) || value < 0
          ? ([N.unaryExpr, '-', this.#code(-value)] as unknown as Expr)
          : String(value);
      }
      return [N.numericLiteral, String(value)] as Expr;
    }
    switch (typeof value) {
      case 'undefined':
        return 'undefined';
      case 'boolean':
        return value;
      case 'string':
        return [N.stringLiteral, value] as Expr;
      case 'bigint':
        return value < 0n
          ? ([N.unaryExpr, '-', [J.bigint, String(-value)]] as unknown as Expr)
          : [J.bigint, String(value)];
      default:
    }
    if (value === null) {
      return [N.nullLiteral] as Expr;
    }
    const global = GLOBAL_CODE.get(value);
    if (typeof global === 'string') {
      return this.#global(global);
    }
    if (global) {
      const [type, object, key] = global as unknown as [number, string, string];
      return [type, this.#global(object), key] as unknown as Expr;
    }
    const wrapped = this.#unwrapped.get(value as object);
    if (wrapped) {
      const unwrap = [N.memberAccess, this.#code(this.#root), 'unwrap'];
      return this.#residualCall(unwrap, [wrapped], 'root.unwrap()').expr;
    }
    const made = this.#made.get(value as object);
    if (!made) {
      return this.#capture(value);
    }
    if (this.#resolve(made) !== this.#region) {
      throw new Restart(value as object, made);
    }
    if (this.#pending.has(value as object)) {
      throw new Cycle(value as object);
    }
    this.#pending.add(value as object);
    const region = this.#region;
    try {
      return this.#build(value as object).expr;
    } catch (error) {
      if (!(error instanceof Cycle) || error.target !== value) {
        throw error;
      }
      this.#region = region;
      return this.#buildCycle(value as object).expr;
    } finally {
      this.#pending.delete(value as object);
    }
  }

  /** Makes an object that contains itself: empty first, then filled in */
  #buildCycle(value: object): Dyn {
    const isList = value instanceof Arr || (Array.isArray(value) && !isVector(value));
    const isRecord = (value instanceof Rec && !value.rest) || isPlain(value);
    if ((!isList && !isRecord) || this.#given.has(value)) {
      return this.#fail('this object contains itself in a way that is not supported yet');
    }
    const dyn = this.#bind(isList ? [N.arrayExpr, []] : [N.objectExpr, {}], 'object', 'object');
    // As they are now, since it's a part of the residual code from here on
    const entries = isList
      ? [...(value instanceof Arr ? value.items : value).entries()]
      : [...((value instanceof Rec ? value.fields : new Map(Object.entries(value))) as Fields)];
    this.#residual.set(value, dyn);
    for (const [key, item] of entries) {
      if (item instanceof Accessor) {
        const parts = (['get', 'set'] as const).flatMap((kind) =>
          item[kind] ? [['p', kind, false, this.#code(item[kind])]] : [],
        );
        const flags = ['enumerable', 'configurable'].map((flag) => ['p', flag, false, true]);
        this.#emit([
          N.call,
          [N.memberAccess, this.#global('Object'), 'defineProperty'],
          [dyn.expr, this.#code(key), [J.object, [...parts, ...flags]]],
        ]);
        continue;
      }
      this.#emit([N.assignmentExpr, this.#access(dyn.expr, key), '=', this.#code(item)]);
    }
    return dyn;
  }

  #build(value: object): Dyn {
    const settle = (given: unknown, hint: string) => {
      let expr = given;
      if (this.#given.has(value)) {
        // TypeGPU saw it as it was at build time, so a change at runtime would get lost
        if (!isPlain(value) && !Array.isArray(value)) {
          this.#fail(
            `a ${value.constructor.name} given to TypeGPU at build time is used at runtime`,
          );
        }
        expr = [N.call, [N.memberAccess, this.#global('Object'), 'freeze'], [given]];
      }
      const dyn = this.#bind(expr, hint, hint);
      this.#residual.set(value, dyn);
      return dyn;
    };
    if (value instanceof Closure) {
      const [, name, , , flags] = value.node;
      // Named ahead, for functions that call themselves
      const dyn = new Dyn(this.#name(name ?? 'fn'), name ?? 'a function');
      this.#residual.set(value, dyn);
      try {
        const { params, body } = this.#residualFunction(value);
        this.#emit([N.const, dyn.expr, [J.func, null, params, block(body), flags]]);
      } catch (error) {
        this.#residual.delete(value);
        throw error;
      }
      return dyn;
    }
    if (value instanceof Rec || isPlain(value)) {
      if (value instanceof Rec) {
        const entries = [...value.fields];
        const rest = value.rest ? [['...', value.rest.expr]] : [];
        if (
          value.rest ||
          entries.some(([key, item]) => typeof key === 'symbol' || item instanceof Accessor)
        ) {
          const members = entries.flatMap(([key, item]) => this.#members(key, item));
          return settle([J.object, [...rest, ...members]], 'object');
        }
      }
      if (!(value instanceof Rec) && hasAccessors(value)) {
        const members = Object.entries(Object.getOwnPropertyDescriptors(value)).flatMap(
          ([key, { get, set, value: item }]) =>
            this.#members(
              key,
              get || set
                ? new Accessor(this.#closures.get(get as never), this.#closures.get(set as never))
                : item,
            ),
        );
        return settle([J.object, members], 'object');
      }
      const entries = (
        value instanceof Rec ? [...value.fields] : Object.entries(value)
      ) as (readonly [string, unknown])[];
      return settle(this.#literal(entries.map(([key, item]) => [key, this.#code(item)])), 'object');
    }
    if (value instanceof Arr || (Array.isArray(value) && !isVector(value))) {
      const items = value instanceof Arr ? value.items : (value as unknown[]);
      return settle([N.arrayExpr, Array.from(items, (item) => this.#code(item))], 'array');
    }
    if (isVector(value)) {
      const schema = (d as unknown as Record<string, unknown>)[value.kind];
      const items = Array.from(value, (item) => this.#code(item));
      return settle([N.call, this.#code(schema), items], 'vector');
    }
    const { name } = value.constructor;
    if (value instanceof WeakMap) {
      if (this.#weak.get(value)?.size) {
        this.#fail('a WeakMap is used both at build time and at runtime');
      }
      return settle([J.new, this.#global(name), []], name);
    }
    if (value instanceof Map || value instanceof Set) {
      const items = Array.from(value as Iterable<unknown>, (item) =>
        value instanceof Map
          ? [N.arrayExpr, (item as unknown[]).map((part) => this.#code(part))]
          : this.#code(item),
      );
      return settle([J.new, this.#global(name), [[N.arrayExpr, items]]], name);
    }
    if (ArrayBuffer.isView(value)) {
      const items = Array.from(value as unknown as number[], (item) => this.#code(item));
      return settle([J.new, this.#global(name), [[N.arrayExpr, items]]], name);
    }
    return this.#fail(`${Object.prototype.toString.call(value)} can't be made at runtime`);
  }

  /** A field of an object literal, or the getter and setter of one */
  #members(key: unknown, item: unknown): unknown[][] {
    const isName = typeof key === 'string';
    const name = isName ? key : this.#code(key);
    return item instanceof Accessor
      ? (['get', 'set'] as const).flatMap((kind) => {
          const closure = item[kind];
          if (!closure) {
            return [];
          }
          const { params, body } = this.#residualFunction(closure);
          const fn = [J.func, null, params, block(body), closure.node[4]];
          return [[kind === 'get' ? 'g' : 's', name, !isName, fn]];
        })
      : [['p', name, !isName, this.#code(item)]];
  }

  #literal(entries: (readonly [string, unknown])[]): unknown {
    if (entries.some(([key]) => /^\d/.test(key))) {
      return [J.object, entries.map(([key, item]) => ['p', key, false, item])];
    }
    return [N.objectExpr, Object.fromEntries(entries)];
  }

  #capture(value: unknown, source?: { source: CaptureSource; name: string }): Expr {
    const key = source ? source.source : value;
    let id = this.#captureIds.get(key);
    if (id === undefined) {
      id = `$${this.#captureIds.size}`;
      this.#captureIds.set(key, id);
      const origin = source ?? (metaOf(value as object) ? undefined : this.#origins.get(value));
      this.#captures.set(id, origin ?? { value });
    }
    return [J.captured, id];
  }

  readonly #globals = new Map<string, CaptureSource>();

  /** A variable that isn't declared anywhere, which the app may have one of the same name as */
  #global(name: string): Expr {
    const source = this.#globals.get(name) ?? { global: true, value: () => undefined };
    this.#globals.set(name, source);
    return this.#capture(undefined, { source, name });
  }

  // Variables

  /** Names resources after variables and properties, as unplugin-typegpu does. The names end up in the WGSL */
  #autoname(name: string, value: unknown): void {
    if (isObject(value) && this.#gpuRegions.has(value) && getName(value) === undefined) {
      setName(value, name);
    }
  }

  #init(name: string, value: unknown): void {
    this.#autoname(name, value);
    const existing = this.#env.vars.get(name);
    const variable = existing ?? new Var(name, this.#region);
    this.#env.vars.set(name, variable);
    variable.value = value;
    if (sharedNames(this.#frame.node).has(name) && !variable.isLoop) {
      // Code that runs later may see a change to it, or make one
      variable.isShared = true;
    }
  }

  #env = new Env();

  #inEnv<T>(env: Env, run: () => T): T {
    const outer = this.#env;
    this.#env = env;
    try {
      return run();
    } finally {
      this.#env = outer;
    }
  }

  #read(name: string): unknown {
    const variable = this.#env.find(name);
    if (variable) {
      if (variable.residual !== undefined) {
        if (this.#region.isNative && !variable.isStale) {
          return this.#now(variable.value);
        }
        // It may change after this
        return this.#bind(variable.residual, name, name);
      }
      if (variable.isShared && this.#isLater(variable.region)) {
        throw new Restart(variable, variable.region);
      }
      if (variable.value === UNSET) {
        return this.#fail(`'${name}' is used before it is defined`);
      }
      return this.#now(variable.value);
    }
    if (name === 'arguments') {
      this.#fail("'arguments' can't be staged");
    }
    if (name === 'undefined') {
      return undefined;
    }
    if (name === 'NaN' || name === 'Infinity') {
      return Number(name);
    }
    return Object.hasOwn(PURE_GLOBALS, name)
      ? PURE_GLOBALS[name]
      : new Dyn(this.#global(name), name);
  }

  #assign(name: string, value: unknown): void {
    const variable = this.#env.find(name);
    if (!variable) {
      this.#emit([N.assignmentExpr, this.#global(name), '=', this.#code(value)]);
      return;
    }
    if (this.#region.isNative && (variable.residual === undefined || !variable.isStale)) {
      variable.value = value;
      return;
    }
    if (variable.residual !== undefined) {
      variable.isStale = true;
      this.#emit([N.assignmentExpr, variable.residual, '=', this.#code(value)]);
      return;
    }
    if (this.#resolve(variable.region) !== this.#region) {
      throw new Restart(variable, variable.region);
    }
    if (variable.isTaken) {
      this.#fail(`'${name}' changes after a GPU function that uses it was made`);
    }
    variable.value = value;
  }

  #captured(name: string): unknown {
    const source = this.#frame.unit.meta.captures[name] as CaptureSource;
    if (source.global) {
      return this.#read(name);
    }
    if (source.cell) {
      return this.#bind(this.#capture(undefined, { source, name }), name, name);
    }
    const value = source.value();
    if (staysImport(source, value) && typeof value !== 'function') {
      return new Dyn(this.#capture(value, { source, name }), name);
    }
    if (isObject(value)) {
      if (typeof value === 'function') {
        this.#origins.set(value, { source, name });
      }
      if (source.import && /^typegpu(\/|$)/.test(source.import.source)) {
        this.#gpu.add(value);
      }
    }
    return this.#now(this.#fromOutside(value));
  }

  // Patterns

  #destructure(pattern: unknown, value: unknown, set: (target: unknown, value: unknown) => void) {
    switch (typeOf(pattern)) {
      case J.defaultPattern: {
        const [, inner, fallback] = pattern as [number, unknown, Node];
        const given =
          value instanceof Dyn
            ? this.#choose(
                this.#bind([N.binaryExpr, value.expr, '===', 'undefined'], value.from),
                () => this.#eval(fallback),
                () => value,
              )
            : value === undefined
              ? this.#eval(fallback)
              : value;
        this.#destructure(inner, given, set);
        return;
      }
      case J.objectPattern: {
        const [, props, rest] = pattern as [number, [unknown, boolean, unknown][], unknown];
        const used: string[] = [];
        for (const [key, computed, target] of props) {
          const name = computed ? this.#eval(key as Node) : (key as string);
          used.push(String(name));
          this.#destructure(target, this.#get(value, name), set);
        }
        if (rest) {
          const object = this.#now(value);
          const known = this.#entries(object);
          if (known) {
            this.#destructure(
              rest,
              this.#record(known.filter(([key]) => !used.includes(key))),
              set,
            );
          } else {
            const name = this.#name('rest');
            const taken = used.map((key) => [key, false, this.#name('_')]);
            this.#emit([
              J.declare,
              'const',
              [[[J.objectPattern, taken, name], this.#code(object)]],
            ]);
            this.#destructure(rest, new Dyn(name, (object as Dyn).from), set);
          }
        }
        return;
      }
      case J.arrayPattern: {
        const [, targets] = pattern as [number, unknown[]];
        const items = this.#items(value);
        if (items) {
          targets.forEach((target, idx) => {
            if (typeOf(target) === J.restPattern) {
              this.#destructure((target as unknown[])[1], this.#array(items.slice(idx)), set);
            } else if (target) {
              this.#destructure(target, items[idx], set);
            }
          });
          return;
        }
        const names = targets.map((target) => (target ? this.#name('item') : null));
        const parts = names.map((name, idx) =>
          typeOf(targets[idx]) === J.restPattern ? [J.restPattern, name] : name,
        );
        this.#emit([J.declare, 'const', [[[J.arrayPattern, parts], this.#code(value)]]]);
        targets.forEach((target, idx) => {
          if (target) {
            const inner = typeOf(target) === J.restPattern ? (target as unknown[])[1] : target;
            this.#destructure(inner, new Dyn(names[idx] as string, this.#from(value)), set);
          }
        });
        return;
      }
      default:
        set(pattern, value);
    }
  }

  #declareNames(pattern: unknown): string[] {
    switch (typeOf(pattern)) {
      case undefined:
        return typeof pattern === 'string' ? [pattern] : [];
      case J.defaultPattern:
      case J.restPattern:
        return this.#declareNames((pattern as unknown[])[1]);
      case J.objectPattern:
        return [
          ...(pattern as [number, unknown[][]])[1].flatMap((prop) => this.#declareNames(prop[2])),
          ...this.#declareNames((pattern as unknown[])[2]),
        ];
      case J.arrayPattern:
        return (pattern as [number, unknown[]])[1].flatMap((item) => this.#declareNames(item));
      default:
        return [];
    }
  }

  // Reading and changing objects

  #record(entries: (readonly [string | symbol, unknown])[]): unknown {
    if (entries.some(([key]) => key === '__proto__')) {
      this.#fail("'__proto__' can't be staged");
    }
    if (!this.#frame.unit.meta.library) {
      // Libraries went through unplugin-typegpu already, which names just some of these
      entries.forEach(([key, value]) => typeof key === 'string' && this.#autoname(key, value));
    }
    if (entries.every(([key, value]) => typeof key === 'string' && !isAbstract(this.#now(value)))) {
      return this.#fromHere(Object.fromEntries(entries));
    }
    return this.#object(new Rec(new Map(entries)));
  }

  #array(items: unknown[]): unknown {
    return items.every((value) => !isAbstract(this.#now(value)))
      ? this.#fromHere([...items])
      : this.#object(new Arr([...items]));
  }

  /** Before looking into an object at build time. Returns `false` if it can only be at runtime */
  #look(object: object): boolean {
    const made = this.#made.get(object);
    if (made) {
      if (this.#isLater(made)) {
        throw new Restart(object, made);
      }
      return true;
    }
    if (
      this.#outer.has(object) &&
      isContainer(object) &&
      (isVector(object) || !this.#isGpu(object))
    ) {
      if (this.#assumed.written.has(stateOf(object)) || hasAccessors(object)) {
        return false;
      }
      const isConstant = Object.isFrozen(object) && (isPlain(object) || Array.isArray(object));
      if (!isConstant) {
        this.#assumed.read.set(stateOf(object), this.#frame.unit.meta.location);
      }
    }
    return true;
  }

  /** Before changing an object. Returns whether it's one that can be changed at build time */
  #touch(object: object): boolean {
    const made = this.#made.get(object);
    if (made) {
      if (this.#resolve(made) !== this.#region) {
        throw new Restart(object, made);
      }
      return true;
    }
    const readAt = this.#assumed.read.get(stateOf(object));
    if (readAt !== undefined) {
      this.#fail(
        `this changes an object from outside of the function, which was already read at build time (${readAt})`,
      );
    }
    this.#assumed.written.add(stateOf(object));
    return false;
  }

  #entries(value: unknown): (readonly [string, unknown])[] | undefined {
    if (value instanceof Rec) {
      return this.#look(value) && !value.rest
        ? inKeyOrder(
            [...value.fields].flatMap(([key, item]) =>
              typeof key === 'string'
                ? [[key, item instanceof Accessor ? this.#get(value, key) : item] as const]
                : [],
            ),
          )
        : undefined;
    }
    if (isPlain(value) && !this.#isGpu(value)) {
      return this.#look(value) ? Object.entries(value) : undefined;
    }
    return undefined;
  }

  #items(given: unknown): unknown[] | undefined {
    const value = this.#now(given);
    if (value instanceof Arr) {
      return this.#look(value) ? value.items : undefined;
    }
    if (typeof value === 'string') {
      return [...value];
    }
    if (Array.isArray(value) || value instanceof Map || value instanceof Set) {
      return this.#look(value) ? this.#madeHere([...value]) : undefined;
    }
    if (isObject(value) && Symbol.iterator in value && isContainer(value)) {
      return this.#look(value) ? [...(value as Iterable<unknown>)] : undefined;
    }
    return undefined;
  }

  /** Marks an item of an object made here, or of an outer one, as `#madeHere()` */
  #fromHereIn(object: unknown, item: unknown): unknown {
    return isObject(object) && this.#outer.has(object)
      ? this.#fromHere(this.#fromOutside(item))
      : this.#fromHere(item);
  }

  /** While going over an object at build time, runtime code can't be given it, as it could change it */
  #stillKnown(object: unknown): void {
    if (isObject(object) && this.#residual.has(object)) {
      this.#fail(
        'a list is used by code that runs at runtime, inside of a loop over it that is known at build time. Loop over a copy instead',
      );
    }
  }

  /** Items an iterator makes, like the entries of a `Map`, are new ones */
  #madeHere(items: unknown[]): unknown[] {
    items.forEach((item) => this.#fromHere(item));
    return items;
  }

  /** As `#look()`, for code that isn't ours and may look at anything in the arguments */
  #lookInto(value: unknown, seen = new Set<unknown>()): boolean {
    if (!isObject(value) || seen.has(value) || !isContainer(value) || this.#isGpu(value)) {
      return true;
    }
    seen.add(value);
    // Not short-circuited, as each has to be noted
    return (
      valuesOf(value)
        .map((item) => this.#lookInto(item, seen))
        .every(Boolean) && this.#look(value)
    );
  }

  #access(object: Expr, key: unknown): unknown[] {
    return typeof key === 'string' && /^[A-Za-z_$][\w$]*$/.test(key)
      ? [N.memberAccess, object, key]
      : [N.indexAccess, object, this.#code(key)];
  }

  #get(given: unknown, givenKey: unknown): unknown {
    const object = this.#now(given);
    const key = this.#now(givenKey);
    const from =
      object instanceof Dyn
        ? `${object.from}${isAbstract(key) ? '[]' : `.${String(key)}`}`
        : this.#from(isAbstract(key) ? key : object);
    const atRuntime = () =>
      this.#bind(this.#access(this.#code(object), key), from, isObject(key) ? 't' : String(key));
    if (object instanceof Dyn && object.known?.has(String(key))) {
      return object.known.get(String(key));
    }
    if (
      object instanceof Dyn ||
      isAbstract(key) ||
      object === this.#root ||
      (ArrayBuffer.isView(object) && key === 'buffer')
    ) {
      return atRuntime();
    }
    if (object instanceof Rec) {
      const name = typeof key === 'symbol' ? key : String(key);
      if (!this.#look(object) || (!object.fields.has(name) && name in {})) {
        return atRuntime();
      }
      if (object.rest && !object.fields.has(name)) {
        return this.#bind(
          this.#access(object.rest.expr, name),
          `${object.rest.from}.${String(name)}`,
          String(name),
        );
      }
      const field = object.fields.get(name);
      if (field instanceof Accessor) {
        return field.get && this.#now(this.#call(field.get, object, []));
      }
      return this.#now(field);
    }
    if (object instanceof Arr) {
      if (!this.#look(object)) {
        return atRuntime();
      }
      if (key === 'length') {
        return object.items.length;
      }
      return /^\d+$/.test(String(key)) ? this.#now(object.items[Number(key)]) : atRuntime();
    }
    if (object instanceof Closure) {
      return atRuntime();
    }
    if (object === undefined || object === null) {
      // Fails if it gets there, which only runtime knows
      return this.#region.parent && !isObject(key)
        ? atRuntime()
        : this.#fail(`can't read '${String(key)}' of ${object}`);
    }
    if (isObject(object) && this.#assumed.written.has(stateOf(object))) {
      const why = 'it can change at runtime, Object.freeze() the object it is in if it does not';
      return this.#bind(
        this.#access(this.#code(object), key),
        `${String(key)} (${why})`,
        String(key),
      );
    }
    if (isObject(object) && (!this.#look(object) || (key === 'destroyed' && this.#isGpu(object)))) {
      return atRuntime();
    }
    let value: unknown;
    try {
      value = (object as Record<Key, unknown>)[key as Key];
    } catch (error) {
      // Such as `$` of a buffer, outside of GPU functions
      return this.#fail((error as Error).message);
    }
    if (
      isObject(object) &&
      GLOBAL_CODE.has(object) &&
      typeof value === 'function' &&
      !GLOBAL_CODE.has(value)
    ) {
      // One that was replaced for build time, such as `Math.random()`
      return atRuntime();
    }
    if (isObject(value)) {
      if (isObject(object) && this.#made.has(object)) {
        this.#fromHere(value);
      } else if (!this.#isGpu(object) && !GLOBAL_CODE.has(object)) {
        this.#fromOutside(value);
      }
    }
    return this.#now(value);
  }

  #set(given: unknown, givenKey: unknown, value: unknown): void {
    const object = this.#now(given);
    const key = this.#now(givenKey);
    const atRuntime = () =>
      this.#emit([N.assignmentExpr, this.#access(this.#code(object), key), '=', this.#code(value)]);
    if (object instanceof Dyn || !isObject(object)) {
      return atRuntime();
    }
    const here = this.#touch(object);
    if (here && !isAbstract(key)) {
      if (object instanceof Rec) {
        const name = typeof key === 'symbol' ? key : String(key);
        const field = object.fields.get(name);
        if (field instanceof Accessor) {
          if (!field.set) {
            this.#fail(`'${String(name)}' has only a getter`);
          }
          this.#call(field.set, object, [value]);
          return;
        }
        object.fields.set(name, value);
        return;
      }
      if (
        object instanceof Arr &&
        /^\d+$/.test(String(key)) &&
        Number(key) <= object.items.length
      ) {
        object.items[Number(key)] = value;
        return;
      }
      if (!isAbstract(object) && this.#isKnown(value)) {
        (object as Record<Key, unknown>)[key as Key] = value;
        return;
      }
    }
    return atRuntime();
  }

  // Calls

  #residualCall(callee: unknown, args: unknown[], from: string): Dyn {
    const list = args.map((arg) =>
      arg instanceof Spread ? [J.spread, arg.value.expr] : this.#code(arg),
    );
    return this.#bind([N.call, callee, list], from);
  }

  /** `d.arrayOf(T)(count)` */
  #sizedArray(sized: object, count: unknown): Dyn {
    const result = this.#residualCall(this.#code(sized), [count], 'd.arrayOf()');
    result.known = new Map([['elementType', elementOf(sized)]]);
    return result;
  }

  #args(nodes: unknown[]): unknown[] {
    return nodes.flatMap((node) => {
      if (typeOf(node) !== J.spread) {
        return [this.#eval(node as Node)];
      }
      const value = this.#eval((node as unknown[])[1] as Node);
      return this.#items(value) ?? [new Spread(this.#asDyn(value))];
    });
  }

  #asDyn(value: unknown): Dyn {
    const now = this.#now(value);
    return now instanceof Dyn ? now : new Dyn(this.#code(now), 'a value');
  }

  #native(run: () => unknown): unknown {
    const value = run();
    // Iterators are used up by whoever reads them, so they're read once, now
    if (isObject(value) && !isContainer(value) && !this.#isGpu(value) && Symbol.iterator in value) {
      return this.#array(this.#madeHere([...(value as Iterable<unknown>)]));
    }
    return this.#now(this.#fromHere(value));
  }

  #call(givenCallee: unknown, self: unknown, args: unknown[]): unknown {
    const callee = this.#now(givenCallee);
    if (callee instanceof Dyn) {
      return self === undefined
        ? this.#residualCall(callee.expr, args, `${callee.from}()`)
        : this.#residualCall(
            [N.memberAccess, callee.expr, 'call'],
            [self, ...args],
            `${callee.from}()`,
          );
    }
    if (callee instanceof Closure) {
      return this.#invoke(callee, self, args);
    }
    if (typeof callee !== 'function') {
      return this.#fail(`${String(callee)} is not a function`);
    }
    if (markerKind(callee) !== undefined) {
      return args[0];
    }
    const meta = metaOf(callee);
    if (meta?.ir) {
      return this.#invoke(
        new Closure(meta.ir, this.#ownEnv(callee, meta.ir), { meta }, self),
        self,
        args,
        callee,
      );
    }
    const known = args.every((arg) => !(arg instanceof Spread) && this.#isKnown(arg));
    if (known && args.length === 1 && elementOf(callee)) {
      return this.#native(() => callee(...args));
    }
    if (
      GLOBAL_CODE.has(callee) &&
      (callee === Object.defineProperty || !IMPURE_STATICS.has(callee))
    ) {
      if (callee === Object.defineProperty) {
        return this.#globalCall(callee, args);
      }
      if (known && args.map((arg) => this.#lookInto(arg)).every(Boolean)) {
        return this.#native(() => callee(...args));
      }
      return this.#globalCall(callee, args);
    }
    if (!known && args.length === 1 && elementOf(callee)) {
      return this.#sizedArray(callee, args[0]);
    }
    if (this.#isGpu(callee)) {
      const given = args.map((arg) => (arg instanceof Spread ? arg : this.#reify(arg)));
      if (
        given.every((arg) => !(arg instanceof Spread) && this.#isKnown(arg)) &&
        given.map((arg) => this.#lookInto(arg)).every(Boolean)
      ) {
        const value = this.#native(() => callee(...given));
        args.forEach((arg) => this.#give(arg));
        if (isObject(value) && !this.#made.has(value)) {
          this.#gpu.add(value);
          this.#gpuRegions.set(value, this.#region);
        }
        return value;
      }
      // `d.arrayOf(T, n)` is `d.arrayOf(T)(n)`, so the length can wait
      if (
        ((callee as unknown) === d.arrayOf || (callee as unknown) === d.disarrayOf) &&
        args.length === 2
      ) {
        if (this.#isKnown(args[0])) {
          const sized = (callee as unknown as (element: unknown) => object)(args[0]);
          return this.#sizedArray(sized, args[1]);
        }
      }
      if (!d.isData(callee) && !RUNTIME_COUNTERPARTS.has(this.#origins.get(callee)?.name ?? '')) {
        const unknown = args.find((arg) => arg instanceof Spread || !this.#isKnown(arg));
        this.#fail(
          `'${this.#origins.get(callee)?.name ?? 'a TypeGPU function'}' has to be called at build time, but it's given '${this.#from(unknown)}', known only at runtime`,
        );
      }
    }
    return this.#residualCall(this.#code(callee), args, `${callee.name || 'a function'}()`);
  }

  /** Functions of the environment, given something known only at runtime */
  #globalCall(callee: Function, args: unknown[]): unknown {
    const [first, second, third] = args.map((arg) => this.#now(arg));
    if (
      callee === Object.defineProperty &&
      isPlain(first) &&
      !this.#isGpu(first) &&
      !isAbstract(second) &&
      this.#touch(first)
    ) {
      const desc = this.#reify(third);
      if (this.#isKnown(desc)) {
        return Object.defineProperty(first, second as string, desc as PropertyDescriptor);
      }
    }
    if (
      callee === (Object.keys as unknown) ||
      callee === (Object.values as unknown) ||
      callee === (Object.entries as unknown)
    ) {
      const entries = this.#entries(first);
      if (entries) {
        return this.#array(
          entries.map(([key, value]) =>
            callee === (Object.keys as unknown)
              ? key
              : callee === (Object.values as unknown)
                ? value
                : this.#array([key, value]),
          ),
        );
      }
    }
    if (callee === (Object.fromEntries as unknown)) {
      const entries = this.#items(first)?.map((entry) => this.#items(entry));
      if (entries?.every((entry) => entry && !isAbstract(this.#now(entry[0])))) {
        return this.#record(entries.map((entry) => [String(entry?.[0]), entry?.[1]] as const));
      }
    }
    if (callee === (Object.hasOwn as unknown) && !isAbstract(second)) {
      const entries = this.#entries(first);
      if (entries) {
        return entries.some(([key]) => key === String(second));
      }
    }
    if (callee === (Array.isArray as unknown) && !(first instanceof Dyn)) {
      return first instanceof Arr || Array.isArray(first);
    }
    if (callee === (Array.from as unknown) && second !== undefined && this.#isKnown(first)) {
      const items = Array.from(first as ArrayLike<unknown>);
      return this.#array(items.map((item, idx) => this.#call(second, undefined, [item, idx])));
    }
    return this.#residualCall(this.#code(callee), args, `${callee.name}()`);
  }

  #invoke(closure: Closure, self: unknown, args: unknown[], original?: Function): unknown {
    const { node } = closure;
    const known = args.every((arg) => !(arg instanceof Spread) && this.#canBeCaptured(arg));
    // Recursion over what only build time has, such as schemas, ends then too
    const isActive =
      this.#active.includes(node) && !args.some((arg) => this.#isGpu(this.#now(arg)));
    const inPlace =
      !(node[4] & FuncFlag.async) &&
      !args.some((arg) => arg instanceof Spread) &&
      // Code that runs many times calls functions, unless they are given what only build time has
      !(known && (isActive || this.#repeats()));
    if (!inPlace) {
      const code = original ? this.#capture(original) : this.#code(closure);
      const name = node[1] ?? 'a function';
      if (self !== undefined && !(node[4] & FuncFlag.arrow)) {
        const list = [self, ...args];
        return this.#residualCall([N.memberAccess, code, 'call'], list, `${name}()`);
      }
      return this.#residualCall(code, args, `${name}()`);
    }
    if (this.#active.length > 50) {
      this.#fail('functions call each other too deep to work it out at build time');
    }
    this.#usesLibraries ||= closure.unit.meta.library ?? false;
    const run = (residual: boolean) => {
      const frame: Frame = {
        unit: closure.unit,
        node,
        self: node[4] & FuncFlag.arrow ? closure.self : self,
        region: this.#region,
        residual,
        loops: [],
        result: undefined,
      };
      const caller = this.#frame;
      this.#frame = frame;
      this.#active.push(node);
      try {
        this.#inEnv(new Env(closure.env), () => {
          this.#params(node[2], args);
          this.#body(node);
        });
        return frame.result;
      } finally {
        this.#active.pop();
        this.#frame = caller;
      }
    };
    if (!returnsEarly(node)) {
      return run(false);
    }
    const outer = this.#region;
    try {
      const { value, code, region } = this.#inRegion('once', () => run(false));
      region.merged = outer;
      outer.code.push(...code);
      return value;
    } catch (error) {
      if (!(error instanceof EarlyReturn) || error.frame.node !== node) {
        throw error;
      }
    }
    const { code } = this.#inRegion('once', () => run(true));
    return this.#bind(
      [N.call, [J.func, null, [], block(code), FuncFlag.arrow], []],
      `${node[1] ?? 'fn'}()`,
    );
  }

  /** Whether runtime code can be given a value */
  #canBeCaptured(value: unknown): boolean {
    const now = this.#now(value);
    if (now instanceof Rec || now instanceof Arr) {
      const items = now instanceof Rec ? [...now.fields.values()] : now.items;
      return items.every((item) => this.#canBeCaptured(item));
    }
    if (isPlain(now) && !this.#isGpu(now)) {
      return valuesOf(now).every((item) => this.#canBeCaptured(item));
    }
    return (
      typeof now !== 'function' ||
      !!metaOf(now) ||
      d.isData(now) ||
      GLOBAL_CODE.has(now) ||
      !!this.#origins.get(now)?.source.import
    );
  }

  #params(patterns: readonly unknown[], args: unknown[]): void {
    for (const name of patterns.flatMap((pattern) => this.#declareNames(pattern))) {
      this.#env.vars.set(name, new Var(name, this.#region));
    }
    const set = (name: unknown, value: unknown) => this.#init(name as string, value);
    patterns.forEach((pattern, idx) => {
      if (typeOf(pattern) === J.restPattern) {
        this.#destructure((pattern as unknown[])[1], this.#array(args.slice(idx)), set);
      } else {
        this.#destructure(pattern, args[idx], set);
      }
    });
  }

  #body(node: Func): void {
    if (typeOf(node[3]) === N.block) {
      this.#block((node[3] as unknown as [number, unknown[]])[1]);
    } else {
      this.#return(this.#eval(node[3] as Node));
    }
  }

  /** A function of the residual code: the parameters are known only at runtime */
  #residualFunction(closure: Closure): { params: unknown[]; body: unknown[] } {
    const { node, env, unit } = closure;
    const isTop = this.#frame === undefined;
    const params: unknown[] = [];
    const run = () => {
      params.length = 0;
      const caller = this.#frame;
      this.#frame = {
        unit,
        node,
        self: node[4] & FuncFlag.arrow ? closure.self : new Dyn([J.this], 'this'),
        region: this.#region,
        residual: true,
        loops: [],
        result: undefined,
      };
      this.#active.push(node);
      try {
        const args = node[2].map((pattern) => {
          const isRest = typeOf(pattern) === J.restPattern;
          const inner = isRest ? (pattern as unknown as unknown[])[1] : pattern;
          const target = typeOf(inner) === J.defaultPattern ? (inner as unknown[])[1] : inner;
          const hint = typeof target === 'string' ? target : 'options';
          const name = this.#name(hint);
          params.push(isRest ? [J.restPattern, name] : name);
          const arg = new Dyn(name, hint);
          const element = isTop ? elementOf(unit.meta.buffers?.[params.length - 1]) : undefined;
          if (element !== undefined) {
            const type = new Dyn([N.memberAccess, name, 'dataType'] as Expr, `${hint}.dataType`);
            type.known = new Map([['elementType', element]]);
            arg.known = new Map([['dataType', type]]);
          }
          return arg;
        });
        this.#inEnv(new Env(env), () => {
          const patterns = node[2].map((pattern) =>
            typeOf(pattern) === J.restPattern ? (pattern as unknown as unknown[])[1] : pattern,
          );
          this.#params(patterns, args);
          this.#body(node);
        });
      } finally {
        this.#active.pop();
        this.#frame = caller;
      }
    };
    try {
      const { code } = this.#inRegion(isTop ? 'once' : 'deferred', run);
      return { params, body: code };
    } catch (error) {
      if ((isTop && unit.meta.explicit) || !unit.meta.library || !(error instanceof StageError)) {
        throw error;
      }
      // Objects of libraries have functions for pipelines next to those for runtime, which fail when
      // they are called instead of now
      const { message } = error;
      this.buildOnly.add(message);
      const call = [
        J.new,
        this.#global('Error'),
        [[N.stringLiteral, `[@typegpu/prune] This only works at build time. ${message}`]],
      ];
      return { params: [], body: [[J.throw, call]] };
    }
  }

  #method(givenObject: unknown, givenKey: unknown, args: unknown[]): unknown {
    const object = this.#now(givenObject);
    const key = this.#now(givenKey);
    const name = String(key);
    const atRuntime = () => {
      const from = object instanceof Dyn ? `${object.from}.${name}()` : `${name}()`;
      return this.#residualCall(this.#access(this.#code(object), key), args, from);
    };
    if (object instanceof Dyn || isAbstract(key)) {
      const result = atRuntime();
      if (object instanceof Dyn && object.known?.has('dataType') && /^\$(usage|name)$/.test(name)) {
        // These give the same buffer back
        result.known = object.known;
      }
      return result;
    }
    if (isObject(object) && this.#isGpu(object)) {
      return this.#gpuMethod(object, name, args, () => {
        const result = atRuntime();
        const [schema] = args;
        if (name === 'createBuffer' && schema instanceof Dyn && schema.known) {
          result.known = new Map([['dataType', schema]]);
        }
        return result;
      });
    }
    if (object instanceof WeakMap) {
      return this.#weakMethod(object, name, args);
    }
    if (
      object instanceof RegExp &&
      (name === 'test' || name === 'exec') &&
      // These go on from where they were
      !object.global &&
      !object.sticky &&
      args.every((arg) => typeof this.#now(arg) === 'string')
    ) {
      return this.#native(() => object[name](this.#now(args[0]) as string));
    }
    const isList = object instanceof Arr || (Array.isArray(object) && !isVector(object));
    if (isList && CALLBACK_METHODS.has(name) && !(args[0] instanceof Dyn)) {
      const items = this.#items(object);
      if (items) {
        // As many as when called, though each is read when its turn comes
        const results = items.map((_, idx) =>
          this.#call(args[0], args[1], [this.#get(object, idx), idx, object]),
        );
        return name === 'map'
          ? this.#array(results)
          : name === 'forEach'
            ? undefined
            : this.#array(results.flatMap((item) => this.#items(item) ?? [item]));
      }
      return atRuntime();
    }
    if (isList && PREDICATE_METHODS.has(name) && !(args[0] instanceof Dyn)) {
      const result = this.#predicate(object, name, args);
      return result ? result.value : atRuntime();
    }
    if (object instanceof Rec) {
      return object.fields.has(typeof key === 'symbol' ? key : name)
        ? this.#call(this.#get(object, key), object, args)
        : atRuntime();
    }
    if (object instanceof Arr) {
      if (MUTATORS.has(name)) {
        this.#touch(object);
        if (name === 'push' && !args.some((arg) => arg instanceof Spread)) {
          return object.items.push(...args);
        }
        if (name === 'reverse') {
          object.items.reverse();
          return object;
        }
      }
      return atRuntime();
    }
    if (object instanceof Closure || object === undefined || object === null) {
      return object instanceof Closure || this.#region.parent
        ? atRuntime()
        : this.#fail(`can't call '${name}' of ${object}`);
    }
    if (isObject(object) && GLOBAL_CODE.has(object)) {
      return this.#call((object as unknown as Record<string, unknown>)[name], object, args);
    }
    if (isObject(object) && markerKind(object) !== undefined) {
      return name === 'init' ? this.#call(args[0], undefined, []) : args[0];
    }
    if (
      isObject(object) &&
      (isPlain(object) || typeof object === 'function' || !isContainer(object))
    ) {
      const own = isPlain(object) && !Object.hasOwn(object, name);
      return own || !(isPlain(object) || typeof object === 'function')
        ? atRuntime()
        : this.#call(this.#get(object, key), object, args);
    }
    if (
      (object instanceof Map || object instanceof Set) &&
      /^(get|has|set|add|delete)$/.test(name) &&
      !args.some((arg) => arg instanceof Spread) &&
      // What is told apart by identity can be told apart now, whatever is in it
      !(this.#now(args[0]) instanceof Dyn)
    ) {
      const changes = MUTATORS.has(name);
      if (!(changes ? this.#touch(object) : this.#look(object))) {
        return atRuntime();
      }
      const result = (object as unknown as Record<string, Function>)[name]?.apply(
        object,
        args.map((arg) => this.#now(arg)),
      );
      return name === 'get' ? this.#now(this.#fromHere(result)) : result;
    }
    const known =
      // These depend on where they run
      !/locale/i.test(name) &&
      args.every(
        (arg) => !(arg instanceof Spread) && this.#isKnown(arg) && typeof arg !== 'function',
      );
    if (isObject(object) && MUTATORS.has(name)) {
      if (!this.#touch(object) || !known) {
        return atRuntime();
      }
    } else if (!known || !this.#lookInto(object)) {
      return atRuntime();
    }
    return this.#native(() =>
      (object as unknown as Record<string, Function>)[name]?.apply(object, args),
    );
  }

  /** What staged code put in a `WeakMap`, as it may not be a value that can be used outside of it */
  readonly #weak = new Map<WeakMap<object, unknown>, Map<unknown, unknown>>();

  readonly #runtimeMaps = new Set<WeakMap<object, unknown>>();

  /** They can't be looked through to be made at runtime, so each is used either there or here */
  #weakMethod(map: WeakMap<object, unknown>, name: string, args: unknown[]): unknown {
    const [key, value] = args.map((arg) => this.#now(arg));
    const made = this.#made.get(map);
    const own = this.#weak.get(map) ?? new Map<unknown, unknown>();
    if (
      !isObject(key) ||
      key instanceof Dyn ||
      !/^(get|set|has|delete)$/.test(name) ||
      this.#repeats()
    ) {
      // An empty one at runtime does for the keys that runtime has
      this.#runtimeMaps.add(map);
      const code = [N.memberAccess, this.#code(map), name];
      return this.#residualCall(code, args, `${name}()`);
    }
    if (this.#runtimeMaps.has(map)) {
      return this.#fail('a WeakMap is used both at build time and at runtime');
    }
    if (made && this.#isLater(made)) {
      throw new Restart(map, made);
    }
    this.#weak.set(map, own);
    switch (name) {
      case 'get':
        return own.has(key) ? own.get(key) : this.#fromOutside(map.get(key));
      case 'has':
        return own.has(key) || map.has(key);
      case 'set':
        own.set(key, value);
        return map;
      default:
        return own.delete(key);
    }
  }

  /** `filter()` and such, if all of the answers are known */
  #predicate(object: unknown, name: string, [fn, self]: unknown[]): { value: unknown } | undefined {
    const items = this.#items(object);
    if (!items) {
      return undefined;
    }
    const { value: answers, code } = this.#inRegion('once', () =>
      items.map((item, idx) => this.#truthy(this.#call(fn, self, [item, idx, object]))),
    );
    if (code.length > 0 || answers.includes(undefined)) {
      return undefined;
    }
    const first = answers.indexOf(true);
    switch (name) {
      case 'filter':
        return { value: this.#array(items.filter((_, idx) => answers[idx])) };
      case 'find':
        return { value: items[first] };
      case 'findIndex':
        return { value: first };
      case 'some':
        return { value: first >= 0 };
      default:
        return { value: !answers.includes(false) };
    }
  }

  readonly #reified = new Map<Closure, Function>();
  /** The other way around */
  readonly #closures = new Map<Function, Closure>();

  /**
   * A value as TypeGPU can use it: functions of the staged code become ones it can call, on their own
   * or within objects. Returns the value itself if something in it is only known at runtime
   */
  #reify(given: unknown, partly = false): unknown {
    const value = this.#now(given);
    if (value instanceof Closure) {
      const existing = this.#reified.get(value);
      if (existing) {
        return existing;
      }
      const native = (...args: unknown[]) => this.#fromNative(value, args);
      this.#reified.set(value, native);
      this.#closures.set(native, value);
      return native;
    }
    if (
      !(value instanceof Rec || value instanceof Arr) ||
      (value instanceof Rec && value.rest) ||
      !this.#look(value)
    ) {
      return value;
    }
    const items = value instanceof Rec ? [...value.fields.values()] : value.items;
    const reified = items.map((item) => this.#reify(item, partly));
    if (!partly && !reified.every((item) => this.#isKnown(item))) {
      return value;
    }
    if (value instanceof Arr) {
      this.#given.add(value);
      return reified.every((item) => this.#isKnown(item)) ? reified : value;
    }
    const object = {};
    for (const [idx, key] of [...value.fields.keys()].entries()) {
      const item = reified[idx];
      const { location } = this.#frame.unit.meta;
      Object.defineProperty(object, key, {
        enumerable: true,
        configurable: true,
        ...(item instanceof Accessor
          ? {
              ...(item.get && { get: this.#reify(item.get) as () => unknown }),
              ...(item.set && { set: this.#reify(item.set) as () => void }),
            }
          : this.#isKnown(item)
            ? { value: item, writable: true }
            : {
                get: () => {
                  throw new StageError(
                    `${location}: a GPU function uses '${String(key)}' from '${this.#from(item)}', known only at runtime. Pass it through a uniform instead`,
                  );
                },
              }),
      });
    }
    return object;
  }

  /** TypeGPU calls a function of the staged code, possibly after staging is done */
  #fromNative(closure: Closure, args: unknown[]): unknown {
    const [region, frame, env] = [this.#region, this.#frame, this.#env];
    // A call of its own, so what is running around it doesn't count as recursion
    const active = this.#active.splice(0);
    this.#region = { parent: undefined, kind: 'once', code: [], isNative: true };
    this.#frame = {
      unit: closure.unit,
      node: closure.node,
      self: undefined,
      region: this.#region,
      residual: false,
      loops: [],
      result: undefined,
    };
    try {
      args.forEach((arg) => isObject(arg) && this.#gpu.add(arg));
      // Even if runtime code has it by now too
      const result = this.#reify(this.#invoke(closure, undefined, args));
      if (this.#region.code.length > 0 || !this.#isKnown(result)) {
        this.#fail(
          `TypeGPU calls this function at build time, and it gives '${this.#from(result)}', known only at runtime`,
        );
      }
      return result;
    } catch (error) {
      if (error instanceof Restart || error instanceof EarlyReturn) {
        this.#fail('TypeGPU calls this function at build time, and it changes what is around it');
      }
      throw error;
    } finally {
      [this.#region, this.#frame, this.#env] = [region, frame, env];
      this.#active.splice(0, Infinity, ...active);
    }
  }

  #gpuMethod(object: object, name: string, given: unknown[], atRuntime: () => Dyn): unknown {
    if (!BUILDERS.has(name)) {
      return atRuntime();
    }
    if (name === 'pipe' && this.#now(given[0]) instanceof Closure) {
      return this.#call(given[0], undefined, [object]);
    }
    const args = given.map((arg) => (arg instanceof Spread ? arg : this.#reify(arg)));
    const type = (object as { resourceType?: string }).resourceType;
    const unknown = args.find(
      (arg) => arg instanceof Spread || !this.#isKnown(arg) || !this.#lookInto(arg),
    );
    if (unknown !== undefined) {
      if (
        PIPELINE_BUILDERS.test(name) ||
        (type === undefined && object !== this.#root) ||
        (name === 'with' && object === this.#root)
      ) {
        this.#fail(
          `${name}() has to run at build time, but it's given '${this.#from(unknown)}', known only at runtime`,
        );
      }
      return atRuntime();
    }
    // Each time around creates its own
    if (RESOURCE_BUILDERS.test(name) && this.#repeats()) {
      return atRuntime();
    }
    const made = this.#gpuRegions.get(object);
    if (/^\$(usage|addFlags)$/.test(name) && (!made || this.#resolve(made) !== this.#region)) {
      this.#fail(
        made
          ? `${name}() is called under a condition known only at runtime`
          : `${name}() changes a resource from outside of the function`,
      );
    }
    args.forEach((arg) => this.#give(arg));
    const result = (object as Record<string, (...args: unknown[]) => object>)[name]?.(
      ...args,
    ) as object;
    if (!this.#gpuRegions.has(result)) {
      this.#gpu.add(result);
      this.#gpuRegions.set(result, this.#region);
    }
    if (name === 'unwrap' && isObject(result) && isObject(args[0])) {
      this.#unwrapped.set(result, args[0]);
    }
    if (RESOURCE_BUILDERS.test(name)) {
      this.#resources[name === 'createTexture' ? 'textures' : 'buffers'].add(result);
    }
    if (PIPELINE_BUILDERS.test(name)) {
      this.#pipelines.add(result);
    }
    if (name === 'createGuardedComputePipeline') {
      this.#resources.guarded.add(result);
    }
    return result;
  }
  readonly #gpuRegions = new WeakMap<object, Region>();
  /** What `root.unwrap()` gave at build time, and of what */
  readonly #unwrapped = new Map<object, object>();

  // Expressions

  /** Whether a value is truthy, `undefined` if only runtime knows */
  #truthy(value: unknown): boolean | undefined {
    const now = this.#now(value);
    return now instanceof Dyn ? undefined : isAbstract(now) || !!now;
  }

  #choose(test: unknown, whenTrue: () => unknown, whenFalse: () => unknown): unknown {
    const known = this.#truthy(test);
    if (known !== undefined) {
      return known ? whenTrue() : whenFalse();
    }
    const condition = this.#code(test);
    const a = this.#inRegion('once', () => this.#code(whenTrue()));
    const b = this.#inRegion('once', () => this.#code(whenFalse()));
    const from = this.#from(test);
    if (a.code.length === 0 && b.code.length === 0) {
      return this.#bind([N.conditionalExpr, condition, a.value, b.value], from);
    }
    const name = this.#name('t');
    this.#emit([J.declare, 'let', [[name, null]]]);
    const branch = ({ code, value }: { value: Expr; code: unknown[] }) =>
      block([...code, [N.assignmentExpr, name, '=', value]]);
    this.#emit([N.if, condition, branch(a), branch(b)]);
    return new Dyn(name, from);
  }

  #binary(givenLeft: unknown, op: string, givenRight: unknown): unknown {
    const left = this.#now(givenLeft);
    const right = this.#now(givenRight);
    const dynamic = [left, right].find((item) => item instanceof Dyn) as Dyn | undefined;
    if (!dynamic) {
      if (/^[=!]==?$/.test(op) && (isObject(left) || isObject(right))) {
        if (
          op.length === 3 ||
          (isObject(left) && isObject(right)) ||
          left == null ||
          right == null
        ) {
          return (left === right) === op.startsWith('=');
        }
      }
      if (op === 'in' && ((right instanceof Rec && !right.rest) || isPlain(right))) {
        const has = this.#entries(right)?.some(([key]) => key === String(left));
        return has || String(left) in (right instanceof Rec ? {} : (right as object));
      }
      if (!isObject(left) && !isObject(right)) {
        return calculate(left, op, right);
      }
    }
    return this.#bind(
      [N.binaryExpr, this.#code(left), op, this.#code(right)],
      dynamic?.from ?? 'a value',
    );
  }

  #ref(target: unknown): { get(): unknown; set(value: unknown): void } {
    if (typeof target === 'string') {
      return { get: () => this.#read(target), set: (value) => this.#assign(target, value) };
    }
    const type = typeOf(target);
    if (type === N.memberAccess || type === N.indexAccess) {
      const [, object, member] = target as [number, Node, Node];
      const base = this.#eval(object);
      const key = type === N.memberAccess ? member : this.#eval(member);
      return { get: () => this.#get(base, key), set: (value) => this.#set(base, key, value) };
    }
    if (type === J.captured) {
      const name = (target as string[])[1] as string;
      const source = this.#frame.unit.meta.captures[name] as CaptureSource;
      if (source.global) {
        return this.#ref(name);
      }
      return {
        get: () => this.#captured(name),
        set: (value) =>
          this.#emit([
            N.assignmentExpr,
            this.#capture(undefined, { source, name }),
            '=',
            this.#code(value),
          ]),
      };
    }
    return {
      get: () => this.#fail('unsupported assignment'),
      set: (value) => this.#destructure(target, value, (inner, item) => this.#ref(inner).set(item)),
    };
  }

  /** A chain of `?.`. `then` is given what it leads to, and isn't called if the chain ends before that */
  #chain(node: unknown, then: (value: unknown, self: unknown) => unknown): unknown {
    const type = typeOf(node);
    if (type === N.memberAccess || type === N.indexAccess) {
      const [, object, member] = node as [number, Node, Node];
      const self = this.#eval(object);
      const key = type === N.memberAccess ? member : this.#eval(member);
      return then(this.#get(self, key), self);
    }
    if (type !== J.chain) {
      return then(this.#eval(node as Node), undefined);
    }
    const [, kind, object, optional, rest] = node as [number, string, unknown, boolean, unknown];
    // Methods are called on their object, so the link before is looked up along with the call
    const inner = object as [number, string, unknown, boolean, unknown];
    const isMethod = kind === 'c' && typeOf(object) === J.chain && inner[1] !== 'c' && !optional;
    return this.#chain(isMethod ? inner[2] : object, (given, self) => {
      const next = () => {
        if (isMethod) {
          const key = inner[1] === 'm' ? inner[4] : this.#eval(inner[4] as Node);
          return then(this.#method(given, key, this.#args(rest as unknown[])), given);
        }
        if (kind === 'c') {
          return then(this.#call(given, self, this.#args(rest as unknown[])), undefined);
        }
        return then(this.#get(given, kind === 'm' ? rest : this.#eval(rest as Node)), given);
      };
      if (!(isMethod ? inner[3] : optional)) {
        return next();
      }
      const value = this.#now(given);
      if (value instanceof Dyn) {
        const missing = this.#bind([N.binaryExpr, value.expr, '==', [N.nullLiteral]], value.from);
        return this.#choose(missing, () => undefined, next);
      }
      return value === undefined || value === null ? undefined : next();
    });
  }

  #eval(node: Node): unknown {
    if (typeof node === 'string') {
      return this.#read(node);
    }
    if (typeof node === 'boolean') {
      return node;
    }
    if (++this.#steps > 100_000) {
      this.#fail('this takes too long to work out at build time');
    }
    const [type, a, b, c] = node as [number, unknown, unknown, unknown];
    switch (type) {
      case N.identifier:
        return this.#read(a as string);
      case N.numericLiteral:
        return Number(a);
      case N.stringLiteral:
        return a;
      case N.booleanLiteral:
        return a;
      case N.nullLiteral:
        return null;
      case J.bigint:
        return BigInt(a as string);
      case J.regex:
        return this.#bind(node, 'a regular expression');
      case J.captured:
        return this.#captured(a as string);
      case J.this:
        return this.#frame.self;
      case J.func: {
        const fn = node as unknown as Func;
        const env = new Env(this.#env);
        const closure = this.#object(new Closure(fn, env, this.#frame.unit, this.#frame.self));
        if (fn[1] !== null) {
          env.vars.set(fn[1], new Var(fn[1], this.#region, closure));
        }
        return closure;
      }
      case J.gpuFunction: {
        const [name, used] = [a as string, b as string[]];
        const variables = used.map((item) => this.#env.find(item));
        if (variables.some((variable) => variable?.value === UNSET)) {
          const env = this.#env;
          const { unit } = this.#frame;
          return new Lazy(() => {
            const frame = this.#frame;
            this.#frame = { ...frame, unit };
            try {
              return this.#inEnv(env, () => {
                if (used.some((item) => env.find(item)?.value === UNSET)) {
                  this.#fail('a GPU function is used before what it uses is defined');
                }
                return this.#eval(node);
              });
            } finally {
              this.#frame = frame;
            }
          });
        }
        for (const variable of variables) {
          if (variable) {
            variable.isTaken = true;
          }
        }
        const values = used.map((item) => this.#reify(this.#eval(item), true));
        const unknown = values.findIndex((value) => !this.#isKnown(value));
        if (unknown >= 0) {
          const from = this.#from(values[unknown]);
          const name = used[unknown] as string;
          this.#fail(
            `a GPU function uses '${from.startsWith(name) ? from : `${name}' from '${from}`}', known only at runtime. Pass it through a uniform instead`,
          );
        }
        const make = this.#frame.unit.meta.captures[name]?.value() as (
          ...args: unknown[]
        ) => object;
        values.forEach((value) => this.#give(value));
        const made = make(...values);
        this.#gpuRegions.set(made, this.#region);
        return made;
      }
      case J.sequence:
        return (a as Node[]).map((item) => this.#eval(item)).at(-1);
      case J.await: {
        if (!this.#frame.residual) {
          this.#fail('await is only supported in async functions');
        }
        const value = this.#eval(a as Node);
        return this.#bind([J.await, this.#code(value)], 'await');
      }
      case N.templateLiteral: {
        const values = (b as Node[]).map((item) => this.#eval(item));
        if (values.every((value) => !isObject(this.#now(value)))) {
          return (a as string[])
            .map((text, i) => text + (i < values.length ? String(values[i]) : ''))
            .join('');
        }
        return this.#bind([type, a, values.map((value) => this.#code(value))], 'a string');
      }
      case N.binaryExpr:
        return this.#binary(this.#eval(a as Node), b as string, this.#eval(c as Node));
      case N.logicalExpr: {
        const left = this.#eval(a as Node);
        const right = () => this.#eval(c as Node);
        if (b !== '??') {
          return b === '&&'
            ? this.#choose(left, right, () => left)
            : this.#choose(left, () => left, right);
        }
        const now = this.#now(left);
        if (!(now instanceof Dyn)) {
          return now ?? right();
        }
        const missing = this.#bind([N.binaryExpr, now.expr, '==', [N.nullLiteral]], now.from);
        return this.#choose(missing, right, () => now);
      }
      case N.conditionalExpr:
        return this.#choose(
          this.#eval(a as Node),
          () => this.#eval(b as Node),
          () => this.#eval(c as Node),
        );
      case N.unaryExpr: {
        if (a === 'delete') {
          const [kind, object, member] = b as [number, Node, Node];
          const base = this.#eval(object);
          const key = kind === N.memberAccess ? member : this.#eval(member);
          const now = this.#now(base);
          if (isObject(now) && !(now instanceof Dyn)) {
            this.#touch(now);
          }
          return this.#bind([type, a, this.#access(this.#code(base), key)], 'delete');
        }
        const value = this.#now(this.#eval(b as Node));
        const truthy = this.#truthy(value);
        if (a === '!' && truthy !== undefined) {
          return !truthy;
        }
        if (a === 'typeof' && !(value instanceof Dyn)) {
          return value instanceof Closure ? 'function' : typeof value;
        }
        if (a === 'void') {
          return undefined;
        }
        if (!isObject(value)) {
          return a === '-' ? -(value as number) : a === '+' ? Number(value) : ~(value as number);
        }
        return this.#bind(
          [type, a, this.#code(value)],
          value instanceof Dyn ? value.from : 'a value',
        );
      }
      case N.preUpdate:
      case N.postUpdate: {
        const ref = this.#ref(b);
        const old = this.#now(ref.get());
        if (isObject(old)) {
          // The operator itself knows whether it's a number or a bigint
          const { from } = this.#asDyn(old);
          const name = this.#name('t');
          this.#emit([N.let, name, this.#code(old)]);
          const before = this.#bind([N.postUpdate, a, name], from);
          const next = new Dyn(name, from);
          ref.set(next);
          return type === N.preUpdate ? next : before;
        }
        const before = typeof old === 'bigint' ? old : Number(old);
        const one = typeof old === 'bigint' ? 1n : 1;
        const next = this.#binary(before, a === '++' ? '+' : '-', one);
        ref.set(next);
        return type === N.preUpdate ? next : before;
      }
      case N.assignmentExpr: {
        const ref = this.#ref(a);
        const op = (b as string).slice(0, -1);
        const right = () => this.#eval(c as Node);
        if (op === '') {
          const value = right();
          ref.set(value);
          return value;
        }
        if (op === '&&' || op === '||' || op === '??') {
          const old = ref.get();
          const assign = () => {
            const value = right();
            ref.set(value);
            return value;
          };
          const test = op === '??' ? this.#binary(old, '==', null) : old;
          return op === '||'
            ? this.#choose(test, () => old, assign)
            : this.#choose(test, assign, () => old);
        }
        const value = this.#binary(ref.get(), op, right());
        ref.set(value);
        return value;
      }
      case N.memberAccess:
        return this.#get(this.#eval(a as Node), b);
      case N.indexAccess:
        return this.#get(this.#eval(a as Node), this.#eval(b as Node));
      case J.chain:
        return this.#chain(node, (value) => value);
      case N.call: {
        const kind = typeOf(a);
        if (kind === N.memberAccess || kind === N.indexAccess) {
          const [, object, member] = a as [number, Node, Node];
          const self = this.#eval(object);
          const key = kind === N.memberAccess ? member : this.#eval(member);
          return this.#method(self, key, this.#args(b as unknown[]));
        }
        const callee = this.#eval(a as Node);
        return this.#call(callee, undefined, this.#args(b as unknown[]));
      }
      case J.new: {
        const callee = this.#now(this.#eval(a as Node));
        const args = this.#args(b as unknown[]);
        if (
          CONSTRUCTED.has(callee) &&
          // Many arrays can look into one, so it's made at runtime, and they are too
          callee !== ArrayBuffer &&
          args.every((arg) => this.#isKnown(arg))
        ) {
          const value = this.#native(() => Reflect.construct(callee as Function, args));
          if (value instanceof WeakMap) {
            this.#made.set(value, this.#region);
          }
          return value;
        }
        if (callee === WeakMap) {
          this.#fail('a WeakMap is made of something known only at runtime');
        }
        const list = args.map((arg) =>
          arg instanceof Spread ? [J.spread, arg.value.expr] : this.#code(arg),
        );
        return this.#bind([type, this.#code(callee), list], 'a new object');
      }
      case N.arrayExpr: {
        const items = this.#args(a as unknown[]);
        if (items.some((item) => item instanceof Spread)) {
          const parts = items.map((item) =>
            item instanceof Spread ? [J.spread, item.value.expr] : this.#code(item),
          );
          return this.#bind([type, parts], 'an array', 'array');
        }
        return this.#array(items);
      }
      case N.objectExpr:
        return Array.isArray(a)
          ? this.#objectWithMembers(a.map(([key, item, computed]) => ['p', key, computed, item]))
          : this.#record(
              Object.entries(a as Record<string, Node>).map(([key, item]) => [
                key,
                this.#eval(item),
              ]),
            );
      case J.hole:
        return this.#fail("arrays with holes can't be staged yet");
      case J.object:
        return this.#objectWithMembers(a as unknown[][]);
      default:
        return this.#fail(`this syntax can't be staged yet (IR node ${type})`);
    }
  }

  #objectWithMembers(given: unknown[][]): unknown {
    let members = given;
    const entries: Fields = new Map();
    const parts: unknown[] = [];
    let known = true;
    const [lead, ...others] = members;
    if (lead?.[0] === '...' && others.every(([kind, , computed]) => kind === 'p' && !computed)) {
      const spread = this.#now(this.#eval(lead[1] as Node));
      if (spread instanceof Dyn) {
        const rest = this.#bind([J.object, [['...', spread.expr]]], spread.from, 'rest');
        const fields = others.map(
          ([, key, , value]) => [key as string, this.#eval(value as Node)] as const,
        );
        return this.#object(new Rec(new Map(fields), rest));
      }
      const items = isObject(spread) ? this.#entries(spread) : [];
      if (items) {
        const fields = others.map(
          ([, key, , value]) => [key as string, this.#eval(value as Node)] as const,
        );
        return this.#record([...new Map([...items, ...fields])]);
      }
      members = [['...', spread, true], ...others];
    }
    for (const [kind, first, computed, value] of members) {
      if (kind === '...') {
        const spread = this.#now(computed ? first : this.#eval(first as Node));
        const items =
          // As in `...(isLayered && { … })`
          isObject(spread) || typeof spread === 'string' ? this.#entries(spread) : [];
        if (items) {
          items.forEach(([key, item]) => entries.set(key, item));
          parts.push(...items.map(([key, item]) => ['p', key, false, item]));
        } else {
          known = false;
          parts.push(['...', spread]);
        }
        continue;
      }
      const given = computed ? this.#now(this.#eval(first as Node)) : first;
      const key = typeof given === 'symbol' || isObject(given) ? given : String(given);
      let item = this.#eval(value as Node);
      if (kind === 'g' || kind === 's') {
        const pair = isObject(key) ? undefined : entries.get(key);
        const { get, set } = pair instanceof Accessor ? pair : new Accessor(undefined, undefined);
        item =
          kind === 'g' ? new Accessor(item as Closure, set) : new Accessor(get, item as Closure);
      }
      if (isObject(key)) {
        known = false;
      } else {
        entries.set(key, item);
      }
      parts.push(['p', key, isObject(key), item]);
    }
    if (known) {
      return this.#record([...entries]);
    }
    const code = parts.flatMap((part) => {
      const [kind, key, , item] = part as unknown[];
      return kind === '...' ? [[kind, this.#code(key)]] : this.#members(key, item);
    });
    return this.#bind([J.object, code], 'an object', 'object');
  }

  // Statements

  #return(value: unknown): Completion {
    const frame = this.#frame;
    if (frame.residual) {
      if (this.#active.length === 1) {
        this.#resolvePipelines();
      }
      this.#emit(value === undefined ? [N.return] : [N.return, this.#code(value)]);
    } else if (this.#region !== frame.region) {
      throw new EarlyReturn(frame);
    } else {
      frame.result = value;
    }
    return 'return';
  }

  readonly #pipelines = new Set<object>();

  /**
   * Has TypeGPU write the shaders, before what the staged function made becomes a part of the residual
   * code, as functions it calls for that may look at any of it
   */
  #resolvePipelines(): void {
    for (const pipeline of this.#pipelines) {
      const { pipeline: inner = pipeline } = pipeline as { pipeline?: object };
      (this.#root as { unwrap(pipeline: object): unknown }).unwrap(inner);
    }
    this.#pipelines.clear();
  }

  /** Names a block declares, not counting functions */
  #declaredIn(nodes: unknown[]): string[] {
    return nodes.flatMap((node) => {
      const type = typeOf(node);
      return type === N.const || type === N.let
        ? [(node as string[])[1] as string]
        : type === J.declare
          ? (node as [number, string, unknown[][]])[2].flatMap(([id]) => this.#declareNames(id))
          : [];
    });
  }

  #block(nodes: unknown[]): Completion {
    // Functions in it may refer to variables declared after them
    for (const name of this.#declaredIn(nodes)) {
      this.#env.vars.set(name, new Var(name, this.#region));
    }
    for (const node of nodes) {
      if (typeOf(node) === J.func && (node as unknown[])[1] !== null) {
        this.#init((node as string[])[1] as string, this.#eval(node as Node));
      }
    }
    for (const node of nodes) {
      const completion = this.#exec(node);
      if (completion) {
        return completion;
      }
    }
    return undefined;
  }

  #scoped(node: unknown): Completion {
    const nodes = typeOf(node) === N.block ? (node as [number, unknown[]])[1] : [node];
    return this.#inEnv(new Env(this.#env), () => this.#block(nodes));
  }

  #declare(node: unknown): void {
    const [type, id, init] = node as [number, unknown, Node | undefined];
    const set = (name: unknown, value: unknown) => this.#init(name as string, value);
    if (type === N.const || type === N.let) {
      set(id, init === undefined ? undefined : this.#eval(init));
      return;
    }
    if (id === 'var') {
      this.#fail("'var' can't be staged, use 'let' or 'const'");
    }
    for (const [pattern, value] of (node as [number, string, [unknown, Node | null][]])[2]) {
      this.#destructure(pattern, value === null ? undefined : this.#eval(value), set);
    }
  }

  #jump(kind: 'break' | 'continue'): Completion {
    const loop = this.#frame.loops.findLast((item) => kind === 'break' || !item.isSwitch);
    if (loop?.residual) {
      this.#emit([kind === 'break' ? N.break : N.continue]);
    } else if (loop && this.#region !== loop.region) {
      this.#fail(`'${kind}' depends on a value known only at runtime, in a loop that doesn't`);
    }
    return kind;
  }

  #exec(node: unknown): Completion {
    const [type, a, b, c] = (Array.isArray(node) ? node : []) as [
      number,
      unknown,
      unknown,
      unknown,
    ];
    switch (type) {
      case N.block:
        return this.#scoped(node);
      case N.return:
        return this.#return(a === undefined ? undefined : this.#eval(a as Node));
      case N.const:
      case N.let:
      case J.declare:
        this.#declare(node);
        return undefined;
      case J.empty:
        return undefined;
      case J.func:
        return undefined;
      case J.throw: {
        this.#emit([type, this.#code(this.#eval(a as Node))]);
        return 'throw';
      }
      case N.if:
        return this.#if(this.#eval(a as Node), b, c);
      case N.for:
        return this.#for(node as unknown[]);
      case N.while:
        return this.#while(a as Node, undefined, b);
      case J.doWhile: {
        // The first time always runs
        if (continues(a) || this.#hasBreak(a)) {
          this.#fail("'break' and 'continue' can't be staged in do-while loops yet");
        }
        return this.#scoped(a) ?? this.#while(b as Node, undefined, a);
      }
      case N.forOf:
        return this.#forOf(a, this.#eval(b as Node), c);
      case J.forIn: {
        const object = this.#now(this.#eval(b as Node));
        const entries = this.#entries(object);
        const keys = entries
          ? this.#array(entries.map(([key]) => key))
          : this.#residualCall([N.memberAccess, this.#global('Object'), 'keys'], [object], 'keys');
        return this.#forOf(a, keys, c);
      }
      case N.break:
        return this.#jump('break');
      case N.continue:
        return this.#jump('continue');
      case N.switch:
        return this.#switch(this.#eval(a as Node), b as [Node | null, unknown[]][]);
      case J.try: {
        const [, content, param, handler, finalizer] = node as unknown[];
        const run = (part: unknown) => this.#inRegion('once', () => this.#scoped(part));
        const main = run(content);
        const caught = handler
          ? this.#inRegion('once', () => {
              const name = this.#name('error');
              return this.#inEnv(new Env(this.#env), () => {
                if (param) {
                  const names = this.#declareNames(param);
                  names.forEach((item) => this.#env.vars.set(item, new Var(item, this.#region)));
                  this.#destructure(param, new Dyn(name, 'error'), (id, value) =>
                    this.#init(id as string, value),
                  );
                }
                return { name, completion: this.#scoped(handler) };
              });
            })
          : undefined;
        const last = finalizer ? run(finalizer) : undefined;
        this.#emit([
          type,
          block(main.code),
          caught ? caught.value.name : null,
          caught ? block(caught.code) : null,
          last ? block(last.code) : null,
        ]);
        const reachesEnd = !main.value || (caught && !caught.value.completion);
        return last?.value ?? (reachesEnd ? undefined : 'return');
      }
      default:
        this.#eval(node as Node);
        return undefined;
    }
  }

  #hasBreak(body: unknown): boolean {
    return (
      Array.isArray(body) &&
      (body[0] === N.break ||
        (![J.func, N.for, N.while, N.forOf, J.forIn, J.doWhile, N.switch].includes(
          body[0] as never,
        ) &&
          body.some((item) => this.#hasBreak(item))))
    );
  }

  #if(test: unknown, whenTrue: unknown, whenFalse: unknown): Completion {
    const known = this.#truthy(test);
    if (known !== undefined) {
      const taken = known ? whenTrue : whenFalse;
      return taken === undefined ? undefined : this.#scoped(taken);
    }
    const condition = this.#code(test);
    const a = this.#inRegion('once', () => this.#scoped(whenTrue));
    const b = this.#inRegion('once', () => whenFalse !== undefined && this.#scoped(whenFalse));
    this.#emit([N.if, condition, block(a.code), ...(b.code.length > 0 ? [block(b.code)] : [])]);
    // What follows can't be reached
    return a.value && b.value ? 'return' : undefined;
  }

  #switch(value: unknown, cases: [Node | null, unknown[]][]): Completion {
    for (const [idx, [, body]] of cases.entries()) {
      const names = this.#declaredIn(body);
      const others = JSON.stringify(cases.filter((_, other) => other !== idx));
      const used = names.find((name) => others.includes(`"${name}"`));
      if (used !== undefined) {
        this.#fail(`'${used}' is declared in one case of a switch and used in another`);
      }
    }
    const tests = cases.map(([test]) => (test === null ? null : this.#eval(test)));
    const now = this.#now(value);
    const run = (residual: boolean, bodies: unknown[][]) => {
      const { loops } = this.#frame;
      loops.push({ region: this.#region, residual, isSwitch: true });
      try {
        return this.#inEnv(new Env(this.#env), () => {
          for (const body of bodies) {
            const completion = this.#block(body);
            if (completion) {
              return completion;
            }
          }
          return undefined;
        });
      } finally {
        loops.pop();
      }
    };
    if (!(now instanceof Dyn) && tests.every((test) => !(this.#now(test) instanceof Dyn))) {
      const matching = cases.findIndex(([test], idx) => test !== null && tests[idx] === now);
      const start = matching >= 0 ? matching : cases.findIndex(([test]) => test === null);
      const completion =
        start < 0
          ? undefined
          : run(
              false,
              cases.slice(start).map(([, body]) => body),
            );
      return completion === 'break' ? undefined : completion;
    }
    const discriminant = this.#code(now);
    const residual = cases.map(([, body], idx) => {
      const test = tests[idx];
      const { code } = this.#inRegion('once', () => run(true, [body]));
      return [test === null ? null : this.#code(test), [block(code)]];
    });
    this.#emit([N.switch, discriminant, residual]);
    return undefined;
  }

  #loop(residual: boolean, body: unknown): Completion {
    const { loops } = this.#frame;
    loops.push({ region: this.#region, residual, isSwitch: false });
    try {
      return this.#scoped(body);
    } finally {
      loops.pop();
    }
  }

  #for(node: unknown[]): Completion {
    const [, init, test, update, body] = node as [
      number,
      unknown,
      Node | null,
      Node | null,
      unknown,
    ];
    return this.#inEnv(new Env(this.#env), () => {
      const type = typeOf(init);
      const declares = type === N.let || type === N.const || type === J.declare;
      if (declares) {
        const names =
          type === J.declare
            ? (init as [number, string, unknown[][]])[2].flatMap(([id]) => this.#declareNames(id))
            : [(init as string[])[1] as string];
        for (const name of names) {
          this.#env.vars.set(name, new Var(name, this.#region, UNSET, true));
        }
        this.#declare(init);
      } else if (init !== null) {
        this.#eval(init as Node);
      }
      return this.#while(test ?? true, update ?? undefined, body, declares);
    });
  }

  /** Runs the body with its own copies of the variables the loop declares, as functions in it may keep them */
  #iteration(residual: boolean, body: unknown, copies: boolean): Completion {
    if (!copies) {
      return this.#loop(residual, body);
    }
    const outer = this.#env;
    const own = new Env(outer);
    const before = new Map<string, unknown>();
    for (const [name] of outer.vars) {
      const value = this.#read(name);
      before.set(name, value);
      if (assignedIn(body).has(name) && sharedNames(this.#frame.node).has(name)) {
        this.#fail(`'${name}' of a loop is changed by its body, and used by a function in it`);
      }
      own.vars.set(name, new Var(name, this.#region, value, true));
    }
    const completion = this.#inEnv(own, () => this.#loop(residual, body));
    for (const [name, value] of before) {
      const copy = own.vars.get(name) as Var;
      if (copy.residual !== undefined || copy.value !== value) {
        this.#assign(
          name,
          copy.residual !== undefined ? this.#bind(copy.residual, name, name) : copy.value,
        );
      }
    }
    return completion;
  }

  #while(test: Node, update: Node | undefined, body: unknown, copies = false): Completion {
    // Loops that only end from within, are taken to end at runtime
    // oxlint-disable-next-line no-unmodified-loop-condition -- it's code, not its value
    while (test !== true) {
      // In a region of its own, as working out the test can't leave anything behind if it fails
      const outer = this.#region;
      const { value, code, region } = this.#inRegion('once', () => this.#truthy(this.#eval(test)));
      if (value === undefined) {
        break;
      }
      region.merged = outer;
      outer.code.push(...code);
      if (!value) {
        return undefined;
      }
      const completion = this.#iteration(false, body, copies);
      if (completion && completion !== 'continue') {
        return completion === 'break' ? undefined : completion;
      }
      if (update !== undefined) {
        this.#eval(update);
      }
    }
    // `continue` would skip an update at the end, so there it goes first, other than the first time
    const isFirst = update !== undefined && continues(body) ? this.#name('isFirst') : undefined;
    if (isFirst) {
      this.#emit([N.let, isFirst, true]);
    }
    const { code } = this.#inRegion('loop', () => {
      if (isFirst) {
        const { code: step } = this.#inRegion('once', () => this.#eval(update as Node));
        this.#emit([N.if, isFirst, block([[N.assignmentExpr, isFirst, '=', false]]), block(step)]);
      }
      const condition = this.#eval(test);
      if (this.#truthy(condition) !== true) {
        this.#emit([N.if, [N.unaryExpr, '!', this.#code(condition)], block([[N.break]])]);
      }
      const completion = this.#iteration(true, body, copies);
      if (!completion && update !== undefined && !isFirst) {
        this.#eval(update);
      }
    });
    this.#emit([N.while, true, block(code)]);
    return undefined;
  }

  #forOf(left: unknown, iterable: unknown, body: unknown): Completion {
    const type = typeOf(left);
    const pattern =
      type === N.const || type === N.let
        ? (left as unknown[])[1]
        : type === J.declare
          ? ((left as [number, string, unknown[][]])[2][0] as unknown[])[0]
          : undefined;
    if (pattern === undefined) {
      this.#fail("loops over existing variables can't be staged yet");
    }
    const run = (value: unknown, residual: boolean) =>
      this.#inEnv(new Env(this.#env), () => {
        for (const name of this.#declareNames(pattern)) {
          this.#env.vars.set(name, new Var(name, this.#region));
        }
        this.#destructure(pattern, value, (name, item) => this.#init(name as string, item));
        return this.#loop(residual, body);
      });
    const items = this.#items(iterable);
    if (items) {
      // Not a copy, as the body may change what it goes over
      const object = this.#now(iterable);
      const live =
        object instanceof Arr
          ? object.items
          : typeof object === 'string'
            ? items
            : (object as Iterable<unknown>);
      for (const item of live) {
        const completion = run(this.#now(this.#fromHereIn(object, item)), false);
        if (completion && completion !== 'continue') {
          return completion === 'break' ? undefined : completion;
        }
        this.#stillKnown(object);
      }
      return undefined;
    }
    const list = this.#asDyn(iterable);
    const name = this.#name('item');
    const { code } = this.#inRegion('loop', () => run(new Dyn(name, `${list.from}[]`), true));
    this.#emit([N.forOf, [N.const, name], list.expr, block(code)]);
    return undefined;
  }
}

function calculate(left: unknown, op: string, right: unknown): unknown {
  const a = left as number;
  const b = right as number;
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return a / b;
    case '%':
      return a % b;
    case '**':
      return a ** b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    case '===':
      return a === b;
    case '!==':
      return a !== b;
    case '==':
      // oxlint-disable-next-line eqeqeq -- what the code says
      return a == b;
    case '!=':
      // oxlint-disable-next-line eqeqeq -- what the code says
      return a != b;
    case '&':
      return a & b;
    case '|':
      return a | b;
    case '^':
      return a ^ b;
    case '<<':
      return a << b;
    case '>>':
      return a >> b;
    case '>>>':
      return a >>> b;
    default:
      throw new StageError(`the '${op}' operator can't be staged yet`);
  }
}
