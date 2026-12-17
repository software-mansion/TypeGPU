// A synthetic module shaped like the "Procedural" workload of the resolution benchmark
// (apps/resolution-time/procedural.ts at depth 7): a full binary tree of 255 functions whose leaves
// read uniforms and a storage grid, with repeated hints, math, swizzles, branches and loops.
import * as ir from '../../../src/wgsir/index.ts';
import {
  assign,
  bin,
  builtin,
  call,
  construct,
  exprStmt,
  f,
  fn,
  globalConst,
  i,
  index,
  letDecl,
  member,
  ret,
  struct,
  swizzle,
  u,
  varDecl,
  vec2f,
  vec3f,
} from './build.ts';

const vec2u = [ir.vec2Kind, ir.u32] as const;

export function proceduralModule(depth = 8): ir.Module {
  const cell = struct('Cell', [['col', vec3f]]);
  const grid = [ir.arrayKind, [ir.arrayKind, cell, 7], 7] as const;
  const group: ir.GroupAttributeNode = [ir.groupKind, undefined];
  const bindings = new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>([[group, 0]]);
  const resource = (
    type: ir.TypeNode,
    hint: string,
    space: 'uniform' | 'storage',
  ): ir.GlobalVarDecl => {
    const binding: ir.BindingAttributeNode = [ir.bindingKind, undefined];
    bindings.set(binding, bindings.size - 1);
    return [
      ir.globalVarKind,
      type,
      hint,
      undefined,
      [group, binding],
      space,
      space === 'storage' ? 'read' : undefined,
    ];
  };
  const offset = resource(vec2f, 'offset', 'uniform');
  const scale = resource(ir.f32, 'scale', 'uniform');
  const cells = resource(grid, 'grid', 'storage');
  const consts = Array.from({ length: 12 }, (_, k) =>
    globalConst(ir.f32, k % 3 === 0 ? 'weight' : `k${k}`, f(k / 8)),
  );
  const time: ir.ExternalValueNode = [ir.externalValueKind, ir.f32, 'time'];

  let counter = 0;
  const leaves: ((n: number) => ir.StmtNode[])[] = [
    // base
    () => {
      const v = varDecl(vec2f, 'v', construct(vec2f, [f(0.5), f(0.5)]));
      return [v, assign('+=', v, construct(vec2f, [f(0.1)]))];
    },
    // blend
    (n) => {
      const base = letDecl(vec3f, 'base', construct(vec3f, [f(0.2), f(0.4), f(0.8)]));
      const t = letDecl(
        ir.f32,
        't',
        builtin(ir.f32, 'fract', [bin(ir.f32, '*', time, consts[n % 12] as ir.GlobalConstDecl)]),
      );
      const blended = letDecl(
        vec3f,
        'blended',
        builtin(vec3f, 'mix', [base, construct(vec3f, [f(1), f(0.5), f(0.2)]), t]),
      );
      const luma = letDecl(
        ir.f32,
        '_luma',
        builtin(ir.f32, 'dot', [blended, construct(vec3f, [f(0.299), f(0.587), f(0.114)])]),
      );
      return [base, t, blended, luma];
    },
    // threshold
    () => {
      const tint = letDecl(vec3f, 'tint', construct(vec3f, [f(0.2), f(0.8), f(0.4)]));
      const v = letDecl(vec2f, 'v', swizzle(vec2f, tint, 'xy'));
      const len = letDecl(ir.f32, 'len', builtin(ir.f32, 'length', [v]));
      const edge = letDecl(ir.f32, 'edge', builtin(ir.f32, 'smoothstep', [f(0.2), f(0.8), len]));
      const result = letDecl(
        vec3f,
        '_result',
        construct(vec3f, [
          bin(ir.f32, '*', swizzle(ir.f32, tint, 'x'), edge),
          bin(ir.f32, '*', swizzle(ir.f32, tint, 'y'), edge),
          swizzle(ir.f32, tint, 'z'),
        ]),
      );
      return [tint, v, len, edge, result];
    },
    // filter
    () => {
      const xy = letDecl(vec2u, 'xy', construct(vec2u, [u(7), u(8)]));
      const result = varDecl(vec3f, '_result', construct(vec3f));
      const out: ir.StmtNode[] = [xy, result];
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          const row = index(
            [ir.arrayKind, cell, 7],
            cells,
            bin(ir.u32, '+', swizzle(ir.u32, xy, 'x'), u(dx + 1)),
          );
          const element = index(cell, row, bin(ir.u32, '+', swizzle(ir.u32, xy, 'y'), u(dy + 1)));
          out.push(assign('+=', result, member(vec3f, element, 'col')));
        }
      }
      return out;
    },
  ];

  const node = (level: number): ir.FnDecl => {
    const n = counter++;
    if (level === depth - 1) {
      const body = [
        ...(leaves[n % leaves.length] as (n: number) => ir.StmtNode[])(n),
        ...(leaves[(n + 2) % leaves.length] as (n: number) => ir.StmtNode[])(n),
      ];
      return fn(ir.voidType, ['baseFn', 'blendFn', 'thresholdFn', 'filterFn'][n % 4], [], body);
    }
    const left = node(level + 1);
    const right = node(level + 1);
    const kind = n % 3;
    const body: ir.StmtNode[] = [];
    if (kind === 0) {
      // wave
      const v = varDecl(vec2f, 'v', construct(vec2f, [f(0.3), f(0.7)]));
      body.push(
        v,
        assign(
          '=',
          v,
          construct(vec2f, [
            builtin(ir.f32, 'sin', [bin(ir.f32, '*', swizzle(ir.f32, v, 'x'), f(Math.PI))]),
            builtin(ir.f32, 'cos', [bin(ir.f32, '*', swizzle(ir.f32, v, 'y'), f(Math.PI))]),
          ]),
        ),
      );
      body.push(letDecl(ir.f32, '_energy', builtin(ir.f32, 'dot', [v, v])));
    } else if (kind === 1) {
      // acc
      const acc = varDecl(vec2f, 'acc', construct(vec2f));
      body.push(
        acc,
        assign(
          '=',
          acc,
          construct(vec2f, [
            bin(
              ir.f32,
              '+',
              swizzle(ir.f32, acc, 'x'),
              bin(ir.f32, '*', swizzle(ir.f32, offset, 'x'), scale),
            ),
            bin(
              ir.f32,
              '+',
              swizzle(ir.f32, acc, 'y'),
              bin(ir.f32, '*', swizzle(ir.f32, offset, 'y'), scale),
            ),
          ]),
        ),
      );
    } else {
      // rotate, with a branch and a loop
      const angle = letDecl(
        ir.f32,
        'angle',
        bin(ir.f32, '+', f(0), bin(ir.f32, '*', time, f(1.57))),
      );
      const v = varDecl(vec2f, 'v', construct(vec2f, [f(1), f(0)]));
      const c = letDecl(ir.f32, 'c', builtin(ir.f32, 'cos', [angle]));
      const s = letDecl(ir.f32, 's', builtin(ir.f32, 'sin', [angle]));
      const k = varDecl(ir.i32, 'i', i(0));
      body.push(angle, v, c, s, [
        ir.forKind,
        k,
        bin(ir.bool, '<', k, i(2)),
        [ir.incDecKind, '++', k],
        [
          ir.blockKind,
          [
            [
              ir.ifKind,
              bin(ir.bool, '>', c, s),
              [
                ir.blockKind,
                [
                  assign(
                    '=',
                    v,
                    construct(vec2f, [
                      bin(
                        ir.f32,
                        '-',
                        bin(ir.f32, '*', swizzle(ir.f32, v, 'x'), c),
                        bin(ir.f32, '*', swizzle(ir.f32, v, 'y'), s),
                      ),
                      bin(
                        ir.f32,
                        '+',
                        bin(ir.f32, '*', swizzle(ir.f32, v, 'x'), s),
                        bin(ir.f32, '*', swizzle(ir.f32, v, 'y'), c),
                      ),
                    ]),
                  ),
                ],
              ],
              undefined,
            ],
          ],
        ],
      ]);
    }
    // Every function also does what a leaf does, so that the module is about as large as the
    // WGSL of the real workload
    body.push(...(leaves[n % leaves.length] as (n: number) => ir.StmtNode[])(n));
    body.push(...(leaves[(n + 1) % leaves.length] as (n: number) => ir.StmtNode[])(n));
    body.push(exprStmt(call(ir.voidType, left)), exprStmt(call(ir.voidType, right)));
    return fn(ir.voidType, ['waveFn', 'accFn', 'rotateFn'][kind], [], body);
  };

  const tree = node(0);
  const main = fn(
    ir.voidType,
    'main',
    [],
    [exprStmt(call(ir.voidType, tree)), ret()],
    [ir.compute, [ir.workgroupSizeKind, 1, 1, 1]],
  );
  const prelude: ir.RawDecl = [
    ir.rawDeclKind,
    ir.voidType,
    undefined,
    'wgsl',
    ['var<private> time: f32;'],
  ];
  return { directives: [], roots: [prelude, main], bindings };
}
