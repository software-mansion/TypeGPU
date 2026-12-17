import { expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule, assertValidNode } from '../../src/wgsir/meta.ts';
import * as b from './wgsir/build.ts';

function reject(...roots: ir.RootNode[]) {
  expect(() => assertValidModule(b.module(roots))).toThrow();
}

function rejectBody(...body: ir.StmtNode[]) {
  reject(b.fn(ir.voidType, 'f', [], body));
}

it('V01 A back edge is mistaken for a second visit to a valid node', () => {
  const members: ir.StructMemberNode[] = [];
  const s: ir.StructTypeNode = [ir.structKind, 'S', members];
  members.push(['self', s, []]);
  reject(s);
});

it('V02 Sparse lists bypass the required child category checks', () => {
  reject(b.fn(ir.voidType, 'f', Array<ir.ParamDecl>(1), []));
});

it('V03 The validator accepts a statement in a raw hole the printer cannot fill', () => {
  rejectBody([ir.rawStmtKind, 'wgsl', [b.ret()]]);
});

it('V04 An arbitrary interpolation sampling mode passes the data check', () => {
  expect(() => assertValidNode([ir.interpolateKind, 'flat', 42])).toThrow();
});

it('V05 A binding resolved from the side table bypasses numeric index validation', () => {
  const binding: ir.BindingAttributeNode = [ir.bindingKind, undefined];
  const resource: ir.GlobalVarDecl = [
    ir.globalVarKind,
    ir.sampler,
    's',
    undefined,
    [[ir.groupKind, 0], binding],
    'handle',
    undefined,
  ];
  expect(() =>
    assertValidModule(b.module([resource], [], new Map([[binding, Number.NaN]]))),
  ).toThrow();
});

it('V06 Scalar range checks accept an AbstractInt outside signed 64-bit range', () => {
  expect(() => assertValidNode(b.ai(2n ** 63n))).toThrow();
});

it('V07 Finite JS numbers outside the declared float range pass validation', () => {
  expect(() => assertValidNode(b.lit(ir.f16, 65536))).toThrow();
});

it('V08 A keyword is accepted verbatim as a struct member name', () => {
  reject(b.struct('S', [['if', ir.i32]]));
});

it('V09 Multiple members can declare the same name', () => {
  reject(
    b.struct('S', [
      ['x', ir.i32],
      ['x', ir.u32],
    ]),
  );
});

it('V10 A uniform pointer may claim read_write access that the printer discards', () => {
  reject([ir.aliasKind, [ir.ptrKind, 'uniform', ir.f32, 'read_write'], 'P']);
});

it('V11 Storage buffers accept the texture-only write access mode', () => {
  reject([
    ir.globalVarKind,
    ir.u32,
    'outData',
    undefined,
    [
      [ir.groupKind, 0],
      [ir.bindingKind, 0],
    ],
    'storage',
    'write',
  ]);
});

it('V12 Storage textures accept arbitrary strings as texel formats', () => {
  reject([ir.aliasKind, [ir.textureStorage2dKind, 'bogus', 'write'], 'T']);
});

it('V13 An expression can claim a different result type and erase the binding annotation', () => {
  const sum = b.bin(ir.bool, '+', b.i(1), b.i(2));
  reject(b.globalConst(ir.bool, 'flag', sum));
});

it('V14 The return type is unchecked against the enclosing function', () => {
  reject(b.fn(ir.bool, 'f', [], [b.ret(b.i(0))]));
});

it('V15 A declaration in a different function counts as an in-scope reference', () => {
  const x = b.letDecl(ir.i32, 'x', b.i(1));
  reject(b.fn(ir.voidType, 'a', [], [x]), b.fn(ir.i32, 'b', [], [b.ret(x)]));
});

it('V16 A local can be used before its declaration', () => {
  const x = b.letDecl(ir.i32, 'x', b.i(1));
  rejectBody(b.exprStmt(x), x);
});

it('V17 Break is accepted without a loop or switch', () => {
  rejectBody(ir.breakStmt);
});

it('V18 Break-if is accepted before the end of continuing', () => {
  rejectBody([ir.loopKind, b.block(), b.block([ir.breakIfKind, b.yes], b.exprStmt(b.i(0)))]);
});

it('V19 A return statement passes as a for-loop initializer', () => {
  rejectBody([ir.forKind, b.ret(), b.yes, undefined, b.block(ir.breakStmt)]);
});

it('V20 Switch permits multiple default selectors', () => {
  rejectBody([
    ir.switchKind,
    b.i(1),
    [
      [ir.caseClauseKind, true, [b.i(0)], b.block()],
      [ir.caseClauseKind, true, [], b.block()],
    ],
  ]);
});

it('V21 A swizzle beyond the vector width passes validation', () => {
  rejectBody(b.exprStmt(b.swizzle(ir.f32, b.construct(b.vec2f), 'w')));
});

it('V22 The address of a vector component is accepted as a pointer', () => {
  const v = b.varDecl(b.vec2f, 'v');
  const ptr: ir.PtrTypeNode = [ir.ptrKind, 'function', ir.f32, 'read_write'];
  rejectBody(v, b.letDecl(ptr, 'p', b.un(ptr, '&', b.swizzle(ir.f32, v, 'x'))));
});

it('V23 A floating-point index passes as an integer subscript', () => {
  rejectBody(b.exprStmt(b.index(ir.f32, b.construct(b.vec2f), b.f(0))));
});

it('V24 An assignment accepts a let declaration as its writable target', () => {
  const x = b.letDecl(ir.i32, 'x', b.i(1));
  rejectBody(x, b.assign('=', x, b.i(2)));
});

it('V25 Calls to a known function need not supply its parameters', () => {
  const callee = b.fn(ir.voidType, 'g', [b.param(ir.u32, 'n')], []);
  rejectBody(b.exprStmt(b.call(ir.voidType, callee)));
});

it('V26 A workgroup size expression can be boolean', () => {
  reject(b.fn(ir.voidType, 'f', [], [], [ir.compute, [ir.workgroupSizeKind, b.yes, 1, 1]]));
});

it('V27 Diagnostic directives can give conflicting severities for the same rule', () => {
  expect(() =>
    assertValidModule(
      b.module(
        [],
        [
          [ir.diagnosticKind, 'off', 'derivative_uniformity'],
          [ir.diagnosticKind, 'error', 'derivative_uniformity'],
        ],
      ),
    ),
  ).toThrow();
});

it('V28 An override-sized array can escape the workgroup address space', () => {
  const n: ir.OverrideDecl = [ir.overrideKind, ir.u32, 'n', b.u(2), []];
  reject(b.privateVar([ir.arrayKind, ir.u32, n], 'data'));
});

it('V29 A runtime array can precede another member in a struct', () => {
  reject(
    b.struct('S', [
      ['data', [ir.arrayKind, ir.u32, 0]],
      ['tail', ir.u32],
    ]),
  );
});

it('V30 Multiple stage attributes make entry-point classification ambiguous', () => {
  reject(
    b.fn(ir.voidType, 'f', [], [], [ir.compute, ir.fragment, [ir.workgroupSizeKind, 1, 1, 1]]),
  );
});
