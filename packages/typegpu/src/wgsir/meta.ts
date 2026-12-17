import * as ir from './index.ts';
import type { IRNode, Module, Node } from './index.ts';
import { sources } from './source.ts';
import { isOpenStruct } from './typeNodes.ts';
import * as typing from './typing.ts';
import { templateEnumerants, validateIdentifier, validateProp } from '../nameUtils.ts';

type IR = typeof ir;
type KindName = {
  [K in keyof IR]: K extends `TAG_${string}` ? never : IR[K] extends number ? K : never;
}[keyof IR];
/** Every kind exported by `index.ts`. A new kind without an entry in `LAYOUT` is a type error. */
export type Kind = IR[KindName];

/**
 * The layout of every kind: one character per tuple position after the kind.
 *
 * - `_` data that isn't a node (strings, numbers, booleans, bigints, `undefined`)
 * - lowercase: one child node. `undefined` is skipped, so optional slots need no special case.
 *   `t` type, `e` expression, `o` optional expression, `s` statement, `p` optional statement,
 *   `b` block, `q` optional block, `i` block, `if` or nothing (an else branch), `c` callee,
 *   `d` root declaration, `v` a number or an expression (only the expression is a child).
 * - uppercase: a list of child nodes. `E` expressions, `S` statements, `A` attributes,
 *   `P` parameters, `K` case clauses, `R` raw parts (strings are skipped),
 *   `M` struct members (`[name, type, attributes]`, the type and attributes are children).
 *
 * Bare-number kinds have an empty layout. Walkers only look at the case of a character, and at
 * `_`, `v`, `R` and `M`. The rest is for the validator.
 */
export const LAYOUT = {
  [ir.abstractInt]: '',
  [ir.abstractFloat]: '',
  [ir.f32]: '',
  [ir.i32]: '',
  [ir.u32]: '',
  [ir.f16]: '',
  [ir.bool]: '',
  [ir.voidType]: '',
  [ir.unknownType]: '',
  [ir.unresolvedType]: '',
  [ir.vec2Kind]: 't',
  [ir.vec3Kind]: 't',
  [ir.vec4Kind]: 't',
  [ir.mat2x2Kind]: 't',
  [ir.mat2x3Kind]: 't',
  [ir.mat2x4Kind]: 't',
  [ir.mat3x2Kind]: 't',
  [ir.mat3x3Kind]: 't',
  [ir.mat3x4Kind]: 't',
  [ir.mat4x2Kind]: 't',
  [ir.mat4x3Kind]: 't',
  [ir.mat4x4Kind]: 't',
  [ir.structKind]: '_M',
  [ir.arrayKind]: 'tv',
  [ir.atomicKind]: 't',
  [ir.ptrKind]: '_t_',
  [ir.externalNameKind]: '_',
  [ir.intrinsicTypeKind]: 't',
  [ir.bufferKind]: 'v',
  [ir.texture1dKind]: 't',
  [ir.texture2dKind]: 't',
  [ir.texture2dArrayKind]: 't',
  [ir.texture3dKind]: 't',
  [ir.textureCubeKind]: 't',
  [ir.textureCubeArrayKind]: 't',
  [ir.textureMultisampled2dKind]: 't',
  [ir.textureDepth2d]: '',
  [ir.textureDepth2dArray]: '',
  [ir.textureDepthCube]: '',
  [ir.textureDepthCubeArray]: '',
  [ir.textureDepthMultisampled2d]: '',
  [ir.textureExternal]: '',
  [ir.textureStorage1dKind]: '__',
  [ir.textureStorage2dKind]: '__',
  [ir.textureStorage2dArrayKind]: '__',
  [ir.textureStorage3dKind]: '__',
  [ir.sampler]: '',
  [ir.samplerComparison]: '',

  [ir.alignKind]: 'v',
  [ir.sizeKind]: 'v',
  [ir.locationKind]: 'v',
  [ir.interpolateKind]: '__',
  [ir.builtinKind]: '_',
  [ir.invariant]: '',
  [ir.groupKind]: 'v',
  [ir.bindingKind]: 'v',
  [ir.idKind]: 'v',
  [ir.blendSrcKind]: 'v',
  [ir.subgroupSizeKind]: 'v',
  [ir.workgroupSizeKind]: 'vvv',
  [ir.diagnosticKind]: '__',
  [ir.mustUse]: '',
  [ir.vertex]: '',
  [ir.fragment]: '',
  [ir.compute]: '',

  [ir.literalKind]: 't_',
  [ir.constructKind]: 'tE',
  [ir.unaryKind]: 't_e',
  [ir.binaryKind]: 't_ee',
  [ir.callKind]: 'tcE',
  [ir.builtinCallKind]: 't_E',
  [ir.memberKind]: 'te_',
  [ir.swizzleKind]: 'te_',
  [ir.indexKind]: 'tee',
  [ir.rawExprKind]: 't_R__',
  [ir.externalValueKind]: 't_',
  [ir.paramKind]: 't_A',
  [ir.overrideKind]: 't_oA',
  [ir.globalVarKind]: 't_oA__',
  [ir.globalConstKind]: 't_e',
  [ir.letKind]: 't_e',
  [ir.varKind]: 't_o',
  [ir.constKind]: 't_e',

  [ir.blockKind]: 'SA',
  [ir.assignKind]: '_ee',
  [ir.incDecKind]: '_e',
  [ir.ifKind]: 'ebi',
  [ir.switchKind]: 'eKA',
  [ir.loopKind]: 'bq',
  [ir.forKind]: 'popb',
  [ir.whileKind]: 'eb',
  [ir.breakStmt]: '',
  [ir.breakIfKind]: 'e',
  [ir.continueStmt]: '',
  [ir.returnKind]: 'o',
  [ir.discardStmt]: '',
  [ir.exprStmtKind]: 'e',
  [ir.constAssertKind]: 'e',
  [ir.attributedStmtKind]: 'As',
  [ir.commentKind]: '_',
  [ir.useKind]: 'd',
  [ir.rawStmtKind]: '_R',
  [ir.caseClauseKind]: '_Eb',

  [ir.fnKind]: 't_PbAA',
  [ir.rawDeclKind]: 't__R',
  [ir.aliasKind]: 't_',
  [ir.enableKind]: '_',
  [ir.requiresKind]: '_',
  [ir.rawSelf]: '',
} satisfies Record<Kind, string> as Record<number, string | undefined>;

// Character codes of the layout characters that walkers look at
const DATA = 95; // '_'
const VALUE = 118; // 'v'
const RAW = 82; // 'R'
const MEMBERS = 77; // 'M'

function layoutOf(kind: number): string {
  const layout = LAYOUT[kind];
  if (layout === undefined) {
    throw new Error(`Unknown IR kind ${kind}`);
  }
  return layout;
}

/** Calls `visit` on every child node, in tuple order (which is evaluation order). */
export function forEachChild(node: IRNode, visit: (child: Node) => void): void {
  if (typeof node === 'number') {
    return;
  }
  const layout = layoutOf(node[0]);
  for (let i = 0; i < layout.length; i++) {
    const code = layout.charCodeAt(i);
    const value = node[i + 1];
    if (code === DATA || value === undefined || (code === VALUE && typeof value !== 'object')) {
      continue;
    }
    if (code > DATA) {
      visit(value as Node);
    } else if (code === MEMBERS) {
      for (const [, type, attributes] of value as ir.StructMemberNode[]) {
        visit(type);
        for (const attribute of attributes) {
          visit(attribute);
        }
      }
    } else {
      for (const child of value as (Node | string)[]) {
        if (code !== RAW || typeof child !== 'string') {
          visit(child as Node);
        }
      }
    }
  }
}

function mapList(code: number, list: readonly unknown[], map: (child: Node) => Node) {
  let copy: unknown[] | undefined;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    let next: unknown;
    if (code === MEMBERS) {
      const [name, type, attributes] = item as ir.StructMemberNode;
      const nextType = map(type);
      const nextAttributes = mapList(0, attributes, map);
      next =
        nextType === type && nextAttributes === attributes
          ? item
          : [name, nextType, nextAttributes];
    } else {
      next = code === RAW && typeof item === 'string' ? item : map(item as Node);
    }
    if (next !== item) {
      copy ??= list.slice();
      copy[i] = next;
    }
  }
  return copy ?? list;
}

/**
 * Returns `node` with every child replaced by `map(child)`. Copy on write: when `map` returns
 * every child unchanged, so is the node. A copy keeps the source reference of the original.
 */
export function mapChildren<T extends Node>(node: T, map: (child: Node) => Node): T {
  if (typeof node === 'number') {
    return node;
  }
  const tuple = node as readonly unknown[] as readonly [number, ...unknown[]];
  const layout = layoutOf(tuple[0]);
  let copy: unknown[] | undefined;
  for (let i = 0; i < layout.length; i++) {
    const code = layout.charCodeAt(i);
    const value = tuple[i + 1];
    if (code === DATA || value === undefined || (code === VALUE && typeof value !== 'object')) {
      continue;
    }
    const next = code > DATA ? map(value as Node) : mapList(code, value as readonly unknown[], map);
    if (next !== value) {
      copy ??= tuple.slice();
      copy[i + 1] = next;
    }
  }
  if (copy === undefined) {
    return node;
  }
  const source = sources.get(tuple);
  if (source !== undefined) {
    sources.set(copy, source);
  }
  return copy as unknown as T;
}

// ---------------------------------------------------------------------------------------------
// Validation, for tests and DEV
//
// Two levels. `assertValidNode` checks structure: kinds, slot categories, data, cycles,
// generation-only nodes, and the rules a node can check on its own (one default per switch,
// struct member names, the access mode of a pointer). It's cheap and works on any node.
// `assertValidModule` checks a finished module on top of that: scope, types, control flow
// placement and module rules. Nothing on a production path calls either, so bundlers drop them
// with the type rules they use.
// ---------------------------------------------------------------------------------------------

type Category = readonly [description: string, check: (node: IRNode) => boolean];

const expr: Category = ['an expression', ir.isExpr];
const stmt: Category = ['a statement', ir.isStmt];
const block: Category = ['a block', (n) => ir.kindOf(n) === ir.blockKind];
const attribute: Category = ['an attribute', ir.isAttribute];

const categories: Record<string, Category> = {
  t: ['a type', ir.isType],
  e: expr,
  o: expr,
  v: expr,
  E: expr,
  s: stmt,
  p: stmt,
  S: stmt,
  b: block,
  q: block,
  a: attribute,
  A: attribute,
  i: ['a block or an if', (n) => ir.kindOf(n) === ir.blockKind || ir.kindOf(n) === ir.ifKind],
  c: [
    'a function, raw declaration or external name',
    (n) =>
      ir.kindOf(n) === ir.fnKind ||
      ir.kindOf(n) === ir.rawDeclKind ||
      ir.kindOf(n) === ir.externalNameKind,
  ],
  d: ['a root declaration', ir.isRoot],
  P: ['a parameter', (n) => ir.kindOf(n) === ir.paramKind],
  K: ['a case clause', (n) => ir.kindOf(n) === ir.caseClauseKind],
};
const OPTIONAL = 'opqi';

const unaryOps = new Set(['-', '!', '~', '*', '&']);
const binaryOps = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  '&&',
  '||',
  '&',
  '|',
  '^',
  '<<',
  '>>',
]);
const assignOps = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const addressSpaces = new Set([
  'private',
  'workgroup',
  'uniform',
  'storage',
  'handle',
  'immediate',
]);
const accessModes = new Set(['read', 'write', 'read_write']);
const severities = new Set(['error', 'warning', 'info', 'off']);
const languages = new Set(['wgsl', 'glsl']);
const interpolationTypes = new Set(['perspective', 'linear', 'flat']);
const interpolationSamplings = new Set(['center', 'centroid', 'sample', 'first', 'either']);
// Statements allowed in the header of a `for` (`for_init` and `for_update`)
const forInitKinds = new Set([
  ir.letKind,
  ir.varKind,
  ir.constKind,
  ir.assignKind,
  ir.incDecKind,
  ir.exprStmtKind,
  ir.rawStmtKind,
]);
const forUpdateKinds = new Set([ir.assignKind, ir.incDecKind, ir.exprStmtKind, ir.rawStmtKind]);
const attributedKinds = new Set([
  ir.blockKind,
  ir.ifKind,
  ir.switchKind,
  ir.loopKind,
  ir.forKind,
  ir.whileKind,
]);

/**
 * The largest finite f32 and f16. Above them an implementation may round a literal to infinity
 * (WGSL 15.7.3), which is an overflow. Literals rather than expressions, so bundlers can drop them.
 */
const F32_LIMIT = 3.4028234663852886e38;
const F16_LIMIT = 65504;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;

function isNodeLike(value: unknown): value is IRNode {
  return (
    (typeof value === 'number' && LAYOUT[value] !== undefined) ||
    (Array.isArray(value) && typeof value[0] === 'number' && LAYOUT[value[0]] !== undefined)
  );
}

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isTexelFormat(format: unknown): boolean {
  return (
    typeof format === 'string' &&
    templateEnumerants.has(format) &&
    !addressSpaces.has(format) &&
    !accessModes.has(format) &&
    format !== 'function'
  );
}

/** The access modes WGSL allows for each address space, the first one is the default. */
function accessModesOf(space: string): readonly string[] {
  return space === 'storage'
    ? ['read', 'read_write']
    : space === 'uniform' || space === 'immediate'
      ? ['read']
      : space === 'handle'
        ? []
        : ['read_write'];
}

/** Checks of data slots that the layout alone doesn't express. Returns an error or undefined. */
function checkData(node: readonly unknown[]): string | undefined {
  const kind = node[0] as number;
  if (ir.isDecl(node as IRNode) && node[2] !== undefined && typeof node[2] !== 'string') {
    return 'the name hint must be a string or undefined';
  }
  switch (kind) {
    case ir.literalKind: {
      const [, type, value] = node;
      if (type === ir.bool) {
        return typeof value === 'boolean' ? undefined : 'a bool literal must hold a boolean';
      }
      if (type === ir.abstractInt) {
        if (typeof value === 'bigint') {
          if (value < I64_MIN || value > I64_MAX) return 'an abstract int must fit in 64 bits';
          return Number.isSafeInteger(Number(value)) && BigInt(Number(value)) === value
            ? 'an abstract int in the safe integer range must be a number'
            : undefined;
        }
        return Number.isSafeInteger(value) ? undefined : 'an abstract int must be an integer';
      }
      if (type === ir.i32 || type === ir.u32) {
        const min = type === ir.i32 ? -(2 ** 31) : 0;
        const max = type === ir.i32 ? 2 ** 31 - 1 : 2 ** 32 - 1;
        return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
          ? undefined
          : `not a ${type === ir.i32 ? 'i32' : 'u32'} value`;
      }
      if (type === ir.f32 || type === ir.f16 || type === ir.abstractFloat) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          return 'a float literal must be a finite number';
        }
        const limit = type === ir.f32 ? F32_LIMIT : type === ir.f16 ? F16_LIMIT : Infinity;
        return Math.abs(value) <= limit
          ? undefined
          : `${value} is out of the range of ${type === ir.f32 ? 'f32' : 'f16'}`;
      }
      return 'a literal must have a scalar type';
    }
    case ir.unaryKind:
      return unaryOps.has(node[2] as string) ? undefined : `unknown unary operator ${node[2]}`;
    case ir.binaryKind:
      return binaryOps.has(node[2] as string) ? undefined : `unknown binary operator ${node[2]}`;
    case ir.assignKind:
      return assignOps.has(node[1] as string)
        ? undefined
        : `unknown assignment operator ${node[1]}`;
    case ir.incDecKind:
      return node[1] === '++' || node[1] === '--' ? undefined : `unknown operator ${node[1]}`;
    case ir.memberKind:
      return typeof node[3] === 'string' && validateIdentifier(node[3]).success
        ? undefined
        : `invalid member name ${String(node[3])}`;
    case ir.builtinCallKind:
    case ir.externalValueKind:
    case ir.externalNameKind:
    case ir.builtinKind:
    case ir.commentKind:
    case ir.enableKind:
    case ir.requiresKind: {
      const value =
        kind === ir.externalNameKind ||
        kind === ir.builtinKind ||
        kind === ir.commentKind ||
        kind === ir.enableKind ||
        kind === ir.requiresKind
          ? node[1]
          : node[2];
      return typeof value === 'string' && value !== '' ? undefined : 'expected a name';
    }
    case ir.swizzleKind:
      return /^([xyzw]{1,4}|[rgba]{1,4})$/.test(node[3] as string)
        ? undefined
        : `invalid swizzle ${node[3]}`;
    case ir.rawExprKind:
    case ir.rawStmtKind:
    case ir.rawDeclKind: {
      const language = node[kind === ir.rawStmtKind ? 1 : kind === ir.rawExprKind ? 2 : 3];
      if (kind === ir.rawExprKind && (node[4] !== undefined || node[5] !== undefined)) {
        const space = node[4] as string;
        if (
          (!addressSpaces.has(space) && space !== 'function') ||
          !accessModesOf(space).includes(node[5] as string)
        ) {
          return 'invalid address space or access mode for a raw reference';
        }
      }
      return languages.has(language as string) ? undefined : `unknown language ${language}`;
    }
    case ir.globalVarKind: {
      const [, , , , , addressSpace, access] = node;
      if (!addressSpaces.has(addressSpace as string)) {
        return `invalid address space ${addressSpace}`;
      }
      if (addressSpace !== 'storage') {
        return access === undefined
          ? undefined
          : 'the access mode must be given exactly for the storage address space';
      }
      return access === 'read' || access === 'read_write'
        ? undefined
        : `the access mode must be given exactly for the storage address space, as read or read_write, not ${access}`;
    }
    case ir.ptrKind: {
      const space = node[1] as string;
      if (!addressSpaces.has(space) && space !== 'function') {
        return `invalid address space ${space}`;
      }
      const modes = accessModesOf(space);
      if (modes.length === 0) return 'a pointer cannot point into the handle address space';
      return modes.includes(node[3] as string)
        ? undefined
        : `a pointer into ${space} memory has access ${modes.join(' or ')}, not ${String(node[3])}`;
    }
    case ir.textureStorage1dKind:
    case ir.textureStorage2dKind:
    case ir.textureStorage2dArrayKind:
    case ir.textureStorage3dKind:
      if (!isTexelFormat(node[1])) return `unknown texel format ${String(node[1])}`;
      return accessModes.has(node[2] as string) ? undefined : 'expected an access mode';
    case ir.diagnosticKind:
      return severities.has(node[1] as string) && typeof node[2] === 'string' && node[2] !== ''
        ? undefined
        : 'expected a severity and a rule name';
    case ir.interpolateKind: {
      const [, type, sampling] = node as readonly [number, string, string | undefined];
      if (!interpolationTypes.has(type)) return `invalid interpolation type ${type}`;
      if (sampling === undefined) return undefined;
      if (!interpolationSamplings.has(sampling))
        return `invalid interpolation sampling ${sampling}`;
      return (type === 'flat') === (sampling === 'first' || sampling === 'either')
        ? undefined
        : `${type} interpolation can't be sampled at ${sampling}`;
    }
    case ir.caseClauseKind:
      if (typeof node[1] !== 'boolean') {
        return 'isDefault must be a boolean';
      }
      return node[1] || (node[2] as unknown[]).length > 0 ? undefined : 'a case needs a selector';
  }
  if (kind === ir.structKind) {
    if (node[1] !== undefined && typeof node[1] !== 'string') {
      return 'the name hint must be a string or undefined';
    }
    if (isOpenStruct(node as ir.StructTypeNode)) {
      return 'a struct that is still open, which only exists during generation';
    }
    if (Array.isArray(node[2]) && node[2].length === 0) {
      return 'a struct needs at least one member';
    }
  }
  if (ir.isVectorType(node as IRNode)) {
    const basis = node[1];
    return ir.isScalarType(basis as IRNode) ||
      basis === ir.abstractInt ||
      basis === ir.abstractFloat
      ? undefined
      : 'a vector needs a scalar component type';
  }
  if (ir.isMatrixType(node as IRNode)) {
    const basis = node[1];
    return basis === ir.f32 || basis === ir.f16 || basis === ir.abstractFloat
      ? undefined
      : 'a matrix needs a float component type';
  }
  if (kind === ir.atomicKind) {
    const element = node[1];
    return element === ir.i32 ||
      element === ir.u32 ||
      (Array.isArray(element) && element[0] === ir.vec2Kind && element[1] === ir.u32)
      ? undefined
      : 'an atomic holds i32 or u32 or vec2u';
  }
  if (kind >= ir.texture1dKind && kind <= ir.textureMultisampled2dKind) {
    return node[1] === ir.f32 || node[1] === ir.i32 || node[1] === ir.u32
      ? undefined
      : 'a sampled texture holds f32, i32 or u32';
  }
  return undefined;
}

/**
 * Rules within one node that need its children to have the right shape. Returns an error or
 * undefined.
 */
function checkRules(node: readonly unknown[]): string | undefined {
  switch (node[0]) {
    case ir.structKind: {
      const members = node[2] as readonly ir.StructMemberNode[];
      const names = new Set<string>();
      for (let i = 0; i < members.length; i++) {
        const [name, type] = members[i] as ir.StructMemberNode;
        if (!validateProp(name).success) return `'${name}' is not a valid member name`;
        if (names.has(name)) return `the member '${name}' is declared twice`;
        names.add(name);
        if (i < members.length - 1 && typeof type === 'object' && type[0] === ir.arrayKind) {
          if (type[2] === 0) return 'only the last member can be a runtime-sized array';
        }
      }
      return undefined;
    }
    case ir.switchKind: {
      const defaults = (node[2] as readonly ir.CaseClauseNode[]).filter((c) => c[1]).length;
      return defaults === 1 ? undefined : `a switch needs exactly one default, not ${defaults}`;
    }
    case ir.forKind: {
      const [, init, , update] = node as ir.ForNode;
      if (init !== undefined && !forInitKinds.has(ir.kindOf(init))) {
        return 'a for loop initializer must be a declaration, an assignment or a call';
      }
      if (update !== undefined && !forUpdateKinds.has(ir.kindOf(update))) {
        return 'a for loop update must be an assignment or a call';
      }
      return undefined;
    }
    case ir.loopKind: {
      const statements = (node as ir.LoopNode)[2]?.[1] ?? [];
      for (let i = 0; i < statements.length - 1; i++) {
        if (ir.kindOf(statements[i] as IRNode) === ir.breakIfKind) {
          return 'break if can only be the last statement of a continuing block';
        }
      }
      return undefined;
    }
    case ir.attributedStmtKind: {
      const [, attributes, statement] = node as ir.AttributedStmtNode;
      if (attributes.some((a) => ir.kindOf(a) !== ir.diagnosticKind)) {
        return 'a statement can only have @diagnostic attributes';
      }
      return attributedKinds.has(ir.kindOf(statement))
        ? undefined
        : 'only compound, if, switch and loop statements can have attributes';
    }
    case ir.fnKind: {
      const attributes = (node as ir.FnDecl)[5];
      const stages = attributes.filter(ir.isStageAttribute);
      if (stages.length > 1) return 'a function can be the entry point of one stage only';
      const sizes = attributes.filter((a) => ir.kindOf(a) === ir.workgroupSizeKind).length;
      if (stages[0] === ir.compute ? sizes !== 1 : sizes !== 0) {
        return 'exactly compute entry points have one @workgroup_size';
      }
      return undefined;
    }
  }
  return undefined;
}

function fail(path: string, message: string): never {
  throw new Error(`Invalid IR at ${path}: ${message}`);
}

const ACTIVE = 1;
const DONE = 2;

type Frame = readonly [value: unknown, path: string, exit: boolean];

/**
 * Checks the shape of everything reachable from `start`, without recursion (a chain of calls can
 * be as long as the flattener supports). Every node is checked once, `state` marks the nodes
 * done, and a node reached again while its own children are being checked is a cycle.
 */
function checkStructure(
  start: readonly (readonly [value: unknown, path: string])[],
  state: Map<unknown, number>,
  visit?: (node: readonly unknown[]) => void,
): void {
  const stack: Frame[] = [];
  for (let i = start.length - 1; i >= 0; i--) {
    const [value, path] = start[i] as readonly [unknown, string];
    stack.push([value, path, false]);
  }
  const children: Frame[] = [];
  while (stack.length > 0) {
    const [value, path, exit] = stack.pop() as Frame;
    if (exit) {
      state.set(value, DONE);
      continue;
    }
    if (!isNodeLike(value)) {
      fail(path, `not a node: ${String(value)}`);
    }
    if (typeof value === 'number') {
      if (LAYOUT[value] !== '') {
        fail(path, `kind ${value} is a tuple, not a bare number`);
      }
      if (value === ir.unknownType) {
        fail(path, 'a type that is not known yet, which only exists during generation');
      }
      continue;
    }
    const seen = state.get(value);
    if (seen === DONE) {
      continue;
    }
    if (seen === ACTIVE) {
      fail(path, 'a cycle, the node contains itself');
    }
    state.set(value, ACTIVE);
    const node = value as readonly unknown[];
    checkShape(node, path, children);
    const ruleError = checkRules(node);
    if (ruleError !== undefined) {
      fail(path, ruleError);
    }
    visit?.(node);
    stack.push([node, path, true]);
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i] as Frame);
    }
    children.length = 0;
  }
}

/** Checks the slots of one node and adds its children to `children`, in tuple order. */
function checkShape(node: readonly unknown[], path: string, children: Frame[]): void {
  const kind = node[0] as number;
  const layout = LAYOUT[kind] as string;
  if (layout === '') {
    fail(path, `kind ${kind} is a bare number, not a tuple`);
  }
  if (node.length > layout.length + 1) {
    fail(path, `kind ${kind} has ${node.length - 1} slots, at most ${layout.length} expected`);
  }
  const dataError = checkData(node);
  if (dataError !== undefined) {
    fail(path, dataError);
  }

  for (let i = 0; i < layout.length; i++) {
    const code = layout[i] as string;
    const slot = node[i + 1];
    const slotPath = `${path}[${i + 1}]`;
    if (code === '_') {
      if (typeof slot === 'object' && slot !== null) {
        fail(slotPath, 'expected data, found a node or list');
      }
      continue;
    }
    if (slot === undefined) {
      if (
        (code === 'A' && (kind === ir.blockKind || kind === ir.switchKind)) ||
        OPTIONAL.includes(code) ||
        kind === ir.groupKind ||
        kind === ir.bindingKind
      ) {
        continue;
      }
      fail(slotPath, 'missing a required child');
    }
    if (code === 'v' && typeof slot !== 'object') {
      if (!isCount(slot)) {
        fail(slotPath, 'expected a non-negative integer or an expression');
      }
      continue;
    }
    if (code === code.toLowerCase()) {
      const [description, check] = categories[code] as Category;
      if (!isNodeLike(slot) || !check(slot)) {
        fail(slotPath, `expected ${description}`);
      }
      children.push([slot, slotPath, false]);
      continue;
    }
    if (!Array.isArray(slot)) {
      fail(slotPath, 'expected a list');
    }
    // Index by index, so holes in a sparse list are found too
    for (let j = 0; j < slot.length; j++) {
      const item: unknown = slot[j];
      const itemPath = `${slotPath}[${j}]`;
      if (code === 'M') {
        if (!Array.isArray(item) || item.length !== 3 || typeof item[0] !== 'string') {
          fail(itemPath, 'expected a struct member [name, type, attributes]');
        }
        if (!isNodeLike(item[1]) || !ir.isType(item[1])) {
          fail(`${itemPath}[1]`, 'expected a type');
        }
        children.push([item[1], `${itemPath}[1]`, false]);
        if (!Array.isArray(item[2])) {
          fail(`${itemPath}[2]`, 'expected a list');
        }
        const attributes = item[2] as unknown[];
        for (let k = 0; k < attributes.length; k++) {
          const attribute = attributes[k];
          if (!isNodeLike(attribute) || !ir.isAttribute(attribute)) {
            fail(`${itemPath}[2][${k}]`, 'expected an attribute');
          }
          children.push([attribute, `${itemPath}[2][${k}]`, false]);
        }
        continue;
      }
      if (code === 'R') {
        if (typeof item === 'string') {
          continue;
        }
        if (item === ir.rawSelf) {
          if (kind !== ir.rawDeclKind) {
            fail(itemPath, 'rawSelf outside of a raw declaration');
          }
          continue;
        }
        // The holes a target can print in place, and uses, which print nothing
        if (
          !isNodeLike(item) ||
          !(
            ir.isType(item) ||
            ir.isExpr(item) ||
            ir.isDecl(item) ||
            ir.isAttribute(item) ||
            ir.kindOf(item) === ir.useKind
          )
        ) {
          fail(
            itemPath,
            'a raw hole must be a type, an expression, a declaration, an attribute or a use',
          );
        }
        children.push([item, itemPath, false]);
        continue;
      }
      const [description, check] = categories[code] as Category;
      if (!isNodeLike(item) || !check(item)) {
        fail(itemPath, `expected ${description}`);
      }
      children.push([item, itemPath, false]);
    }
  }
}

/**
 * Throws when `node` or anything reachable from it has the wrong shape: an unknown kind, a slot
 * holding the wrong category of node, a missing required child, a hole in a list, invalid data
 * (operators, literal values, address spaces and access modes, texel formats, member names...),
 * a cycle, a node that only exists during generation, or a rule one node can check on its own
 * (one default per switch, the statements of a `for` header, `break if` last in `continuing`,
 * one stage per function). Doesn't check types or scope, see `assertValidModule`. Meant for
 * tests and DEV, not for production paths.
 */
export function assertValidNode(node: unknown, path = 'node'): asserts node is Node {
  checkStructure([[node, path]], new Map());
}

// ---------------------------------------------------------------------------------------------
// Module checks: scope, types, control flow and module rules
// ---------------------------------------------------------------------------------------------

/** What a function body has in scope, and where a statement is. */
interface Context {
  /** The function being checked, `undefined` for module-scope expressions. */
  readonly fn: ir.FnDecl | undefined;
  /** Local declarations and parameters visible at this point. */
  readonly visible: Set<unknown>;
  /** The same declarations in order, to leave a block. */
  readonly scope: unknown[];
  /** Every local declaration and parameter of the function so far. */
  readonly declared: Set<unknown>;
  /** Enclosing loops, and loops and switches. */
  loops: number;
  breakables: number;
  /** The counts above when the innermost `continuing` block started, -1 outside of one. */
  continuingLoops: number;
  continuingBreakables: number;
}

function newContext(fn: ir.FnDecl | undefined): Context {
  return {
    fn,
    visible: new Set(),
    scope: [],
    declared: new Set(),
    loops: 0,
    breakables: 0,
    continuingLoops: -1,
    continuingBreakables: -1,
  };
}

const moduleScope = /* @__PURE__ */ newContext(undefined);

/** Names of the bare-number types, from `abstractInt` to `voidType`. */
const scalarNames = ['AbstractInt', 'AbstractFloat', 'f32', 'i32', 'u32', 'f16', 'bool', 'void'];

/** A short spelling of a type for error messages. */
function show(t: ir.TypeNode): string {
  if (typeof t === 'number') return scalarNames[t - ir.abstractInt] ?? `kind ${t}`;
  if (typing.isVector(t)) return `vec${typing.componentCount(t)}<${show(t[1])}>`;
  if (typing.isMatrix(t)) {
    return `mat${typing.matrixColumns(t)}x${typing.matrixRows(t)}<${show(t[1])}>`;
  }
  switch (t[0]) {
    case ir.structKind:
      return `struct ${t[1] ?? '<unnamed>'}`;
    case ir.arrayKind:
      return `array<${show(t[1])}, ${typeof t[2] === 'number' ? t[2] : 'expression'}>`;
    case ir.ptrKind:
      return `ptr<${t[1]}, ${show(t[2])}, ${t[3]}>`;
    case ir.atomicKind:
      return `atomic<${show(t[1])}>`;
    case ir.bufferKind:
      return t[1] === 0 ? 'buffer' : `buffer<${typeof t[1] === 'number' ? t[1] : 'expression'}>`;
    case ir.intrinsicTypeKind:
      return show(t[1]);
    case ir.externalNameKind:
      return t[1];
  }
  return `kind ${t[0]}`;
}

function labelOf(decl: readonly unknown[]): string {
  const hint = (decl[0] === ir.structKind ? decl[1] : decl[2]) as string | undefined;
  const kinds: Record<number, string> = {
    [ir.fnKind]: 'fn',
    [ir.rawDeclKind]: 'raw',
    [ir.aliasKind]: 'alias',
    [ir.structKind]: 'struct',
    [ir.overrideKind]: 'override',
    [ir.globalVarKind]: 'var',
    [ir.globalConstKind]: 'const',
    [ir.constAssertKind]: 'const_assert',
  };
  return `${kinds[decl[0] as number] ?? 'declaration'} '${hint ?? '<unnamed>'}'`;
}

function signatureOf(path: string, rule: () => typing.Signature): typing.Signature {
  try {
    return rule();
  } catch (error) {
    if (error instanceof typing.SignatureError) {
      fail(path, error.message);
    }
    throw error;
  }
}

function expectType(path: string, actual: ir.TypeNode, expected: ir.TypeNode): void {
  if (actual !== expected && !typing.typesEqual(actual, expected)) {
    fail(path, `the node says ${show(actual)}, WGSL gives ${show(expected)}`);
  }
}

function expectConverts(path: string, from: ir.TypeNode, to: ir.TypeNode, what: string): void {
  if (typing.autoConversion(from, to) === typing.NO_CONVERSION) {
    fail(path, `${what} of type ${show(from)} doesn't convert to ${show(to)}`);
  }
}

function expectStage(path: string, e: ir.ExprNode, latest: number, what: string): void {
  const stage = typing.evaluationStage(e);
  if (stage > latest && stage !== typing.STAGE_UNKNOWN) {
    fail(
      path,
      `${what} must be a ${latest === typing.STAGE_CONST ? 'const' : 'const or override'}-expression`,
    );
  }
}

function isHandleType(t: ir.TypeNode): boolean {
  const kind = ir.kindOf(t);
  return kind >= ir.texture1dKind && kind <= ir.samplerComparison;
}

/** Whether `t`, or a type it holds by value, satisfies `test`. Structs are followed. */
function holds(
  t: ir.TypeNode,
  test: (t: ir.TypeNode) => boolean,
  // A struct seen before didn't satisfy `test`, or the search would have stopped
  seen = new Set<ir.TypeNode>(),
): boolean {
  if (test(t)) return true;
  if (typeof t !== 'object') return false;
  switch (t[0]) {
    case ir.arrayKind:
    case ir.intrinsicTypeKind:
      return holds(t[1], test, seen);
    case ir.structKind:
      if (seen.has(t)) return false;
      seen.add(t);
      return t[2].some((member) => holds(member[1], test, seen));
  }
  return typing.isVector(t) || typing.isMatrix(t) ? test(t[1]) : false;
}

const isRuntimeArray = (t: ir.TypeNode) => typing.isArray(t) && t[2] === 0;
const isOverrideArray = (t: ir.TypeNode) =>
  typing.isArray(t) && typeof t[2] === 'object' && typing.constantInt(t[2]) === undefined;

/** Checks the expressions inside a type (array counts), in the scope of `ctx`. */
function checkTypeExprs(t: ir.TypeNode, ctx: Context, path: string): void {
  if (typeof t !== 'object') return;
  if (t[0] === ir.arrayKind) {
    const count = t[2];
    if (typeof count === 'object') {
      checkExpr(count, ctx, path);
      if (!typing.isIntegerScalar(count[1])) fail(path, 'an array count must be an integer');
      expectStage(path, count, typing.STAGE_OVERRIDE, 'an array count');
      const value = typing.constantInt(count);
      if (value !== undefined && value <= 0) fail(path, 'an array count must be positive');
    }
    checkTypeExprs(t[1], ctx, path);
  } else if (t[0] === ir.ptrKind) {
    checkTypeExprs(t[2], ctx, path);
  }
}

interface Place {
  readonly space: ir.AddressSpace;
  readonly access: ir.AccessMode;
  /** A component of a vector, which has no address of its own. */
  readonly component: boolean;
  /** A multi-letter swizzle of a vector in memory (a swizzle view, WGSL swizzle_assignment). */
  readonly view?: boolean;
}

function placeOfPtr(t: ir.PtrTypeNode): Place {
  return { space: t[1], access: t[3], component: false };
}

/** The memory an expression refers to, if it's a reference (a variable or a part of one). */
function placeOf(e: ir.ExprNode): Place | undefined {
  switch (e[0]) {
    case ir.rawExprKind:
      return e[4] && e[5] ? { space: e[4], access: e[5], component: false } : undefined;
    case ir.varKind:
      return { space: 'function', access: 'read_write', component: false };
    case ir.globalVarKind: {
      const space = e[5];
      if (space === 'handle') return undefined;
      return {
        space,
        access: e[6] ?? (accessModesOf(space)[0] as ir.AccessMode),
        component: false,
      };
    }
    case ir.unaryKind: {
      const ptr = e[3][1];
      return e[2] === '*' && typing.isPtr(ptr) ? placeOfPtr(ptr) : undefined;
    }
    case ir.memberKind:
    case ir.indexKind:
    case ir.swizzleKind: {
      const objectType = e[2][1];
      const base = typing.isPtr(objectType) ? placeOfPtr(objectType) : placeOf(e[2]);
      if (base === undefined) return undefined;
      if (e[0] === ir.swizzleKind && e[3].length !== 1) {
        return { ...base, component: true, view: true };
      }
      return e[0] !== ir.memberKind && typing.isVector(typing.derefType(objectType))
        ? { ...base, component: true, view: false }
        : base;
    }
  }
  return undefined;
}

function isExternal(t: ir.TypeNode): boolean {
  return typeof t === 'object' && t[0] === ir.externalNameKind;
}

function checkRaw(parts: ir.RawParts, ctx: Context, path: string): void {
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as ir.RawParts[number];
    if (typeof part === 'string' || part === ir.rawSelf) continue;
    if (ir.isExpr(part)) checkExpr(part, ctx, `${path}[${i}]`, true);
    else if (ir.isType(part)) checkTypeExprs(part, ctx, `${path}[${i}]`);
  }
}

/** Checks scope and types of an expression and everything in it. */
function checkExpr(e: ir.ExprNode, ctx: Context, path: string, allowVoid = false): void {
  const kind = e[0];
  const type = e[1];
  if (type === ir.voidType && !allowVoid) {
    fail(path, 'an expression without a value is used as a value');
  }
  if (kind >= ir.paramKind && kind <= ir.constKind) {
    // A reference
    if ((kind === ir.paramKind || kind >= ir.letKind) && !ctx.visible.has(e)) {
      fail(path, `'${String(e[2] ?? '<unnamed>')}' is not in scope here`);
    }
    return;
  }
  switch (kind) {
    case ir.literalKind:
    case ir.externalValueKind:
      return;
    case ir.constructKind: {
      const args = e[2];
      args.forEach((arg, i) => checkExpr(arg, ctx, `${path}[2][${i}]`));
      checkTypeExprs(type, ctx, path);
      const sig = signatureOf(path, () =>
        typing.constructorSignature(
          type,
          args.map((arg) => arg[1]),
        ),
      );
      expectType(path, type, sig.returnType);
      return;
    }
    case ir.unaryKind: {
      const [, , op, operand] = e;
      checkExpr(operand, ctx, `${path}[3]`);
      if (op === '&') {
        const place = placeOf(operand);
        if (place === undefined) fail(path, 'only a variable, or a part of one, has an address');
        if (place.component) fail(path, 'a vector component has no address');
        expectType(path, type, typing.pointerTo(operand[1], place.space, place.access));
        return;
      }
      expectType(
        path,
        type,
        signatureOf(path, () => typing.unarySignature(op, operand[1])).returnType,
      );
      return;
    }
    case ir.binaryKind: {
      const [, , op, lhs, rhs] = e;
      checkExpr(lhs, ctx, `${path}[3]`);
      checkExpr(rhs, ctx, `${path}[4]`);
      const stage = Math.max(typing.evaluationStage(lhs), typing.evaluationStage(rhs));
      const sig = signatureOf(path, () =>
        typing.binarySignature(op, lhs[1], rhs[1], stage === typing.STAGE_RUNTIME),
      );
      if (stage === typing.STAGE_UNKNOWN && !typing.typesEqual(type, sig.returnType)) {
        // Raw code might not be a const-expression
        expectType(path, type, typing.binarySignature(op, lhs[1], rhs[1], true).returnType);
        return;
      }
      expectType(path, type, sig.returnType);
      return;
    }
    case ir.callKind: {
      const [, , callee, args] = e;
      args.forEach((arg, i) => checkExpr(arg, ctx, `${path}[3][${i}]`));
      if (callee[0] === ir.externalNameKind) return;
      expectType(path, type, callee[1]);
      if (callee[0] !== ir.fnKind) return;
      if (callee[5].some(ir.isStageAttribute)) fail(path, 'an entry point cannot be called');
      const params = callee[3];
      if (args.length !== params.length) {
        fail(path, `${labelOf(callee)} takes ${params.length} arguments, not ${args.length}`);
      }
      args.forEach((arg, i) => {
        const param = (params[i] as ir.ParamDecl)[1];
        if (typing.argumentConversion(arg[1], param) === typing.NO_CONVERSION) {
          fail(
            `${path}[3][${i}]`,
            `an argument of type ${show(arg[1])} doesn't convert to ${show(param)}`,
          );
        }
      });
      return;
    }
    case ir.builtinCallKind: {
      // The IR has no table of builtin overloads, so the result type is the producer's word.
      // Long min/max chains nest in their first argument: walk them without recursion.
      let call = e;
      for (let depth = 0; ; depth++) {
        const callPath = depth === 0 ? path : `${path}([3][0])*${depth}`;
        const args = call[3];
        for (let i = 1; i < args.length; i++) {
          checkExpr(args[i] as ir.ExprNode, ctx, `${callPath}[3][${i}]`);
        }
        const first = args[0];
        if (first === undefined) return;
        if (first[0] !== ir.builtinCallKind) {
          checkExpr(first, ctx, `${callPath}[3][0]`);
          return;
        }
        if (first[1] === ir.voidType) {
          fail(`${callPath}[3][0]`, 'an expression without a value is used as a value');
        }
        call = first;
      }
    }
    case ir.memberKind: {
      const [, , object, name] = e;
      checkExpr(object, ctx, `${path}[2]`);
      const objectType = typing.derefType(object[1]);
      if (isExternal(objectType)) return;
      const struct = typing.structOf(objectType);
      if (struct === undefined) fail(path, `${show(objectType)} has no members`);
      const member = typing.memberType(struct, name);
      if (member === undefined) fail(path, `${show(struct)} has no member '${name}'`);
      expectType(path, type, member);
      return;
    }
    case ir.swizzleKind: {
      const [, , object, components] = e;
      checkExpr(object, ctx, `${path}[2]`);
      const vector = typing.derefType(object[1]);
      if (!typing.isVector(vector)) fail(path, `${show(vector)} can't be swizzled`);
      const count = typing.componentCount(vector);
      for (const c of components) {
        if (Math.max('xyzw'.indexOf(c), 'rgba'.indexOf(c)) >= count) {
          fail(path, `${show(vector)} has no component ${c}`);
        }
      }
      expectType(path, type, typing.swizzleType(vector, components.length));
      return;
    }
    case ir.indexKind: {
      const [, , object, index] = e;
      checkExpr(object, ctx, `${path}[2]`);
      checkExpr(index, ctx, `${path}[3]`);
      if (!typing.isIntegerScalar(index[1])) fail(path, 'an index must be an integer');
      const base = typing.derefType(object[1]);
      if (isExternal(base)) return;
      const element = typing.indexType(base);
      if (element === undefined) fail(path, `${show(base)} can't be indexed`);
      const at = typing.constantInt(index);
      if (at !== undefined) {
        const length = typing.isArray(base)
          ? typing.constantInt(base[2])
          : typing.isVector(base)
            ? typing.componentCount(base)
            : typing.matrixColumns(base as ir.MatrixTypeNode);
        if (at < 0 || (length !== undefined && length !== 0 && at >= length)) {
          fail(path, `the index ${at} is out of bounds`);
        }
      }
      expectType(path, type, element);
      return;
    }
    case ir.rawExprKind:
      checkRaw(e[3], ctx, `${path}[3]`);
      return;
  }
}

function declare(decl: unknown, ctx: Context, path: string): void {
  if (ctx.declared.has(decl)) {
    fail(path, `'${String((decl as ir.ValueDecl)[2] ?? '<unnamed>')}' is declared twice`);
  }
  ctx.declared.add(decl);
  ctx.visible.add(decl);
  ctx.scope.push(decl);
}

function leave(ctx: Context, depth: number): void {
  while (ctx.scope.length > depth) {
    ctx.visible.delete(ctx.scope.pop());
  }
}

function checkLocal(decl: ir.LocalDecl, ctx: Context, path: string): void {
  const [kind, type, , init] = decl;
  if (init !== undefined) {
    checkExpr(init, ctx, `${path}[3]`);
    expectConverts(`${path}[3]`, init[1], type, 'the initializer');
  }
  checkTypeExprs(type, ctx, path);
  if (kind === ir.constKind) {
    expectStage(`${path}[3]`, init, typing.STAGE_CONST, 'the initializer');
  } else if (typing.concretize(type) !== type) {
    fail(path, `a ${kind === ir.letKind ? 'let' : 'var'} can't have an abstract type`);
  }
  if (kind === ir.letKind && typing.isPtr(type)) {
    // A let can hold a pointer
  } else if (!typing.isConstructible(type)) {
    fail(path, `a value of type ${show(type)} can't be declared locally`);
  }
  declare(decl, ctx, path);
}

function checkBlock(body: ir.BlockNode, ctx: Context, path: string): void {
  const depth = ctx.scope.length;
  checkStatements(body[1], ctx, `${path}[1]`, false);
  leave(ctx, depth);
}

function checkStatements(
  statements: readonly ir.StmtNode[],
  ctx: Context,
  path: string,
  continuing: boolean,
): void {
  statements.forEach((s, i) => {
    if (ir.kindOf(s) === ir.breakIfKind) {
      if (!continuing || i !== statements.length - 1) {
        fail(`${path}[${i}]`, 'break if can only be the last statement of a continuing block');
      }
      const condition = (s as ir.BreakIfNode)[1];
      checkExpr(condition, ctx, `${path}[${i}][1]`);
      expectType(`${path}[${i}][1]`, condition[1], ir.bool);
      return;
    }
    checkStatement(s, ctx, `${path}[${i}]`);
  });
}

function inLoop<T>(ctx: Context, loop: boolean, check: () => T): T {
  if (loop) ctx.loops++;
  ctx.breakables++;
  try {
    return check();
  } finally {
    if (loop) ctx.loops--;
    ctx.breakables--;
  }
}

function checkCondition(condition: ir.ExprNode, ctx: Context, path: string): void {
  checkExpr(condition, ctx, path);
  if (condition[1] !== ir.bool) fail(path, `a condition must be a bool, not ${show(condition[1])}`);
}

function checkStatement(s: ir.StmtNode, ctx: Context, path: string): void {
  const inContinuing = ctx.continuingLoops >= 0;
  if (typeof s === 'number') {
    if (s === ir.breakStmt) {
      if (ctx.breakables === 0 || (inContinuing && ctx.breakables <= ctx.continuingBreakables)) {
        fail(path, 'break must be inside a loop or a switch (and not leave a continuing block)');
      }
    } else if (s === ir.continueStmt) {
      if (ctx.loops === 0 || (inContinuing && ctx.loops <= ctx.continuingLoops)) {
        fail(path, 'continue must be inside a loop (and not inside its continuing block)');
      }
    }
    return;
  }
  switch (s[0]) {
    case ir.letKind:
    case ir.varKind:
    case ir.constKind:
      checkLocal(s, ctx, path);
      return;
    case ir.blockKind:
      checkBlock(s, ctx, path);
      return;
    case ir.assignKind: {
      const [, op, lhs, rhs] = s;
      checkExpr(lhs, ctx, `${path}[2]`);
      checkExpr(rhs, ctx, `${path}[3]`);
      const place = placeOf(lhs);
      if (place === undefined) fail(path, 'only a variable, or a part of one, can be assigned');
      if (place.access === 'read') fail(path, 'the left side is read-only');
      if (place.view) {
        // WGSL 9.2.2, swizzle assignment
        if (op !== '=') fail(path, 'a swizzle can only be assigned with =');
        const indices = (lhs as ir.SwizzleNode)[3].split('').map((c) => 'xyzwrgba'.indexOf(c) % 4);
        if (new Set(indices).size !== indices.length) {
          fail(path, 'a swizzle assignment writes each component once');
        }
      }
      const type = lhs[1];
      if (!typing.isConstructible(type)) fail(path, `a ${show(type)} can't be assigned`);
      if (op === '=') {
        expectConverts(`${path}[3]`, rhs[1], type, 'the value');
      } else {
        const binary = op.slice(0, -1) as typing.BinaryOperator;
        const sig = signatureOf(path, () => typing.binarySignature(binary, type, rhs[1], true));
        expectType(path, type, sig.returnType);
      }
      return;
    }
    case ir.incDecKind: {
      const target = s[2];
      checkExpr(target, ctx, `${path}[2]`);
      const place = placeOf(target);
      if (place === undefined || place.access === 'read') {
        fail(path, 'only a writable variable, or a part of one, can be incremented');
      }
      if (target[1] !== ir.i32 && target[1] !== ir.u32) {
        fail(path, `only i32 and u32 can be incremented, not ${show(target[1])}`);
      }
      return;
    }
    case ir.ifKind: {
      const [, condition, then, otherwise] = s;
      checkCondition(condition, ctx, `${path}[1]`);
      checkBlock(then, ctx, `${path}[2]`);
      if (otherwise !== undefined) checkStatement(otherwise, ctx, `${path}[3]`);
      return;
    }
    case ir.switchKind: {
      const [, selector, clauses] = s;
      checkExpr(selector, ctx, `${path}[1]`);
      const type = typing.concretize(selector[1]);
      if (type !== ir.i32 && type !== ir.u32) {
        fail(`${path}[1]`, `a switch selects on an i32 or u32, not ${show(selector[1])}`);
      }
      clauses.forEach((clause, i) => {
        const clausePath = `${path}[2][${i}]`;
        clause[2].forEach((value, j) => {
          const valuePath = `${clausePath}[2][${j}]`;
          checkExpr(value, ctx, valuePath);
          expectStage(valuePath, value, typing.STAGE_CONST, 'a case selector');
          expectConverts(valuePath, value[1], type, 'a case selector');
        });
        inLoop(ctx, false, () => checkBlock(clause[3], ctx, `${clausePath}[3]`));
      });
      return;
    }
    case ir.loopKind: {
      const [, body, continuing] = s;
      const depth = ctx.scope.length;
      inLoop(ctx, true, () => {
        // The continuing block sees the declarations of the body
        checkStatements(body[1], ctx, `${path}[1][1]`, false);
        if (continuing !== undefined) {
          const outer = [ctx.continuingLoops, ctx.continuingBreakables] as const;
          ctx.continuingLoops = ctx.loops;
          ctx.continuingBreakables = ctx.breakables;
          const inner = ctx.scope.length;
          checkStatements(continuing[1], ctx, `${path}[2][1]`, true);
          leave(ctx, inner);
          [ctx.continuingLoops, ctx.continuingBreakables] = outer;
        }
      });
      leave(ctx, depth);
      return;
    }
    case ir.forKind: {
      const [, init, condition, update, body] = s;
      const depth = ctx.scope.length;
      if (init !== undefined) checkStatement(init, ctx, `${path}[1]`);
      if (condition !== undefined) checkCondition(condition, ctx, `${path}[2]`);
      if (update !== undefined) checkStatement(update, ctx, `${path}[3]`);
      inLoop(ctx, true, () => checkBlock(body, ctx, `${path}[4]`));
      leave(ctx, depth);
      return;
    }
    case ir.whileKind:
      checkCondition(s[1], ctx, `${path}[1]`);
      inLoop(ctx, true, () => checkBlock(s[2], ctx, `${path}[2]`));
      return;
    case ir.breakIfKind:
      fail(path, 'break if can only be the last statement of a continuing block');
      break;
    case ir.returnKind: {
      if (inContinuing) fail(path, 'return cannot be inside a continuing block');
      const value = s[1];
      const returnType = (ctx.fn as ir.FnDecl)[1];
      if (value === undefined) {
        if (returnType !== ir.voidType) fail(path, `the function returns ${show(returnType)}`);
        return;
      }
      if (returnType === ir.voidType) fail(path, 'the function returns nothing');
      checkExpr(value, ctx, `${path}[1]`);
      expectConverts(`${path}[1]`, value[1], returnType, 'the returned value');
      return;
    }
    case ir.exprStmtKind:
      checkExpr(s[1], ctx, `${path}[1]`, true);
      return;
    case ir.constAssertKind:
      checkConstAssert(s, ctx, path);
      return;
    case ir.attributedStmtKind:
      checkStatement(s[2], ctx, `${path}[2]`);
      return;
    case ir.rawStmtKind:
      checkRaw(s[2], ctx, `${path}[2]`);
      return;
  }
}

function checkConstAssert(s: ir.ConstAssertNode, ctx: Context, path: string): void {
  const condition = s[1];
  checkCondition(condition, ctx, `${path}[1]`);
  expectStage(`${path}[1]`, condition, typing.STAGE_CONST, 'an assertion');
}

/** Expressions in attribute slots are integers known by pipeline creation, at module scope. */
function checkAttributes(attributes: readonly ir.AttributeNode[], path: string): void {
  attributes.forEach((attribute, i) => {
    if (typeof attribute !== 'object') return;
    const layout = LAYOUT[attribute[0]] as string;
    for (let j = 0; j < layout.length; j++) {
      const value = attribute[j + 1];
      if (layout[j] !== 'v' || typeof value !== 'object') continue;
      const valuePath = `${path}[${i}][${j + 1}]`;
      const e = value as ir.ExprNode;
      checkExpr(e, moduleScope, valuePath);
      if (!typing.isIntegerScalar(e[1])) fail(valuePath, 'an attribute takes an integer');
      expectStage(valuePath, e, typing.STAGE_OVERRIDE, 'an attribute value');
    }
  });
}

function checkFunction(fn: ir.FnDecl, path: string): void {
  const [, returnType, , params, body, attributes, returnAttributes] = fn;
  const ctx = newContext(fn);
  params.forEach((param, i) => {
    const paramPath = `${path}[3][${i}]`;
    const type = param[1];
    if (type === ir.voidType || typing.concretize(type) !== type) {
      fail(paramPath, `a parameter can't have the type ${show(type)}`);
    }
    checkTypeExprs(type, moduleScope, paramPath);
    checkAttributes(param[3], `${paramPath}[3]`);
    declare(param, ctx, paramPath);
  });
  if (typing.concretize(returnType) !== returnType) {
    fail(path, `a function can't return ${show(returnType)}`);
  }
  checkTypeExprs(returnType, moduleScope, path);
  checkAttributes(attributes, `${path}[5]`);
  checkAttributes(returnAttributes, `${path}[6]`);
  // @workgroup_size takes one integer type (an AbstractInt goes with either), each size at least 1
  const size = attributes.find((a) => ir.kindOf(a) === ir.workgroupSizeKind) as
    | ir.WorkgroupSizeAttributeNode
    | undefined;
  if (size !== undefined) {
    const types = new Set<ir.TypeNode>();
    for (const value of size.slice(1)) {
      const constant = typing.constantInt(value);
      if (constant !== undefined && constant < 1)
        fail(`${path}[5]`, 'a workgroup size is at least 1');
      if (typeof value === 'object' && value[1] !== ir.abstractInt) types.add(value[1]);
    }
    if (types.size > 1) fail(`${path}[5]`, 'the workgroup sizes must have one integer type');
  }
  checkBlock(body, ctx, `${path}[4]`);
}

/** Whether resource variables need `@group` and `@binding` (set per `assertValidModule`). */
let resourceBindings = true;

function checkGlobalVar(decl: ir.GlobalVarDecl, path: string): void {
  const [, type, , init, attributes, space, access] = decl;
  checkTypeExprs(type, moduleScope, path);
  checkAttributes(attributes, `${path}[4]`);
  if (isExternal(type)) return;
  if (space === 'handle') {
    if (!isHandleType(type))
      fail(path, 'the handle address space only holds textures and samplers');
  } else if (holds(type, isHandleType)) {
    fail(path, 'textures and samplers live in the handle address space');
  }
  const resource = space === 'uniform' || space === 'storage' || space === 'handle';
  const has = (kind: number) => attributes.filter((a) => ir.kindOf(a) === kind).length;
  if (
    resource
      ? resourceBindings
        ? has(ir.groupKind) !== 1 || has(ir.bindingKind) !== 1
        : has(ir.groupKind) > 1 || has(ir.bindingKind) > 1
      : has(ir.groupKind) + has(ir.bindingKind) > 0
  ) {
    fail(path, 'exactly uniform, storage and handle variables have one @group and one @binding');
  }
  if (init !== undefined) {
    if (space !== 'private') fail(path, `a ${space} variable can't have an initializer`);
    checkExpr(init, moduleScope, `${path}[3]`);
    expectStage(`${path}[3]`, init, typing.STAGE_OVERRIDE, 'the initializer');
    expectConverts(`${path}[3]`, init[1], type, 'the initializer');
  }
  if (typing.concretize(type) !== type) fail(path, 'a variable must have a concrete type');
  if (space !== 'workgroup' && holds(type, isOverrideArray)) {
    fail(path, 'only workgroup memory can hold an override-sized array');
  }
  if (space !== 'storage' && holds(type, isRuntimeArray)) {
    fail(path, 'only storage memory can hold a runtime-sized array');
  }
  if (
    holds(type, typing.isAtomic) &&
    space !== 'workgroup' &&
    !(space === 'storage' && access === 'read_write')
  ) {
    fail(path, 'atomics live in workgroup or read_write storage memory');
  }
  if ((space === 'uniform' || space === 'storage') && holds(type, (t) => t === ir.bool)) {
    fail(path, `bool isn't host-shareable, it can't be in ${space} memory`);
  }
}

function checkDeclaration(decl: readonly unknown[], path: string): void {
  switch (decl[0]) {
    case ir.fnKind:
      checkFunction(decl as ir.FnDecl, path);
      return;
    case ir.structKind:
      (decl as ir.StructTypeNode)[2].forEach(([, type, attributes], i) => {
        const memberPath = `${path}[2][${i}]`;
        if (
          type === ir.voidType ||
          typing.isPtr(type) ||
          isHandleType(type) ||
          typing.concretize(type) !== type ||
          holds(type, isOverrideArray)
        ) {
          fail(memberPath, `a struct member can't have the type ${show(type)}`);
        }
        checkTypeExprs(type, moduleScope, memberPath);
        checkAttributes(attributes, `${memberPath}[2]`);
      });
      return;
    case ir.rawDeclKind:
      checkRaw((decl as ir.RawDecl)[4], moduleScope, `${path}[4]`);
      return;
    case ir.aliasKind:
      checkTypeExprs((decl as ir.AliasDecl)[1], moduleScope, path);
      return;
    case ir.globalConstKind: {
      const [, type, , init] = decl as ir.GlobalConstDecl;
      checkExpr(init, moduleScope, `${path}[3]`);
      expectStage(`${path}[3]`, init, typing.STAGE_CONST, 'the initializer');
      expectConverts(`${path}[3]`, init[1], type, 'the initializer');
      checkTypeExprs(type, moduleScope, path);
      return;
    }
    case ir.overrideKind: {
      const [, type, , init, attributes] = decl as ir.OverrideDecl;
      if (!ir.isScalarType(type))
        fail(path, `an override must be a concrete scalar, not ${show(type)}`);
      checkAttributes(attributes, `${path}[4]`);
      if (init !== undefined) {
        checkExpr(init, moduleScope, `${path}[3]`);
        expectStage(`${path}[3]`, init, typing.STAGE_OVERRIDE, 'the initializer');
        expectConverts(`${path}[3]`, init[1], type, 'the initializer');
      }
      return;
    }
    case ir.globalVarKind:
      checkGlobalVar(decl as ir.GlobalVarDecl, path);
      return;
  }
}

const moduleScopeKinds = new Set<number>([
  ir.fnKind,
  ir.rawDeclKind,
  ir.aliasKind,
  ir.structKind,
  ir.overrideKind,
  ir.globalVarKind,
  ir.globalConstKind,
]);

/**
 * Checks a finished module, for tests and DEV:
 * - structure: everything `assertValidNode` checks, for every root and directive and everything
 *   they reach, without recursion across declarations,
 * - scope: a parameter or local is only used in its function, after its declaration and inside
 *   its block, and is declared once per function; module-scope expressions use no locals,
 * - types: the type at index 1 of every operator, constructor, access and user function call is
 *   the one WGSL gives (`typing.ts`'s WGSL rules), initializers, assignments, arguments and
 *   returns convert to their destination, conditions are bool, indices integers, the left side
 *   of an assignment is a writable reference, const-expressions are where WGSL requires them,
 * - control flow: `break`, `continue`, `break if` and `return` are where WGSL allows them,
 * - module rules: every `@group` and `@binding` without an index has a non-negative integer in
 *   `module.bindings`, resources have both (WGSL only: `languageKey` names the target, and GLSL
 *   binds uniforms by name), address spaces fit their types, entry points have one stage and a
 *   valid `@workgroup_size`, diagnostic directives don't conflict.
 *
 * Not checked, the IR doesn't carry what's needed: the result types of builtin function calls (no
 * table of builtin overloads in the IR), anything inside raw code or behind external names and
 * values, and the uniformity and behavior analyses (e.g. that a function returning a value
 * returns on every path, or that `discard` is only reached from a fragment entry point).
 */
export function assertValidModule(module: Module, languageKey = 'wgsl'): void {
  resourceBindings = languageKey === 'wgsl';
  const state = new Map<unknown, number>();
  const ruleSeverities = new Map<string, string>();
  module.directives.forEach((directive, i) => {
    const path = `directives[${i}]`;
    const kind = ir.kindOf(directive);
    if (kind !== ir.enableKind && kind !== ir.requiresKind && kind !== ir.diagnosticKind) {
      fail(path, 'expected enable, requires or diagnostic');
    }
    // A repeated directive is allowed (WGSL 4.1 and 2.3: redundant enables, diagnostic filters
    // that don't conflict), the flattener prints each one once
    checkStructure([[directive, path]], state);
    if (kind === ir.diagnosticKind) {
      const [, severity, rule] = directive as ir.DiagnosticAttributeNode;
      const earlier = ruleSeverities.get(rule);
      if (earlier !== undefined && earlier !== severity) {
        fail(path, `conflicting severities ${earlier} and ${severity} for ${rule}`);
      }
      ruleSeverities.set(rule, severity);
    }
  });

  const unbound = new Set<unknown>();
  const declarations: (readonly unknown[])[] = [];
  // The result structs of builtins aren't declared, and their abstract versions are valid
  const intrinsics = new Set<unknown>();
  const roots: [unknown, string][] = [];
  module.roots.forEach((root, i) => {
    if (!isNodeLike(root) || !ir.isRoot(root)) {
      fail(`roots[${i}]`, 'expected a root declaration');
    }
    roots.push([root, `roots[${i}]`]);
  });
  checkStructure(roots, state, (node) => {
    const kind = node[0] as number;
    if ((kind === ir.groupKind || kind === ir.bindingKind) && node[1] === undefined) {
      unbound.add(node);
    } else if (kind === ir.intrinsicTypeKind) {
      intrinsics.add(node[1]);
    } else if (moduleScopeKinds.has(kind)) {
      declarations.push(node);
    }
  });

  for (const attribute of unbound) {
    const index = module.bindings?.get(attribute as ir.GroupAttributeNode);
    if (index === undefined) {
      fail('module.bindings', `no index for ${JSON.stringify(attribute)}`);
    }
    if (!isCount(index)) {
      fail(
        'module.bindings',
        `the index of ${JSON.stringify(attribute)} is ${index}, not a non-negative integer`,
      );
    }
  }

  for (const decl of declarations) {
    if (!intrinsics.has(decl)) checkDeclaration(decl, labelOf(decl));
  }
  const asserts = new Set<unknown>();
  for (const root of module.roots) {
    if (root[0] === ir.constAssertKind && !asserts.has(root)) {
      asserts.add(root);
      checkConstAssert(root, moduleScope, labelOf(root));
    }
  }
}
