import { FuncParameterType } from 'tinyest';
import type * as tinyest from 'tinyest';
import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { createShelllessImpl, type ShelllessImpl } from '../core/function/shelllessImpl.ts';
import { isLazy, isProviding, isSlot } from '../core/slot/slotTypes.ts';
import { isData } from '../data/dataTypes.ts';
import { isMatInstance, isVecInstance } from '../data/wgslTypes.ts';
import { getFunctionMetadata, getName } from '../shared/meta.ts';
import { stringifyNode } from '../shared/tseynit.ts';
import { safeStringify } from '../shared/stringify.ts';
import { isSelfResolvable, type ResolutionCtx } from '../types.ts';
import { IMPLICIT_PTR } from './gen/facts.ts';
import { mayHaveSideEffects } from './gen/sideEffects.ts';
import { isBox, type Value } from './gen/value.ts';
import { constructKnown } from './gen/construct.ts';

type AnyFn = (...args: never[]) => unknown;

/**
 * Specializations of shell-less functions, one per function and argument types. A linker keeps
 * one context for its lifetime, so the map is weak: a closure the user drops is not retained.
 */
export class ShelllessRepository {
  readonly #cache = new WeakMap<AnyFn, ShelllessImpl[]>();

  /**
   * The specialization of `fn` for the arguments of a call, or for no arguments at all when
   * `fn` is resolved directly. `undefined` if `fn` isn't a `'use gpu'` function.
   *
   * @param argSources the JavaScript expressions of the arguments, for error messages
   */
  get(
    ctx: ResolutionCtx,
    fn: AnyFn,
    args: readonly Value[] | undefined,
    argSources?: readonly tinyest.Expression[],
  ): ShelllessImpl | undefined {
    const meta = getFunctionMetadata(fn);
    if (!meta) {
      return undefined;
    }
    const { params } = meta.ast;

    // Resolving directly means omitting every argument, which is only allowed when every param has
    // a default value. TypeScript annotations are not available at this point, so params that are
    // only marked as optional (`t?: number`) are indistinguishable from required ones.
    if (!args) {
      const required = params.find(
        (param) => param.type !== FuncParameterType.identifier || param.default === undefined,
      );
      if (required) {
        const reason =
          required.type === FuncParameterType.identifier
            ? `parameter '${required.name}' has no default value. Give it one ('${required.name} = undefined' if it's optional)`
            : `it has a destructured parameter, which cannot be omitted`;
        throw new Error(
          `Cannot resolve '${getName(fn)}' directly, because ${reason}. Call it from another function, or wrap it in a shell`,
        );
      }
    }

    const argTypes = (args ?? []).map((arg, index) =>
      argumentTypeOf(ctx, fn, params, arg, index, argSources?.[index]),
    );

    // `fn(a, undefined)` is equivalent to `fn(a)`
    while (argTypes.length > 0 && argTypes[argTypes.length - 1] === ir.voidType) {
      argTypes.pop();
    }

    let variants = this.#cache.get(fn);
    if (variants) {
      const variant = variants.find(
        (v) =>
          v.argTypes.length === argTypes.length &&
          v.argTypes.every((t, i) => typing.typesEqual(t, argTypes[i] as ir.TypeNode)),
      );
      if (variant) {
        return variant;
      }
    } else {
      variants = [];
      this.#cache.set(fn, variants);
    }

    const shellless = createShelllessImpl(argTypes, fn);
    variants.push(shellless);
    return shellless;
  }
}

/**
 * The parameter type an argument gives a shell-less function: its concrete type, the pointee for
 * an implicit pointer, `voidType` for an omitted argument (`undefined`).
 */
function argumentTypeOf(
  ctx: ResolutionCtx,
  fn: AnyFn,
  params: readonly tinyest.FuncParameter[],
  arg: Value,
  index: number,
  source: tinyest.Expression | undefined,
): ir.TypeNode {
  const describe = () => (source !== undefined ? stringifyNode(source) : undefined);
  let node: ir.ExprNode | undefined;
  if (isBox(arg)) {
    const value = arg.value;
    if (value === undefined) {
      return omitted(fn, params, index);
    }
    if (!isResource(value) || isVecInstance(value) || isMatInstance(value)) {
      node = constructKnown(ctx, value);
    }
    if (node === undefined) {
      const str = describe();
      const valueStr = safeStringify(value);
      const description =
        str === undefined || str === valueStr ? `'${valueStr}'` : `'${str}' (${valueStr})`;
      throw new Error(
        `Passed illegal value ${description} as the #${index} argument to ${getName(fn) ?? '<unnamed>'}(...)\n` +
          `Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.\n` +
          `Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.`,
      );
    }
  } else {
    node = arg;
  }

  const type = node[1];
  if (type === ir.voidType) {
    if (mayHaveSideEffects(node)) {
      throw new Error(
        `Cannot pass '${describe() ?? 'a call'}' as a parameter, it would be omitted, and it might contain side effects.`,
      );
    }
    return omitted(fn, params, index);
  }
  if (ctx.fn && ctx.fn.flags(node) & IMPLICIT_PTR && typing.isPtr(type)) {
    // A pointer made implicitly (e.g. by assigning a reference to a const) is passed as its
    // pointee: in TypeScript the parameter takes a value, not a `d.ref`.
    return typing.concretize(typing.derefType(type));
  }
  return typing.concretize(type);
}

function omitted(fn: AnyFn, params: readonly tinyest.FuncParameter[], index: number): ir.TypeNode {
  if (params[index]?.type !== FuncParameterType.identifier) {
    throw new Error(
      `Passed undefined as the #${index} argument to ${getName(fn) ?? '<unnamed>'}(...), but only identifier parameters can be omitted.`,
    );
  }
  // Omitted, the parameter's default value (or `undefined`) is used instead
  return ir.voidType;
}

/** Values that stand for a resource, which must be dereferenced with `.$` to be passed */
function isResource(value: unknown): boolean {
  return (
    isSelfResolvable(value) ||
    isSlot(value) ||
    isLazy(value) ||
    isProviding(value) ||
    isData(value) ||
    typeof value === 'function'
  );
}
