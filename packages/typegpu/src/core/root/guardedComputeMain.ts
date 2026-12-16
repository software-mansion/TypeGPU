import { builtin } from '../../builtin.ts';
import { attributesOf, typeNodeOf } from '../../data/wgsirNode.ts';
import type { v3u } from '../../data/wgslTypes.ts';
import * as wgsir from '../../wgsir/index.ts';
import { irImplementation } from '../function/irImplementation.ts';
import { computeFn, type TgpuComputeFn } from '../function/tgpuComputeFn.ts';

/**
 * The entry function of a guarded compute pipeline, which skips the invocations outside of
 * the requested size and passes the coordinates of the rest to the user's callback:
 *
 * ```wgsl
 * @compute @workgroup_size(8, 8, 4) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
 *   if (any(id >= sizeUniform)) {
 *     return;
 *   }
 *   wrappedCallback(id.x, id.y, id.z);
 * }
 * ```
 */
export function createGuardedComputeMain(
  workgroupSize: v3u,
  sizeUniform: unknown,
  wrappedCallback: unknown,
): TgpuComputeFn<{ id: typeof builtin.globalInvocationId }> {
  const mainCompute = computeFn({
    workgroupSize,
    in: { id: builtin.globalInvocationId },
  })(
    irImplementation((ctx, { nameHint }) => {
      const idType = builtin.globalInvocationId;
      const id: wgsir.ParamDecl = [
        wgsir.paramKind,
        typeNodeOf(idType),
        'id',
        attributesOf(idType),
      ];
      const size = ctx.resolve(sizeUniform).value as wgsir.Expr;
      const callback = ctx.resolve(wrappedCallback).value as wgsir.FnDecl;
      const component = (c: string): wgsir.SwizzleNode => [wgsir.swizzleKind, wgsir.u32, id, c];

      return [
        wgsir.fnKind,
        wgsir.voidType,
        nameHint,
        [id],
        [
          wgsir.blockKind,
          [
            [
              wgsir.ifKind,
              [
                wgsir.builtinCallKind,
                wgsir.bool,
                'any',
                // Bare, because that's how this condition was always spelled
                [[wgsir.binaryKind, [wgsir.vec3Kind, wgsir.bool], '>=', id, size, true]],
              ],
              [wgsir.blockKind, [[wgsir.returnKind, undefined]]],
              undefined,
            ],
            [
              wgsir.callKind,
              wgsir.voidType,
              callback,
              [component('x'), component('y'), component('z')],
            ],
          ],
        ],
        [wgsir.compute, [wgsir.workgroupSizeKind, workgroupSize.x, workgroupSize.y, workgroupSize.z]],
        [],
      ];
    }),
  );
  // Named explicitly, the library isn't always processed by unplugin-typegpu (which used to
  // name it after the variable)
  return mainCompute.$name('mainCompute');
}
