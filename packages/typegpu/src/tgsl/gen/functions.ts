import { FuncParameterType, NodeTypeCatalog as NODE } from 'tinyest';
import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import { deref } from '../accessProp.ts';
import { RefOperator } from '../../data/ref.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { $internal, $ownSnippet, $providing, $resolve } from '../../shared/symbols.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import { AutoStruct, ioAttributesOf } from '../../data/autoStruct.ts';
import { stringifyNode } from '../../shared/tseynit.ts';
import type { ResolutionCtx, ResolveFunctionOptions, ShaderStage } from '../../types.ts';
import { convertNode, defaultInitializer, knownValue } from '../../core/function/callArguments.ts';
import { type AnyFn, isGenericFn } from '../../core/function/fnTypes.ts';
import type { Generator } from './generator.ts';
import { FnScope, IMPLICIT_PTR, isValueOrigin, originOf } from './facts.ts';
import { typeName } from './typeName.ts';
import { isCopy } from './copy.ts';
import { isUntyped } from './expressions.ts';
import { box, isBox, undefinedBox, type Value } from './value.ts';

// Work package `gen-fn`: function declarations, parameters, return types, shell-less functions,
// entry points with their inputs and outputs.

/**
 * The declaration node of a function implemented in JavaScript. The caller (`fnCore`) memoizes
 * it through `ctx.resolve`, so this runs once per item and slot values.
 */
export function generateFunction(ctx: ResolutionCtx, options: ResolveFunctionOptions): ir.FnDecl {
  if (options.functionType !== 'normal') {
    return entryFunction(ctx, options, options.functionType);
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
          ctx.gen.withDestination(prologue, () => omittedParameter(ctx, param, prologue));
        }
        continue;
      }
      params.push(parameter(scope, param, type, i));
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
    scope.define(alias, propertyOf(decl, name));
  }
  return decl;
}

/** A property of a destructured parameter: a struct member, or a vector component */
function propertyOf(object: ir.ExprNode, name: string): ir.ExprNode {
  if (typing.isPtr(object[1])) object = deref(object);
  const type = object[1];
  const struct = typing.structOf(type);
  const memberType = struct && typing.memberType(struct, name);
  if (memberType !== undefined) {
    return [ir.memberKind, memberType, object, name];
  }
  if (
    typing.isVector(type) &&
    typing.isValidSwizzle(name) &&
    name
      .split('')
      .every((c) => Math.max('xyzw'.indexOf(c), 'rgba'.indexOf(c)) < typing.componentCount(type))
  ) {
    return [ir.swizzleKind, typing.swizzleType(type, name.length), object, name];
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
      `Default value '${str}' of parameter '${name}' is invalid, cannot determine WGSL type of '${str}'\n-----\n- Try using or defining a schema that matches your desired value the most, and wrap the value with it: '${name} = Schema(${str})'\n-----`,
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
  if (
    scope instanceof EntryScope &&
    scope.autoOut &&
    typeof valueNode === 'object' &&
    valueNode[0] === NODE.objectExpr
  ) {
    const value = autoReturnValue(g, valueNode, scope.autoOut);
    scope.returnTypes.push(value[1]);
    return value;
  }

  const ctx = g.ctx;
  const prevExpected = ctx.expectedType;
  // A struct or array known at generation time is constructed with the declared type too
  ctx.expectedType = declared;
  let result: Value;
  let value: ir.ExprNode | undefined;
  try {
    result = g.expression(valueNode);
    if (isBox(result) && result.value instanceof RefOperator) {
      throw new WgslTypeError(`Cannot return '${stringifyNode(valueNode)}' because it is a d.ref`);
    }
    if (!isBox(result) || result.value !== undefined) {
      value = ctx.toNode(result);
    }
  } finally {
    ctx.expectedType = prevExpected;
  }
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
      `'return ${stringifyNode(valueNode)};' is invalid, cannot return references to arguments. Copy the argument before returning it.`,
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
      `'return ${str};' is invalid, cannot return references.\n-----\nTry 'return ${typeName(type)}(${str});' instead.\n-----`,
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

// ---------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------

/** The scope of an entry function. Without a shell, its outputs are found from its returns. */
class EntryScope extends FnScope {
  readonly autoOut: AutoStruct | undefined;
  readonly inputs = new Map<string, () => ir.ExprNode>();

  override lookup(id: string): Value | undefined {
    return super.lookup(id) ?? this.inputs.get(id)?.();
  }

  constructor(
    returnType: ir.TypeNode | undefined,
    externals: Readonly<Record<string, unknown>>,
    autoOut: AutoStruct | undefined,
  ) {
    super(returnType, externals, true);
    this.autoOut = autoOut;
  }
}

/**
 * An entry function: its inputs become parameters with `@builtin`/`@location` attributes (only
 * those the body reads), its output the return type with its attributes. With a shell, inputs
 * are given by `entryInput` and the output by the shell. Without one (an `AutoStruct` as the
 * only argument and as the return type), both are found while the body is generated.
 */
function entryFunction(
  ctx: ResolutionCtx,
  options: ResolveFunctionOptions,
  stage: ShaderStage,
): ir.FnDecl {
  const autoIn = options.argSchemas?.[0] instanceof AutoStruct ? options.argSchemas[0] : undefined;
  const autoOut = options.returnType instanceof AutoStruct ? options.returnType : undefined;
  const declaredReturnType =
    autoOut || options.returnType === undefined ? undefined : ctx.resolveType(options.returnType);
  const scope = new EntryScope(declaredReturnType, options.externalMap, autoOut);

  return ctx.withFnScope(scope, () => {
    const candidates: ir.ParamDecl[] = [];
    // The input struct is named like the parameter, a destructured one like the old generator did
    const inputHint =
      options.params[0]?.type === FuncParameterType.identifier ? options.params[0].name : '_arg_0';
    let propertyOfInput: (key: string) => ir.ExprNode | undefined = missingInput;

    if (options.entryInput) {
      const { dataSchema, positionalArgs } = options.entryInput;
      const positional = new Map<string, ir.ParamDecl>();
      const struct: ir.ParamDecl | undefined = dataSchema
        ? [ir.paramKind, ctx.resolveType(dataSchema), inputHint, []]
        : undefined;
      if (struct) {
        candidates.push(struct);
      }
      for (const { schemaKey, type } of positionalArgs) {
        const decl: ir.ParamDecl = [
          ir.paramKind,
          ctx.resolveType(type),
          schemaKey,
          ioAttributesOf(type),
        ];
        candidates.push(decl);
        positional.set(schemaKey, decl);
      }
      propertyOfInput = (key) => {
        const decl = positional.get(key);
        if (decl) {
          return decl;
        }
        const structType = struct && typing.structOf(struct[1]);
        const memberType = structType && typing.memberType(structType, key);
        return memberType === undefined
          ? undefined
          : [ir.memberKind, memberType, struct as ir.ParamDecl, key];
      };
    } else if (autoIn) {
      const decl: ir.ParamDecl = [ir.paramKind, autoIn.node, inputHint, []];
      candidates.push(decl);
      propertyOfInput = (key) => {
        const accessed = autoIn.accessProp(key);
        return accessed && [ir.memberKind, accessed.type, decl, accessed.prop];
      };
    }

    const first = options.params[0];
    if (first?.type === FuncParameterType.identifier) {
      scope.define(first.name, box(inputRouter(propertyOfInput)));
    } else if (first?.type === FuncParameterType.destructuredObject) {
      for (const { name, alias } of first.props) {
        scope.inputs.set(alias, () => {
          const node = propertyOfInput(name);
          if (node === undefined) {
            throw new WgslTypeError(`Property '${name}' is not an input of this entry function`);
          }
          return node;
        });
      }
    }

    const body = ctx.gen.blockInScope(options.body[1]);
    autoIn?.complete();

    let returnType = declaredReturnType;
    let returnAttributes: readonly ir.AttributeNode[] = [];
    if (returnType !== undefined) {
      if (options.returnType !== undefined && !typing.isStruct(returnType)) {
        returnAttributes = ioAttributesOf(options.returnType);
      }
    } else if (autoOut && scope.returnTypes.includes(autoOut.node)) {
      if (scope.returnTypes.some((t) => t !== autoOut.node)) {
        throw new Error(
          `Expected function to have a single return type, got [${scope.returnTypes.map(typeName).join(', ')}]. Cast explicitly to the desired type.`,
        );
      }
      returnType = autoOut.complete();
    } else {
      returnType = inferReturnType(ctx, scope);
      if (returnType !== ir.voidType && !typing.isStruct(returnType)) {
        returnAttributes = [[ir.locationKind, 0]];
      }
    }

    const params = referencedParams(body, candidates);
    const builtins = new Set<string>();
    for (const param of params) {
      for (const attr of param[3]) {
        if (typeof attr === 'object' && attr[0] === ir.builtinKind) {
          if (builtins.has(attr[1]))
            throw new WgslTypeError(`Duplicate input builtin '${attr[1]}'`);
          builtins.add(attr[1]);
        }
      }
    }
    if (
      stage === 'vertex' &&
      !typing
        .structOf(returnType)?.[2]
        .some(([, , attrs]) =>
          attrs.some(
            (a) => typeof a === 'object' && a[0] === ir.builtinKind && a[1] === 'position',
          ),
        )
    ) {
      throw new WgslTypeError('A vertex shader must output the position builtin.');
    }
    return [
      ir.fnKind,
      returnType,
      options.name,
      params,
      body,
      stageAttributes(stage, options.workgroupSize),
      returnAttributes,
    ];
  });
}

function missingInput(): undefined {
  return undefined;
}

/**
 * What the first parameter of an entry function stands for: not a value, but a set of inputs
 * read by property (`input.position`), each its own parameter or a member of the input struct.
 */
/** The entry input as a whole has no WGSL value, only its properties do */
const wholeInput = {
  toString: () => 'entry-input-router',
  [$resolve](): never {
    throw new WgslTypeError(
      'The entry function input cannot be used as a single WGSL value. Access its fields or destructure the input parameter instead.',
    );
  },
};

function inputRouter(propertyOf: (key: string) => ir.ExprNode | undefined): object {
  return new Proxy(wholeInput, {
    get(target, key) {
      const node = typeof key === 'string' ? propertyOf(key) : undefined;
      return node ? { [$ownSnippet]: node } : Reflect.get(target, key);
    },
  });
}

function stageAttributes(
  stage: ShaderStage,
  workgroupSize: readonly number[] | undefined,
): ir.AttributeNode[] {
  if (stage === 'vertex') {
    return [ir.vertex];
  }
  if (stage === 'fragment') {
    return [ir.fragment];
  }
  if (!workgroupSize) {
    throw new Error('Compute shaders must have a workgroup size');
  }
  return [
    ir.compute,
    [ir.workgroupSizeKind, workgroupSize[0] ?? 1, workgroupSize[1] ?? 1, workgroupSize[2] ?? 1],
  ];
}

/** The parameters among `params` that `body` refers to. Stops at module-scope declarations. */
function referencedParams(body: ir.BlockNode, params: readonly ir.ParamDecl[]): ir.ParamDecl[] {
  const unused = new Set<ir.IRNode>(params);
  const seen = new Set<ir.IRNode>();
  const visit = (node: ir.IRNode) => {
    if (!unused.size || typeof node !== 'object' || seen.has(node)) {
      return;
    }
    seen.add(node);
    if (node[0] === ir.paramKind) {
      unused.delete(node);
      return;
    }
    if (ir.isRoot(node) || ir.isType(node)) {
      return;
    }
    forEachChild(node, visit);
  };
  visit(body);
  return params.filter((param) => !unused.has(param));
}

/**
 * `return { ... }` in an entry function without a shell: each property is a member of the
 * output struct, a builtin or a varying whose type is that of the value. The value is the
 * struct constructed in member order.
 */
export function autoReturnValue(
  g: Generator,
  node: tinyest.ObjectExpression,
  autoOut: AutoStruct,
): ir.ExprNode {
  const ctx = g.ctx;
  const props: readonly tinyest.ObjectProperty[] = Array.isArray(node[1])
    ? node[1]
    : Object.entries(node[1]).map(([key, value]) => [key, value, false] as const);

  const values = new Map<string, ir.ExprNode>();
  for (const [rawKey, valueNode, computed] of props) {
    const key = computed ? String(knownKey(g, rawKey)) : rawKey;
    let accessed = autoOut.accessProp(key);
    let value: ir.ExprNode;
    if (accessed) {
      const type = accessed.type;
      value = g.after(values, () => g.typedExpression(valueNode, type));
    } else {
      value = g.after(values, () => {
        const generated = g.expression(valueNode);
        if (isUntyped(generated)) {
          throw new WgslTypeError(
            `Value '${stringifyNode(valueNode)}' of property '${key}' in object literal is of unknown type.`,
          );
        }
        return ctx.toNode(generated);
      });
      let type = value[1];
      if (scopeFlags(ctx, value) & IMPLICIT_PTR && typing.isPtr(type)) {
        type = typing.derefType(type);
      }
      type = typing.concretize(type);
      if (type === ir.unknownType) {
        throw new WgslTypeError(
          `Value '${stringifyNode(valueNode)}' of property '${key}' in object literal is of unknown type.`,
        );
      }
      value = convertNode(ctx, value, type);
      accessed = autoOut.provideProp(key, type);
    }
    if (values.has(accessed.prop)) {
      throw new WgslTypeError(`Duplicate object property key found: '${key}'.`);
    }
    values.set(accessed.prop, value);
  }

  const memberOrder = autoOut.complete()[2].map(([name]) => name);
  for (const prop of memberOrder) {
    if (!values.has(prop)) {
      throw new WgslTypeError(`Missing property ${prop} in object literal for ${String(autoOut)}`);
    }
  }
  return [ir.constructKind, autoOut.node, g.inMemberOrder(values, memberOrder)];
}

function knownKey(g: Generator, keyNode: tinyest.Expression): unknown {
  const known = knownValue(g.expression(keyNode));
  if (!known) {
    throw new WgslTypeError(
      `Computed property key '${stringifyNode(keyNode)}' must be known at generation time`,
    );
  }
  return known.value;
}

function scopeFlags(ctx: ResolutionCtx, node: ir.ExprNode): number {
  return ctx.fn ? ctx.fn.flags(node) : 0;
}
