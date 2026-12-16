import { builtin } from '../builtin.ts';
import { irImplementation } from '../core/function/irImplementation.ts';
import { vertexFn } from '../core/function/tgpuVertexFn.ts';
import { vec2f } from '../data/vector.ts';
import { attributesOf, typeNodeOf } from '../data/wgsirNode.ts';
import * as wgsir from '../wgsir/index.ts';

const vec2fType: wgsir.VectorTypeNode = [wgsir.vec2Kind, wgsir.f32];
const vec4fType: wgsir.VectorTypeNode = [wgsir.vec4Kind, wgsir.f32];

function int(value: number): wgsir.LiteralNode {
  return [wgsir.literalKind, wgsir.abstractInt, value];
}

/** `array<vec2f, 3>(vec2f(x0, y0), ...)` */
function points(name: string, coords: readonly [number, number][]): wgsir.ConstDecl {
  const type: wgsir.ArrayTypeNode = [wgsir.arrayKind, vec2fType, coords.length];
  const elements = coords.map(
    ([x, y]): wgsir.ConstructNode => [wgsir.constructKind, vec2fType, [int(x), int(y)]],
  );
  return [wgsir.constKind, type, name, [wgsir.constructKind, type, elements]];
}

/**
 * A vertex function that defines a single full-screen triangle out
 * of three points.
 *
 * @example
 * ```ts
 * import { common } from 'typegpu';
 *
 * const pipeline = root.createRenderPipeline({
 *   vertex: common.fullScreenTriangle,
 *   fragment: yourFragmentShader,
 * });
 *
 * pipeline.draw(3);
 * ```
 */
export const fullScreenTriangle = vertexFn({
  in: { vertexIndex: builtin.vertexIndex },
  out: { pos: builtin.position, uv: vec2f },
})(
  // Built as IR, since the library can't use 'use gpu' functions. In WGSL:
  // const pos = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  // const uv = array<vec2f, 3>(vec2f(0, 1), vec2f(2, 1), vec2f(0, -1));
  //
  // return Out(vec4f(pos[vertexIndex], 0, 1), uv[vertexIndex]);
  irImplementation((ctx, { nameHint, returnType }) => {
    const indexType = builtin.vertexIndex;
    const vertexIndex: wgsir.ParamDecl = [
      wgsir.paramKind,
      typeNodeOf(indexType),
      'vertexIndex',
      attributesOf(indexType),
    ];
    const pos = points('pos', [
      [-1, -1],
      [3, -1],
      [-1, 3],
    ]);
    const uv = points('uv', [
      [0, 1],
      [2, 1],
      [0, -1],
    ]);
    const Out = ctx.resolve(returnType).value as wgsir.StructTypeNode;
    const at = (array: wgsir.ConstDecl): wgsir.IndexNode => [
      wgsir.indexKind,
      vec2fType,
      array,
      vertexIndex,
    ];

    const result: wgsir.ConstructNode = [
      wgsir.constructKind,
      Out,
      [[wgsir.constructKind, vec4fType, [at(pos), int(0), int(1)]], at(uv)],
    ];
    return [
      wgsir.fnKind,
      Out,
      nameHint,
      [vertexIndex],
      [wgsir.blockKind, [pos, uv, wgsir.blankLineStmt, [wgsir.returnKind, result]]],
      [wgsir.vertex],
      [],
    ];
  }),
).$name('fullScreenTriangle');
