import { isUnstruct, undecorate } from '../data/dataTypes.ts';
import { rsnip, type Snippet } from '../data/snippet.ts';
import { typeNodeOf } from '../data/wgsirNode.ts';
import { isWgslStruct } from '../data/wgslTypes.ts';
import { invariant } from '../errors.ts';
import { getResolutionCtx } from '../execMode.ts';
import type { ResolutionCtx } from '../types.ts';
import * as wgsir from '../wgsir/index.ts';
import { exprOf } from './irBuilders.ts';

/**
 * This function is separate from `accessProp` to avoid a circular dependency.
 */
export function accessStructProp(target: Snippet, propName: string) {
  invariant(
    isWgslStruct(target.dataType) || isUnstruct(target.dataType),
    'Expected snippet type to be struct/unstruct.',
  );
  let propType = target.dataType.propTypes[propName];
  if (!propType) {
    return undefined;
  }
  propType = undecorate(propType);

  const ctx = getResolutionCtx() as ResolutionCtx;
  return rsnip(
    [wgsir.memberKind, typeNodeOf(propType), exprOf(ctx, target), propName],
    propType,
    /* origin */ target.origin,
    target.possibleSideEffects,
  );
}
