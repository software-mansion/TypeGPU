import { FuncParameterType } from 'tinyest';
import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import { accessProp } from '../accessProp.ts';
import { RefOperator } from './ref.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { DEV } from '../../shared/env.ts';
import { $internal, $providing } from '../../shared/symbols.ts';
import { stringifyNode } from '../../shared/diagnosticSource.ts';
import type { ResolutionCtx, ResolveFunctionOptions } from '../../types.ts';
import { convertNode, defaultInitializer } from '../../core/function/callArguments.ts';
import { type AnyFn, isGenericFn } from '../../core/function/fnTypes.ts';
import type { Generator } from './generator.ts';
import { FnScope, isValueOrigin, originOf } from './facts.ts';
import { typeName } from './typeName.ts';
import { isCopy } from './copy.ts';
import { isBox, undefinedBox, type Value } from './value.ts';

// Work package `gen-fn`: function declarations, parameters, return types, shell-less functions.
// Entry points are in `entry.ts`.

/**
 * The declaration node of a function implemented in JavaScript. The caller (`fnCore`) memoizes
 * it through `ctx.resolve`, so this runs once per item and slot values.
 */
export function generateFunction(ctx: ResolutionCtx, options: ResolveFunctionOptions): ir.FnDecl {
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
  scope.source = options.source;

  return ctx.withFnScope(scope, () => {
    const params: ir.ParamDecl[] = [];
    const prologue: ir.StmtNode[] = [];
    const count = Math.max(options.argTypes.length, options.params.length);
    for (let i = 0; i < count; i++) {
      const param = options.params[i];
      const type = options.argTypes[i];
      if (type === undefined || type === ir.voidType) {
        if (param !== undefined) {
          ctx.gen.withDestination(prologue, () => omittedParameter(ctx, param, prologue));
        }
        continue;
      }
      params.push(parameter(ctx, scope, param, type, i));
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
  ctx: ResolutionCtx,
  scope: FnScope,
  param: tinyest.FuncParameter | undefined,
  type: ir.TypeNode,
  index: number,
): ir.ParamDecl {
  if (param === undefined) {
    // Declared by the shell, not named by the implementation
    return [ir.paramKind, type, `_arg_${index}`, []];
  }
  if (param.type === FuncParameterType.identifier) {
    const decl: ir.ParamDecl = [ir.paramKind, type, param.name, []];
    scope.define(param.name, decl);
    return decl;
  }
  const decl: ir.ParamDecl = [ir.paramKind, type, `_arg_${index}`, []];
  for (const { name, alias } of param.props) {
    scope.define(alias, propertyOf(ctx, decl, name));
  }
  return decl;
}

/** A property of a destructured parameter: a struct member, or a vector component */
function propertyOf(ctx: ResolutionCtx, object: ir.ExprNode, name: string): ir.ExprNode {
  const value = accessProp(ctx, object, name);
  if (
    value === undefined ||
    isBox(value) ||
    // WGSL rejects a component the vector doesn't have too
    (DEV &&
      value[0] === ir.swizzleKind &&
      name
        .split('')
        .some(
          (c) =>
            Math.max('xyzw'.indexOf(c), 'rgba'.indexOf(c)) >=
            typing.componentCount(value[2][1] as ir.VectorTypeNode),
        ))
  ) {
    const type = typing.isPtr(object[1]) ? typing.derefType(object[1]) : object[1];
    throw new WgslTypeError(`Cannot destructure '${name}' from a value of type ${typeName(type)}`);
  }
  return value;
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
  if (isBox(value) && value.value instanceof RefOperator) {
    // `remainder = d.ref(0)`: the default lives in a variable, the parameter is a reference to it
    const ref = value.value;
    const type = typing.derefType(ref.ptrType);
    const decl: ir.LocalDecl = [ir.varKind, type, name, convertNode(ctx, ref.value, type)];
    scope.define(name, [ir.unaryKind, ref.ptrType, '&', decl]);
    out.push(decl);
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
  if (
    init === undefined ||
    init[1] === ir.unknownType ||
    init[1] === ir.voidType ||
    // A resource itself (`tex = myTexture`, not `myTexture.$`) has no value a parameter can hold
    (isBox(value) && init[0] === ir.globalVarKind)
  ) {
    const str = stringifyNode(param.default);
    throw new WgslTypeError(
      `Default value '${str}' of parameter '${name}' is invalid${DEV ? `, cannot determine WGSL type of '${str}'\n-----\n- Try using or defining a schema that matches your desired value the most, and wrap the value with it: '${name} = Schema(${str})'\n-----` : '.'}`,
    );
  }
  const decl: ir.LocalDecl =
    init[0] === ir.literalKind
      ? [ir.constKind, init[1], name, init]
      : [ir.letKind, typing.concretize(init[1]), name, defaultInitializer(ctx, init)];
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
  out: ir.StmtNode[],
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
  const auto = scope.autoReturn(g, valueNode);
  if (auto) {
    scope.returnTypes.push(auto[1]);
    return auto;
  }

  const ctx = g.ctx;
  // A struct or array known at generation time is constructed with the declared type too
  const result = g.withExpectedType(declared, () => g.expression(valueNode));
  if (isBox(result) && result.value instanceof RefOperator) {
    throw new WgslTypeError(`Cannot return '${stringifyNode(valueNode)}' because it is a d.ref`);
  }
  let value =
    isBox(result) && result.value === undefined
      ? undefined
      : g.withExpectedType(declared, () => ctx.toNode(result));
  if (value === undefined) {
    scope.returnTypes.push(ir.voidType);
    return undefined;
  }
  const copied = isCopy(result);
  if (value[1] === ir.voidType && (declared === undefined || declared === ir.voidType)) {
    // `return voidCall();` is the call followed by `return;`
    out.push([ir.exprStmtKind, value]);
    scope.returnTypes.push(ir.voidType);
    return undefined;
  }
  if (typing.isPtr(value[1])) {
    if (value[0] === ir.unaryKind && value[2] === '&') {
      // The address of a local: a `d.ref` stored in a `const`, or taken right here
      throw new WgslTypeError(`Cannot return '${stringifyNode(valueNode)}' because it is a d.ref`);
    }
    // Pointers are returned as the value they point to
    value = convertNode(ctx, value, typing.derefType(value[1]));
  }
  if (declared !== undefined) {
    value = convertNode(ctx, value, declared, true, false, valueNode);
  }

  const type = value[1];
  const origin = copied ? 'runtime' : originOf(scope, value);
  // An argument returned without a copy would let the caller mutate what it passed by value:
  // `const identity = (x) => x;` then `identity(arg).x = 1`.
  if (origin === 'argument' && !scope.isEntry && !typing.isScalar(type)) {
    throw new WgslTypeError(
      `'return ${stringifyNode(valueNode)};' is invalid, cannot return references to arguments.${DEV ? ' Copy the argument before returning it.' : ''}`,
    );
  }
  // A shell copies the returned value. Without one, returning memory the function doesn't own
  // would make the caller's value an alias of it in JavaScript.
  if (
    declared === undefined &&
    !scope.isEntry &&
    !typing.isScalar(type) &&
    !isValueOrigin(origin) &&
    origin !== 'local-def'
  ) {
    const str = stringifyNode(valueNode);
    throw new WgslTypeError(
      `'return ${str};' is invalid, cannot return references.${DEV ? `\n-----\nTry 'return ${typeName(type)}(${str});' instead.\n-----` : ''}`,
    );
  }
  scope.returnTypes.push(type);
  return value;
}

/**
 * The return type of a shell-less function: the one type every `return` converts to without an
 * implicit conversion (abstract values take the concrete type), concretized. The values of the
 * `return` statements are converted to it. They belong to the function still being generated,
 * so writing into them is the one exception to "nodes are never patched" (decision 7).
 */
export function inferReturnType(ctx: ResolutionCtx, scope: FnScope): ir.TypeNode {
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
      DEV
        ? `Expected function to have a single return type, got [${types.map(typeName).join(', ')}]. Cast explicitly to the desired type.`
        : 'Expected function to have a single return type.',
    );
  }
  const returnType = typing.concretize(best ? best.targetType : (types[0] as ir.TypeNode));
  for (const ret of scope.returns) {
    const value = ret[1];
    if (value !== undefined) {
      (ret as unknown as ir.ExprNode[])[1] = typing.typesEqual(
        typing.concretize(value[1]),
        returnType,
      )
        ? defaultInitializer(ctx, value)
        : convertNode(ctx, value, returnType);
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
  const fn = generic ? callee[$internal].inner : callee;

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
