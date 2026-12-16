export const TAG_TYPE = 256;
export const TAG_ATTRIBUTE = 512;

export const abstractInt = 256; // TAG_TYPE | 0 (and so on)
export const abstractFloat = 257;
export const f32 = 258;
export const i32 = 259;
export const u32 = 260;
export const f16 = 261;
export const bool = 262;
// The return type of functions that don't return anything. Not a WGSL type,
// the flattener omits it from function signatures.
export const voidType = 263;
// e.g. [vec2Kind, f32]
// Keep vec2Kind..vec4Kind contiguous and in order, `isVectorType` relies on a range check.
export const vec2Kind = 288; // TAG_TYPE | 32 (and so on)
export const vec3Kind = 289;
export const vec4Kind = 290;
// e.g. [mat2x2Kind, f32]
// Keep mat2x2Kind..mat4x4Kind contiguous and in order, `isMatrixType` relies on a range check.
export const mat2x2Kind = 320; // TAG_TYPE | 64 (and so on)
export const mat2x3Kind = 321;
export const mat2x4Kind = 322;
export const mat3x2Kind = 323;
export const mat3x3Kind = 324;
export const mat3x4Kind = 325;
export const mat4x2Kind = 326;
export const mat4x3Kind = 327;
export const mat4x4Kind = 328;
// e.g. [structKind, 'Boid', [['pos', [vec3Kind, f32], []], ['vel', [vec3Kind, f32], [[alignKind, 16]]]]]
export const structKind = 352; // TAG_TYPE | 96 (and so on)
// e.g. [arrayKind, f32, 16], an element count of 0 means a runtime-sized array
export const arrayKind = 353;
// e.g. [atomicKind, u32]
export const atomicKind = 354;
// e.g. [ptrKind, 'storage', f32, 'read_write']
export const ptrKind = 355;
// References a definition outside of the IR by its identifier, e.g. a struct or a function
// declared in raw WGSL brought in by the user. Valid in type positions, and (down the road)
// anywhere else a definition can be referenced. The identifier is fixed, so the naming process
// reserves it before generating any names. e.g. [externalNameKind, 'LightSource']
export const externalNameKind = 356;
// Wraps a type that's part of the language, signaling that its declaration must not be emitted,
// e.g. the result struct of `frexp`. The wrapped node carries the full type information.
// e.g. [intrinsicTypeKind, [structKind, '__frexp_result_f32', [...]]]
export const intrinsicTypeKind = 357;
// Untyped bytes, viewed through `std.bufferView` and `std.bufferArrayView`.
// e.g. [bufferKind, 1024], a byte size of 0 means a runtime-sized buffer
export const bufferKind = 358;
// Array with a count that depends on a pipeline override, e.g. [arrayExprKind, f32, capacity]
export const arrayExprKind = 359;
// e.g. [texture2dKind, f32]
// Keep texture1dKind..textureMultisampled2dKind contiguous, so sampled textures can be told apart
// with a range check.
export const texture1dKind = 384; // TAG_TYPE | 128 (and so on)
export const texture2dKind = 385;
export const texture2dArrayKind = 386;
export const texture3dKind = 387;
export const textureCubeKind = 388;
export const textureCubeArrayKind = 389;
export const textureMultisampled2dKind = 390;
// Depth textures have no parameters, so they're bare numbers (like scalars)
// Keep textureDepth2d..textureDepthMultisampled2d contiguous, so depth textures can be told apart
// with a range check.
export const textureDepth2d = 391;
export const textureDepth2dArray = 392;
export const textureDepthCube = 393;
export const textureDepthCubeArray = 394;
export const textureDepthMultisampled2d = 395;
export const textureExternal = 396;
// e.g. [textureStorage2dKind, 'rgba8unorm', 'write']
// Keep textureStorage1dKind..textureStorage3dKind contiguous, so storage textures can be told apart
// with a range check.
export const textureStorage1dKind = 416; // TAG_TYPE | 160 (and so on)
export const textureStorage2dKind = 417;
export const textureStorage2dArrayKind = 418;
export const textureStorage3dKind = 419;
export const sampler = 448; // TAG_TYPE | 192 (and so on)
export const samplerComparison = 449;

// e.g. [alignKind, 16]
export const alignKind = 512; // TAG_ATTRIBUTE | 0 (and so on)
export const sizeKind = 513;
export const locationKind = 514;
// e.g. [interpolateKind, 'flat', 'either']
export const interpolateKind = 515;
// e.g. [builtinKind, 'position']
export const builtinKind = 516;
export const invariant = 517;

// e.g. [groupKind, 0], or [groupKind, -1] when the index depends on the module (see
// `Module.bindings`)
export const groupKind = 518;
// e.g. [bindingKind, 2], or [bindingKind, -1] when the index depends on the module
export const bindingKind = 519;
// Shader stage attributes of entry functions.
export const vertex = 520;
export const fragment = 521;
export const compute = 522;
// e.g. [workgroupSizeKind, 8, 8, 1]
export const workgroupSizeKind = 523;
// Attributes without a dedicated kind, e.g. [attributeKind, 'id', [idExpr]]
// or [attributeKind, 'diagnostic', ['off', 'derivative_uniformity']].
export const attributeKind = 524;

// ---------------------------------------------------------------------------------------------
// Expressions
//
// Every expression node is `[kind, type, ...operands]`. The type of the value the expression
// evaluates to is always at index 1, so consumers never have to infer types (`typeOf(expr)`).
//
// A *reference* to a value (a local variable, a parameter, a global variable or constant) is the
// declaration node itself, used in expression position. Value declarations also keep their type
// at index 1, so `typeOf` works on them as well. There are no names in references, only node
// identity. Names are invented by flatteners.
// ---------------------------------------------------------------------------------------------
export const TAG_EXPR = 768;

// e.g. [literalKind, f32, 1.5] or [literalKind, bool, true]
export const literalKind = 768; // TAG_EXPR | 0 (and so on)
// A value constructor or conversion, e.g. `vec3f(1, 2, 3)`, `Boid(pos, vel)`, `array<f32, 2>(a, b)`
// or `f32(x)`. The constructed type is the node's type.
// e.g. [constructKind, [vec3Kind, f32], [x, y, z]]
export const constructKind = 769;
// e.g. [unaryKind, f32, '-', x]
// An optional trailing `true` asks for the operation to be printed without parentheses. Only the
// rotation matrix helpers use it (`-sin(a)`), because that's how they were always printed.
// e.g. [unaryKind, f32, '-', sinCall, true] for `-sin(a)`
export const unaryKind = 770;
// e.g. [binaryKind, f32, '+', lhs, rhs]
// An optional trailing `true` asks for the operation to be printed without parentheses. Only the
// conditions of `for ... of` loops use it, because that's how they were always printed.
// e.g. [binaryKind, bool, '<', i, n, true] for `i < n`
export const binaryKind = 771;
// A call to a user-defined function. The callee is the function's declaration node.
// e.g. [callKind, f32, [fnKind, ...], [a, b]]
export const callKind = 772;
// A call to a function built into WGSL, by its WGSL name.
// Template arguments are derived from the node's type: `bitcast<T>` takes the type itself,
// `bufferView<T>` and `bufferArrayView<T>` take the type the resulting pointer points to.
// e.g. [builtinCallKind, f32, 'sin', [x]]
// or [builtinCallKind, [ptrKind, 'storage', Header, 'read_write'], 'bufferView', [[addressOfKind, ...], offset]]
export const builtinCallKind = 773;
// Access to a struct member. e.g. [memberKind, [vec3Kind, f32], boid, 'pos']
export const memberKind = 774;
// A vector swizzle (including single components). e.g. [swizzleKind, [vec2Kind, f32], v, 'xy']
export const swizzleKind = 775;
// Indexing into an array, vector or matrix. e.g. [indexKind, f32, arr, i]
export const indexKind = 776;
// e.g. [addressOfKind, [ptrKind, 'function', f32, 'read_write'], x] for `(&x)`
// An optional trailing `true` asks for the operation to be printed without parentheses. Pointer
// arguments that the standard library passes to builtins use it (`atomicAdd(&x, 1u)`), because
// that's how they were always printed, unlike pointers made by `d.ref` (`arrayLength((&x))`).
// e.g. [addressOfKind, [ptrKind, 'storage', [atomicKind, u32], 'read_write'], x, true] for `&x`
export const addressOfKind = 777;
// e.g. [derefKind, f32, p] for `*p`
export const derefKind = 778;
// Target-language code with holes. `parts` alternate between literal text (strings) and IR
// nodes (expressions, types, declarations) that get flattened in place.
// Only the target the text was written for can flatten it. Every other consumer has to
// parse the text into proper nodes first (see `parseWgsl`).
// e.g. [rawExprKind, f32, ['my_fn(', x, ')']]
export const rawExprKind = 779;
// A value defined outside the module, e.g. [externalValueKind, voidType, [externalNameKind, 'x']]
export const externalValueKind = 780;

// ---------------------------------------------------------------------------------------------
// Statements
//
// Besides the kinds below, these are valid in statement position:
// - local declarations (`letKind`, `varKind`, `constKind`),
// - calls (`callKind`, `builtinCallKind`) and `rawExprKind`, as expression statements.
// ---------------------------------------------------------------------------------------------
export const TAG_STMT = 1024;

// e.g. [blockKind, [stmt, stmt, ...]]
export const blockKind = 1024; // TAG_STMT | 0 (and so on)
// e.g. [assignKind, '+=', lhs, rhs]. An `undefined` lhs is a phony assignment (`_ = rhs;`).
export const assignKind = 1025;
// e.g. [incrementKind, i] for `i++;`
export const incrementKind = 1026;
// e.g. [decrementKind, i] for `i--;`
export const decrementKind = 1027;
// e.g. [ifKind, cond, thenBlock, elseBlock | elseIf | undefined]
export const ifKind = 1028;
// e.g. [forKind, init | undefined, cond | undefined, update | undefined, bodyBlock]
export const forKind = 1029;
// e.g. [whileKind, cond, bodyBlock]
export const whileKind = 1030;
// e.g. [loopKind, bodyBlock, continuingBlock | undefined]
export const loopKind = 1031;
// e.g. [switchKind, selector, [[[case0, case1], block], [[undefined], defaultBlock]]]
// An `undefined` case selector is `default`.
export const switchKind = 1032;
// e.g. [returnKind, value | undefined]
export const returnKind = 1033;
export const breakStmt = 1034;
export const continueStmt = 1035;
export const discardStmt = 1036;
// A line comment. e.g. [commentKind, 'unrolled iteration #0']
// An optional trailing `true` prints it as a block comment followed by an empty statement. Only the
// `console.log` placeholder uses it, because that's how it was always printed.
// e.g. [commentKind, 'console.log()', true] for `/* console.log() */;`
export const commentKind = 1037;
// Emits nothing, but makes the enclosing function depend on a declaration it doesn't reference
// in any expression (e.g. `tgpu.declare`). e.g. [useKind, [rawDeclKind, ...]]
export const useKind = 1038;
// Raw target-language statement(s), see `rawExprKind`. e.g. [rawStmtKind, ['foo(', x, ');']]
export const rawStmtKind = 1039;
// Only valid at the end of a `continuing` block. e.g. [breakIfKind, cond]
export const breakIfKind = 1040;
// In either statement or module scope, e.g. [constAssertKind, condition]
export const constAssertKind = 1041;
// e.g. [attributedStmtKind, diagnostics, ifStmt]
export const attributedStmtKind = 1042;
// An empty line. Unrolled loop iterations that generated nothing used to leave one behind,
// e.g. `// unrolled iteration #0`, an empty line, `// unrolled iteration #1`.
export const blankLineStmt = 1043;
// An expression evaluated for its side effects, e.g. [exprStmtKind, x] for `x;`.
// Calls are valid statements on their own and don't need it. Generation wraps anything else
// that's used as a statement (e.g. a comptime-known `1 + 2;`), which is printed as is even
// though WGSL only allows calls as expression statements.
export const exprStmtKind = 1044;

// ---------------------------------------------------------------------------------------------
// Declarations
//
// Every declaration is `[kind, type, nameHint, ...]`. `type` is the type of the declared value
// (the return type for functions). `nameHint` is only a suggestion, flatteners invent unique
// names for each distinct declaration node.
//
// Module-scope declarations aren't listed anywhere. They're discovered by following references
// from the roots of a module.
// ---------------------------------------------------------------------------------------------
export const TAG_DECL = 1280;

// Keep letKind..overrideKind contiguous, `isValueDecl` relies on a range check.
// Keep letKind..constKind contiguous, `isLocalDecl` relies on a range check.
// e.g. [letKind, f32, 'x', init]
export const letKind = 1280; // TAG_DECL | 0 (and so on)
// e.g. [varKind, f32, 'x', init | undefined]
export const varKind = 1281;
// A function-scope `const`. e.g. [constKind, f32, 'x', init]
export const constKind = 1282;
// e.g. [paramKind, f32, 'x', attributes]
export const paramKind = 1283;
// e.g. [globalVarKind, Boid, 'boids', 'storage', 'read_write', undefined, [[groupKind, 0], [bindingKind, 1]]]
// The address space is 'handle' for textures and samplers (which is omitted in WGSL).
export const globalVarKind = 1284;
// A module-scope `const`. e.g. [globalConstKind, f32, 'PI', init]
export const globalConstKind = 1285;
// e.g. [overrideKind, f32, 'gain', init | undefined, attributes]
export const overrideKind = 1286;
// e.g. [fnKind, returnType, 'main', params, bodyBlock, attributes, returnAttributes]
// An optional trailing `true` asks for the types in the signature to be spelled without whitespace
// (`array<u32,4>`), like the signatures TypeGPU generated for WGSL-string functions. Only the
// `console.log` serializers use it, because they used to be WGSL-string functions.
export const fnKind = 1296; // TAG_DECL | 16 (and so on)
// A module-scope declaration given as target-language code with holes, see `rawExprKind`.
// If the declaration declares something that can be referenced (e.g. a function implemented in
// WGSL), the declaration node appears among its own parts, in place of the declared name.
// `type` is the type of the declared value (the return type for functions), or `voidType`.
// e.g. [rawDeclKind, f32, 'add', ['fn ', <the node itself>, '(a: f32, b: f32) -> f32 { return a + b; }']]
export const rawDeclKind = 1297;
// e.g. [aliasKind, [vec3Kind, f32], 'Color']. References use the aliased type directly.
export const aliasKind = 1298;
// e.g. [directiveKind, 'requires', ['pointer_composite_access']]
// or [directiveKind, 'diagnostic', ['off', 'derivative_uniformity']].
export const directiveKind = 1299;

export type IRNode = readonly [/*kind*/ number, ...unknown[]] | /*kind*/ number;

export type ScalarTypeNode = typeof f32 | typeof u32 | typeof i32 | typeof f16 | typeof bool;

// Parsed constructors carry their inferred basis even when abstract. An omitted
// basis is the shorthand used by generators that leave inference to the target.
export type VectorTypeNode = readonly [
  typeof vec2Kind | typeof vec3Kind | typeof vec4Kind,
  (ScalarTypeNode | typeof abstractInt | typeof abstractFloat)?,
];

export type MatrixTypeNode = readonly [
  (
    | typeof mat2x2Kind
    | typeof mat2x3Kind
    | typeof mat2x4Kind
    | typeof mat3x2Kind
    | typeof mat3x3Kind
    | typeof mat3x4Kind
    | typeof mat4x2Kind
    | typeof mat4x3Kind
    | typeof mat4x4Kind
  ),
  (typeof f32 | typeof f16 | typeof abstractFloat)?,
];

export type AbstractTypeNode =
  | typeof abstractInt
  | typeof abstractFloat
  | readonly [VectorTypeNode[0], (typeof abstractInt | typeof abstractFloat)?]
  | readonly [MatrixTypeNode[0], typeof abstractFloat?];

export type StructMemberNode = readonly [
  name: string,
  type: TypeNode,
  attributes: readonly AttributeNode[],
];

/**
 * Struct names are only suggestions, just like they are for TypeGPU structs. Members typed as
 * a struct reference its node directly, and the flattening process replaces each distinct struct
 * node with a unique name of its choosing (ideally based on `nameHint`).
 */
export type StructTypeNode = readonly [
  typeof structKind,
  nameHint: string | undefined,
  members: readonly StructMemberNode[],
];

export type ArrayTypeNode = readonly [
  typeof arrayKind,
  elementType: TypeNode,
  /** 0 means runtime-sized */
  elementCount: number,
];

export type BufferTypeNode = readonly [
  typeof bufferKind,
  /** 0 means runtime-sized */
  byteSize: number,
];

export type AtomicTypeNode = readonly [typeof atomicKind, typeof i32 | typeof u32];

// Operands that are WGSL tokens are kept in their WGSL spelling.
export type AddressSpace =
  | 'function'
  | 'private'
  | 'workgroup'
  | 'uniform'
  | 'storage'
  | 'handle'
  | 'immediate';
export type AccessMode = 'read' | 'write' | 'read_write';

export type PtrTypeNode = readonly [
  typeof ptrKind,
  addressSpace: AddressSpace,
  inner: TypeNode,
  access: AccessMode,
];

export type SampledTextureTypeNode = readonly [
  (
    | typeof texture1dKind
    | typeof texture2dKind
    | typeof texture2dArrayKind
    | typeof texture3dKind
    | typeof textureCubeKind
    | typeof textureCubeArrayKind
    | typeof textureMultisampled2dKind
  ),
  sampleType: typeof f32 | typeof i32 | typeof u32,
];

export type DepthTextureTypeNode =
  | typeof textureDepth2d
  | typeof textureDepth2dArray
  | typeof textureDepthCube
  | typeof textureDepthCubeArray
  | typeof textureDepthMultisampled2d;

export type StorageTextureTypeNode = readonly [
  (
    | typeof textureStorage1dKind
    | typeof textureStorage2dKind
    | typeof textureStorage2dArrayKind
    | typeof textureStorage3dKind
  ),
  /** WGSL texel format, e.g. 'rgba8unorm' */
  format: string,
  access: AccessMode,
];

export type TextureTypeNode =
  | SampledTextureTypeNode
  | DepthTextureTypeNode
  | StorageTextureTypeNode
  | typeof textureExternal;

export type SamplerTypeNode = typeof sampler | typeof samplerComparison;

export type VoidTypeNode = typeof voidType;

export type ExternalNameNode = readonly [typeof externalNameKind, identifier: string];

/**
 * A type that's part of the language, so its declaration is never emitted. Predeclared structs
 * that can't be spelled out in WGSL (e.g. the result of `frexp`) also mean the flattener has to
 * rely on type inference wherever the type would appear (e.g. `let r = frexp(x);`).
 *
 * Wrapped structs use the type's name in the WGSL spec as their name hint,
 * e.g. `'__frexp_result_vec2_f32'` or `'__atomic_compare_exchange_result<i32>'`.
 */
export type IntrinsicTypeNode = readonly [typeof intrinsicTypeKind, inner: TypeNode];

export type TypeNode =
  | VoidTypeNode
  | ScalarTypeNode
  | AbstractTypeNode
  | VectorTypeNode
  | MatrixTypeNode
  | StructTypeNode
  | ArrayTypeNode
  | readonly [typeof arrayExprKind, elementType: TypeNode, count: Expr]
  | AtomicTypeNode
  | BufferTypeNode
  | PtrTypeNode
  | ExternalNameNode
  | IntrinsicTypeNode
  | TextureTypeNode
  | SamplerTypeNode;

export type InterpolationType = 'perspective' | 'linear' | 'flat';
export type InterpolationSampling = 'center' | 'centroid' | 'sample' | 'first' | 'either';

export type AttributeNode =
  | readonly [typeof alignKind | typeof sizeKind | typeof locationKind, value: number]
  | readonly [typeof interpolateKind, type: InterpolationType, sampling?: InterpolationSampling]
  | readonly [typeof builtinKind, name: string]
  | typeof invariant
  | GroupAttributeNode
  | BindingAttributeNode
  | typeof vertex
  | typeof fragment
  | typeof compute
  | readonly [typeof attributeKind, name: string, args: readonly (Expr | string)[]]
  | readonly [typeof workgroupSizeKind, x: number, y?: number, z?: number];

/**
 * An index of -1 means that the index depends on the module the node ends up in, and the module
 * maps the node to it (`Module.bindings`). TypeGPU numbers bind groups only once it has seen
 * every bind group layout that a module uses, while the declarations that carry these nodes are
 * cached and can end up in several modules. Variables of the same bind group share the node.
 */
export type GroupAttributeNode = readonly [typeof groupKind, index: number];

/** An index of -1 works like it does for {@link GroupAttributeNode}. */
export type BindingAttributeNode = readonly [typeof bindingKind, index: number];

/**
 * Returns the IR node attached to a schema (or any other value) under the `'~wgsir'` key.
 * The key is intentionally left out of the public schema types.
 */
export function nodeOf(value: unknown): TypeNode | undefined {
  return (value as { '~wgsir'?: TypeNode } | undefined)?.['~wgsir'];
}

export function isScalarType(typeNode: IRNode): typeNode is ScalarTypeNode {
  return (
    typeNode === f32 ||
    typeNode === i32 ||
    typeNode === u32 ||
    typeNode === f16 ||
    typeNode === bool
  );
}

export function isVectorType(typeNode: IRNode): typeNode is VectorTypeNode {
  if (typeof typeNode !== 'object') {
    return false;
  }

  const nodeKind = typeNode[0];
  return nodeKind >= vec2Kind && nodeKind <= vec4Kind;
}

export function isMatrixType(typeNode: IRNode): typeNode is MatrixTypeNode {
  if (typeof typeNode !== 'object') {
    return false;
  }

  const nodeKind = typeNode[0];
  return nodeKind >= mat2x2Kind && nodeKind <= mat4x4Kind;
}

export function getScalarBasis(typeNode: IRNode): ScalarTypeNode | undefined {
  if (isScalarType(typeNode)) {
    return typeNode;
  }

  if (
    (isVectorType(typeNode) || isMatrixType(typeNode)) &&
    typeNode[1] !== undefined &&
    isScalarType(typeNode[1])
  ) {
    return typeNode[1];
  }

  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------------------------

export type UnaryOperator = '-' | '!' | '~';

export type BinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||'
  | '&'
  | '|'
  | '^'
  | '<<'
  | '>>';

export type AssignmentOperator =
  | '='
  | '+='
  | '-='
  | '*='
  | '/='
  | '%='
  | '&='
  | '|='
  | '^='
  | '<<='
  | '>>=';

/**
 * `value` is the JS numeric approximation or the boolean value. For parsed
 * numbers that can lose precision (including AbstractInt outside the safe
 * integer range), `wgsl` holds the authoritative unsigned token, suffix
 * included. Negation is a separate unary expression. Preserve the token
 * when copying, and drop it when changing the type or value.
 */
export type LiteralNode = readonly [
  typeof literalKind,
  type: TypeNode,
  value: number | boolean,
  wgsl?: string,
];

/** Targets doing arithmetic through JS numbers mustn't silently round a parsed integer. */
export function literalValue(node: LiteralNode): number | boolean {
  if (node[1] === abstractInt && node[3] !== undefined) {
    throw new Error(`AbstractInt '${node[3]}' exceeds the safe integer range for this target`);
  }
  return node[2];
}

export type ConstructNode = readonly [typeof constructKind, type: TypeNode, args: readonly Expr[]];
export type UnaryNode = readonly [
  typeof unaryKind,
  type: TypeNode,
  op: UnaryOperator,
  operand: Expr,
  /** Printed without parentheses, see `unaryKind` */
  bare?: boolean,
];
export type BinaryNode = readonly [
  typeof binaryKind,
  type: TypeNode,
  op: BinaryOperator,
  lhs: Expr,
  rhs: Expr,
  /** Printed without parentheses, see `binaryKind` */
  bare?: boolean,
];
export type CallNode = readonly [
  typeof callKind,
  type: TypeNode,
  callee: FnDecl | RawDecl | ExternalNameNode,
  args: readonly Expr[],
];
export type BuiltinCallNode = readonly [
  typeof builtinCallKind,
  type: TypeNode,
  /** The name of the builtin function in WGSL, e.g. 'textureSampleLevel' */
  name: string,
  args: readonly Expr[],
];
export type MemberNode = readonly [typeof memberKind, type: TypeNode, object: Expr, member: string];
export type SwizzleNode = readonly [
  typeof swizzleKind,
  type: TypeNode,
  object: Expr,
  /** e.g. 'x', 'xyz' or 'rgba' */
  components: string,
];
export type IndexNode = readonly [typeof indexKind, type: TypeNode, object: Expr, index: Expr];
export type AddressOfNode = readonly [
  typeof addressOfKind,
  type: TypeNode,
  operand: Expr,
  /** Printed without parentheses, see `addressOfKind` */
  bare?: boolean,
];
export type DerefNode = readonly [typeof derefKind, type: TypeNode, operand: Expr];

/**
 * Literal text (strings) interleaved with IR nodes that get flattened in place.
 * Bare-number nodes (e.g. `f32`) are nodes, never literal numbers.
 */
export type RawParts = readonly (string | Node)[];

export type RawExprNode = readonly [typeof rawExprKind, type: TypeNode, parts: RawParts];

/** Declarations that are valid in expression position, as references to the declared value. */
export type ValueDecl = LocalDecl | ParamDecl | GlobalVarDecl | GlobalConstDecl | OverrideDecl;

export type Expr =
  | LiteralNode
  | ConstructNode
  | UnaryNode
  | BinaryNode
  | CallNode
  | BuiltinCallNode
  | MemberNode
  | SwizzleNode
  | IndexNode
  | AddressOfNode
  | DerefNode
  | RawExprNode
  | readonly [typeof externalValueKind, type: TypeNode, name: ExternalNameNode]
  | ValueDecl;

// ---------------------------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------------------------

export type BlockNode = readonly [typeof blockKind, statements: readonly Stmt[]];
export type AssignNode = readonly [
  typeof assignKind,
  op: AssignmentOperator,
  /** `undefined` is a phony assignment (`_ = rhs;`) */
  lhs: Expr | undefined,
  rhs: Expr,
];
export type IncrementNode = readonly [typeof incrementKind, target: Expr];
export type DecrementNode = readonly [typeof decrementKind, target: Expr];
export type IfNode = readonly [
  typeof ifKind,
  condition: Expr,
  then: BlockNode,
  otherwise?: BlockNode | IfNode | undefined,
];
export type ForNode = readonly [
  typeof forKind,
  init: Stmt | undefined,
  condition: Expr | undefined,
  update: Stmt | undefined,
  body: BlockNode,
];
export type WhileNode = readonly [typeof whileKind, condition: Expr, body: BlockNode];
export type LoopNode = readonly [
  typeof loopKind,
  body: BlockNode,
  continuing?: BlockNode | undefined,
];
/** An `undefined` selector is `default` */
export type SwitchClause = readonly [selectors: readonly (Expr | undefined)[], body: BlockNode];
export type SwitchNode = readonly [
  typeof switchKind,
  selector: Expr,
  clauses: readonly SwitchClause[],
];
export type ReturnNode = readonly [typeof returnKind, value?: Expr | undefined];
export type CommentNode = readonly [
  typeof commentKind,
  text: string,
  /** Printed as `/* text *\/;`, see `commentKind` */
  block?: boolean,
];
export type ExprStmtNode = readonly [typeof exprStmtKind, expression: Expr];
export type UseNode = readonly [typeof useKind, declaration: GlobalDecl];
export type RawStmtNode = readonly [typeof rawStmtKind, parts: RawParts];
export type BreakIfNode = readonly [typeof breakIfKind, condition: Expr];
export type ConstAssertNode = readonly [typeof constAssertKind, condition: Expr];

export type Stmt =
  | BlockNode
  | AssignNode
  | IncrementNode
  | DecrementNode
  | IfNode
  | ForNode
  | WhileNode
  | LoopNode
  | SwitchNode
  | ReturnNode
  | typeof breakStmt
  | typeof continueStmt
  | typeof discardStmt
  | typeof blankLineStmt
  | ExprStmtNode
  | CommentNode
  | UseNode
  | RawStmtNode
  | BreakIfNode
  | ConstAssertNode
  | readonly [typeof attributedStmtKind, attributes: readonly AttributeNode[], statement: Stmt]
  | LocalDecl
  // expression statements
  | CallNode
  | BuiltinCallNode
  | RawExprNode;

// ---------------------------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------------------------

export type LetDecl = readonly [
  typeof letKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: Expr,
];
export type VarDecl = readonly [
  typeof varKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: Expr | undefined,
];
export type ConstDecl = readonly [
  typeof constKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: Expr,
];
export type LocalDecl = LetDecl | VarDecl | ConstDecl;

export type ParamDecl = readonly [
  typeof paramKind,
  type: TypeNode,
  nameHint: string | undefined,
  attributes: readonly AttributeNode[],
];

export type GlobalVarDecl = readonly [
  typeof globalVarKind,
  type: TypeNode,
  nameHint: string | undefined,
  /** `undefined` and 'handle' are both spelled as a plain `var` in WGSL */
  addressSpace: AddressSpace | undefined,
  access: AccessMode | undefined,
  init: Expr | undefined,
  attributes: readonly AttributeNode[],
];

export type GlobalConstDecl = readonly [
  typeof globalConstKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: Expr,
];

export type OverrideDecl = readonly [
  typeof overrideKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: Expr | undefined,
  attributes: readonly AttributeNode[],
];

export type FnDecl = readonly [
  typeof fnKind,
  returnType: TypeNode,
  nameHint: string | undefined,
  params: readonly ParamDecl[],
  body: BlockNode,
  /** e.g. [compute, [workgroupSizeKind, 8, 8]] */
  attributes: readonly AttributeNode[],
  returnAttributes: readonly AttributeNode[],
  /** Types in the signature spelled without whitespace, see `fnKind` */
  compactSignature?: boolean,
];

export type RawDecl = readonly [
  typeof rawDeclKind,
  type: TypeNode,
  nameHint: string | undefined,
  /** Contains the declaration node itself wherever the declared name is spelled out */
  parts: RawParts,
];

/**
 * Everything that ends up as a module-scope declaration.
 * Struct types are declarations too, they're discovered through type positions.
 */
export type GlobalDecl =
  | FnDecl
  | ConstAssertNode
  | readonly [typeof aliasKind, type: TypeNode, nameHint: string | undefined]
  | readonly [typeof directiveKind, name: 'requires' | 'diagnostic', args: readonly string[]]
  | RawDecl
  | GlobalVarDecl
  | GlobalConstDecl
  | OverrideDecl
  | StructTypeNode;

export type Decl = GlobalDecl | LocalDecl | ParamDecl;

/**
 * Anything that can be flattened in place inside of raw code (see `RawParts`), and anything
 * a resolved snippet can hold. Statements are included, because some JS expressions are
 * statements in WGSL (e.g. assignments).
 */
export type Node = Expr | TypeNode | Decl | Stmt;

// ---------------------------------------------------------------------------------------------
// Module
// ---------------------------------------------------------------------------------------------

/**
 * A module is defined by its roots, i.e. the declarations that were asked for (entry functions,
 * or whatever was passed to `tgpu.resolve`). Everything else is discovered by following
 * references from the roots, so declarations that aren't reachable don't exist.
 */
export interface Module {
  readonly roots: readonly GlobalDecl[];
  /** e.g. ['f16'] for `enable f16;` */
  readonly enables: readonly string[];
  /**
   * Raw code that is placed after all declarations as is (the `template` of `tgpu.resolve`).
   * Whatever its parts reference becomes part of the module, just like with roots.
   */
  readonly template?: RawParts | undefined;
  /** Literal identifiers a raw template can still use after lowering its declarations. */
  readonly fixedNames?: ReadonlyMap<GlobalDecl, string> | undefined;
  /**
   * The indices of the `@group` and `@binding` attributes with an index of -1, keyed by the
   * attribute node. Bind group numbers belong to a module, not to the declarations it contains.
   */
  readonly bindings?: ReadonlyMap<GroupAttributeNode | BindingAttributeNode, number> | undefined;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

export function kindOf(node: IRNode): number {
  return typeof node === 'number' ? node : node[0];
}

/** Whether the node is a declaration that can be referenced in expression position. */
export function isValueDecl(node: IRNode): node is ValueDecl {
  return typeof node === 'object' && node[0] >= letKind && node[0] <= overrideKind;
}

export function isLocalDecl(node: IRNode): node is LocalDecl {
  return typeof node === 'object' && node[0] >= letKind && node[0] <= constKind;
}

/** Whether the node is valid in expression position (including references). */
export function isExpr(node: IRNode): node is Expr {
  if (typeof node !== 'object') {
    return false;
  }
  const kind = node[0];
  return (kind >= TAG_EXPR && kind < TAG_STMT) || (kind >= letKind && kind <= overrideKind);
}

export function isType(node: IRNode): node is TypeNode {
  const kind = typeof node === 'number' ? node : node[0];
  return kind >= TAG_TYPE && kind < TAG_ATTRIBUTE;
}

/**
 * The type of the value an expression evaluates to. For references to variables,
 * that's the store type of the variable (not a WGSL reference type).
 */
export function typeOf(expr: Expr): TypeNode {
  return expr[1];
}
