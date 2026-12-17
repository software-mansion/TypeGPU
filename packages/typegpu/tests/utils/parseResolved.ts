import { expect } from 'vitest';
import { tgpu, type TgpuFn } from 'typegpu';
import * as ir from '../../src/wgsir/index.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { originOf } from '../../src/tgsl/gen/facts.ts';
import { mayHaveSideEffects } from '../../src/tgsl/gen/sideEffects.ts';

/** Inspect only the requested function, never returns in its dependencies. */
export function returnedExpression(cb: TgpuFn | (() => unknown)): ir.ExprNode {
  let result: ir.ExprNode | undefined;
  tgpu.resolve([cb], {
    unstable_target: {
      languageKey: 'wgsl',
      flatten(module, state) {
        const fn = module.roots[0];
        if (fn?.[0] === ir.fnKind) {
          for (const statement of fn[4][1]) {
            if (typeof statement !== 'object' || statement[0] !== ir.returnKind) continue;
            if (result) throw new Error('Cannot inspect multiple return values');
            result = statement[1];
          }
        }
        return wgslTarget.flatten(module, state);
      },
    },
  });
  if (!result) throw new Error('Something must be returned to be inspected');
  return result;
}

export function extractSnippetFromFn(cb: TgpuFn | (() => unknown)) {
  const value = returnedExpression(cb);
  return { value, dataType: value[1], origin: originOf(undefined, value) };
}

export function expectSnippetOf(cb: () => unknown) {
  const { value, dataType, origin } = extractSnippetFromFn(cb);
  return expect([value, dataType, origin]);
}

export function expectDataTypeOf(cb: () => unknown) {
  return expect(returnedExpression(cb)[1]);
}

export function expectSideEffects(cb: () => unknown) {
  return expect(mayHaveSideEffects(returnedExpression(cb)));
}
