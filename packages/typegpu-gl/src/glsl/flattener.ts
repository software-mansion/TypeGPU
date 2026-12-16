import {
  bannedTokens,
  builtins,
  ClaimedNames,
  parseRawDecl,
  sanitizePrimer,
  templateEnumerants,
  wgsir,
  type FlattenedDeclaration,
  type FlattenState,
} from 'typegpu/~internal';
import { DEV } from '../env.ts';
import { builtinCall } from './builtins.ts';
import { Helper, unsupported } from './helper.ts';
import { isReservedInGlsl, isReservedMemberName } from './names.ts';
import { integerDivision } from './polyfills.ts';

export { Helper, unsupported };

type Decl = wgsir.GlobalDecl | Helper;

/** What the root needs to know about a uniform that holds data (not a texture) */
export interface UniformInfo {
  readonly node: wgsir.GlobalVarDecl;
  readonly name: string;
  /** Every scalar, vector and matrix in the uniform, by the GLSL path that `getUniformLocation` takes */
  readonly leaves: readonly UniformLeaf[];
}

export interface UniformLeaf {
  readonly path: string;
  readonly type: wgsir.TypeNode;
  /** Byte offset in the WGSL (uniform address space) layout of the whole uniform */
  readonly offset: number;
}

export interface TextureInfo {
  readonly node: wgsir.GlobalVarDecl;
  readonly name: string;
  /** The sampler the texture is sampled with. GLSL combines both into the texture uniform. */
  sampler: wgsir.GlobalVarDecl | undefined;
  /**
   * A `bool` uniform that tells whether the texture was rendered to by WebGL, which stores rows
   * bottom-up, so sampling has to flip the Y coordinate to match WebGPU.
   */
  flipName: string | undefined;
}

/** The declarations emitted into one output (a shader stage), in order */
export class Output {
  readonly emitted = new Set<Decl>();
  readonly declarations: FlattenedDeclaration[] = [];
}

let warnedAboutConsoleLog = false;

const INDENTS: string[] = [''];

function indent(depth: number): string {
  for (let i = INDENTS.length; i <= depth; i++) {
    INDENTS.push(`${INDENTS[i - 1]}  `);
  }
  return INDENTS[depth] as string;
}

const matrixNames = [
  'mat2',
  'mat2x3',
  'mat2x4',
  'mat3x2',
  'mat3',
  'mat3x4',
  'mat4x2',
  'mat4x3',
  'mat4',
];

/** `vec`, `ivec`, `uvec` or `bvec`. Abstract and f16 vectors are float vectors. */
function vectorPrefix(scalar: wgsir.TypeNode | undefined): string {
  switch (scalar) {
    case wgsir.i32:
    case wgsir.abstractInt:
      return 'ivec';
    case wgsir.u32:
      return 'uvec';
    case wgsir.bool:
      return 'bvec';
  }
  return 'vec';
}

/**
 * GLSL has no literal suffix for `int` and no `f` suffix, and float literals need a `.` or an
 * exponent, since nothing converts an `int` to a `float` implicitly (`float x = 1;` is invalid).
 */
export function literal(type: wgsir.TypeNode, value: number | boolean): string {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (!Number.isFinite(value)) {
    throw new Error(`Value '${value}' is not representable in GLSL.`);
  }
  switch (type) {
    case wgsir.u32:
      return `${value}u`;
    case wgsir.i32:
    case wgsir.abstractInt:
      // The literal is the positive number, negated, and 2147483648 doesn't fit in an int
      return value === -2147483648 ? '(-2147483647 - 1)' : `${value}`;
  }
  const text = `${value}`;
  return Number.isInteger(value) && !text.includes('e') ? `${text}.0` : text;
}

function isAbstract(type: wgsir.TypeNode): boolean {
  if (type === wgsir.abstractInt || type === wgsir.abstractFloat) {
    return true;
  }
  return wgsir.isVectorType(type) && (type[1] === undefined || isAbstract(type[1]));
}

/** The type with its scalar replaced by `scalar`, e.g. `vec3<abstractInt>` with `f32` */
function withScalar(type: wgsir.TypeNode, scalar: wgsir.ScalarTypeNode): wgsir.TypeNode {
  return wgsir.isVectorType(type) ? [type[0], scalar] : scalar;
}

function isIntegerScalar(type: wgsir.TypeNode | undefined): boolean {
  return type === wgsir.i32 || type === wgsir.u32 || type === wgsir.abstractInt;
}

/** The struct a member access reads from, seeing through pointers and intrinsic types */
function structOf(type: wgsir.TypeNode): wgsir.StructTypeNode | undefined {
  let current = type;
  while (typeof current === 'object') {
    if (current[0] === wgsir.structKind) {
      return current;
    }
    if (current[0] === wgsir.ptrKind) {
      current = current[2];
    } else if (current[0] === wgsir.intrinsicTypeKind) {
      current = current[1];
    } else {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Flattens IR into GLSL ES 3.00.
 *
 * Like the WGSL flattener, it's a demand-driven depth-first walk: a declaration gets its name
 * when the walk first reaches it, and is emitted after everything it references. On top of
 * that, declarations can be emitted into several outputs (one per shader stage). Each one is
 * flattened once, the first time any output reaches it, and the declarations it reached along
 * the way are recorded, so that another output can emit the same dependencies in the same
 * order without flattening anything again. That's what makes both stages of a pipeline share
 * one naming pass while each stage only gets what its entry function reaches.
 */
export class GlslFlattener {
  readonly #state: FlattenState;
  readonly #reserved: ReadonlySet<string>;
  #output = new Output();

  /**
   * Names of the declarations reached by this flattener. They only go to `state.names` once the
   * whole flattening succeeded (see {@link run}), so a flattening that throws half-way doesn't
   * leave `state` claiming declarations were emitted that the caller never got.
   */
  readonly #names = new Map<Decl, string>();
  readonly #claims: ClaimedNames | undefined;
  /** Names this flattener added to `state.takenGlobalNames`, given back if it fails */
  readonly #takenNames: string[] = [];
  /** Flattened declarations, with the declarations they reached in the order they reached them */
  readonly #flattened = new Map<Decl, { name: string; code: string; deps: Decl[] }>();
  readonly #depStack: Decl[][] = [];
  readonly #helpers: Map<unknown, Helper>;
  readonly #lowered = new WeakMap<wgsir.RawDecl, wgsir.GlobalDecl>();
  readonly #memberNames = new Map<wgsir.StructTypeNode, Map<string, string>>();

  readonly #localNames = new Map<object, string>();
  readonly #openLocals: string[] = [];
  #fnStart = 0;
  #uniqueId = 0;
  readonly #returnTypes: wgsir.TypeNode[] = [];
  /** The `continuing` block of each loop being flattened (`undefined` for other loops) */
  readonly #continuing: (wgsir.BlockNode | undefined)[] = [];
  /** Lines to put before the statement that's being flattened (e.g. hoisted index expressions) */
  #prelude: string[] = [];

  readonly uniforms: UniformInfo[] = [];
  readonly textures = new Map<object, TextureInfo>();
  readonly #samplerAliases = new Map<TextureInfo, Map<wgsir.Expr, Helper>>();

  constructor(state: FlattenState, reserved: Iterable<string> = []) {
    this.#state = state;
    if (state.reserved || state.claims.length) {
      this.#claims = new ClaimedNames(state, (decl) => this.#nameGlobal(decl));
    }
    this.#reserved = new Set(reserved);
    // A linker flattens many modules into one state, and a helper is one declaration for all
    // of them (the same object, so that it's named and emitted once)
    this.#helpers = state.record
      ? ((state.targetData ??= new Map()) as Map<unknown, Helper>)
      : new Map();
  }

  /**
   * Runs a flattening. If it succeeds, the names of what it emitted are recorded in `state`, for
   * later flattenings into the same namespace. If it throws, the global names it took are given
   * back, so flattening again (e.g. after fixing what made it throw) gives the same names as a
   * first attempt would have, like the WGSL flattener does.
   */
  run<T>(flatten: () => T): T {
    let result: T;
    try {
      result = flatten();
    } catch (error) {
      const taken = this.#state.takenGlobalNames;
      for (const name of this.#takenNames) {
        taken.delete(name);
      }
      this.#takenNames.length = 0;
      throw error;
    }
    const names = this.#state.names;
    for (const [decl, name] of this.#names) {
      names.set(decl, name);
    }
    this.#claims?.commit();
    return result;
  }

  #takeGlobal(name: string): void {
    const taken = this.#state.takenGlobalNames;
    // Names spelled out by raw code may have been taken by an earlier flattening already
    if (!taken.has(name)) {
      taken.add(name);
      this.#takenNames.push(name);
    }
  }

  /** Starts emitting declarations into a new output, and returns it */
  beginOutput(): Output {
    this.#output = new Output();
    return this.#output;
  }

  // -------------------------------------------------------------------------------------------
  // Names
  // -------------------------------------------------------------------------------------------

  #isTaken(name: string, local: boolean): boolean {
    if (
      isReservedInGlsl(name) ||
      this.#reserved.has(name) ||
      // WGSL's reserved words and builtins are avoided too, so that a module gets the same
      // identifiers in GLSL as in WGSL
      bannedTokens.has(name) ||
      builtins.has(name) ||
      templateEnumerants.has(name) ||
      this.#state.takenGlobalNames.has(name)
    ) {
      return true;
    }
    const openLocals = this.#openLocals;
    return local ? openLocals.lastIndexOf(name) >= this.#fnStart : openLocals.indexOf(name) !== -1;
  }

  #uniqueName(hint: string | undefined, local: boolean): string {
    // `gl_` and `__` are reserved in GLSL, and suffixes can't make a name valid again. Leading
    // underscores are dropped first, since WGSL rejects `__` there too (e.g. `__frexp_result_f32`).
    let base = sanitizePrimer(hint?.replace(/^__+/, '').replace(/_{2,}/g, '_'));
    if (base.startsWith('gl_')) {
      base = `_${base}`;
    }
    if (this.#state.strategy === 'random') {
      let name = `${base}_${this.#uniqueId++}`;
      while (this.#isTaken(name, local)) {
        name = `${base}_${this.#uniqueId++}`;
      }
      return name;
    }
    let name = base;
    let index = 0;
    while (this.#isTaken(name, local)) {
      name = `${base}_${++index}`;
    }
    return name;
  }

  #nameLocal(decl: object, hint: string | undefined): string {
    const name = this.#uniqueName(hint, true);
    this.#openLocals.push(name);
    this.#localNames.set(decl, name);
    return name;
  }

  /** A fresh name for something the flattener adds to a function body */
  freshLocal(hint: string): string {
    const name = this.#uniqueName(hint, true);
    this.#openLocals.push(name);
    return name;
  }

  /** Runs `body` in the scope of a new function, for functions the flattener writes itself */
  inFunction<T>(body: () => T): T {
    const prevFnStart = this.#fnStart;
    this.#fnStart = this.#openLocals.length;
    try {
      return body();
    } finally {
      this.#openLocals.length = this.#fnStart;
      this.#fnStart = prevFnStart;
    }
  }

  /** A global name that's taken from the start, e.g. the inputs and outputs of a stage */
  reserveGlobal(hint: string): string {
    const name = this.#uniqueName(hint, false);
    this.#takeGlobal(name);
    return name;
  }

  memberName(struct: wgsir.StructTypeNode | undefined, member: string): string {
    if (struct === undefined) {
      return member;
    }
    let names = this.#memberNames.get(struct);
    if (names === undefined) {
      names = new Map();
      const taken = new Set(struct[2].map((m) => m[0]));
      for (const [name] of struct[2]) {
        let glslName = name;
        if (isReservedMemberName(name)) {
          let base = name.replace(/_{2,}/g, '_');
          base = base.startsWith('gl_') ? `_${base}` : base;
          let index = 0;
          do {
            glslName = `${base}_${++index}`;
          } while (taken.has(glslName));
          taken.add(glslName);
        }
        names.set(name, glslName);
      }
      this.#memberNames.set(struct, names);
    }
    return names.get(member) ?? member;
  }

  /** A helper declaration, created once per key */
  helper(key: unknown, create: () => Helper): Helper {
    let helper = this.#helpers.get(key);
    if (helper === undefined) {
      helper = create();
      this.#helpers.set(key, helper);
    }
    return helper;
  }

  /**
   * The name of a global declaration. The declaration (and everything it references) is emitted
   * into the current output first, if it isn't there already. Declarations without a name of
   * their own return ''.
   */
  nameOf(decl: Decl): string {
    this.#depStack.at(-1)?.push(decl);

    const known = this.#names.get(decl);
    if (known !== undefined) {
      this.#emit(decl);
      return known;
    }
    // Emitted by an earlier flattening into the same namespace (`tgpu.resolve` with `names`)
    const earlier = this.#state.names.get(decl);
    if (earlier !== undefined) {
      return earlier;
    }

    const reservation =
      this.#claims && !(decl instanceof Helper) ? this.#claims.lookup(decl) : undefined;
    if (reservation?.claimed) return reservation.name;
    const name = reservation?.name ?? this.#nameGlobal(decl);
    this.#names.set(decl, name);
    const deps: Decl[] = [];
    this.#depStack.push(deps);
    const code = this.#declaration(decl, name);
    this.#depStack.pop();

    this.#flattened.set(decl, { name, code, deps });
    this.#state.record?.(decl, name === '' ? undefined : name, code, deps);
    this.#output.emitted.add(decl);
    if (code !== '') {
      this.#output.declarations.push({ name: name === '' ? undefined : name, code });
    }
    return name;
  }

  /** Replays the emission of an already flattened declaration into the current output */
  #emit(decl: Decl) {
    const output = this.#output;
    const flattened = this.#flattened.get(decl);
    // Not flattened yet means that it's being flattened right now (it references itself)
    if (flattened === undefined || output.emitted.has(decl)) {
      return;
    }
    output.emitted.add(decl);
    for (const dep of flattened.deps) {
      this.#emit(dep);
    }
    if (flattened.code !== '') {
      output.declarations.push({
        name: flattened.name === '' ? undefined : flattened.name,
        code: flattened.code,
      });
    }
  }

  #nameGlobal(decl: Decl): string {
    let hint: string | undefined;
    if (decl instanceof Helper) {
      if (decl.fixedName !== undefined) {
        return decl.fixedName;
      }
      hint = decl.hint;
    } else {
      switch (decl[0]) {
        case wgsir.structKind:
          hint = decl[1];
          break;
        case wgsir.rawDeclKind: {
          const lowered = this.lowerDecl(decl);
          // A raw declaration that doesn't name itself through a hole is referenced by the name
          // spelled out in its code, so that name has to stay as it is
          if (!decl[3].includes(decl)) {
            const fixed = (lowered as { 2?: unknown })[2];
            if (typeof fixed === 'string') {
              this.#takeGlobal(fixed);
              return fixed;
            }
            return '';
          }
          hint = decl[2];
          break;
        }
        case wgsir.constAssertKind:
        case wgsir.directiveKind:
        case wgsir.aliasKind:
          return '';
        default:
          hint = decl[2];
      }
    }
    const name = this.#uniqueName(hint, false);
    this.#takeGlobal(name);
    return name;
  }

  // -------------------------------------------------------------------------------------------
  // Raw code
  // -------------------------------------------------------------------------------------------

  /**
   * Declarations the user wrote in WGSL (functions implemented in WGSL, `tgpu.declare`) are
   * parsed into IR on demand. The holes in it are the original nodes, so references between raw
   * and generated code keep working, and so do the resources the root looks up by node.
   */
  lowerDecl(decl: wgsir.RawDecl): wgsir.GlobalDecl {
    let lowered = this.#lowered.get(decl);
    if (lowered === undefined) {
      lowered = parseRawDecl(decl);
      this.#lowered.set(decl, lowered);
    }
    return lowered;
  }

  /**
   * Raw expressions and statements (`rawCodeSnippet`, the template of `tgpu.resolve`) are code
   * in the target language, with holes for what they refer to. `@typegpu/three` passes GLSL that
   * three.js generated through them. Only the holes are flattened.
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
        result += this.typeName(part as wgsir.TypeNode);
      } else if (kind < wgsir.TAG_STMT) {
        result += this.expr(part as wgsir.Expr);
      } else if (kind < wgsir.TAG_DECL) {
        result += this.#inlineStmt(part as wgsir.Stmt);
      } else if (kind <= wgsir.paramKind) {
        result += this.expr(part as wgsir.LocalDecl);
      } else {
        result += this.nameOf(part as wgsir.GlobalDecl);
      }
    }
    return result;
  }

  // -------------------------------------------------------------------------------------------
  // Types
  // -------------------------------------------------------------------------------------------

  /** The GLSL spelling of a type, with the size of arrays (`float[4]`) */
  typeName(type: wgsir.TypeNode): string {
    if (typeof type === 'number') {
      switch (type) {
        case wgsir.f32:
        case wgsir.f16:
        case wgsir.abstractFloat:
          return 'float';
        case wgsir.i32:
        case wgsir.abstractInt:
          return 'int';
        case wgsir.u32:
          return 'uint';
        case wgsir.bool:
          return 'bool';
        case wgsir.voidType:
          return 'void';
        case wgsir.textureDepth2d:
          return 'highp sampler2D';
        case wgsir.textureDepth2dArray:
          return 'highp sampler2DArray';
        case wgsir.textureDepthCube:
          return 'highp samplerCube';
        case wgsir.sampler:
        case wgsir.samplerComparison:
          return unsupported('standalone samplers', 'GLSL combines samplers with textures');
      }
      return unsupported(`the type '${describeType(type)}'`);
    }

    const kind = type[0];
    switch (kind) {
      case wgsir.vec2Kind:
      case wgsir.vec3Kind:
      case wgsir.vec4Kind:
        return `${vectorPrefix(type[1])}${kind - wgsir.vec2Kind + 2}`;
      case wgsir.structKind:
        return this.nameOf(type);
      case wgsir.intrinsicTypeKind:
        // GLSL has no predeclared result structs, so they're declared like any other struct
        return this.typeName(type[1]);
      case wgsir.arrayKind:
        return `${this.#elementTypeName(type)}[${type[2]}]`;
      case wgsir.externalNameKind:
        return type[1];
      case wgsir.texture2dKind:
      case wgsir.texture2dArrayKind:
      case wgsir.texture3dKind:
      case wgsir.textureCubeKind: {
        // ES 3.00 has no default precision for integer, 3D and array samplers, and the default for
        // the others is lowp, so it's always spelled out
        const prefix = type[1] === wgsir.i32 ? 'i' : type[1] === wgsir.u32 ? 'u' : '';
        const shape =
          kind === wgsir.texture2dKind
            ? '2D'
            : kind === wgsir.texture2dArrayKind
              ? '2DArray'
              : kind === wgsir.texture3dKind
                ? '3D'
                : 'Cube';
        return `highp ${prefix}sampler${shape}`;
      }
    }
    if (kind >= wgsir.mat2x2Kind && kind <= wgsir.mat4x4Kind) {
      return matrixNames[kind - wgsir.mat2x2Kind] as string;
    }
    return unsupported(`the type '${describeType(type)}'`);
  }

  /**
   * GLSL ES 3.00 only has one-dimensional arrays, so arrays that are elements of other arrays are
   * wrapped in a struct with a single member, `v`. Indexing into an array of arrays appends `.v`
   * right away (see `expr`), so everywhere else arrays are plain, and only constructors of arrays
   * of arrays deal with the wrapper.
   */
  #elementTypeName(type: wgsir.ArrayTypeNode): string {
    if (type[2] === 0) {
      unsupported('runtime-sized arrays');
    }
    const element = type[1];
    if (typeof element !== 'object' || element[0] !== wgsir.arrayKind) {
      return this.typeName(element);
    }
    return this.nameOf(this.#arrayWrapper(element));
  }

  #arrayWrapper(array: wgsir.ArrayTypeNode): Helper {
    const inner = this.typeName(array);
    return this.helper(`array:${inner}`, () => {
      const hint = `${this.#elementTypeName(array).replace(/\W/g, '')}_array${array[2]}`;
      return new Helper(
        hint,
        (name, fl) => `struct ${name} {\n  ${fl.declarator(array, 'v')};\n};`,
      );
    });
  }

  /** `T name`, or `T name[N]` for arrays */
  declarator(type: wgsir.TypeNode, name: string): string {
    if (typeof type === 'object' && type[0] === wgsir.arrayKind) {
      return `${this.#elementTypeName(type)} ${name}[${type[2]}]`;
    }
    return `${this.typeName(type)} ${name}`;
  }

  /** The zero value of a type, which WGSL spells `T()` */
  zeroValue(type: wgsir.TypeNode): string {
    if (typeof type === 'number') {
      switch (type) {
        case wgsir.f32:
        case wgsir.f16:
        case wgsir.abstractFloat:
          return '0.0';
        case wgsir.i32:
        case wgsir.abstractInt:
          return '0';
        case wgsir.u32:
          return '0u';
        case wgsir.bool:
          return 'false';
      }
      return unsupported(`the zero value of '${describeType(type)}'`);
    }
    const kind = type[0];
    if (wgsir.isVectorType(type)) {
      return `${this.typeName(type)}(${type[1] === wgsir.bool ? 'false' : '0'})`;
    }
    if (wgsir.isMatrixType(type)) {
      // A matrix built from a single scalar has it on the diagonal, and zeros elsewhere
      return `${this.typeName(type)}(0)`;
    }
    if (kind === wgsir.arrayKind) {
      const element = type[1];
      let zero = this.zeroValue(element);
      if (typeof element === 'object' && element[0] === wgsir.arrayKind) {
        zero = `${this.nameOf(this.#arrayWrapper(element))}(${zero})`;
      }
      return `${this.typeName(type)}(${Array.from({ length: type[2] }, () => zero).join(', ')})`;
    }
    if (kind === wgsir.structKind || kind === wgsir.intrinsicTypeKind) {
      const struct = structOf(type) as wgsir.StructTypeNode;
      const name = this.typeName(type);
      return `${name}(${struct[2].map((member) => this.zeroValue(member[1])).join(', ')})`;
    }
    return unsupported(`the zero value of '${describeType(type)}'`);
  }

  // -------------------------------------------------------------------------------------------
  // Declarations
  // -------------------------------------------------------------------------------------------

  #declaration(decl: Decl, name: string): string {
    if (decl instanceof Helper) {
      return decl.code(name, this);
    }

    switch (decl[0]) {
      case wgsir.structKind: {
        let code = `struct ${name} {\n`;
        for (const [memberName, type] of decl[2]) {
          code += `  ${this.declarator(type, this.memberName(decl, memberName))};\n`;
        }
        return `${code}};`;
      }
      case wgsir.fnKind:
        return this.fn(decl, name);
      case wgsir.rawDeclKind: {
        const lowered = this.lowerDecl(decl);
        // The parsed declaration is flattened under the identity (and name) of the raw node
        return this.#declaration(lowered, name);
      }
      case wgsir.globalVarKind:
        return this.#globalVar(decl, name);
      case wgsir.globalConstKind: {
        const base = wgsir.isVectorType(decl[1]) ? decl[1][1] : decl[1];
        const type = isAbstract(decl[1])
          ? withScalar(decl[1], base === wgsir.abstractInt ? wgsir.i32 : wgsir.f32)
          : decl[1];
        return `const ${this.declarator(type, name)} = ${this.expr(decl[3], type)};`;
      }
      case wgsir.overrideKind:
        return unsupported('pipeline-overridable constants');
      // Directives, assertions and aliases have no GLSL counterpart. Aliases are only names,
      // references use the aliased type directly.
      case wgsir.constAssertKind:
      case wgsir.directiveKind:
      case wgsir.aliasKind:
        return '';
    }
    throw new Error(`Not a global declaration: ${(decl as wgsir.IRNode[])[0]}`);
  }

  #globalVar(decl: wgsir.GlobalVarDecl, name: string): string {
    const type = decl[1];
    switch (decl[3]) {
      case undefined:
      case 'private':
        return decl[5] === undefined
          ? `${this.declarator(type, name)};`
          : `${this.declarator(type, name)} = ${this.expr(decl[5], type)};`;
      case 'uniform':
        this.uniforms.push({ node: decl, name, leaves: this.#uniformLeaves(type, name, 0) });
        return `uniform ${this.declarator(type, name)};`;
      case 'handle':
        if (type === wgsir.sampler || type === wgsir.samplerComparison) {
          // Erased, GLSL samples through the texture. The root binds it next to the texture.
          return '';
        }
        this.textures.set(decl, { node: decl, name, sampler: undefined, flipName: undefined });
        return `uniform ${this.typeName(type)} ${name};`;
      case 'workgroup':
        return unsupported('workgroup variables');
      case 'storage':
        return unsupported('storage buffers');
      case 'immediate':
        return unsupported('immediate data');
      case 'function':
        throw new Error('Internal error, a function-scope variable at module scope.');
    }
  }

  /**
   * GLSL uniforms are set one leaf at a time, by path. Offsets follow WGSL's layout rules, which
   * is how TypeGPU writes the uniform's data.
   */
  #uniformLeaves(type: wgsir.TypeNode, path: string, offset: number): UniformLeaf[] {
    if (typeof type === 'object' && type[0] === wgsir.arrayKind) {
      const element = type[1];
      const stride = roundUp(sizeOf(element), alignOf(element));
      const wrapped = typeof element === 'object' && element[0] === wgsir.arrayKind ? '.v' : '';
      const leaves: UniformLeaf[] = [];
      for (let i = 0; i < type[2]; i++) {
        leaves.push(
          ...this.#uniformLeaves(element, `${path}[${i}]${wrapped}`, offset + i * stride),
        );
      }
      return leaves;
    }
    const struct = typeof type === 'object' && type[0] === wgsir.structKind ? type : undefined;
    if (struct) {
      const leaves: UniformLeaf[] = [];
      let memberOffset = 0;
      for (const [memberName, memberType, attributes] of struct[2]) {
        memberOffset = roundUp(memberOffset, alignOf(memberType, attributes));
        leaves.push(
          ...this.#uniformLeaves(
            memberType,
            `${path}.${this.memberName(struct, memberName)}`,
            offset + memberOffset,
          ),
        );
        memberOffset += sizeOf(memberType, attributes);
      }
      return leaves;
    }
    return [{ path, type, offset }];
  }

  fn(decl: wgsir.FnDecl, name: string): string {
    const openLocals = this.#openLocals;
    const prevFnStart = this.#fnStart;
    this.#fnStart = openLocals.length;
    this.#returnTypes.push(decl[1]);

    const params = decl[3];
    for (const param of params) {
      this.#nameLocal(param, param[2]);
    }

    const statements = decl[4][1];
    let body = '';
    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i] as wgsir.Stmt;
      // A trailing `return;` in the function body is redundant
      if (
        i === statements.length - 1 &&
        typeof statement === 'object' &&
        statement[0] === wgsir.returnKind &&
        statement[1] === undefined
      ) {
        break;
      }
      if (statement === wgsir.blankLineStmt) {
        body += '\n';
        continue;
      }
      const line = this.#stmt(statement, 1);
      if (line !== '') {
        body += `${line}\n`;
      }
    }

    let paramList = '';
    for (let i = 0; i < params.length; i++) {
      const param = params[i] as wgsir.ParamDecl;
      paramList += `${i === 0 ? '' : ', '}${this.#param(param)}`;
    }

    const returnType = decl[1];
    openLocals.length = this.#fnStart;
    this.#fnStart = prevFnStart;
    this.#returnTypes.pop();
    return `${this.typeName(returnType)} ${name}(${paramList}) ${body === '' ? '{}' : `{\n${body}}`}`;
  }

  #param(param: wgsir.ParamDecl): string {
    const name = this.#localNames.get(param) as string;
    const type = param[1];
    if (typeof type === 'object' && type[0] === wgsir.ptrKind) {
      const [, addressSpace, inner] = type;
      if (addressSpace === 'function' || addressSpace === 'private') {
        // A pointer to memory the function can write to. `inout` copies the value in and back
        // out, which is the same as long as the caller doesn't pass two pointers to one place.
        return `inout ${this.declarator(inner, name)}`;
      }
      if (addressSpace === 'uniform' || addressSpace === 'handle') {
        // Read-only memory, so a copy is as good as a reference
        return this.declarator(inner, name);
      }
      return unsupported(`pointers to the '${addressSpace}' address space`);
    }
    if (type === wgsir.sampler || type === wgsir.samplerComparison || isTextureType(type)) {
      return unsupported('textures and samplers as function parameters');
    }
    return this.declarator(type, name);
  }

  // -------------------------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------------------------

  /** `{ ... }` at the given depth, or '' if the block is empty */
  #block(block: wgsir.BlockNode, depth: number, extra = ''): string {
    const mark = this.#openLocals.length;
    const body = this.#lines(block[1], depth + 1) + extra;
    this.#openLocals.length = mark;
    return body === '' ? '' : `{\n${body}${indent(depth)}}`;
  }

  #lines(statements: readonly wgsir.Stmt[], depth: number): string {
    let body = '';
    for (const statement of statements) {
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
    const prelude = this.#prelude;
    this.#prelude = [];
    const code = this.#stmt(statement, 0).slice(0, -1);
    if (this.#prelude.length > 0) {
      unsupported('pointers with runtime indices in a for loop header');
    }
    this.#prelude = prelude;
    return code;
  }

  /**
   * The statement indented to `depth`, without a trailing newline, preceded by whatever had to
   * be hoisted out of it. Statements that emit nothing return ''.
   */
  #stmt(statement: wgsir.Stmt, depth: number): string {
    const outer = this.#prelude;
    this.#prelude = [];
    const code = this.#stmtBody(statement, depth);
    const pre = indent(depth);
    const prelude = this.#prelude.map((line) => `${pre}${line}\n`).join('');
    this.#prelude = outer;
    return prelude === '' ? code : code === '' ? prelude.slice(0, -1) : `${prelude}${code}`;
  }

  #stmtBody(statement: wgsir.Stmt, depth: number): string {
    const pre = indent(depth);

    if (typeof statement === 'number') {
      switch (statement) {
        case wgsir.breakStmt:
          return `${pre}break;`;
        case wgsir.continueStmt: {
          const continuing = this.#continuing.at(-1);
          if (continuing !== undefined) {
            // `continue` jumps to the continuing block of a WGSL `loop`, which GLSL doesn't have
            return `${pre}${this.#block(continuing, depth, `${indent(depth + 1)}continue;\n`)}`;
          }
          return `${pre}continue;`;
        }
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
        const type = statement[1];
        const init = statement[3];
        if (typeof type === 'object' && type[0] === wgsir.ptrKind) {
          if (init === undefined) {
            throw new Error('Internal error, a pointer without an initializer.');
          }
          const addressSpace = type[1];
          if (addressSpace === 'uniform' || addressSpace === 'handle') {
            // Nothing can change read-only memory, so a copy is as good as the pointer
            const initCode = this.expr(init);
            return `${pre}${this.declarator(type[2], this.#nameLocal(statement, statement[2]))} = ${initCode};`;
          }
          // GLSL has no pointers, so the pointer becomes an alias: every use of it is replaced
          // with what it points to.
          this.#localNames.set(statement, this.#alias(init));
          return '';
        }
        if (init === undefined) {
          return `${pre}${this.declarator(type, this.#nameLocal(statement, statement[2]))};`;
        }
        const initCode = this.expr(init, type);
        const name = this.#nameLocal(statement, statement[2]);
        return `${pre}${this.declarator(type, name)} = ${initCode};`;
      }

      case wgsir.blockKind: {
        const block = this.#block(statement, depth);
        return block === '' ? '' : `${pre}${block}`;
      }

      case wgsir.assignKind: {
        const lhs = statement[2];
        if (lhs === undefined) {
          // `_ = value;` evaluates the value and drops it
          return `${pre}${this.expr(statement[3])};`;
        }
        const lhsCode = this.expr(lhs);
        const op = statement[1];
        const rhs = statement[3];
        const rhsCode = this.expr(rhs, wgsir.typeOf(lhs));
        if (op.length === 2 || op.length === 3) {
          // Compound assignments whose operator is lowered to something else
          const binaryOp = op.slice(0, -1);
          const type = wgsir.typeOf(lhs);
          const lowered = this.#arithmetic(binaryOp, type, lhs, rhs, lhsCode, rhsCode);
          if (lowered !== undefined) {
            if (isPlace(lhs)) {
              return `${pre}${lhsCode} = ${lowered};`;
            }
            // The target is evaluated once, by passing it to a helper as an `inout` parameter
            const rhsType = wgsir.typeOf(rhs);
            const valueType = isAbstract(rhsType) ? type : rhsType;
            const T = this.typeName(type);
            const R = this.typeName(valueType);
            const inner = this.#arithmetic(binaryOp, type, lhs, rhs, 'target', 'value') as string;
            const helper = this.helper(
              `assign${op}:${T}:${R}`,
              () =>
                new Helper(
                  'assign',
                  (name) =>
                    `void ${name}(inout ${T} target, ${R} value) {\n  target = ${inner};\n}`,
                ),
            );
            return `${pre}${this.nameOf(helper)}(${lhsCode}, ${rhsCode});`;
          }
        }
        return `${pre}${lhsCode} ${op} ${rhsCode};`;
      }

      case wgsir.incrementKind:
        return `${pre}${this.expr(statement[1])}++;`;

      case wgsir.decrementKind:
        return `${pre}${this.expr(statement[1])}--;`;

      case wgsir.ifKind: {
        let code = `${pre}if (${this.expr(statement[1])}) ${this.#block(statement[2], depth) || '{}'}`;
        const otherwise = statement[3];
        if (otherwise !== undefined) {
          const alternate =
            otherwise[0] === wgsir.ifKind
              ? this.#stmt(otherwise, depth).slice(pre.length)
              : this.#block(otherwise, depth);
          if (alternate !== '') {
            code += `\n${pre}else ${alternate}`;
          }
        }
        return code;
      }

      case wgsir.forKind: {
        const mark = this.#openLocals.length;
        const init = statement[1] === undefined ? '' : this.#inlineStmt(statement[1]);
        const condition = statement[2] === undefined ? '' : this.expr(statement[2]);
        const update = statement[3] === undefined ? '' : this.#inlineStmt(statement[3]);
        this.#continuing.push(undefined);
        const body = this.#block(statement[4], depth);
        this.#continuing.pop();
        this.#openLocals.length = mark;
        return `${pre}for (${init}; ${condition}; ${update}) ${body || '{}'}`;
      }

      case wgsir.whileKind: {
        const condition = this.expr(statement[1]);
        this.#continuing.push(undefined);
        const body = this.#block(statement[2], depth);
        this.#continuing.pop();
        return `${pre}while (${condition}) ${body || '{}'}`;
      }

      case wgsir.loopKind: {
        const continuing = statement[2];
        const mark = this.#openLocals.length;
        this.#continuing.push(continuing);
        let body = this.#lines(statement[1][1], depth + 1);
        this.#continuing.pop();
        if (continuing !== undefined) {
          // The continuing block runs at the end of every iteration, and sees the body's locals
          this.#continuing.push(undefined);
          body += this.#lines(continuing[1], depth + 1);
          this.#continuing.pop();
        }
        this.#openLocals.length = mark;
        return body === '' ? `${pre}for (;;) {}` : `${pre}for (;;) {\n${body}${pre}}`;
      }

      case wgsir.breakIfKind:
        return `${pre}if (${this.expr(statement[1])}) {\n${indent(depth + 1)}break;\n${pre}}`;

      case wgsir.switchKind:
        return this.#switch(statement, depth);

      case wgsir.returnKind:
        return statement[1] === undefined
          ? `${pre}return;`
          : `${pre}return ${this.expr(statement[1], this.#returnTypes.at(-1))};`;

      case wgsir.commentKind:
        if (statement[2] !== true) {
          return `${pre}// ${statement[1]}`;
        }
        // Only the `console.log` placeholder is a block comment
        if (DEV && !warnedAboutConsoleLog) {
          warnedAboutConsoleLog = true;
          console.warn(
            "WebGL fallback: 'console.log' isn't supported by WebGL 2, the call will be omitted.",
          );
        }
        return `${pre}/* ${statement[1]} */;`;

      case wgsir.useKind:
        this.nameOf(statement[1]);
        return '';

      case wgsir.rawStmtKind:
        return `${pre}${this.raw(statement[1])}`;

      // Checked by WGSL at shader creation, there's nothing to check at runtime
      case wgsir.constAssertKind:
        return '';

      case wgsir.attributedStmtKind:
        // The only statement attributes are diagnostics, which GLSL doesn't have
        return this.#stmtBody(statement[2], depth);

      case wgsir.exprStmtKind: {
        const code = this.expr(statement[1]);
        return code === '' ? '' : `${pre}${code};`;
      }

      case wgsir.callKind:
      case wgsir.builtinCallKind:
      case wgsir.rawExprKind: {
        const code = this.expr(statement);
        return code === '' ? '' : `${pre}${code};`;
      }
    }

    throw new Error(`Not a statement: ${(statement as wgsir.IRNode[])[0]}`);
  }

  /**
   * GLSL's switch is C's: cases fall through, so every clause that can reach its end gets a
   * `break;`. That also covers the rule that the last label of a switch needs a statement.
   */
  #switch(statement: wgsir.SwitchNode, depth: number): string {
    const pre = indent(depth);
    const casePre = indent(depth + 1);
    let code = `${pre}switch (${this.expr(statement[1])}) {\n`;
    // A default clause with an empty body does nothing in a C-style switch, and every switch in
    // the IR has one, because WGSL requires it
    const clauses = statement[2].filter(
      ([selectors, block]) =>
        !(selectors.length === 1 && selectors[0] === undefined && block[1].length === 0),
    );
    for (const [selectors, block] of clauses) {
      for (const selector of selectors) {
        code +=
          selector === undefined
            ? `${casePre}default:\n`
            : `${casePre}case ${this.expr(selector, wgsir.typeOf(statement[1]))}:\n`;
      }
      const mark = this.#openLocals.length;
      code += this.#lines(block[1], depth + 2);
      this.#openLocals.length = mark;
      if (!endsWithJump(block[1])) {
        code += `${indent(depth + 2)}break;\n`;
      }
    }
    return clauses.length === 0 ? `${code}\n${pre}}` : `${code}${pre}}`;
  }

  /**
   * The code a pointer stands for. Index expressions that aren't constant are evaluated once,
   * where the pointer is declared, into locals (WGSL evaluates them once too).
   */
  #alias(pointer: wgsir.Expr): string {
    const hoist = (expr: wgsir.Expr): wgsir.Expr => {
      switch (expr[0]) {
        case wgsir.addressOfKind:
        case wgsir.derefKind:
          return hoist(expr[2]);
        case wgsir.memberKind:
        case wgsir.swizzleKind:
          return [expr[0], expr[1], hoist(expr[2]), expr[3]] as wgsir.Expr;
        case wgsir.indexKind: {
          const index = expr[3];
          if (
            index[0] === wgsir.literalKind ||
            index[0] === wgsir.globalConstKind ||
            index[0] === wgsir.constKind
          ) {
            return [expr[0], expr[1], hoist(expr[2]), index];
          }
          const object = hoist(expr[2]);
          const type = isAbstract(wgsir.typeOf(index)) ? wgsir.i32 : wgsir.typeOf(index);
          const temp: wgsir.LetDecl = [wgsir.letKind, type, 'idx', index];
          const code = this.expr(index, type);
          this.#prelude.push(`${this.typeName(type)} ${this.#nameLocal(temp, 'idx')} = ${code};`);
          return [expr[0], expr[1], object, temp];
        }
      }
      return expr;
    };
    return this.expr(hoist(pointer));
  }

  // -------------------------------------------------------------------------------------------
  // Expressions
  // -------------------------------------------------------------------------------------------

  /**
   * @param expected The type the value is converted to (e.g. the type of the variable it's
   *   assigned to). WGSL converts abstract numbers implicitly, GLSL has to spell them out right.
   */
  expr(expr: wgsir.Expr, expected?: wgsir.TypeNode): string {
    switch (expr[0]) {
      case wgsir.literalKind: {
        const type = expr[1];
        const value = wgsir.literalValue(expr);
        if (expected !== undefined && isAbstract(type)) {
          const scalar = wgsir.getScalarBasis(expected);
          if (scalar !== undefined) {
            return literal(scalar, value);
          }
        }
        return literal(type, value);
      }

      case wgsir.constructKind:
        return this.#construct(expr, expected);

      case wgsir.unaryKind: {
        const [, type, op, operand] = expr;
        if (op === '!' && wgsir.isVectorType(type)) {
          // GLSL's `!` only takes a scalar
          return `not(${this.expr(operand)})`;
        }
        return `${op}(${this.expr(operand, type)})`;
      }

      case wgsir.binaryKind:
        return this.#binary(expr);

      case wgsir.callKind: {
        const callee = expr[2];
        const params =
          callee[0] === wgsir.fnKind
            ? callee[3]
            : callee[0] === wgsir.rawDeclKind
              ? ((this.lowerDecl(callee) as wgsir.FnDecl)[3] ?? [])
              : [];
        const args = expr[3].map((arg, i) => this.expr(arg, params[i]?.[1]));
        const name = callee[0] === wgsir.externalNameKind ? callee[1] : this.nameOf(callee);
        return `${name}(${args.join(', ')})`;
      }

      case wgsir.builtinCallKind:
        return builtinCall(this, expr);

      case wgsir.memberKind:
        return `${this.expr(expr[2])}.${this.memberName(structOf(wgsir.typeOf(expr[2])), expr[3])}`;

      case wgsir.swizzleKind:
        return `${this.expr(expr[2])}.${expr[3]}`;

      case wgsir.indexKind: {
        const element = expr[1];
        // Arrays in arrays are wrapped in a struct, see `#elementTypeName`
        const wrapped = typeof element === 'object' && element[0] === wgsir.arrayKind ? '.v' : '';
        return `${this.expr(expr[2])}[${this.expr(expr[3])}]${wrapped}`;
      }

      // Pointers are lowered to `inout` parameters and aliases, so taking an address and
      // dereferencing are no-ops
      case wgsir.addressOfKind:
      case wgsir.derefKind:
        return this.expr(expr[2], expected);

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

      case wgsir.globalVarKind: {
        const type = expr[1];
        if (type === wgsir.sampler || type === wgsir.samplerComparison) {
          unsupported(
            'samplers outside of texture sampling',
            'GLSL combines samplers with textures',
          );
        }
        return this.nameOf(expr);
      }
      case wgsir.globalConstKind:
        return this.nameOf(expr);
      case wgsir.overrideKind:
        return unsupported('pipeline-overridable constants');
    }

    throw new Error(`Not an expression: ${(expr as wgsir.IRNode[])[0]}`);
  }

  #construct(expr: wgsir.ConstructNode, expected: wgsir.TypeNode | undefined): string {
    let type = expr[1];
    const args = expr[2];
    if (isAbstract(type)) {
      const scalar = expected === undefined ? undefined : wgsir.getScalarBasis(expected);
      const abstract = wgsir.isVectorType(type) ? type[1] : type;
      type = withScalar(type, scalar ?? (abstract === wgsir.abstractInt ? wgsir.i32 : wgsir.f32));
    }
    if (args.length === 0) {
      return this.zeroValue(type);
    }
    // Arguments of structs and arrays have to have the exact type, vectors, matrices and scalars
    // convert whatever they get
    const struct = structOf(type);
    const element = typeof type === 'object' && type[0] === wgsir.arrayKind ? type[1] : undefined;
    let list = args.map((arg, i) =>
      this.expr(arg, struct ? struct[2][i]?.[1] : (element as wgsir.TypeNode | undefined)),
    );
    if (typeof element === 'object' && element[0] === wgsir.arrayKind) {
      const wrapper = this.nameOf(this.#arrayWrapper(element));
      list = list.map((arg) => `${wrapper}(${arg})`);
    }
    return `${this.typeName(type)}(${list.join(', ')})`;
  }

  #binary(expr: wgsir.BinaryNode): string {
    const [, type, op, lhs, rhs] = expr;
    const lhsType = wgsir.typeOf(lhs);
    const rhsType = wgsir.typeOf(rhs);
    // An abstract operand takes the type of the other one
    const lhsCode = this.expr(lhs, isAbstract(lhsType) ? rhsType : undefined);
    const rhsCode = this.expr(rhs, isAbstract(rhsType) ? lhsType : undefined);
    const vector = wgsir.isVectorType(lhsType) || wgsir.isVectorType(rhsType);

    switch (op) {
      case '==':
      case '!=':
      case '<':
      case '<=':
      case '>':
      case '>=':
        if (vector) {
          // GLSL compares whole vectors into a single bool, component-wise comparisons are calls
          return `${comparisonFunctions[op]}(${lhsCode}, ${rhsCode})`;
        }
        break;
      case '&':
      case '|':
        if (wgsir.getScalarBasis(type) === wgsir.bool) {
          // WGSL's `&` and `|` on bools evaluate both sides, GLSL only has bitwise operators on
          // integers
          const int = vector
            ? `ivec${(type as wgsir.VectorTypeNode)[0] - wgsir.vec2Kind + 2}`
            : 'int';
          return `${this.typeName(type)}(${int}(${lhsCode}) ${op} ${int}(${rhsCode}))`;
        }
        break;
    }
    const lowered = this.#arithmetic(op, type, lhs, rhs, lhsCode, rhsCode);
    if (lowered !== undefined) {
      return lowered;
    }
    return expr[5] === true ? `${lhsCode} ${op} ${rhsCode}` : `(${lhsCode} ${op} ${rhsCode})`;
  }

  /**
   * `/`, `%`, `<<` and `>>`, where WGSL defines what GLSL doesn't, or spells it differently.
   * `undefined` when the operator means the same in GLSL.
   */
  #arithmetic(
    op: string,
    type: wgsir.TypeNode,
    lhs: wgsir.Expr,
    rhs: wgsir.Expr,
    lhsCode: string,
    rhsCode: string,
  ): string | undefined {
    const scalar = wgsir.getScalarBasis(type);
    const lhsType = wgsir.typeOf(lhs);
    const rhsType = wgsir.typeOf(rhs);
    // WGSL splats a scalar operand of a vector operation, the helpers take two vectors
    const lhsValue = () =>
      lhsType === type || isAbstract(lhsType) ? lhsCode : `${this.typeName(type)}(${lhsCode})`;
    const rhsValue = () =>
      rhsType === type || isAbstract(rhsType) ? rhsCode : `${this.typeName(type)}(${rhsCode})`;
    const constant =
      rhs[0] === wgsir.literalKind && typeof rhs[2] === 'number' ? rhs[2] : undefined;

    if (op === '%' && !isIntegerScalar(scalar)) {
      // WGSL's remainder truncates, GLSL's `mod` floors
      return `${this.nameOf(this.#remainder(type))}(${lhsValue()}, ${rhsValue()})`;
    }
    if ((op === '/' || op === '%') && (scalar === wgsir.i32 || scalar === wgsir.u32)) {
      // Dividing by a constant other than 0 (and -1 for ints) is defined in GLSL, except for
      // remainders of negative ints
      const safe =
        constant !== undefined &&
        constant !== 0 &&
        (scalar === wgsir.u32 || (op === '/' && constant !== -1));
      if (safe) {
        return undefined;
      }
      return `${this.nameOf(this.#integerDivision(op, type))}(${lhsValue()}, ${rhsValue()})`;
    }
    if (
      (op === '<<' || op === '>>') &&
      !(constant !== undefined && constant >= 0 && constant < 32)
    ) {
      // WGSL shifts by the amount modulo 32, GLSL leaves shifts by 32 or more undefined
      const mask = wgsir.isVectorType(rhsType) ? `${this.typeName(rhsType)}(31u)` : '31u';
      return `(${lhsCode} ${op} (${rhsCode} & ${mask}))`;
    }
    return undefined;
  }

  #integerDivision(op: '/' | '%', type: wgsir.TypeNode): Helper {
    const T = this.typeName(type);
    // Not `remainder`, which is the name the float helper has always had
    const hint = op === '/' ? 'divideInt' : 'remainderInt';
    return this.helper(`${hint}:${T}`, () => {
      if (!wgsir.isVectorType(type)) {
        return new Helper(
          hint,
          (name) =>
            `${T} ${name}(${T} a, ${T} b) {\n  ${integerDivision(op, T as 'int' | 'uint')}\n}`,
        );
      }
      const scalarHelper = this.#integerDivision(op, wgsir.getScalarBasis(type) as wgsir.TypeNode);
      return new Helper(hint, (name, fl) => {
        const scalarName = fl.nameOf(scalarHelper);
        const components = ['x', 'y', 'z', 'w']
          .slice(0, type[0] - wgsir.vec2Kind + 2)
          .map((c) => `${scalarName}(a.${c}, b.${c})`);
        return `${T} ${name}(${T} a, ${T} b) {\n  return ${T}(${components.join(', ')});\n}`;
      });
    });
  }

  #remainder(type: wgsir.TypeNode): Helper {
    const typeName = this.typeName(type);
    return this.helper(
      `remainder:${typeName}`,
      () =>
        new Helper(
          'remainder',
          (name) =>
            `${typeName} ${name}(${typeName} x, ${typeName} y) {
  ${typeName} truncDiv = (sign((x / y)) * floor(abs((x / y))));
  return (x - (y * truncDiv));
}`,
        ),
    );
  }

  /**
   * The name to sample a texture by with a sampler. GLSL combines both in one uniform, which the
   * root binds to a texture unit with the sampler. The first sampler a texture is sampled with
   * pairs with the texture's own uniform, every other one gets another uniform for the same
   * texture (on a texture unit of its own), see `TextureInfo.sampler`.
   */
  sampledTexture(texture: wgsir.Expr, sampler: wgsir.Expr | undefined): string {
    const name = this.expr(texture);
    const info = this.textures.get(texture);
    if (info === undefined || sampler === undefined || sampler[0] !== wgsir.globalVarKind) {
      return name;
    }
    if (info.sampler === undefined || info.sampler === sampler) {
      info.sampler = sampler;
      return name;
    }
    let aliases = this.#samplerAliases.get(info);
    if (aliases === undefined) {
      aliases = new Map();
      this.#samplerAliases.set(info, aliases);
    }
    let alias = aliases.get(sampler);
    if (alias === undefined) {
      const type = this.typeName(wgsir.typeOf(texture));
      alias = new Helper(info.name, (aliasName) => {
        // Rendered textures are flipped through the flag of the texture's own uniform
        this.textures.set(alias as Helper, {
          node: info.node,
          name: aliasName,
          sampler: sampler,
          get flipName() {
            return info.flipName;
          },
          set flipName(value) {
            info.flipName = value;
          },
        });
        return `uniform ${type} ${aliasName};`;
      });
      aliases.set(sampler, alias);
    }
    return this.nameOf(alias);
  }
}

/**
 * Whether an assignment target can be written twice in GLSL (`x = f(x, y)` for `x op= y`)
 * without evaluating anything twice that has side effects
 */
function isPlace(expr: wgsir.Expr): boolean {
  switch (expr[0]) {
    case wgsir.memberKind:
    case wgsir.swizzleKind:
    case wgsir.derefKind:
      return isPlace(expr[2]);
    case wgsir.indexKind:
      return isPlace(expr[2]) && isPlace(expr[3]);
    case wgsir.literalKind:
      return true;
  }
  return wgsir.isValueDecl(expr as wgsir.IRNode);
}

const comparisonFunctions = {
  '==': 'equal',
  '!=': 'notEqual',
  '<': 'lessThan',
  '<=': 'lessThanEqual',
  '>': 'greaterThan',
  '>=': 'greaterThanEqual',
};

function endsWithJump(statements: readonly wgsir.Stmt[]): boolean {
  const last = statements.at(-1);
  if (last === wgsir.breakStmt || last === wgsir.continueStmt || last === wgsir.discardStmt) {
    return true;
  }
  return typeof last === 'object' && last[0] === wgsir.returnKind;
}

export function isTextureType(type: wgsir.TypeNode): boolean {
  const kind = typeof type === 'number' ? type : type[0];
  return kind >= wgsir.texture1dKind && kind <= wgsir.textureStorage3dKind;
}

/** For error messages */
export function describeType(type: wgsir.TypeNode): string {
  const names: Record<number, string> = {
    [wgsir.textureDepthCubeArray]: 'texture_depth_cube_array',
    [wgsir.textureDepthMultisampled2d]: 'texture_depth_multisampled_2d',
    [wgsir.textureExternal]: 'texture_external',
    [wgsir.texture1dKind]: 'texture_1d',
    [wgsir.textureCubeArrayKind]: 'texture_cube_array',
    [wgsir.textureMultisampled2dKind]: 'texture_multisampled_2d',
    [wgsir.textureStorage1dKind]: 'texture_storage_1d',
    [wgsir.textureStorage2dKind]: 'texture_storage_2d',
    [wgsir.textureStorage2dArrayKind]: 'texture_storage_2d_array',
    [wgsir.textureStorage3dKind]: 'texture_storage_3d',
    [wgsir.atomicKind]: 'atomic',
    [wgsir.bufferKind]: 'buffer',
    [wgsir.ptrKind]: 'ptr',
    [wgsir.arrayExprKind]: 'array',
  };
  const kind = typeof type === 'number' ? type : type[0];
  return names[kind] ?? `#${kind}`;
}

// ---------------------------------------------------------------------------------------------
// WGSL memory layout, the one TypeGPU writes buffers in (`d.sizeOf`, `d.alignmentOf`)
// ---------------------------------------------------------------------------------------------

export function roundUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function attribute(attributes: readonly wgsir.AttributeNode[] | undefined, kind: number) {
  const found = attributes?.find((a) => typeof a === 'object' && a[0] === kind);
  return found ? (found as readonly [number, number])[1] : undefined;
}

export function alignOf(type: wgsir.TypeNode, attributes?: readonly wgsir.AttributeNode[]): number {
  const custom = attribute(attributes, wgsir.alignKind);
  if (custom !== undefined) {
    return custom;
  }
  if (typeof type === 'number') {
    return type === wgsir.f16 ? 2 : 4;
  }
  if (wgsir.isVectorType(type)) {
    const scalar = type[1] === wgsir.f16 ? 2 : 4;
    return (type[0] === wgsir.vec2Kind ? 2 : 4) * scalar;
  }
  if (wgsir.isMatrixType(type)) {
    const rows = (type[0] - wgsir.mat2x2Kind) % 3;
    return alignOf([(wgsir.vec2Kind + rows) as typeof wgsir.vec2Kind, type[1] ?? wgsir.f32]);
  }
  if (type[0] === wgsir.arrayKind) {
    return alignOf(type[1]);
  }
  if (type[0] === wgsir.structKind) {
    let alignment = 1;
    for (const [, member, memberAttributes] of type[2] as wgsir.StructMemberNode[]) {
      alignment = Math.max(alignment, alignOf(member, memberAttributes));
    }
    return alignment;
  }
  return 4;
}

export function sizeOf(type: wgsir.TypeNode, attributes?: readonly wgsir.AttributeNode[]): number {
  const custom = attribute(attributes, wgsir.sizeKind);
  if (custom !== undefined) {
    return custom;
  }
  if (typeof type === 'number') {
    return type === wgsir.f16 ? 2 : 4;
  }
  if (wgsir.isVectorType(type)) {
    return (type[0] - wgsir.vec2Kind + 2) * (type[1] === wgsir.f16 ? 2 : 4);
  }
  if (wgsir.isMatrixType(type)) {
    const index = type[0] - wgsir.mat2x2Kind;
    const columns = Math.floor(index / 3) + 2;
    const column: wgsir.TypeNode = [
      (wgsir.vec2Kind + (index % 3)) as typeof wgsir.vec2Kind,
      type[1] ?? wgsir.f32,
    ];
    return columns * roundUp(sizeOf(column), alignOf(column));
  }
  if (type[0] === wgsir.arrayKind) {
    const element = type[1];
    return type[2] * roundUp(sizeOf(element), alignOf(element));
  }
  if (type[0] === wgsir.structKind) {
    let offset = 0;
    for (const [, member, memberAttributes] of type[2] as wgsir.StructMemberNode[]) {
      offset =
        roundUp(offset, alignOf(member, memberAttributes)) + sizeOf(member, memberAttributes);
    }
    return roundUp(offset, alignOf(type));
  }
  return 4;
}
