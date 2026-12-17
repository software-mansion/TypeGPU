import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { ResolutionError, WgslTypeError } from '../errors.ts';
import { setName } from '../shared/meta.ts';
import { $gpuCallable, $internal, $ownSnippet } from '../shared/symbols.ts';
import type { DualFn, ResolutionCtx } from '../types.ts';
import { getResolutionCtx } from '../execMode.ts';
import { Copy } from '../tgsl/gen/construct.ts';
import { IMPLICIT_PTR, originOf } from '../tgsl/gen/facts.ts';
import { box, isBox, type Value } from '../tgsl/gen/value.ts';
import { pointerTypeFromOrigin } from './ptr.ts';

// ----------
// Public API
// ----------

interface ref<T> {
  readonly [$internal]: { type: 'ref' };

  /**
   * Derefences the reference, and gives access to the underlying value.
   *
   * @example ```ts
   * const boid = Boid({ pos: d.vec3f(3, 2, 1) });
   * const posRef = d.ref(boid.pos);
   *
   * // Actually updates `boid.pos`
   * posRef.$ = d.vec3f(1, 2, 3);
   * console.log(boid.pos); // Output: vec3f(1, 2, 3)
   * ```
   */
  $: T;
}

/**
 * A reference to a value `T`. Can be passed to other functions to give them
 * mutable access to the underlying value.
 *
 * Conceptually, it represents a WGSL pointer.
 */
export type _ref<T> = T extends object ? T & ref<T> : ref<T>;

type RefFn = DualFn<<T>(value: T) => _ref<T>> & { [$internal]: true };

/** The node of a value, `undefined` for a known value without a shader representation */
function representable(ctx: ResolutionCtx, value: Value): ir.ExprNode | undefined {
  if (!isBox(value)) {
    return value;
  }
  if (typeof value.value === 'function') {
    return undefined;
  }
  try {
    return ctx.toNode(value);
  } catch (err) {
    if (err instanceof WgslTypeError) {
      return undefined;
    }
    throw err;
  }
}

export const _ref = (() => {
  const impl = (<T>(value: T) => INTERNAL_createRef(value)) as unknown as RefFn;

  setName(impl, 'ref');
  impl.toString = () => 'ref';
  impl[$internal] = true;
  impl[$gpuCallable] = (ctx, [arg]) => {
    const value = arg && representable(ctx, arg);
    if (value === undefined || value[1] === ir.voidType) {
      throw new WgslTypeError(
        `d.ref(${arg ? ctx.gen.describe(arg) : ''}) is illegal, cannot determine the WGSL type of '${arg ? ctx.gen.describe(arg) : 'undefined'}'.`,
      );
    }

    // A copy needs its own storage. Taking the source's address would alias it.
    const copied = arg && isBox(arg) && arg.value instanceof Copy;
    if (!copied) ctx.fn?.markWritten(value);
    const origin = copied ? 'runtime' : originOf(ctx.fn, value);
    if (origin === 'argument') {
      throw new WgslTypeError(
        `d.ref(${ctx.gen.describe(value)}) is illegal, cannot take a reference of an argument. Copy the value first, and take a reference of the copy.`,
      );
    }

    const type = value[1];
    if (typing.isPtr(type)) {
      if (ctx.fn && ctx.fn.flags(value) & IMPLICIT_PTR) {
        // A pointer used as its pointee (`const pos = positions[0]`) is a reference already. The
        // implicit-pointer fact belongs to its declaration, so the explicit pointer is a new node.
        return [ir.unaryKind, type, '&', [ir.unaryKind, typing.derefType(type), '*', value]];
      }
      return value;
    }

    const constant = copied ? undefined : constantRoot(value);
    if (constant === 'global' || (constant === 'local' && !typing.isScalar(type))) {
      throw new WgslTypeError(
        `d.ref(${ctx.gen.describe(value)}) is illegal, cannot take a reference to a constant.
-----
- Try 'd.ref(${ctx.gen.describe(value[1])}(${ctx.gen.describe(value)}));' instead to create a new referencable value.
-----`,
      );
    }

    const ptrType = pointerTypeFromOrigin(origin, type);
    if (typing.isScalar(type) && (constant === 'local' || (ptrType && isReference(value)))) {
      throw new WgslTypeError(
        `d.ref(${ctx.gen.describe(value)}) is illegal, cannot take a reference to a scalar value.
-----
- Try 'd.ref(${ctx.gen.describe(type)}(${ctx.gen.describe(value)}));' instead to create a new referencable scalar.
-----`,
      );
    }

    if (ptrType && isReference(value)) {
      return [ir.unaryKind, ptrType, '&', value];
    }

    // Not an existing value: it becomes one once stored in a variable (`const life = d.ref(42)`)
    return new RefOperator(
      value,
      typing.pointerTo(typing.concretize(type), 'function', 'read_write'),
      copied,
    ).boxed;
  };

  return impl;
})();

export function isRef<T>(value: unknown): value is ref<T> {
  return (value as ref<T>)?.[$internal]?.type === 'ref';
}

// --------------
// Implementation
// --------------

export function INTERNAL_createRef<T>(value: T): ref<T> {
  const target = {
    [$internal]: { type: 'ref' },

    get $(): T {
      return value;
    },

    set $(newValue: T) {
      if (newValue && typeof newValue === 'object') {
        // Setting an object means updating the properties of the original object.
        // e.g.: foo.$ = Boid();
        for (const key of Object.keys(newValue) as (keyof T)[]) {
          value[key] = newValue[key];
        }
      } else {
        value = newValue;
      }
    },
  };

  if (value === undefined || value === null) {
    throw new Error('Cannot create a ref from undefined or null');
  }

  if (typeof value === 'object') {
    return new Proxy(target, {
      get(target, prop) {
        if (prop in target) {
          return target[prop as keyof typeof target];
        }
        return value[prop as keyof T];
      },
      set(_target, prop, propValue) {
        if (prop === $internal) {
          return false;
        }
        if (prop === '$') {
          return Reflect.set(target, prop, propValue);
        }
        return Reflect.set(value as object, prop, propValue);
      },
    }) as ref<T>;
  }

  return target as ref<T>;
}

/** Whether `node` names memory: a variable, a parameter, or a part of one */
function isReference(node: ir.ExprNode): boolean {
  switch (node[0]) {
    case ir.memberKind:
    case ir.indexKind:
      return isReference(node[2]);
    case ir.swizzleKind:
      return node[3].length === 1 && isReference(node[2]);
    case ir.unaryKind:
      return node[2] === '*';
    default:
      return ir.isValueDecl(node);
  }
}

/** Whether `node` names a constant (`const`, a module-scope constant) or a part of one */
/** Whether `node` is (a part of) an immutable declaration, a global or a local one */
function constantRoot(node: ir.ExprNode): 'global' | 'local' | undefined {
  switch (node[0]) {
    case ir.memberKind:
    case ir.indexKind:
    case ir.swizzleKind:
      return constantRoot(node[2]);
    case ir.letKind:
    case ir.constKind:
      return 'local';
    case ir.globalConstKind:
    case ir.overrideKind:
      return 'global';
    default:
      return undefined;
  }
}

/**
 * `d.ref(value)` of a value that isn't an existing value in memory (e.g. `d.ref(42)`). It has to
 * be stored in a variable before it can be used (`const life = d.ref(42)`), which is what a local
 * declaration does with it. Dereferencing it gives back `value`.
 */
export class RefOperator {
  readonly value: ir.ExprNode;
  readonly ptrType: ir.PtrTypeNode;

  readonly copied: boolean;

  constructor(value: ir.ExprNode, ptrType: ir.PtrTypeNode, copied = false) {
    this.copied = copied;
    this.value = value;
    this.ptrType = ptrType;
  }

  get boxed(): Value {
    return box(this);
  }

  /** Used anywhere but in a declaration, it has no node */
  get [$ownSnippet](): Value {
    const source = (getResolutionCtx() as ResolutionCtx).gen.describe(this.value);
    const valueStr = this.copied ? `std.copy(${source})` : source;
    // The `d.ref(...)` is the innermost item of the trace, not the function it was passed to
    throw new ResolutionError(
      new WgslTypeError(
        `d.ref(${valueStr}) has to be stored in a variable before use, since '${valueStr}' is not an existing value that can be referenced.
-----
- Try 'const ref = d.ref(${valueStr});', and use 'ref' instead.
-----`,
      ),
      [`d.ref(${valueStr})`],
    );
  }

  toString(): string {
    return 'd.ref(...)';
  }
}

/** @deprecated Dereference nodes with `deref` from `tgsl/accessProp.ts`. */
export function derefSnippet(..._args: unknown[]): never {
  throw new Error('derefSnippet was replaced by `deref` on nodes (tgsl/accessProp.ts)');
}
