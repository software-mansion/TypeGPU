import { undecorate } from '../../data/dataTypes.ts';
import { isWgslArray, isWgslStruct, type BaseData } from '../../data/wgslTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import * as ir from '../../wgsir/index.ts';
import { vecOf } from '../../wgsir/typeNodes.ts';
import * as typing from '../../wgsir/typing.ts';

type Expr = ir.ExprNode;

function int(n: number): ir.LiteralNode {
  return [ir.literalKind, ir.abstractInt, n];
}

function fn(
  name: string,
  params: ir.ParamDecl[],
  body: ir.StmtNode[],
  result: ir.TypeNode = ir.voidType,
): ir.FnDecl {
  return [ir.fnKind, result, name, params, [ir.blockKind, body], [], []];
}

function call(callee: ir.FnDecl, args: Expr[]): ir.ExprStmtNode {
  return [ir.exprStmtKind, [ir.callKind, callee[1], callee, args]];
}

function index(value: Expr, i: Expr): ir.IndexNode {
  return [ir.indexKind, typing.indexType(value[1]) as ir.TypeNode, value, i];
}

function packHalves(x: Expr, y?: Expr): Expr {
  const floats: Expr = [
    ir.constructKind,
    vecOf(2, ir.f32),
    [
      [ir.constructKind, ir.f32, [x]],
      y ? [ir.constructKind, ir.f32, [y]] : [ir.literalKind, ir.abstractFloat, 0],
    ],
  ];
  return [ir.builtinCallKind, ir.u32, 'pack2x16float', [floats]];
}

function word(value: Expr): Expr {
  switch (value[1]) {
    case ir.u32:
      return value;
    case ir.bool:
      return [ir.constructKind, ir.u32, [value]];
    case ir.f16:
      return packHalves(value);
    case ir.i32:
    case ir.f32:
      return [ir.builtinCallKind, ir.u32, 'bitcast', [value]];
    default:
      throw new Error('Unsupported log component.');
  }
}

/** Word order is shared with the CPU codecs in deserializers.ts. */
function words(value: Expr): Expr[] {
  const type = value[1];
  if (typing.isVector(type)) {
    const components = Array.from(
      'xyzw'.slice(0, typing.componentCount(type)),
      (c): Expr => [ir.swizzleKind, type[1], value, c],
    );
    if (type[1] !== ir.f16) return components.map(word);
    const packed: Expr[] = [];
    for (let i = 0; i < components.length; i += 2) {
      packed.push(packHalves(components[i] as Expr, components[i + 1]));
    }
    return packed;
  }
  if (typing.isMatrix(type)) {
    const result: Expr[] = [];
    for (let i = 0; i < typing.matrixColumns(type); i++) {
      const column = index(value, int(i));
      for (let j = 0; j < typing.matrixRows(type); j++) {
        result.push(word(index(column, int(j))));
      }
      if (typing.matrixRows(type) === 3) result.push([ir.literalKind, ir.u32, 0]);
    }
    return result;
  }
  return [word(value)];
}

/** One set of reusable declarations for each resolved log buffer. */
export function createLogWriter(buffer: ir.GlobalVarDecl) {
  const block: ir.GlobalVarDecl = [
    ir.globalVarKind,
    ir.u32,
    'dataBlockIndex',
    undefined,
    [],
    'private',
    undefined,
  ];
  const cursor: ir.GlobalVarDecl = [
    ir.globalVarKind,
    ir.u32,
    'dataByteIndex',
    undefined,
    [],
    'private',
    undefined,
  ];
  const saved: ir.LetDecl = [ir.letKind, ir.u32, 'i', cursor];
  const next = fn(
    'nextByteIndex',
    [],
    [
      saved,
      [
        ir.assignKind,
        '=',
        cursor,
        [ir.binaryKind, ir.u32, '+', cursor, [ir.literalKind, ir.u32, 1]],
      ],
      [ir.returnKind, saved],
    ],
    ir.u32,
  );
  const entry = index(buffer, block);
  const dataType = typing.memberType(
    entry[1] as ir.StructTypeNode,
    'serializedData',
  ) as ir.ArrayTypeNode;
  const data: ir.MemberNode = [ir.memberKind, dataType, entry, 'serializedData'];
  const primitive = new Map<ir.TypeNode, ir.FnDecl>();

  function serializer(ctx: ResolutionCtx, schema: BaseData): ir.FnDecl {
    const type = ctx.resolveType(schema);
    const existing = primitive.get(type);
    if (existing) return existing;
    const arg: ir.ParamDecl = [ir.paramKind, type, 'arg', []];
    if (isWgslStruct(schema)) {
      const fields = Object.entries(schema.propTypes);
      const write = compound(
        ctx,
        fields.map(([, field]) => undecorate(field)),
        'compoundSerializer',
      );
      const members = fields.map(
        ([name], i): Expr => [ir.memberKind, (write[3][i] as ir.ParamDecl)[1], arg, name],
      );
      return fn('structSerializer', [arg], [call(write, members)]);
    }
    if (isWgslArray(schema)) {
      const element = serializer(ctx, undecorate(schema.elementType));
      const body = Array.from({ length: schema.elementCount }, (_, i) =>
        call(element, [index(arg, int(i))]),
      );
      return fn('arraySerializer', [arg], body);
    }
    const body = words(arg).map(
      (w): ir.StmtNode => [ir.assignKind, '=', index(data, [ir.callKind, ir.u32, next, []]), w],
    );
    const result = fn('serialize', [arg], body);
    primitive.set(type, result);
    return result;
  }

  function compound(ctx: ResolutionCtx, schemas: BaseData[], hint: string) {
    const params = schemas.map(
      (schema): ir.ParamDecl => [ir.paramKind, ctx.resolveType(schema), 'arg', []],
    );
    const body = schemas.map((schema, i) =>
      call(serializer(ctx, schema), [params[i] as ir.ParamDecl]),
    );
    return fn(hint, params, body);
  }

  return (
    ctx: ResolutionCtx,
    counter: ir.GlobalVarDecl,
    id: number,
    schemas: BaseData[],
    limit: number,
  ) => {
    const write = compound(ctx, schemas, 'logSerializer');
    const params = schemas.map(
      (schema): ir.ParamDecl => [ir.paramKind, ctx.resolveType(schema), 'arg', []],
    );
    const ptr: Expr = [
      ir.unaryKind,
      typing.pointerTo(counter[1], 'storage', 'read_write'),
      '&',
      counter,
    ];
    return fn('log', params, [
      [ir.assignKind, '=', block, [ir.builtinCallKind, ir.u32, 'atomicAdd', [ptr, int(1)]]],
      [
        ir.ifKind,
        [ir.binaryKind, ir.bool, '>=', block, int(limit)],
        [ir.blockKind, [[ir.returnKind, undefined]]],
        undefined,
      ],
      [ir.assignKind, '=', [ir.memberKind, ir.u32, entry, 'id'], int(id)],
      [ir.assignKind, '=', cursor, int(0)],
      call(write, params),
    ]);
  };
}
