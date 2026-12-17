import { FuncParameterType } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import type { ResolutionCtx, ResolveFunctionOptions } from '../../types.ts';
import { FnScope } from './facts.ts';
import { notPorted } from './value.ts';

// Work package `gen-fn`: function declarations, parameters, return types, shell-less functions,
// entry points with their inputs and outputs. Ported: a `normal` function with a shell (declared
// parameter and return types) and identifier parameters.

/**
 * The declaration node of a function implemented in JavaScript. The caller (`fnCore`) memoizes
 * it through `ctx.resolve`, so this runs once per item and slot values.
 */
export function generateFunction(ctx: ResolutionCtx, options: ResolveFunctionOptions): ir.FnDecl {
  if (options.functionType !== 'normal') {
    return notPorted('gen-fn', `${options.functionType} entry points`);
  }
  if (options.returnType === undefined) {
    return notPorted('gen-fn', 'return type inference (shell-less functions)');
  }
  const returnType = ctx.resolveType(options.returnType);
  const scope = new FnScope(returnType, options.externalMap);

  const params: ir.ParamDecl[] = [];
  options.params.forEach((param, i) => {
    if (param.type !== FuncParameterType.identifier) {
      return notPorted('gen-fn', 'destructured parameters');
    }
    const type = options.argTypes[i];
    if (type === undefined || type === ir.voidType) {
      return notPorted('gen-fn', 'omitted arguments and default values');
    }
    const decl: ir.ParamDecl = [ir.paramKind, type, param.name, []];
    params.push(decl);
    scope.define(param.name, decl);
  });

  const body = ctx.withFnScope(scope, () => ctx.gen.blockInScope(options.body[1]));
  return [ir.fnKind, returnType, options.name, params, body, [], []];
}
