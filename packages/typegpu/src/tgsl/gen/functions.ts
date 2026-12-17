import { FuncParameterType } from 'tinyest';
import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { $internal, $providing } from '../../shared/symbols.ts';
import { stringifyNode } from '../../shared/tseynit.ts';
import type { ResolutionCtx, ResolveFunctionOptions } from '../../types.ts';
import { convertNode } from '../../core/function/callArguments.ts';
import { isGenericFn } from '../../core/function/tgpuFn.ts';
import type { Generator } from './generator.ts';
import { FnScope, IMPLICIT_PTR, originOf } from './facts.ts';
import { typeName } from './typeName.ts';
import { isBox, notPorted, undefinedBox, type Value } from './value.ts';

// Work package `gen-fn`: function declarations, parameters, return types, shell-less functions,
// entry points with their inputs and outputs.

type AnyFn = (...args: never[]) => unknown;

/**
 * The declaration node of a function implemented in JavaScript. The caller (`fnCore`) memoizes
 * it through `ctx.resolve`, so this runs once per item and slot values.
 */
export function generateFunction(ctx: ResolutionCtx, options: ResolveFunctionOptions): ir.FnDecl {
  if (options.functionType !== 'normal') {
    return notPorted('gen-fn', `${options.functionType} entry points`);
  }
  const shellless = options.returnType === undefined;
  if (!shellless) {
    // Shelled functions have their signature defined by the shell, so no parameter can be omitted
    for (const param of options.params) {
      if (param.type === FuncParameterType.identifier && param.default !== undefined) {
        throw new Error(
          `Parameter '${param.name}' has a default value, which is only supported in shellless functions.`,
        );
      }
    }
  }
  const declaredReturnType =
    options.returnType === undefined ? undefined : ctx.resolveType(options.returnType);
  const scope = new FnScope(declaredReturnType, options.externalMap);

  return ctx.withFnScope(scope, () => {
    const params: ir.ParamDecl[] = [];
    const prologue: ir.StmtNode[] = [];
    const count = Math.max(options.argTypes.length, options.params.length);
    for (let i = 0; i < count; i++) {
      const param = options.params[i];
      const type = options.argTypes[i];
      if (type === undefined || type === ir.voidType) {
        if (param !== undefined) {
          omittedParameter(ctx, param, prologue);
        }
        continue;
      }
      params.push(parameter(scope, param, type));
    }

    const body = ctx.gen.blockInScope(options.body[1]);
    const returnType = declaredReturnType ?? inferReturnType(ctx, scope);
    return [
      ir.fnKind,
      returnType,
      options.name,
      params,
      prologue.length > 0 ? [ir.blockKind, [...prologue, ...body[1]]] : body,
      [],
      [],
    ];
  });
}

/** A parameter of a normal function, and the names it binds in the body */
function parameter(
  scope: FnScope,
  param: tinyest.FuncParameter | undefined,
  type: ir.TypeNode,
): ir.ParamDecl {
  if (param === undefined) {
    // Declared by the shell, not named by the implementation
    return [ir.paramKind, type, undefined, []];
  }
  if (param.type === FuncParameterType.identifier) {
    const decl: ir.ParamDecl = [ir.paramKind, type, param.name, []];
    scope.define(param.name, decl);
    return decl;
  }
  const decl: ir.ParamDecl = [ir.paramKind, type, undefined, []];
  for (const { name, alias } of param.props) {
    scope.define(alias, propertyOf(decl, name));
  }
  return decl;
}

/** A property of a destructured parameter: a struct member, or a vector component */
function propertyOf(object: ir.ExprNode, name: string): ir.ExprNode {
  const type = object[1];
  const struct = typing.structOf(type);
  const memberType = struct && typing.memberType(struct, name);
  if (memberType !== undefined) {
    return [ir.memberKind, memberType, object, name];
  }
  if (typing.isVector(type) && /^[xyzwrgba]$/.test(name)) {
    return [ir.swizzleKind, type[1] as ir.TypeNode, object, name];
  }
  throw new WgslTypeError(`Cannot destructure '${name}' from a value of type ${typeName(type)}`);
}

/**
 * A parameter omitted at the call site takes its default value, declared at the top of the body
 * (`const` when the value is a literal, `let` otherwise), or stays `undefined` without one. Like
 * a passed argument, it can't be written to.
 */
function omittedParameter(
  ctx: ResolutionCtx,
  param: tinyest.FuncParameter,
  out: ir.StmtNode[],
): void {
  if (param.type !== FuncParameterType.identifier) {
    throw new Error('Only identifier parameters can be omitted');
  }
  const scope = ctx.fn as FnScope;
  const name = param.name;
  if (param.default === undefined) {
    scope.define(name, undefinedBox);
    return;
  }
  const value = ctx.gen.expression(param.default);
  if (isBox(value) && value.value === undefined) {
    scope.define(name, undefinedBox);
    return;
  }
  let init: ir.ExprNode | undefined;
  try {
    init = ctx.toNode(value);
  } catch (err) {
    if (!(err instanceof WgslTypeError)) {
      throw err;
    }
  }
  if (init === undefined || init[1] === ir.unknownType) {
    const str = stringifyNode(param.default);
    throw new WgslTypeError(
      `Default value '${str}' of parameter '${name}' is invalid, cannot determine WGSL type of '${str}'\n-----\n- Try using or defining a schema that matches your desired value the most, and wrap the value with it: '${name} = Schema(${str})'\n-----`,
    );
  }
  const type = typing.concretize(init[1]);
  const decl: ir.LocalDecl =
    init[0] === ir.literalKind
      ? [ir.constKind, init[1], name, init]
      : [ir.letKind, type, name, convertNode(ctx, init, type)];
  scope.setOrigin(decl, 'argument');
  scope.define(name, decl);
  out.push(decl);
}

/**
 * The value of a `return` statement, converted to the declared return type. In a function whose
 * return type is inferred, the value keeps its own type and the node is recorded, to be
 * converted once every `return` was seen. `undefined` for `return;`.
 */
export function returnValue(
  g: Generator,
  valueNode: tinyest.Expression | undefined,
): ir.ExprNode | undefined {
  const scope = g.ctx.fn;
  if (!scope) {
    throw new Error('return outside of a function');
  }
  const declared = scope.returnType;
  if (valueNode === undefined) {
    scope.returnTypes.push(ir.voidType);
    return undefined;
  }

  let value: ir.ExprNode;
  if (declared !== undefined) {
    value = g.typedExpression(valueNode, declared);
  } else {
    const result = g.expression(valueNode);
    if (isBox(result) && result.value === undefined) {
      scope.returnTypes.push(ir.voidType);
      return undefined;
    }
    value = g.ctx.toNode(result);
    if (scope.flags(value) & IMPLICIT_PTR && typing.isPtr(value[1])) {
      value = convertNode(g.ctx, value, typing.derefType(value[1]));
    }
  }

  const type = value[1];
  const origin = originOf(scope, value);
  // An argument returned without a copy would let the caller mutate what it passed by value:
  // `const identity = (x) => x;` then `identity(arg).x = 1`.
  if (origin === 'argument' && !typing.isScalar(type)) {
    throw new WgslTypeError(
      `'return ${stringifyNode(valueNode)};' is invalid, cannot return references to arguments. Copy the argument before returning it.`,
    );
  }
  if (
    declared === undefined &&
    !typing.isScalar(type) &&
    isReference(value) &&
    !isLocalReference(value)
  ) {
    const str = stringifyNode(valueNode);
    throw new WgslTypeError(
      `'return ${str};' is invalid, cannot return references.\n-----\nTry 'return ${typeName(type)}(${str});' instead.\n-----`,
    );
  }
  scope.returnTypes.push(type);
  return value;
}

/** Whether `node` reads memory: a declaration, or a member, element or component of one */
function isReference(node: ir.ExprNode): boolean {
  switch (node[0]) {
    case ir.memberKind:
    case ir.indexKind:
      return isReference(node[2]);
    case ir.swizzleKind:
      return node[3].length === 1 && isReference(node[2]);
    default:
      return ir.isValueDecl(node) && node[0] !== ir.constKind && node[0] !== ir.globalConstKind;
  }
}

function isLocalReference(node: ir.ExprNode): boolean {
  switch (node[0]) {
    case ir.memberKind:
    case ir.indexKind:
    case ir.swizzleKind:
      return isLocalReference(node[2]);
    case ir.letKind:
    case ir.varKind:
    case ir.constKind:
      return true;
    default:
      return false;
  }
}

/**
 * The return type of a shell-less function: the one type every `return` converts to without an
 * implicit conversion (abstract values take the concrete type), concretized. The values of the
 * `return` statements are converted to it. They belong to the function still being generated,
 * so writing into them is the one exception to "nodes are never patched" (decision 7).
 */
function inferReturnType(ctx: ResolutionCtx, scope: FnScope): ir.TypeNode {
  const types: ir.TypeNode[] = [];
  for (const t of scope.returnTypes) {
    if (!types.some((u) => typing.typesEqual(t, u))) {
      types.push(t);
    }
  }
  if (types.length === 0) {
    return ir.voidType;
  }
  const best = types.length === 1 ? undefined : typing.bestConversion(types);
  if (types.length > 1 && (!best || best.hasImplicitConversions || types.includes(ir.voidType))) {
    throw new Error(
      `Expected function to have a single return type, got [${types.map(typeName).join(', ')}]. Cast explicitly to the desired type.`,
    );
  }
  const returnType = typing.concretize(best ? best.targetType : (types[0] as ir.TypeNode));
  for (const ret of scope.returns) {
    const value = ret[1];
    if (value !== undefined && value[1] !== returnType) {
      (ret as unknown as ir.ExprNode[])[1] = convertNode(ctx, value, returnType);
    }
  }
  return returnType;
}

/**
 * A call of a shell-less function (a `'use gpu'` function or a `tgpu.fn` without a shell): the
 * specialization for the argument types is generated, and the call node holds its declaration.
 * `undefined` if `callee` isn't a function TypeGPU can generate.
 */
export function callShellless(
  g: Generator,
  callee: AnyFn,
  args: readonly Value[],
  argSources?: readonly tinyest.Expression[],
): ir.CallNode | undefined {
  const ctx = g.ctx;
  const generic = isGenericFn(callee);
  const pairs = generic ? (callee[$providing]?.pairs ?? []) : [];
  const fn = generic ? (callee[$internal].inner as AnyFn) : callee;

  return ctx.withSlots(pairs, () => {
    const shellless = ctx.shelllessRepo.get(ctx, fn, args, argSources);
    if (!shellless) {
      return undefined;
    }
    const decl = ctx.resolve(shellless) as ir.FnDecl;
    const converted: ir.ExprNode[] = [];
    args.forEach((arg, i) => {
      const type = shellless.argTypes[i];
      if (type !== undefined && type !== ir.voidType) {
        converted.push(convertNode(ctx, ctx.toNode(arg), type));
      }
    });
    return [ir.callKind, decl[1], decl, converted];
  });
}
