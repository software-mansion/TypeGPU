import * as ir from './index.ts';
import type { IRNode, Module, Node } from './index.ts';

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
  [ir.bufferKind]: '_',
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
  [ir.rawExprKind]: 't_R',
  [ir.externalValueKind]: 't_',
  [ir.paramKind]: 't_A',
  [ir.overrideKind]: 't_oA',
  [ir.globalVarKind]: 't_oA__',
  [ir.globalConstKind]: 't_e',
  [ir.letKind]: 't_e',
  [ir.varKind]: 't_o',
  [ir.constKind]: 't_e',

  [ir.blockKind]: 'S',
  [ir.assignKind]: '_ee',
  [ir.incDecKind]: '_e',
  [ir.ifKind]: 'ebi',
  [ir.switchKind]: 'eK',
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
    const value = node[i + 1] as unknown;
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
// Source references
// ---------------------------------------------------------------------------------------------

/** Where a node came from, for error messages. Whatever the producer can say cheaply. */
export interface SourceRef {
  /** e.g. the name of the function being generated, or 'raw WGSL' */
  readonly label: string;
  /** Offsets into the producer's source text, when there is one */
  readonly start?: number | undefined;
  readonly end?: number | undefined;
}

// A side table rather than a slot: nothing is allocated when no producer records a source, bare
// nodes and shared type nodes stay as they are, and walkers don't need to know about it.
const sources = new WeakMap<object, SourceRef>();

export function withSource<T extends Node>(node: T, source: SourceRef): T {
  if (typeof node === 'object') {
    sources.set(node, source);
  }
  return node;
}

export function sourceOf(node: IRNode): SourceRef | undefined {
  return typeof node === 'object' ? sources.get(node) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Validation, for tests and DEV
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
const binaryOps = new Set('+ - * / % == != < <= > >= && || & | ^ << >>'.split(' '));
const assignOps = new Set('= += -= *= /= %= &= |= ^= <<= >>='.split(' '));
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

function isNodeLike(value: unknown): value is IRNode {
  return (
    (typeof value === 'number' && LAYOUT[value] !== undefined) ||
    (Array.isArray(value) && typeof value[0] === 'number' && LAYOUT[value[0]] !== undefined)
  );
}

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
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
        return Number.isFinite(value) ? undefined : 'a float literal must be a finite number';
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
          : kind === ir.memberKind
            ? node[3]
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
      return languages.has(language as string) ? undefined : `unknown language ${language}`;
    }
    case ir.globalVarKind: {
      const [, , , , , addressSpace, access] = node;
      if (!addressSpaces.has(addressSpace as string)) {
        return `invalid address space ${addressSpace}`;
      }
      return (addressSpace === 'storage') === accessModes.has(access as string) &&
        (addressSpace === 'storage' || access === undefined)
        ? undefined
        : 'the access mode must be given exactly for the storage address space';
    }
    case ir.ptrKind:
      return addressSpaces.has(node[1] as string) || node[1] === 'function'
        ? accessModes.has(node[3] as string)
          ? undefined
          : `invalid access mode ${node[3]}`
        : `invalid address space ${node[1]}`;
    case ir.textureStorage1dKind:
    case ir.textureStorage2dKind:
    case ir.textureStorage2dArrayKind:
    case ir.textureStorage3dKind:
      return typeof node[1] === 'string' && accessModes.has(node[2] as string)
        ? undefined
        : 'expected a texel format and an access mode';
    case ir.bufferKind:
      return isCount(node[1]) ? undefined : 'the byte size must be a non-negative integer';
    case ir.diagnosticKind:
      return severities.has(node[1] as string) && typeof node[2] === 'string'
        ? undefined
        : 'expected a severity and a rule name';
    case ir.interpolateKind:
      return typeof node[1] === 'string' ? undefined : 'expected an interpolation type';
    case ir.caseClauseKind:
      if (typeof node[1] !== 'boolean') {
        return 'isDefault must be a boolean';
      }
      return node[1] || (node[2] as unknown[]).length > 0 ? undefined : 'a case needs a selector';
  }
  if (kind === ir.structKind && node[1] !== undefined && typeof node[1] !== 'string') {
    return 'the name hint must be a string or undefined';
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
    return node[1] === ir.i32 || node[1] === ir.u32 ? undefined : 'an atomic holds i32 or u32';
  }
  if (kind >= ir.texture1dKind && kind <= ir.textureMultisampled2dKind) {
    return node[1] === ir.f32 || node[1] === ir.i32 || node[1] === ir.u32
      ? undefined
      : 'a sampled texture holds f32, i32 or u32';
  }
  return undefined;
}

function fail(path: string, message: string): never {
  throw new Error(`Invalid IR at ${path}: ${message}`);
}

function validate(
  value: unknown,
  path: string,
  seen: Set<unknown>,
  unboundAttributes: Set<unknown> | undefined,
  inRawDecl: boolean,
): void {
  if (!isNodeLike(value)) {
    fail(path, `not a node: ${String(value)}`);
  }
  if (typeof value === 'number') {
    if (LAYOUT[value] !== '') {
      fail(path, `kind ${value} is a tuple, not a bare number`);
    }
    if (value === ir.rawSelf && !inRawDecl) {
      fail(path, 'rawSelf outside of a raw declaration');
    }
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);
  const node = value as readonly unknown[];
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
  if ((kind === ir.groupKind || kind === ir.bindingKind) && node[1] === undefined) {
    unboundAttributes?.add(node);
  }

  for (let i = 0; i < layout.length; i++) {
    const code = layout[i] as string;
    const slot = node[i + 1];
    const slotPath = `${path}[${i + 1}]`;
    if (code === '_') {
      if (Array.isArray(slot) || (typeof slot === 'object' && slot !== null)) {
        fail(slotPath, 'expected data, found a node or list');
      }
      continue;
    }
    if (slot === undefined) {
      if (
        OPTIONAL.includes(code) ||
        kind === ir.groupKind ||
        kind === ir.bindingKind ||
        (kind === ir.workgroupSizeKind && i > 0)
      ) {
        continue;
      }
      fail(slotPath, 'missing a required child');
    }
    if (code === 'v') {
      if (typeof slot !== 'object') {
        if (!isCount(slot)) {
          fail(slotPath, 'expected a non-negative integer or an expression');
        }
        continue;
      }
    }
    if (code === code.toLowerCase()) {
      const [description, check] = categories[code] as Category;
      if (!isNodeLike(slot) || !check(slot)) {
        fail(slotPath, `expected ${description}`);
      }
      validate(slot, slotPath, seen, unboundAttributes, false);
      continue;
    }
    if (!Array.isArray(slot)) {
      fail(slotPath, 'expected a list');
    }
    slot.forEach((item: unknown, j) => {
      const itemPath = `${slotPath}[${j}]`;
      if (code === 'M') {
        if (!Array.isArray(item) || item.length !== 3 || typeof item[0] !== 'string') {
          fail(itemPath, 'expected a struct member [name, type, attributes]');
        }
        if (!isNodeLike(item[1]) || !ir.isType(item[1])) {
          fail(`${itemPath}[1]`, 'expected a type');
        }
        validate(item[1], `${itemPath}[1]`, seen, unboundAttributes, false);
        if (!Array.isArray(item[2])) {
          fail(`${itemPath}[2]`, 'expected a list');
        }
        (item[2] as unknown[]).forEach((attribute, k) => {
          if (!isNodeLike(attribute) || !ir.isAttribute(attribute)) {
            fail(`${itemPath}[2][${k}]`, 'expected an attribute');
          }
          validate(attribute, `${itemPath}[2][${k}]`, seen, unboundAttributes, false);
        });
        return;
      }
      if (code === 'R') {
        if (typeof item !== 'string') {
          validate(item, itemPath, seen, unboundAttributes, kind === ir.rawDeclKind);
        }
        return;
      }
      const [description, check] = categories[code] as Category;
      if (!isNodeLike(item) || !check(item)) {
        fail(itemPath, `expected ${description}`);
      }
      validate(item, itemPath, seen, unboundAttributes, false);
    });
  }
}

/**
 * Throws when `node` or anything reachable from it has the wrong shape: an unknown kind, a slot
 * holding the wrong category of node, a missing required child, or invalid data (operators,
 * literal values, address spaces, ...). Meant for tests and DEV, not for production paths.
 */
export function assertValidNode(node: unknown, path = 'node'): asserts node is Node {
  validate(node, path, new Set(), undefined, false);
}

/**
 * Validates every root and directive, and checks that every `@group` and `@binding` without an
 * index that the module reaches has a number in `module.bindings`.
 */
export function assertValidModule(module: Module): void {
  const seen = new Set<unknown>();
  const unbound = new Set<unknown>();
  const directiveKeys = new Set<string>();
  module.directives.forEach((directive, i) => {
    const kind = ir.kindOf(directive);
    if (kind !== ir.enableKind && kind !== ir.requiresKind && kind !== ir.diagnosticKind) {
      fail(`directives[${i}]`, 'expected enable, requires or diagnostic');
    }
    validate(directive, `directives[${i}]`, seen, unbound, false);
    const key = (directive as readonly unknown[]).join(' ');
    if (directiveKeys.has(key)) {
      fail(`directives[${i}]`, 'duplicate directive');
    }
    directiveKeys.add(key);
  });
  module.roots.forEach((root, i) => {
    if (!isNodeLike(root) || !ir.isRoot(root)) {
      fail(`roots[${i}]`, 'expected a root declaration');
    }
    validate(root, `roots[${i}]`, seen, unbound, false);
  });
  for (const attribute of unbound) {
    if (module.bindings?.get(attribute as ir.GroupAttributeNode) === undefined) {
      fail('module.bindings', `no index for ${JSON.stringify(attribute)}`);
    }
  }
}
