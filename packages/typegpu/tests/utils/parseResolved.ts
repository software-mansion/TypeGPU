import { NodeTypeCatalog as NODE } from 'tinyest';
import { expect } from 'vitest';
import { tgpu, type TgpuFn } from 'typegpu';
import type { Origin } from '../../src/data/snippet.ts';
import { getFunctionMetadata } from '../../src/shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature, $internal } from '../../src/shared/symbols.ts';
import { convertNode } from '../../src/core/function/callArguments.ts';
import { Copy } from '../../src/tgsl/gen/construct.ts';
import { originOf } from '../../src/tgsl/gen/facts.ts';
import { isBox, undefinedBox, type Value } from '../../src/tgsl/gen/value.ts';
import * as ir from '../../src/wgsir/index.ts';
import type { ResolutionCtx } from '../../src/types.ts';

interface Inspected {
  readonly value: ir.ExprNode;
  readonly origin: Origin;
  readonly sideEffects: boolean;
}

type Fn = TgpuFn | (() => unknown);

const inspectName = '__inspectReturn__';

/**
 * Generates `cb` with each `return <expr>` of its own body (not of the functions it calls)
 * replaced by `return;`, and hands back `<expr>` as generated: converted to the shell's return
 * type when there is one, with the origin it had in the function. The return rules don't apply,
 * so expressions that can't be returned (references, textures) can be inspected too.
 */
function inspectReturn(cb: Fn): Inspected {
  const internal = (cb as { [$internal]?: { implementation?: unknown; inner?: unknown } })[
    $internal
  ];
  const impl = (internal?.implementation ?? internal?.inner ?? cb) as object;
  const meta = getFunctionMetadata(impl);
  if (!meta) {
    throw new Error('The inspected function has no metadata');
  }
  const shellReturn = (cb as { shell?: { returnType?: unknown } }).shell?.returnType;
  const returnType = shellReturn === undefined ? undefined : ir.nodeOf(shellReturn);

  let result: Inspected | undefined;
  const inspector = {
    [$gpuCallable](ctx: ResolutionCtx, [arg]: readonly Value[]): Value {
      if (result) {
        throw new Error('Cannot inspect multiple return values');
      }
      const copied = isBox(arg as Value) && (arg as { value: unknown }).value instanceof Copy;
      let value = ctx.toNode(arg as Value);
      if (returnType !== undefined && returnType !== ir.voidType) {
        value = convertNode(ctx, value, returnType);
      }
      result = {
        value,
        origin: copied ? 'runtime' : originOf(ctx.fn, value),
        sideEffects: ctx.gen.mayHaveSideEffects(value),
      };
      return undefinedBox;
    },
    [$gpuCallableStrictSignature]:
      returnType === undefined ? undefined : { argTypes: [returnType], returnType: ir.voidType },
  };

  const patched: unknown[][] = [];
  const visit = (node: unknown) => {
    if (!Array.isArray(node)) {
      if (typeof node === 'object' && node !== null) {
        Object.values(node).forEach(visit);
      }
      return;
    }
    if (node[0] === NODE.return && node.length === 2 && node[1] !== undefined) {
      patched.push(node);
    }
    node.forEach(visit);
  };
  visit(meta.ast.body);
  if (patched.length === 0) {
    throw new Error('Something must be returned to be inspected');
  }

  const externals = meta.externals;
  const originals = patched.map((node) => node[1]);
  for (const node of patched) {
    node[1] = [NODE.call, inspectName, [node[1]]];
  }
  meta.externals = () => ({ ...externals(), [inspectName]: inspector });
  try {
    tgpu.resolve([cb]);
  } finally {
    meta.externals = externals;
    patched.forEach((node, i) => {
      node[1] = originals[i];
    });
  }
  if (!result) {
    throw new Error('Something must be returned to be inspected');
  }
  return result;
}

/** Inspect only the requested function, never returns in its dependencies. */
export function returnedExpression(cb: Fn): ir.ExprNode {
  return inspectReturn(cb).value;
}

export function extractSnippetFromFn(cb: Fn) {
  const { value, origin } = inspectReturn(cb);
  return { value, dataType: value[1], origin };
}

export function expectSnippetOf(cb: () => unknown) {
  const { value, dataType, origin } = extractSnippetFromFn(cb);
  return expect([value, dataType, origin]);
}

export function expectDataTypeOf(cb: () => unknown) {
  return expect(returnedExpression(cb)[1]);
}

export function expectSideEffects(cb: () => unknown) {
  return expect(inspectReturn(cb).sideEffects);
}
