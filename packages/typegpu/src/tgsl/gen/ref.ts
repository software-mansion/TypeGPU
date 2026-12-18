import { DEV } from '../../shared/env.ts';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { ResolutionError, WgslTypeError } from '../../errors.ts';
import { $gpuCallable, $ownSnippet } from '../../shared/symbols.ts';
import type { GPUCallable, ResolutionCtx } from '../../types.ts';
import { getResolutionCtx } from '../../execMode.ts';
import { isCopy } from './copy.ts';
import { IMPLICIT_PTR, originOf } from './facts.ts';
import { box, isBox, type Value } from './value.ts';
import { pointerTypeFromOrigin } from '../../data/ptr.ts';

// Work package `gen-expr`: what `d.ref(value)` means in a shader. The walk also takes values
// passed for pointer parameters by these rules, so it imports this module and not `data/ref.ts`,
// whose `d.ref` object only a program that uses it carries.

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

/** `d.ref(value)` in a shader, also used for a value passed where a pointer is expected */
export const refCall: GPUCallable[typeof $gpuCallable] = (ctx, [arg]) => {
  const value = arg && representable(ctx, arg);
  if (value === undefined || value[1] === ir.voidType) {
    throw new WgslTypeError(
      `d.ref(${arg ? ctx.gen.describe(arg) : ''}) is illegal, cannot determine the WGSL type${DEV ? ` of '${arg ? ctx.gen.describe(arg) : 'undefined'}'.` : '.'}`,
    );
  }

  // A copy needs its own storage. Taking the source's address would alias it.
  const copied = arg && isCopy(arg);
  if (!copied) ctx.fn?.markWritten(value);
  const origin = copied ? 'runtime' : originOf(ctx.fn, value);
  if (origin === 'argument') {
    throw new WgslTypeError(
      `d.ref(${ctx.gen.describe(value)}) is illegal, cannot take a reference of an argument.${DEV ? ' Copy the value first, and take a reference of the copy.' : ''}`,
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
      `d.ref(${ctx.gen.describe(value)}) is illegal, cannot take a reference to a constant.${
        DEV
          ? `
-----
- Try 'd.ref(${ctx.gen.describe(value[1])}(${ctx.gen.describe(value)}));' instead to create a new referencable value.
-----`
          : ''
      }`,
    );
  }

  const ptrType = pointerTypeFromOrigin(origin, type);
  if (typing.isScalar(type) && (constant === 'local' || (ptrType && isReference(value)))) {
    throw new WgslTypeError(
      `d.ref(${ctx.gen.describe(value)}) is illegal, cannot take a reference to a scalar value.${
        DEV
          ? `
-----
- Try 'd.ref(${ctx.gen.describe(type)}(${ctx.gen.describe(value)}));' instead to create a new referencable scalar.
-----`
          : ''
      }`,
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
        `d.ref(${valueStr}) has to be stored in a variable before use${
          DEV
            ? `, since '${valueStr}' is not an existing value that can be referenced.
-----
- Try 'const ref = d.ref(${valueStr});', and use 'ref' instead.
-----`
            : '.'
        }`,
      ),
      [`d.ref(${valueStr})`],
    );
  }

  toString(): string {
    return 'd.ref(...)';
  }
}
