import { FuncParameterType, NodeTypeCatalog as NODE } from 'tinyest';
import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { DEV } from '../../shared/env.ts';
import { $ownSnippet, $resolve } from '../../shared/symbols.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import type { AutoStruct } from '../../data/autoStruct.ts';
import { ioAttributesOf } from '../../core/function/ioSchema.ts';
import { stringifyNode } from '../../shared/diagnosticSource.ts';
import type { ResolutionCtx, ResolveFunctionOptions, ShaderStage } from '../../types.ts';
import { convertNode, isUntyped, knownValue } from '../../core/function/callArguments.ts';
import type { Generator } from './generator.ts';
import { FnScope, IMPLICIT_PTR } from './facts.ts';
import { typeName } from './typeName.ts';
import { inferReturnType } from './functions.ts';
import { box, type Value } from './value.ts';

// Work package `gen-fn`: entry points with their inputs and outputs. Only the entry function
// shells (`tgpu.vertexFn`, `tgpu.fragmentFn`, `tgpu.computeFn` and the automatic ones of a render
// pipeline) import this module and hand `entryFunction` to `createFnCore`, so a program that
// declares no entry point carries none of it.

/** The scope of an entry function. Without a shell, its outputs are found from its returns. */
class EntryScope extends FnScope {
  readonly autoOut: AutoStruct | undefined;
  readonly inputs = new Map<string, () => ir.ExprNode>();

  override lookup(id: string): Value | undefined {
    return super.lookup(id) ?? this.inputs.get(id)?.();
  }

  override autoReturn(g: Generator, node: tinyest.Expression): ir.ExprNode | undefined {
    return this.autoOut && typeof node === 'object' && node[0] === NODE.objectExpr
      ? autoReturnValue(g, node, this.autoOut)
      : undefined;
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
export function entryFunction(ctx: ResolutionCtx, options: ResolveFunctionOptions): ir.FnDecl {
  const stage = options.functionType as ShaderStage;
  const autoIn = autoStructOrUndefined(options.argSchemas?.[0]);
  const autoOut = autoStructOrUndefined(options.returnType);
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
      // WGSL rejects a return of another type than the output struct
      if (DEV) checkSingleReturnType(scope.returnTypes);
      returnType = autoOut.complete();
    } else {
      returnType = inferReturnType(ctx, scope);
      if (returnType !== ir.voidType && !typing.isStruct(returnType)) {
        returnAttributes = [[ir.locationKind, 0]];
      }
    }

    const params = referencedParams(body, candidates);
    // WGSL rejects both, these say what is wrong in the user's terms
    if (DEV) checkEntryIo(stage, params, returnType);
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

function checkSingleReturnType(returnTypes: readonly ir.TypeNode[]) {
  if (returnTypes.some((t) => t !== returnTypes[0])) {
    throw new Error(
      `Expected function to have a single return type, got [${returnTypes.map(typeName).join(', ')}]. Cast explicitly to the desired type.`,
    );
  }
}

function checkEntryIo(
  stage: ShaderStage,
  params: readonly ir.ParamDecl[],
  returnType: ir.TypeNode,
) {
  const builtins = new Set<string>();
  for (const param of params) {
    for (const attr of param[3]) {
      if (typeof attr === 'object' && attr[0] === ir.builtinKind) {
        if (builtins.has(attr[1])) throw new WgslTypeError(`Duplicate input builtin '${attr[1]}'`);
        builtins.add(attr[1]);
      }
    }
  }
  if (
    stage === 'vertex' &&
    !typing
      .structOf(returnType)?.[2]
      .some(([, , attrs]) =>
        attrs.some((a) => typeof a === 'object' && a[0] === ir.builtinKind && a[1] === 'position'),
      )
  ) {
    throw new WgslTypeError('A vertex shader must output the position builtin.');
  }
}

/** Without importing the class, which only automatic entry functions need */
function autoStructOrUndefined(schema: unknown): AutoStruct | undefined {
  return (schema as AutoStruct | undefined)?.type === 'auto-struct'
    ? (schema as AutoStruct)
    : undefined;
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

/** `workgroupSize` is given for compute shaders, `createFnCore` checks it */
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
  const [x, y, z] = workgroupSize as readonly number[];
  return [ir.compute, [ir.workgroupSizeKind, x ?? 1, y ?? 1, z ?? 1]];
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
function autoReturnValue(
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
