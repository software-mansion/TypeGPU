import {
  bannedTokens,
  builtins,
  sanitizePrimer,
  templateEnumerants,
  validateIdentifier,
} from '../nameUtils.ts';
import * as wgsir from './index.ts';
import { rawTokens } from './rawTokens.ts';
import {
  ClaimedNames,
  type FlatRecord,
  type FlattenedDeclaration,
  type FlattenResult,
  type FlattenState,
  type ShaderTarget,
} from './target.ts';

/**
 * Flattens an IR module into WGSL.
 *
 * The flattener is a demand-driven, depth-first walk from the roots of the module. A global
 * declaration gets its name the moment the walk first reaches it, gets flattened completely (so
 * that its own dependencies are emitted first), and is then pushed to the output. This is the
 * order in which the single-pass generator used to hand out names and emit declarations, and
 * the generated code has to stay byte-identical to what it produced.
 */
function flattenModule(
  this: ShaderTarget | void,
  module: wgsir.Module,
  state: FlattenState,
): FlattenResult {
  const flattener = new WgslFlattener(state, module);

  let template: string;
  try {
    flattener.reserveFixedNames();
    for (const root of module.roots) {
      flattener.nameOf(root);
    }
    template = module.template ? flattener.raw(module.template) : '';
    // The standalone printer defaults to WGSL. A target borrowing it may use another
    // language for the template.
    if (template && (this?.languageKey ?? 'wgsl') === 'wgsl') {
      template = flattener.hoistDirectives(template, true);
    }
  } catch (error) {
    // Nothing of a failed flattening stays in `state`, so flattening again (e.g. after fixing
    // what made it throw) gives the same names as a first attempt would have
    flattener.rollback();
    throw error;
  }
  // Caller-supplied extensions always print. A lowered module also carries
  // fragment enables so it can still be flattened in a fresh namespace.
  const lowered = state.lowered?.get(module);
  const extensions =
    lowered && state.enabled
      ? module.enables.filter((ext, i) => i < lowered.optionCount || !state.enabled?.has(ext))
      : module.enables;
  flattener.commit();

  const declarations = flattener.declarations;
  let code = '';
  for (let i = 0; i < declarations.length; i++) {
    code += `${i === 0 ? '' : '\n\n'}${(declarations[i] as FlattenedDeclaration).code}`;
  }
  // Hoisting changes where the template prints, but it still belongs to the caller.
  if (flattener.templateDirective !== undefined)
    declarations.splice(flattener.templateDirective, 1);
  // The template follows the declarations without a separator, it brings its own whitespace
  code += template;

  if (extensions.length > 0) {
    let enables = '';
    for (const extension of new Set(extensions)) {
      enables += `enable ${extension};\n`;
    }
    code = `${enables}\n${code}`;
  }

  return { code, declarations };
}

export const flattenWgsl: ShaderTarget['flatten'] = flattenModule;

export const wgslTarget: ShaderTarget = {
  languageKey: 'wgsl',
  flatten: flattenWgsl,
};

/**
 * Spells out a type for error messages. Unlike flattening, it doesn't need any state: structs
 * print their name hint, and types that can't be spelled out in WGSL still get a readable name.
 */
export function stringifyType(type: wgsir.TypeNode): string {
  return typeName(type, undefined);
}

/** Whether `code` is more than whitespace and comments */
function hasTokens(code: string): boolean {
  return !rawTokens(code).next().done;
}

// ---------------------------------------------------------------------------------------------
// Spelling of types and literals
// ---------------------------------------------------------------------------------------------

const INDENTS: string[] = [''];

function indent(depth: number): string {
  for (let i = INDENTS.length; i <= depth; i++) {
    INDENTS.push(`${INDENTS[i - 1]}  `);
  }
  return INDENTS[depth] as string;
}

/** Indexed by `kind - TAG_TYPE`, from `abstractInt` to `voidType` */
const scalarNames = ['abstractInt', 'abstractFloat', 'f32', 'i32', 'u32', 'f16', 'bool', 'void'];

/** Indexed by `kind - texture1dKind`: sampled, then depth textures, then `textureExternal` */
const textureNames = [
  'texture_1d',
  'texture_2d',
  'texture_2d_array',
  'texture_3d',
  'texture_cube',
  'texture_cube_array',
  'texture_multisampled_2d',
  'texture_depth_2d',
  'texture_depth_2d_array',
  'texture_depth_cube',
  'texture_depth_cube_array',
  'texture_depth_multisampled_2d',
  'texture_external',
];

const storageTextureNames = [
  'texture_storage_1d',
  'texture_storage_2d',
  'texture_storage_2d_array',
  'texture_storage_3d',
];

const matrixSizes = ['2x2', '2x3', '2x4', '3x2', '3x3', '3x4', '4x2', '4x3', '4x4'];

/** The suffix of vector and matrix shorthands (`vec3f`, `mat2x2h`) */
function shorthandSuffix(scalar: wgsir.TypeNode | undefined): string {
  switch (scalar) {
    case wgsir.f32:
      return 'f';
    case wgsir.f16:
      return 'h';
    case wgsir.i32:
      return 'i';
    case wgsir.u32:
      return 'u';
    case wgsir.abstractInt:
    case wgsir.abstractFloat:
    case undefined:
      // Abstract, only valid in constructor position (`vec3(1, 2, 3)`)
      return '';
  }
  return `<${typeName(scalar, undefined)}>`;
}

// An array's type is only spellable if its element type is, recursively.
function needsInference(type: wgsir.TypeNode): boolean {
  if (typeof type === 'number') return type === wgsir.abstractInt || type === wgsir.abstractFloat;
  if (type[0] === wgsir.arrayKind || type[0] === wgsir.arrayExprKind)
    return needsInference(type[1]);
  if (wgsir.isVectorType(type) || wgsir.isMatrixType(type))
    return type[1] === undefined || !wgsir.isScalarType(type[1]);
  return type[0] === wgsir.intrinsicTypeKind;
}

/**
 * @param fl The flattener to name (and emit) structs with, or `undefined` for a stateless
 *   spelling meant for humans.
 */
function typeName(type: wgsir.TypeNode, fl: WgslFlattener | undefined): string {
  if (typeof type === 'number') {
    if (type >= wgsir.TAG_TYPE && type <= wgsir.voidType) {
      const name = scalarNames[type - wgsir.TAG_TYPE] as string;
      // Abstract types and `void` only exist in TypeGPU
      if (fl && !wgsir.isScalarType(type)) {
        throw new Error(`${name} has no representation in WGSL`);
      }
      return name;
    }
    if (type >= wgsir.textureDepth2d && type <= wgsir.textureExternal) {
      return textureNames[type - wgsir.texture1dKind] as string;
    }
    switch (type) {
      case wgsir.sampler:
        return 'sampler';
      case wgsir.samplerComparison:
        return 'sampler_comparison';
    }
    throw new Error(`Unknown type node: ${type}`);
  }

  const kind = type[0];
  switch (kind) {
    case wgsir.vec2Kind:
    case wgsir.vec3Kind:
    case wgsir.vec4Kind:
      return `vec${kind - wgsir.vec2Kind + 2}${shorthandSuffix(type[1])}`;
    case wgsir.structKind:
      return fl ? fl.nameOf(type) : (type[1] ?? '<unnamed>');
    case wgsir.arrayKind: {
      const element = typeName(type[1], fl);
      return type[2] === 0 ? `array<${element}>` : `array<${element}, ${type[2]}>`;
    }
    case wgsir.arrayExprKind: {
      const element = typeName(type[1], fl);
      return `array<${element}, ${fl ? fl.expr(type[2]) : describeExpr(type[2])}>`;
    }
    case wgsir.atomicKind:
      return `atomic<${typeName(type[1], fl)}>`;
    case wgsir.ptrKind:
      // The access mode is only spelled out for storage pointers, the others have a fixed one
      return type[1] === 'storage'
        ? `ptr<storage, ${typeName(type[2], fl)}, ${type[3]}>`
        : `ptr<${type[1]}, ${typeName(type[2], fl)}>`;
    case wgsir.externalNameKind:
      return type[1];
    case wgsir.intrinsicTypeKind: {
      const inner = typeName(type[1], undefined);
      if (fl) {
        throw new Error(
          `The type '${inner}' cannot be spelled out in WGSL, it can only be inferred (e.g. 'let r = frexp(x);')`,
        );
      }
      return inner;
    }
    case wgsir.bufferKind: {
      const byteSize = type[1];
      if (fl && byteSize % 4 !== 0 && !fl.hasF16) {
        throw new Error(
          `d.buffer(${byteSize}) needs the 'f16' extension, without it buffer sizes have to be a multiple of 4.`,
        );
      }
      return byteSize === 0 ? 'buffer' : `buffer<${byteSize}>`;
    }
    case wgsir.textureStorage1dKind:
    case wgsir.textureStorage2dKind:
    case wgsir.textureStorage2dArrayKind:
    case wgsir.textureStorage3dKind:
      return `${storageTextureNames[kind - wgsir.textureStorage1dKind]}<${type[1]}, ${type[2]}>`;
  }

  if (kind >= wgsir.mat2x2Kind && kind <= wgsir.mat4x4Kind) {
    return `mat${matrixSizes[kind - wgsir.mat2x2Kind]}${shorthandSuffix(type[1])}`;
  }
  if (kind >= wgsir.texture1dKind && kind <= wgsir.textureMultisampled2dKind) {
    return `${textureNames[kind - wgsir.texture1dKind]}<${typeName(type[1] as wgsir.TypeNode, undefined)}>`;
  }
  throw new Error(`Unknown type node: ${kind}`);
}

/** A stateless description of an expression for error messages, e.g. the count of an array */
function describeExpr(expr: wgsir.Expr): string {
  if (expr[0] === wgsir.literalKind) {
    return expr[3] ?? literal(expr[1], expr[2]);
  }
  if (expr[0] === wgsir.externalValueKind) {
    return expr[2][1];
  }
  if (wgsir.isValueDecl(expr)) {
    return expr[2] ?? '<unnamed>';
  }
  return '...';
}

/** Same spelling as the single-pass generator used (`1f`, `2u`, `3i`, `1.5`, `1e-7f`, `true`) */
function literal(type: wgsir.TypeNode, value: number | boolean): string {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (!Number.isFinite(value)) {
    throw new Error(
      `Value '${value}' (${stringifyType(type)}) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.`,
    );
  }

  switch (type) {
    case wgsir.abstractInt:
      return `${value}`;
    case wgsir.u32:
      return `${value}u`;
    case wgsir.i32:
      return `${value}i`;
  }

  // Picking the shorter of the two spellings. The exponential one is at least 4 characters long
  // (`1e+5`), so it's only worth computing for longer decimals.
  const decimal =
    type === wgsir.abstractFloat && Number.isInteger(value) ? `${value}.` : `${value}`;
  let base = decimal;
  if (decimal.length > 4) {
    const exp = value.toExponential();
    if (exp.length < decimal.length) {
      base = exp;
    }
  }

  switch (type) {
    case wgsir.f32:
      return `${base}f`;
    case wgsir.f16:
      return `${base}h`;
  }
  return base;
}

/** Indexed by `kind - TAG_ATTRIBUTE`, from `alignKind` to `workgroupSizeKind` */
const attributeNames = [
  'align',
  'size',
  'location',
  'interpolate',
  'builtin',
  'invariant',
  'group',
  'binding',
  'vertex',
  'fragment',
  'compute',
  'workgroup_size',
];

function attributeName(kind: number): string {
  const name = attributeNames[kind - wgsir.TAG_ATTRIBUTE];
  if (name === undefined) {
    throw new Error(`Unknown attribute node: ${kind}`);
  }
  return name;
}

function attributes(attribs: readonly wgsir.AttributeNode[], fl: WgslFlattener): string {
  let result = '';
  for (const attrib of attribs) {
    if (typeof attrib === 'number') {
      // `@invariant`, `@vertex`, `@fragment` and `@compute` have no arguments
      result += `@${attributeName(attrib)} `;
      continue;
    }

    const kind = attrib[0];
    if (kind === wgsir.attributeKind) {
      const args = attrib[2];
      if (args.length === 0) {
        result += `@${attrib[1]} `;
        continue;
      }
      let argList = '';
      for (let i = 0; i < args.length; i++) {
        const arg = args[i] as wgsir.Expr | string;
        argList += `${i === 0 ? '' : ', '}${typeof arg === 'string' ? arg : fl.expr(arg)}`;
      }
      result += `@${attrib[1]}(${argList}) `;
      continue;
    }

    let argList: string | number | undefined;
    if (kind === wgsir.groupKind || kind === wgsir.bindingKind) {
      argList = attrib[1] >= 0 ? attrib[1] : fl.bindings?.get(attrib);
      if (argList === undefined) {
        throw new Error('Internal error, the module has no bind group index for an attribute.');
      }
    } else {
      // The other arguments are numbers or WGSL tokens, the optional ones come last
      argList = attrib[1];
      for (let i = 2; i < attrib.length && attrib[i] !== undefined; i++) {
        argList += `, ${attrib[i]}`;
      }
    }
    result += `@${attributeName(kind)}(${argList}) `;
  }
  return result;
}

/**
 * The single-pass generator resolved most expressions on the spot, but references to global
 * values (and pointers to them) stayed unresolved until the enclosing expression or declaration
 * was put together. So whenever operands are combined, the ones that aren't deferred come first,
 * then the callee of a call (or the constructed type, or the name of a local declaration), and
 * the deferred ones last. Mirroring that keeps the names, and the order of declarations, the same.
 */
function isDeferred(expr: wgsir.Expr): boolean {
  let node = expr;
  // Swizzles were kept as objects until used, pointers were too
  while (
    node[0] === wgsir.swizzleKind ||
    node[0] === wgsir.addressOfKind ||
    node[0] === wgsir.derefKind
  ) {
    if (node[0] === wgsir.addressOfKind && node[3] === true) {
      // Bare pointers were spelled out by the standard library on the spot (`&${value}`)
      return false;
    }
    node = node[2];
  }
  const kind = node[0];
  return (
    kind === wgsir.globalVarKind || kind === wgsir.globalConstKind || kind === wgsir.overrideKind
  );
}

// Positions of an operand, other than the operand of a binary operator, where a bare operation
// can't stay bare (see `needsParens`)
/** The operand of `-x`, `!x`, `~x`, `&x` or `*x` */
const PREFIX = 'prefix';
/** The object of `x.member`, `x.xyz` or `x[i]` */
const POSTFIX = 'postfix';

const LOGICAL = 1;
const RELATIONAL = 2;
const SHIFT = 3;
const ADDITIVE = 4;
const MULTIPLICATIVE = 5;
/** How tightly each binary operator binds in WGSL. Bitwise operators are missing (0). */
const binaryLevels: Record<string, number> = {
  '||': LOGICAL,
  '&&': LOGICAL,
  '<': RELATIONAL,
  '>': RELATIONAL,
  '<=': RELATIONAL,
  '>=': RELATIONAL,
  '==': RELATIONAL,
  '!=': RELATIONAL,
  '<<': SHIFT,
  '>>': SHIFT,
  '+': ADDITIVE,
  '-': ADDITIVE,
  '*': MULTIPLICATIVE,
  '/': MULTIPLICATIVE,
  '%': MULTIPLICATIVE,
};

/**
 * Whether `op` can be printed without parentheses as an operand of `parent`, following the
 * WGSL grammar: `a * b + c`, `a + b < c` and `a < b && c` are fine, but `a + b * c` would read
 * differently, and WGSL doesn't allow mixing some operators at all (`a & b + c`, `a << b * c`,
 * `a && b || c`).
 */
function fitsBare(op: string, parent: string, left: boolean): boolean {
  if (parent === PREFIX || parent === POSTFIX) {
    return false;
  }
  const inner = binaryLevels[op] ?? 0;
  switch (binaryLevels[parent] ?? 0) {
    case LOGICAL:
      return inner >= RELATIONAL || (left && op === parent);
    case RELATIONAL:
      return inner >= SHIFT;
    case SHIFT:
      return false;
    case ADDITIVE:
      return inner === MULTIPLICATIVE || (left && inner === ADDITIVE);
    case MULTIPLICATIVE:
      return left && inner === MULTIPLICATIVE;
  }
  // `a & b & c`, `a | b | c` and `a ^ b ^ c` are the only chains of bitwise operators
  return left && op === parent;
}

/** A cheap check before `needsParens`, for the operands of binary operations */
function mayBeBare(expr: wgsir.Expr): boolean {
  const kind = expr[0];
  return kind === wgsir.binaryKind || kind === wgsir.unaryKind || kind === wgsir.addressOfKind;
}

/**
 * Whether `operand` has to be parenthesized in the given position. Bare operations (see
 * `binaryKind`) are only a preference of the generator, honored where they keep the meaning of
 * the tree: everywhere a whole expression goes (statements, arguments, indices, initializers,
 * `for` headers), and as an operand of an operator that binds looser.
 *
 * @param parent The binary operator `operand` is an operand of, `PREFIX` or `POSTFIX`.
 */
function needsParens(operand: wgsir.Expr, parent: string, left: boolean): boolean {
  switch (operand[0]) {
    case wgsir.binaryKind:
      return operand[5] === true && !fitsBare(operand[2], parent, left);
    case wgsir.unaryKind:
      // `~x` was always bare. Prefix operators bind tighter than any binary operator.
      return (operand[4] === true || operand[2] === '~') && parent === POSTFIX;
    case wgsir.addressOfKind:
      return operand[3] === true && parent === POSTFIX;
  }
  return false;
}

/**
 * Operations and calls, whose first operand (the left operand, or the first argument) `#chain`
 * flattens without recursing into it when it's one of them too. That's how long chains like
 * `max(max(max(a, b), c), d)` or `a + b + c + d` are shaped. Such an operand is never deferred,
 * so it's always the first thing flattened.
 */
function isChainLink(expr: wgsir.Expr): boolean {
  const kind = expr[0];
  return (
    kind === wgsir.binaryKind ||
    kind === wgsir.callKind ||
    kind === wgsir.builtinCallKind ||
    kind === wgsir.constructKind
  );
}

/**
 * How long a chain has to be for `#chain` to flatten it. Shorter ones (most of them) recurse,
 * which is cheaper and stays well within the stack.
 */
const LONG_CHAIN = 64;

/** Whether at least `LONG_CHAIN` chain links follow, see `isChainLink` */
function isLongChain(expr: wgsir.Expr): boolean {
  let node: wgsir.Expr | undefined = expr;
  for (let i = 0; i < LONG_CHAIN; i++) {
    node = chainedOperand(node);
    if (node === undefined) {
      return false;
    }
  }
  return true;
}

/** The first operand of a chain link (see `isChainLink`), if it's a chain link too */
function chainedOperand(expr: wgsir.Expr): wgsir.Expr | undefined {
  const first =
    expr[0] === wgsir.binaryKind
      ? expr[3]
      : expr[0] === wgsir.constructKind
        ? expr[2][0]
        : (expr as wgsir.CallNode | wgsir.BuiltinCallNode)[3][0];
  return first !== undefined && isChainLink(first) ? first : undefined;
}

/**
 * Whether the identifier is a valid ASCII identifier, checked without the regexes of
 * `validateIdentifier` (the common case). `sanitizePrimer` leaves these as they are.
 */
function isPlainIdentifier(id: string): boolean {
  const length = id.length;
  if (length === 0) {
    return false;
  }
  for (let i = 0; i < length; i++) {
    const c = id.charCodeAt(i);
    const isLetter = (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95; // a-z A-Z _
    if (!isLetter && (i === 0 || c < 48 || c > 57)) {
      return false;
    }
  }
  // '_' and anything starting with '__' are reserved
  return !(id.charCodeAt(0) === 95 && (length === 1 || id.charCodeAt(1) === 95));
}

function isValidIdentifier(id: string): boolean {
  return isPlainIdentifier(id) || validateIdentifier(id).success;
}

/** Whether a global declaration declares an identifier (see `nameOf`) */
function declaresName(decl: wgsir.GlobalDecl): boolean {
  switch (decl[0]) {
    case wgsir.rawDeclKind:
      return decl[3].includes(decl);
    case wgsir.constAssertKind:
    case wgsir.directiveKind:
      return false;
  }
  return true;
}

function nameHintOf(decl: wgsir.GlobalDecl): string | undefined {
  return decl[0] === wgsir.structKind ? decl[1] : (decl as wgsir.FnDecl)[2];
}

// ---------------------------------------------------------------------------------------------
// Flattening
// ---------------------------------------------------------------------------------------------

/** How many open locals make looking names up in a map worth it, see `#openIndex` */
const INDEX_LOCALS_FROM = 128;

class WgslFlattener {
  readonly declarations: FlattenedDeclaration[] = [];
  readonly #state: FlattenState;
  readonly hasF16: boolean;
  /** Indices of the `@group` and `@binding` attributes that depend on the module */
  readonly bindings: wgsir.Module['bindings'];

  /**
   * Names of the global declarations this flattening reached, including the ones being
   * flattened right now (so that self-references resolve). They only go to `state.names` once
   * the whole flattening succeeded (see `commit`), so a flattening that throws half-way doesn't
   * leave `state` claiming declarations were emitted that the caller never got.
   */
  readonly #names = new Map<object, string>();
  /** Names this flattening added to `state.takenGlobalNames`, given back by `rollback` */
  readonly #takenNames: string[] = [];
  readonly #claims: ClaimedNames | undefined;
  readonly #localNames = new Map<object, string>();
  /**
   * Names of the locals in every block that's open, across all functions being flattened
   * (a function reached from the body of another one is flattened in the middle of it).
   * Leaving a block truncates the array back to where it was when entering it.
   */
  readonly #openLocals: string[] = [];
  /**
   * The index of the innermost occurrence of each name in `#openLocals`, kept only while there
   * are many open locals. Scanning the usual handful is faster than keeping a map up to date,
   * but scanning thousands for every new local is quadratic.
   */
  #openIndex: Map<string, number> | undefined;
  /**
   * While `#openIndex` exists: for each entry of `#openLocals`, the index of the previous
   * occurrence of its name, or -1
   */
  readonly #shadowed: number[] = [];
  /** Where the locals of the innermost function being flattened start in `#openLocals` */
  #fnStart = 0;
  /** For each base name, the length of the run `base_1`, `base_2`, ... of taken global names */
  readonly #globalSuffixes = new Map<string, number>();
  /**
   * For each base name, a suffix below which every `base_k` is taken for the locals of the
   * innermost function being flattened, so that many locals with the same hint don't retry all
   * the suffixes before theirs. Created on demand, one per function.
   */
  #localSuffixes: Map<string, number> | undefined;
  /**
   * How to undo the changes to `#localSuffixes` when locals go out of scope: triples of the
   * index in `#openLocals` of the local that changed it, the base name and the previous suffix.
   */
  readonly #localSuffixLog: (string | number)[] = [];
  /** Suffix counter of the 'random' strategy */
  #uniqueId = 0;
  /** How many of `declarations` are directives, which are kept at the front */
  #directives = 0;
  templateDirective: number | undefined;
  #enabled: Set<string> | undefined;
  /** The stack of `#chain`, shared by all of its calls */
  readonly #links: unknown[] = [];

  readonly #fixedNames: wgsir.Module['fixedNames'];
  /** Only when `state.records` is set: the direct dependencies of each declaration on the walk */
  readonly #deps: wgsir.GlobalDecl[][] | undefined;
  readonly #records: [wgsir.GlobalDecl | undefined, FlatRecord][] | undefined;

  constructor(state: FlattenState, module: wgsir.Module) {
    this.#state = state;
    if (state.records) {
      const roots: wgsir.GlobalDecl[] = [];
      this.#deps = [roots];
      this.#records = [[undefined, { entry: { name: undefined, code: '' }, deps: roots }]];
    }
    this.#fixedNames = module.fixedNames;
    if (state.reserved || state.claims.length) {
      this.#claims = new ClaimedNames(
        state,
        (decl) =>
          this.#fixedNames?.get(decl) ??
          (declaresName(decl) ? this.#nameGlobal(nameHintOf(decl)) : ''),
      );
    }
    this.hasF16 = module.enables.includes('f16');
    this.bindings = module.bindings;
    if (module.enables.length) this.#enabled = new Set(module.enables);
  }

  /** Reserve before generated names, with the same rollback as ordinary names. */
  reserveFixedNames(): void {
    if (!this.#fixedNames) return;
    const state = this.#state;
    for (const [decl, name] of this.#fixedNames) {
      if (state.names.has(decl)) continue;
      const source = state.claimSource?.(decl);
      if (source && state.reserved?.has(source.key)) continue;
      if (state.takenGlobalNames.has(name)) {
        throw new Error(`Raw WGSL identifier '${name}' is already taken in this namespace.`);
      }
      state.takenGlobalNames.add(name);
      this.#takenNames.push(name);
    }
  }

  /** Records the names of the declarations emitted by this flattening in `state` */
  commit(): void {
    const state = this.#state;
    const names = state.names;
    for (const [decl, name] of this.#names) {
      names.set(decl, name);
    }
    for (const [decl, record] of this.#records ?? []) {
      state.records?.set(decl, record);
    }
    this.#claims?.commit();
    if (this.#enabled) {
      for (const extension of this.#enabled) (state.enabled ??= new Set()).add(extension);
    }
  }

  /** Gives back the global names this flattening took, after it failed */
  rollback(): void {
    const takenGlobalNames = this.#state.takenGlobalNames;
    for (const name of this.#takenNames) {
      takenGlobalNames.delete(name);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Names
  // -------------------------------------------------------------------------------------------

  #isTaken(name: string, local: boolean): boolean {
    if (
      this.#state.takenGlobalNames.has(name) ||
      bannedTokens.has(name) ||
      builtins.has(name) ||
      templateEnumerants.has(name)
    ) {
      return true;
    }
    // Locals only clash with the visible locals of their own function, while globals avoid the
    // locals of every function on the stack, since they might be referenced from any of them.
    const start = local ? this.#fnStart : 0;
    const openIndex = this.#openIndex;
    if (openIndex !== undefined) {
      const index = openIndex.get(name);
      return index !== undefined && index >= start;
    }
    const openLocals = this.#openLocals;
    for (let i = openLocals.length - 1; i >= start; i--) {
      if (openLocals[i] === name) {
        return true;
      }
    }
    return false;
  }

  #openLocal(name: string): void {
    if (this.#openIndex === undefined && this.#openLocals.length < INDEX_LOCALS_FROM - 1) {
      this.#openLocals.push(name);
    } else {
      this.#openIndexedLocal(name);
    }
  }

  #openIndexedLocal(name: string): void {
    const openLocals = this.#openLocals;
    const openIndex = this.#openIndex;
    if (openIndex !== undefined) {
      this.#shadowed.push(openIndex.get(name) ?? -1);
      openIndex.set(name, openLocals.length);
      openLocals.push(name);
    } else if (openLocals.push(name) >= INDEX_LOCALS_FROM) {
      const index = new Map<string, number>();
      const shadowed = this.#shadowed;
      for (let i = 0; i < openLocals.length; i++) {
        const local = openLocals[i] as string;
        shadowed.push(index.get(local) ?? -1);
        index.set(local, i);
      }
      this.#openIndex = index;
    }
  }

  /** Takes the locals declared since `#openLocals` had the length `mark` out of scope */
  #closeLocals(mark: number): void {
    if (this.#openIndex === undefined && this.#localSuffixLog.length === 0) {
      this.#openLocals.length = mark;
    } else {
      this.#closeIndexedLocals(mark);
    }
  }

  #closeIndexedLocals(mark: number): void {
    const openLocals = this.#openLocals;
    const openIndex = this.#openIndex;
    if (openIndex !== undefined) {
      const shadowed = this.#shadowed;
      if (mark < INDEX_LOCALS_FROM / 2) {
        // Back to scanning
        this.#openIndex = undefined;
        shadowed.length = 0;
      } else {
        for (let i = openLocals.length - 1; i >= mark; i--) {
          const previous = shadowed[i] as number;
          if (previous === -1) {
            openIndex.delete(openLocals[i] as string);
          } else {
            openIndex.set(openLocals[i] as string, previous);
          }
        }
        shadowed.length = mark;
      }
    }
    openLocals.length = mark;

    const log = this.#localSuffixLog;
    while (log.length > 0 && (log[log.length - 3] as number) >= mark) {
      const previous = log.pop() as number;
      const base = log.pop() as string;
      log.pop();
      // The log only has entries while `#localSuffixes` exists
      (this.#localSuffixes as Map<string, number>).set(base, previous);
    }
  }

  #uniqueName(hint: string | undefined, local: boolean): string {
    const base = hint !== undefined && isPlainIdentifier(hint) ? hint : sanitizePrimer(hint);
    if (this.#state.strategy === 'random') {
      let name = `${base}_${this.#uniqueId++}`;
      while (this.#isTaken(name, local)) {
        name = `${base}_${this.#uniqueId++}`;
      }
      return name;
    }
    if (!this.#isTaken(base, local)) {
      return base;
    }
    // Global names are taken for good, so the search for a free suffix can start after the
    // longest run of `base_1`, `base_2`, ... that are known to be global names. Without that,
    // naming the n-th declaration with the same hint would retry all n - 1 taken names.
    const takenGlobalNames = this.#state.takenGlobalNames;
    let known = this.#globalSuffixes.get(base) ?? 0;
    let index = known;
    // Locals can also skip the suffixes taken by the earlier locals of their function
    const localSuffix = (local && this.#localSuffixes?.get(base)) || 0;
    if (localSuffix > index) {
      index = localSuffix;
    }
    const start = index;
    let name: string;
    do {
      name = `${base}_${++index}`;
      if (known === index - 1 && takenGlobalNames.has(name)) {
        known = index;
      }
    } while (this.#isTaken(name, local));
    // A global name continues the run, the caller adds it to `takenGlobalNames`
    this.#globalSuffixes.set(base, !local && known === index - 1 ? index : known);
    // Every suffix up to `index` is taken while this local is in scope (the caller opens it).
    // Only worth remembering when some had to be skipped, which spares most functions the map.
    if (local && index > start + 1) {
      this.#localSuffixLog.push(this.#openLocals.length, base, localSuffix);
      (this.#localSuffixes ??= new Map()).set(base, index);
    }
    return name;
  }

  #nameLocal(decl: wgsir.LocalDecl | wgsir.ParamDecl): string {
    const hint = decl[2];
    // Locals keep their hint when they can, even with the 'random' strategy
    const name =
      hint !== undefined && isValidIdentifier(hint) && !this.#isTaken(hint, true)
        ? hint
        : this.#uniqueName(hint, true);
    this.#openLocal(name);
    this.#localNames.set(decl, name);
    return name;
  }

  #nameGlobal(hint: string | undefined): string {
    const name = this.#uniqueName(hint, false);
    this.#state.takenGlobalNames.add(name);
    this.#takenNames.push(name);
    return name;
  }

  /**
   * The name of a global declaration, emitting the declaration first if it hasn't been yet.
   * Declarations without a name of their own (raw declarations that don't reference themselves)
   * return ''.
   */
  nameOf(decl: wgsir.GlobalDecl): string {
    const state = this.#state;
    this.#deps?.at(-1)?.push(decl);
    const known = this.#names.get(decl) ?? state.names.get(decl);
    if (known !== undefined) {
      return known;
    }
    // When raw WGSL came first, retain every parsed root for future cache hits,
    // including directives with no name of their own.
    const alias = state.aliasName?.(decl);
    if (alias !== undefined) {
      this.#names.set(decl, alias);
      return alias;
    }

    const reservation = this.#claims?.lookup(decl);
    if (reservation?.claimed) return reservation.name;
    const reserved = reservation?.name ?? this.#fixedNames?.get(decl);

    let name: string | undefined;
    let code: string;
    let directive = false;
    const deps: wgsir.GlobalDecl[] | undefined = this.#deps && [];
    if (deps) this.#deps?.push(deps);
    switch (decl[0]) {
      case wgsir.structKind: {
        name = reserved ?? this.#nameGlobal(decl[1]);
        this.#names.set(decl, name);
        code = `struct ${name} {\n`;
        for (const member of decl[2]) {
          code += `  ${attributes(member[2], this)}${member[0]}: ${typeName(member[1], this)},\n`;
        }
        code += '}';
        break;
      }
      case wgsir.fnKind: {
        name = reserved ?? this.#nameGlobal(decl[2]);
        this.#names.set(decl, name);
        code = this.#fn(decl, name);
        break;
      }
      case wgsir.rawDeclKind: {
        if (decl[3].includes(decl)) {
          name = reserved ?? this.#nameGlobal(decl[2]);
          this.#names.set(decl, name);
        } else {
          this.#names.set(decl, '');
        }
        code = this.hoistDirectives(this.raw(decl[3]));
        if (!code) {
          this.#record(decl, deps, { name, code });
          return name ?? '';
        }
        break;
      }
      case wgsir.globalVarKind: {
        name = reserved ?? this.#nameGlobal(decl[2]);
        this.#names.set(decl, name);
        const addressSpace = decl[3];
        code = attributes(decl[6], this);
        if (addressSpace === undefined || addressSpace === 'handle') {
          code += 'var ';
        } else if (decl[4] !== undefined && addressSpace === 'storage') {
          code += `var<storage, ${decl[4]}> `;
        } else {
          code += `var<${addressSpace}> `;
        }
        code += decl[5] && needsInference(decl[1]) ? name : `${name}: ${typeName(decl[1], this)}`;
        code += decl[5] === undefined ? ';' : ` = ${this.expr(decl[5])};`;
        break;
      }
      case wgsir.globalConstKind: {
        name = reserved ?? this.#nameGlobal(decl[2]);
        this.#names.set(decl, name);
        const type = decl[1];
        const init = this.expr(decl[3]);
        code = needsInference(type)
          ? `const ${name} = ${init};`
          : `const ${name}: ${typeName(type, this)} = ${init};`;
        break;
      }
      case wgsir.overrideKind: {
        name = reserved ?? this.#nameGlobal(decl[2]);
        this.#names.set(decl, name);
        code = `${attributes(decl[4], this)}override ${name}: ${typeName(decl[1], this)}`;
        code += decl[3] === undefined ? ';' : ` = ${this.expr(decl[3])};`;
        break;
      }
      case wgsir.aliasKind: {
        name = reserved ?? this.#nameGlobal(decl[2]);
        this.#names.set(decl, name);
        code = `alias ${name} = ${typeName(decl[1], this)};`;
        break;
      }
      case wgsir.constAssertKind:
        this.#names.set(decl, '');
        code = `const_assert ${this.expr(decl[1])};`;
        break;
      case wgsir.directiveKind:
        code =
          decl[1] === 'diagnostic'
            ? `diagnostic(${decl[2].join(', ')});`
            : `${decl[1]} ${decl[2].join(', ')};`;
        directive = true;
        break;
      default:
        throw new Error(`Not a global declaration: ${(decl as wgsir.IRNode[])[0]}`);
    }

    this.#names.set(decl, name ?? '');
    const entry = { name, code };
    if (directive) {
      // Directives have to come before every declaration, wherever the walk reached them
      this.declarations.splice(this.#directives++, 0, entry);
    } else {
      this.declarations.push(entry);
    }
    this.#record(decl, deps, entry);
    return name ?? '';
  }

  #record(
    decl: wgsir.GlobalDecl,
    deps: wgsir.GlobalDecl[] | undefined,
    entry: FlattenedDeclaration,
  ): void {
    if (deps) {
      this.#deps?.pop();
      this.#records?.push([decl, { entry, deps }]);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Functions and statements
  // -------------------------------------------------------------------------------------------

  #fn(decl: wgsir.FnDecl, name: string): string {
    const prevFnStart = this.#fnStart;
    const prevLocalSuffixes = this.#localSuffixes;
    this.#fnStart = this.#openLocals.length;
    this.#localSuffixes = undefined;

    // Same order as the single-pass generator: parameter names, the body, parameter types,
    // and the return type last (it used to be inferred from the body).
    const params = decl[3];
    for (const param of params) {
      this.#nameLocal(param);
    }

    const statements = decl[4][1];
    const last = statements[statements.length - 1];
    // A trailing `return;` in the function body is redundant
    const end =
      typeof last === 'object' && last[0] === wgsir.returnKind && last[1] === undefined
        ? statements.length - 1
        : statements.length;
    const body = this.#lines(statements, 1, end);

    // Signatures of functions that used to be WGSL strings had no whitespace in their types
    const signatureType =
      decl[7] === true
        ? (type: wgsir.TypeNode) => typeName(type, this).replace(/\s/g, '')
        : (type: wgsir.TypeNode) => typeName(type, this);
    let paramList = '';
    for (let i = 0; i < params.length; i++) {
      const param = params[i] as wgsir.ParamDecl;
      paramList += `${i === 0 ? '' : ', '}${attributes(param[3], this)}${this.#localNames.get(param)}: ${signatureType(param[1])}`;
    }

    const returnType = decl[1];
    const head =
      returnType === wgsir.voidType
        ? `(${paramList}) `
        : `(${paramList}) -> ${attributes(decl[6], this)}${signatureType(returnType)} `;

    this.#closeLocals(this.#fnStart);
    this.#fnStart = prevFnStart;
    this.#localSuffixes = prevLocalSuffixes;
    return `${attributes(decl[5], this)}fn ${name}${head}${body === '' ? '{}' : `{\n${body}}`}`;
  }

  /** `{ ... }` at the given depth, or '' if the block is empty */
  #block(block: wgsir.BlockNode, depth: number): string {
    const mark = this.#openLocals.length;
    const body = this.#lines(block[1], depth + 1);
    this.#closeLocals(mark);
    return body === '' ? '' : `{\n${body}${indent(depth)}}`;
  }

  #lines(statements: readonly wgsir.Stmt[], depth: number, end = statements.length): string {
    let body = '';
    for (let i = 0; i < end; i++) {
      const statement = statements[i] as wgsir.Stmt;
      if (statement === wgsir.blankLineStmt) {
        body += '\n';
        continue;
      }
      const line = this.#stmt(statement, depth);
      if (line !== '') {
        body += `${line}\n`;
      }
    }
    return body;
  }

  /** A statement without indentation and without the trailing ';', as in a `for` header */
  #inlineStmt(statement: wgsir.Stmt): string {
    return this.#stmt(statement, 0).slice(0, -1);
  }

  /**
   * The statement indented to `depth`, without a trailing newline. Statements that emit
   * nothing return ''.
   */
  #stmt(statement: wgsir.Stmt, depth: number): string {
    const pre = indent(depth);

    if (typeof statement === 'number') {
      switch (statement) {
        case wgsir.breakStmt:
          return `${pre}break;`;
        case wgsir.continueStmt:
          return `${pre}continue;`;
        case wgsir.discardStmt:
          return `${pre}discard;`;
        case wgsir.blankLineStmt:
          return '';
      }
      throw new Error(`Not a statement: ${statement}`);
    }

    switch (statement[0]) {
      case wgsir.letKind:
      case wgsir.varKind:
      case wgsir.constKind: {
        const keyword =
          statement[0] === wgsir.letKind ? 'let' : statement[0] === wgsir.varKind ? 'var' : 'const';
        const init = statement[3];
        if (init === undefined) {
          const name = this.#nameLocal(statement);
          return `${pre}${keyword} ${name}: ${typeName(statement[1], this)};`;
        }
        // An array reference can't be converted with a one-argument
        // constructor. Keep the annotation that materializes its elements.
        const type = statement[1];
        const annotation =
          typeof type === 'object' &&
          type[0] === wgsir.arrayKind &&
          needsInference(init[1]) &&
          !needsInference(type)
            ? `: ${typeName(type, this)}`
            : '';
        if (isDeferred(init)) {
          const name = this.#nameLocal(statement);
          return `${pre}${keyword} ${name}${annotation} = ${this.expr(init)};`;
        }
        const initCode = this.expr(init);
        return `${pre}${keyword} ${this.#nameLocal(statement)}${annotation} = ${initCode};`;
      }

      case wgsir.blockKind: {
        const block = this.#block(statement, depth);
        return block === '' ? '' : `${pre}${block}`;
      }

      case wgsir.assignKind: {
        const target = statement[2];
        const value = statement[3];
        if (target === undefined) {
          return `${pre}_ ${statement[1]} ${this.expr(value)};`;
        }
        if (isDeferred(target) && !isDeferred(value)) {
          const valueCode = this.expr(value);
          return `${pre}${this.expr(target)} ${statement[1]} ${valueCode};`;
        }
        const targetCode = this.expr(target);
        return `${pre}${targetCode} ${statement[1]} ${this.expr(value)};`;
      }

      case wgsir.incrementKind:
        return `${pre}${this.expr(statement[1])}++;`;

      case wgsir.decrementKind:
        return `${pre}${this.expr(statement[1])}--;`;

      case wgsir.ifKind: {
        let code = `${pre}if (${this.expr(statement[1])}) ${this.#block(statement[2], depth) || '{}'}`;
        const otherwise = statement[3];
        if (otherwise !== undefined) {
          // The generator nests the `if` of a JS `else if` in a block, since that's how it was
          // always printed, so only parsed WGSL gets here with an `if`.
          const alternate =
            otherwise[0] === wgsir.ifKind
              ? this.#stmt(otherwise, depth).slice(pre.length)
              : this.#block(otherwise, depth);
          // An empty `else` is left out
          if (alternate !== '') {
            code += `\n${pre}else ${alternate}`;
          }
        }
        return code;
      }

      case wgsir.forKind: {
        // The init statement is scoped to the loop
        const mark = this.#openLocals.length;
        const init = statement[1] === undefined ? '' : this.#inlineStmt(statement[1]);
        const condition = statement[2] === undefined ? '' : this.expr(statement[2]);
        const update = statement[3] === undefined ? '' : this.#inlineStmt(statement[3]);
        const body = this.#block(statement[4], depth);
        this.#closeLocals(mark);
        return `${pre}for (${init}; ${condition}; ${update}) ${body || '{}'}`;
      }

      case wgsir.whileKind: {
        const condition = this.expr(statement[1]);
        return `${pre}while (${condition}) ${this.#block(statement[2], depth) || '{}'}`;
      }

      case wgsir.loopKind: {
        // The continuing block sees the locals of the body
        const mark = this.#openLocals.length;
        let body = this.#lines(statement[1][1], depth + 1);
        if (statement[2] !== undefined) {
          const continuing = this.#block(statement[2], depth + 1);
          body += `${indent(depth + 1)}continuing ${continuing || '{}'}\n`;
        }
        this.#closeLocals(mark);
        return body === '' ? `${pre}loop {}` : `${pre}loop {\n${body}${pre}}`;
      }

      case wgsir.switchKind:
        return this.#switch(statement, depth);

      case wgsir.returnKind:
        return statement[1] === undefined
          ? `${pre}return;`
          : `${pre}return ${this.expr(statement[1])};`;

      case wgsir.breakIfKind:
        return `${pre}break if ${this.expr(statement[1])};`;

      case wgsir.constAssertKind:
        return `${pre}const_assert ${this.expr(statement[1])};`;

      case wgsir.attributedStmtKind: {
        const inner = this.#stmt(statement[2], depth);
        return inner === ''
          ? ''
          : `${pre}${attributes(statement[1], this)}${inner.slice(pre.length)}`;
      }

      case wgsir.commentKind:
        return statement[2] === true ? `${pre}/* ${statement[1]} */;` : `${pre}// ${statement[1]}`;

      case wgsir.exprStmtKind:
        return `${pre}${this.expr(statement[1])};`;

      case wgsir.useKind:
        this.nameOf(statement[1]);
        return '';

      case wgsir.rawStmtKind:
        return `${pre}${this.raw(statement[1])}`;

      case wgsir.callKind:
      case wgsir.builtinCallKind:
      case wgsir.rawExprKind: {
        const code = this.expr(statement);
        return code === '' ? '' : `${pre}${code};`;
      }
    }

    throw new Error(`Not a statement: ${(statement as wgsir.IRNode[])[0]}`);
  }

  #switch(statement: wgsir.SwitchNode, depth: number): string {
    const pre = indent(depth);
    const casePre = indent(depth + 1);
    const selector = statement[1];
    const clauses = statement[2];

    // The single-pass generator resolved deferred values last (see `isDeferred`): case
    // selectors after all of the case bodies, and the switch selector after that.
    const selectorCode = isDeferred(selector) ? undefined : this.expr(selector);

    const tests: (string | undefined)[] = [];
    for (const [caseSelectors] of clauses) {
      for (const caseSelector of caseSelectors) {
        if (caseSelector === undefined) {
          tests.push('default');
        } else {
          tests.push(isDeferred(caseSelector) ? undefined : this.expr(caseSelector));
        }
      }
    }

    const bodies: string[] = [];
    for (const [, block] of clauses) {
      const mark = this.#openLocals.length;
      const statements = block[1];
      let body = '';
      // Unlike in blocks, statements that emit nothing still take up a line
      for (let i = 0; i < statements.length; i++) {
        body += `${i === 0 ? '' : '\n'}${this.#stmt(statements[i] as wgsir.Stmt, depth + 2)}`;
      }
      bodies.push(body);
      this.#closeLocals(mark);
    }

    let code = '';
    let testIdx = 0;
    for (let i = 0; i < clauses.length; i++) {
      let testList = '';
      for (const caseSelector of (clauses[i] as wgsir.SwitchClause)[0]) {
        const test =
          tests[testIdx++] ?? this.expr(caseSelector as wgsir.Expr /* deferred, never default */);
        testList += testList === '' ? test : `, ${test}`;
      }
      code += `${i === 0 ? '' : '\n'}${casePre}case ${testList}: {\n${bodies[i]}\n${casePre}}`;
    }

    return `${pre}switch ${selectorCode ?? this.expr(selector)} {\n${code}\n${pre}}`;
  }

  // -------------------------------------------------------------------------------------------
  // Expressions
  // -------------------------------------------------------------------------------------------

  /**
   * @param parens Whether a bare operation has to be parenthesized after all, because of where
   *   it is (see `needsParens`).
   * @param first For `#chain`: the first operand of an operation or a call, already flattened.
   * @param builtinHead For `#chain`: the callee of a builtin call, already spelled.
   */
  expr(
    expr: wgsir.Expr,
    parens = false,
    first: string | undefined = undefined,
    builtinHead: string | undefined = undefined,
  ): string {
    switch (expr[0]) {
      case wgsir.literalKind:
        return expr[3] ?? literal(expr[1], expr[2]);

      case wgsir.binaryKind: {
        if (first === undefined && isChainLink(expr[3]) && isLongChain(expr)) {
          return this.#chain(expr, parens);
        }
        const op = expr[2];
        const lhsNode = expr[3];
        const rhsNode = expr[4];
        let lhs: string;
        let rhs: string;
        if (first !== undefined) {
          lhs = first;
          rhs = this.expr(rhsNode, mayBeBare(rhsNode) && needsParens(rhsNode, op, false));
        } else if (isDeferred(lhsNode) && !isDeferred(rhsNode)) {
          rhs = this.expr(rhsNode, mayBeBare(rhsNode) && needsParens(rhsNode, op, false));
          lhs = this.expr(lhsNode, mayBeBare(lhsNode) && needsParens(lhsNode, op, true));
        } else {
          lhs = this.expr(lhsNode, mayBeBare(lhsNode) && needsParens(lhsNode, op, true));
          rhs = this.expr(rhsNode, mayBeBare(rhsNode) && needsParens(rhsNode, op, false));
        }
        return expr[5] === true && !parens ? `${lhs} ${op} ${rhs}` : `(${lhs} ${op} ${rhs})`;
      }

      case wgsir.callKind:
      case wgsir.builtinCallKind: {
        const args = expr[3];
        if (
          first === undefined &&
          args.length > 0 &&
          isChainLink(args[0] as wgsir.Expr) &&
          isLongChain(expr)
        ) {
          return this.#chain(expr, parens);
        }
        return this.#withArgs(
          expr[0] === wgsir.callKind ? expr[2] : (builtinHead ?? this.#builtinHead(expr)),
          args,
          first,
        );
      }

      case wgsir.constructKind:
        if (
          first === undefined &&
          expr[2].length > 0 &&
          isChainLink(expr[2][0] as wgsir.Expr) &&
          isLongChain(expr)
        ) {
          return this.#chain(expr, parens);
        }
        return this.#withArgs(
          typeof expr[1] === 'object' && expr[1][0] === wgsir.arrayKind && needsInference(expr[1])
            ? 'array'
            : expr[1],
          expr[2],
          first,
        );

      case wgsir.unaryKind: {
        const op = expr[2];
        // `-` and `!` used to be std functions, `~` was the only operator printed as is
        if (op !== '~' && expr[4] !== true) {
          return `${op}(${this.expr(expr[3])})`;
        }
        const operand = this.expr(expr[3], needsParens(expr[3], PREFIX, false));
        // `-` before `-1i` or `-x` would make the `--` token
        if (op === '-' && operand.charCodeAt(0) === 45 /* - */) {
          return parens ? `(-(${operand}))` : `-(${operand})`;
        }
        return parens ? `(${op}${operand})` : `${op}${operand}`;
      }

      case wgsir.memberKind:
      case wgsir.swizzleKind:
        return `${this.expr(expr[2], needsParens(expr[2], POSTFIX, true))}.${expr[3]}`;

      case wgsir.indexKind: {
        const objectParens = needsParens(expr[2], POSTFIX, true);
        if (isDeferred(expr[2]) && !isDeferred(expr[3])) {
          const index = this.expr(expr[3]);
          return `${this.expr(expr[2], objectParens)}[${index}]`;
        }
        const object = this.expr(expr[2], objectParens);
        return `${object}[${this.expr(expr[3])}]`;
      }

      case wgsir.addressOfKind: {
        let operand = this.expr(expr[2], needsParens(expr[2], PREFIX, false));
        if (operand.charCodeAt(0) === 38 /* & */) {
          // `&` before `&x` would make the `&&` token
          operand = `(${operand})`;
        }
        return expr[3] === true && !parens ? `&${operand}` : `(&${operand})`;
      }

      case wgsir.derefKind:
        return `(*${this.expr(expr[2], needsParens(expr[2], PREFIX, false))})`;

      case wgsir.rawExprKind:
        return this.raw(expr[2]);

      case wgsir.externalValueKind:
        return expr[2][1];

      case wgsir.letKind:
      case wgsir.varKind:
      case wgsir.constKind:
      case wgsir.paramKind: {
        const name = this.#localNames.get(expr);
        if (name === undefined) {
          throw new Error(
            `Internal error, '${expr[2] ?? '<unnamed>'}' is referenced before its declaration.`,
          );
        }
        return name;
      }

      case wgsir.globalVarKind:
      case wgsir.globalConstKind:
      case wgsir.overrideKind:
        return this.nameOf(expr);
    }

    throw new Error(`Not an expression: ${(expr as wgsir.IRNode[])[0]}`);
  }

  /**
   * Operations and calls, flattened with a loop down their first operands instead of
   * recursion, so that long left-deep chains (e.g. `std.max` with thousands of arguments, which
   * becomes `max(max(max(a, b), c), ...)`) don't overflow the stack.
   */
  #chain(expr: wgsir.Expr, parens: boolean): string {
    // Triples of a link, whether it needs parentheses and the callee of a builtin call. The
    // callee is spelled on the way down, since a template argument (e.g. `bitcast<T>`) used to
    // be spelled before the arguments.
    const links = this.#links;
    const bottom = links.length;
    let node = expr;
    let nodeParens = parens;
    let head = node[0] === wgsir.builtinCallKind ? this.#builtinHead(node) : undefined;
    for (;;) {
      const first = chainedOperand(node);
      if (first === undefined) {
        break;
      }
      links.push(node, nodeParens, head);
      nodeParens = node[0] === wgsir.binaryKind ? needsParens(first, node[2], true) : false;
      node = first;
      head = node[0] === wgsir.builtinCallKind ? this.#builtinHead(node) : undefined;
    }

    let code = this.expr(node, nodeParens, undefined, head);
    while (links.length > bottom) {
      head = links.pop() as string | undefined;
      nodeParens = links.pop() as boolean;
      node = links.pop() as wgsir.Expr;
      code = this.expr(node, nodeParens, code, head);
    }
    return code;
  }

  /** The spelling of the callee of a builtin call */
  #builtinHead(expr: wgsir.BuiltinCallNode): string {
    return expr[2] === 'bitcast'
      ? `bitcast<${typeName(expr[1], this)}>`
      : expr[2] === 'bufferView' || expr[2] === 'bufferArrayView'
        ? `${expr[2]}<${typeName((expr[1] as wgsir.PtrTypeNode)[2], this)}>`
        : expr[2];
  }

  /** @param first The flattened first argument, if it was flattened already */
  #list(exprs: readonly wgsir.Expr[], first: string | undefined): string {
    let result = first ?? (exprs.length === 0 ? '' : this.expr(exprs[0] as wgsir.Expr));
    for (let i = 1; i < exprs.length; i++) {
      result += `, ${this.expr(exprs[i] as wgsir.Expr)}`;
    }
    return result;
  }

  /** The callee (or constructed type) of a call, after the arguments that aren't deferred */
  #head(head: wgsir.CallNode[2] | wgsir.TypeNode | string): string {
    if (typeof head === 'string') {
      return head;
    }
    if (typeof head === 'object') {
      if (head[0] === wgsir.fnKind || head[0] === wgsir.rawDeclKind) {
        return this.nameOf(head);
      }
      if (head[0] === wgsir.externalNameKind) {
        return head[1];
      }
    }
    return typeName(head as wgsir.TypeNode, this);
  }

  /** `head(args)`, see `isDeferred` for the order */
  #withArgs(
    head: wgsir.CallNode[2] | wgsir.TypeNode | string,
    args: readonly wgsir.Expr[],
    first: string | undefined,
  ): string {
    let deferred = false;
    for (const arg of args) {
      if (isDeferred(arg)) {
        deferred = true;
        break;
      }
    }

    if (!deferred) {
      const list = this.#list(args, first);
      return `${this.#head(head)}(${list})`;
    }

    const codes: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] as wgsir.Expr;
      codes.push(i === 0 && first !== undefined ? first : isDeferred(arg) ? '' : this.expr(arg));
    }
    const headCode = this.#head(head);
    for (let i = 0; i < args.length; i++) {
      if (isDeferred(args[i] as wgsir.Expr)) {
        codes[i] = this.expr(args[i] as wgsir.Expr);
      }
    }
    return `${headCode}(${codes.join(', ')})`;
  }

  // -------------------------------------------------------------------------------------------
  // Raw code
  // -------------------------------------------------------------------------------------------

  /** Move just the directive prefix, leaving the rest at the fragment's original position. */
  hoistDirectives(code: string, template = false): string {
    // A template's directives only have to move when a declaration precedes them, the
    // template stays as written otherwise (comments and directives can come first).
    if (template && this.declarations.every((d, i) => i < this.#directives || !hasTokens(d.code)))
      return code;
    let end = 0;
    let prefix = '';
    const tokens = rawTokens(code);
    for (const head of tokens) {
      const kind = head[0];
      if (kind !== 'enable' && kind !== 'requires' && kind !== 'diagnostic') break;
      const names: string[] = [];
      // Templates can be arbitrary text. Check the whole directive before moving
      // or deduplicating anything, keeping one 'i' per identifier in the grammar.
      let syntax = '';
      let trivia = code.slice(end, head.index);
      let last = head.index + kind.length;
      let next = tokens.next();
      while (!next.done && next.value[0] !== ';') {
        const token = next.value;
        if (validateIdentifier(token[0]).success) {
          names.push(token[0]);
          syntax += 'i';
        } else {
          syntax += token[0];
        }
        if (kind === 'enable') {
          trivia += code.slice(last, token.index);
          last = token.index + token[0].length;
        }
        next = tokens.next();
      }
      if (next.done) break;
      if (kind === 'diagnostic') {
        if (
          !/^\(i,i(?:\.i)?,?\)$/.test(syntax) ||
          !/^(error|warning|info|off)$/.test(names[0] as string)
        )
          break;
      } else if (!/^i(,i)*,?$/.test(syntax)) break;
      const start = end;
      end = next.value.index + 1;
      if (kind === 'enable') {
        const enabled = (this.#enabled ??= new Set());
        const fresh = names.filter((name) => {
          if (enabled.has(name) || (this.#state.lowered && this.#state.enabled?.has(name)))
            return false;
          enabled.add(name);
          return true;
        });
        if (fresh.length !== names.length) {
          // Keep even comments inside a repeated enable.
          prefix += trivia + code.slice(last, end - 1);
          if (fresh.length) prefix += 'enable ' + fresh.join(', ') + ';';
          continue;
        }
      }
      prefix += code.slice(start, end);
    }
    let rest = code.slice(end);
    if (template) {
      // The rest of a template is appended to the last declaration as is. Keep the line break
      // the moved directives held, so that a trailing line comment can't swallow the code.
      if (
        /[\n\r\v\f\u0085\u2028\u2029]/.test(code.slice(0, end)) &&
        !/^\s*[\n\r\v\f\u0085\u2028\u2029]/.test(rest)
      )
        rest = `\n${rest}`;
    } else if (end && !hasTokens(rest)) {
      // Comments after the directives stay with them, as written
      prefix += rest;
      rest = '';
    }
    if (prefix.trim()) {
      if (template) this.templateDirective = this.#directives;
      this.declarations.splice(this.#directives++, 0, { name: undefined, code: prefix });
    }
    return rest;
  }

  /**
   * Text parts are copied as is, nodes are flattened in place: types as their names, global
   * declarations as their names (emitted on demand), statements without indentation and without
   * the trailing ';' (like the header of a `for` loop).
   */
  raw(parts: wgsir.RawParts): string {
    let result = '';
    for (const part of parts) {
      if (typeof part === 'string') {
        result += part;
        continue;
      }

      const kind = typeof part === 'number' ? part : part[0];
      if (kind < wgsir.TAG_ATTRIBUTE) {
        result += typeName(part as wgsir.TypeNode, this);
      } else if (kind < wgsir.TAG_STMT) {
        result += this.expr(part as wgsir.Expr);
      } else if (kind < wgsir.TAG_DECL) {
        result += this.#inlineStmt(part as wgsir.Stmt);
      } else if (kind <= wgsir.paramKind) {
        // Locals in statement position would be declarations, here they're references
        result += this.expr(part as wgsir.LocalDecl);
      } else {
        result += this.nameOf(part as wgsir.GlobalDecl);
      }
    }
    return result;
  }
}
