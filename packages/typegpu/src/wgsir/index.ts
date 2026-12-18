export const TAG_TYPE = 256;
export const TAG_ATTRIBUTE = 512;
export const TAG_EXPR = 768;
export const TAG_STMT = 1024;
export const TAG_DECL = 1280;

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
/**
 * A type the generator doesn't know yet, e.g. of a JS value that never reaches the shader.
 * Generation only: no type rule accepts it, and `assertValidNode` rejects it, so a flattener never
 * sees it.
 */
export const unknownType = 264;
/** The result of an unbound external in a WGSL fragment. Supply its declaration to type it. */
export const unresolvedType = 265;
// e.g. [vec2Kind, f32], or [vec2Kind, abstractInt] for the type of `vec2(1, 2)`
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
// e.g. [arrayKind, f32, 16], an element count of 0 means a runtime-sized array.
// The count can also be an expression, e.g. [arrayKind, f32, capacityOverride].
export const arrayKind = 353;
// e.g. [atomicKind, u32], or [atomicKind, [vec2Kind, u32]] with the 'atomic-vec2u-min-max' feature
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

// e.g. [alignKind, 16], or [alignKind, alignConst] for `@align(ALIGN)`
export const alignKind = 512; // TAG_ATTRIBUTE | 0 (and so on)
export const sizeKind = 513;
export const locationKind = 514;
// e.g. [interpolateKind, 'flat', 'either']
export const interpolateKind = 515;
// e.g. [builtinKind, 'position']
export const builtinKind = 516;
export const invariant = 517;
/**
 * `'@' 'group' '(' expression ')'`, and `binding` likewise. A missing index means the index
 * belongs to the module the node ends up in, see `Module.bindings`.
 * e.g. [groupKind, 0], or [groupKind, undefined]
 */
export const groupKind = 518;
/** e.g. [bindingKind, 2], or [bindingKind, undefined] */
export const bindingKind = 519;
/** `'@' 'id' '(' expression ')'` on an override. e.g. [idKind, 3] */
export const idKind = 520;
/** `'@' 'blend_src' '(' expression ')'`. e.g. [blendSrcKind, 1] */
export const blendSrcKind = 521;
/**
 * `'@' 'workgroup_size' '(' expression (',' expression (',' expression)?)? ')'`. Each size is a
 * number or an override expression. Sizes left out in WGSL are 1 here, so each size has one form.
 * e.g. [workgroupSizeKind, 64, 1, 1] or [workgroupSizeKind, blockSize, blockSize, 1]
 */
export const workgroupSizeKind = 522;
/**
 * `diagnostic_control`, both as the attribute `'@' 'diagnostic' diagnostic_control` and as the
 * directive `'diagnostic' diagnostic_control ';'` in `Module.directives`.
 * e.g. [diagnosticKind, 'off', 'derivative_uniformity'] or [diagnosticKind, 'warning', 'chromium.unreachable_code']
 */
export const diagnosticKind = 523;
/** `'@' 'must_use'` */
export const mustUse = 524;
/** Shader stage attributes. Keep vertex..compute contiguous, `isStageAttribute` relies on it. */
export const vertex = 525;
export const fragment = 526;
export const compute = 527;
/** `'@' 'subgroup_size' '(' expression ')'`. e.g. [subgroupSizeKind, 32] */
export const subgroupSizeKind = 528;

// ---------------------------------------------------------------------------------------------
// Expressions (TAG_EXPR, 768-1023)
//
// Every expression is `[kind, type, ...operands]`, so `typeOf(expr) === expr[1]` always holds.
// The type is the type of the value (the store type for references to variables, never a WGSL
// reference type) and is never left to inference: `vec2(1, 2)` is `[vec2Kind, abstractInt]`.
//
// Operands are evaluated in tuple order (left to right). `&&` and `||` short-circuit. Generators
// that need another order hoist operands into `let`s first, e.g. a struct constructed from a JS
// object whose keys aren't in member order.
//
// A reference to a value is the node of its declaration, used in expression position. Value
// declarations sit at the end of this block and keep their type at index 1, so they are
// expressions too, and `letKind..rawStmtKind` (local declarations and statements) is one range.
// ---------------------------------------------------------------------------------------------

/**
 * `literal`: `bool_literal | int_literal | float_literal`. The value is a JS number, except:
 * `bool` is a boolean, and an `abstractInt` outside the safe integer range is a bigint (and only
 * then, so each value has one form). Floats are stored as numbers, which hold every f64 exactly.
 * Negative values are literals too, the parser folds a minus applied directly to a literal.
 * e.g. [literalKind, f32, 1.5], [literalKind, abstractInt, 9007199254740993n], [literalKind, bool, true]
 */
export const literalKind = 768; // TAG_EXPR | 0 (and so on)
/**
 * A value constructor, zero value or conversion: `call_expression` whose callee is a type
 * (`vec3f(1, 2, 3)`, `vec3(x)`, `array(a, b)`, `Boid(pos, vel)`, `f32(x)`, `mat2x2f()`).
 * The constructed type is the node's type, the printer decides whether to spell its parameters.
 * Struct arguments are in member order.
 * e.g. [constructKind, [vec3Kind, f32], [x, y, z]]
 */
export const constructKind = 769;
/**
 * `unary_expression`: `'-' | '!' | '~' | '*' | '&'` followed by an operand.
 * e.g. [unaryKind, f32, '-', x], [unaryKind, [ptrKind, 'function', f32, 'read_write'], '&', v]
 */
export const unaryKind = 770;
/**
 * `relational_expression`, `short_circuit_or_expression`, `short_circuit_and_expression`,
 * `bitwise_expression`, `shift_expression`, `additive_expression`, `multiplicative_expression`.
 * Parentheses don't exist in the IR, the printer adds them from operator precedence.
 * e.g. [binaryKind, f32, '+', a, b]
 */
export const binaryKind = 771;
/**
 * `call_expression` to a function declared in the module. The callee is the function's
 * declaration node (`fnKind` or `rawDeclKind`), or an `externalNameKind` node.
 * e.g. [callKind, f32, addFn, [a, b]]
 */
export const callKind = 772;
/**
 * `call_expression` to a function built into WGSL, by its WGSL name. The only template argument a
 * builtin function takes (`bitcast<T>`) is the node's type.
 * e.g. [builtinCallKind, f32, 'sin', [x]], [builtinCallKind, u32, 'bitcast', [x]]
 */
export const builtinCallKind = 773;
/**
 * `component_or_swizzle_specifier` with a struct member name. e.g. [memberKind, [vec3Kind, f32], boid, 'pos']
 */
export const memberKind = 774;
/**
 * `component_or_swizzle_specifier` with a vector component or swizzle.
 * e.g. [swizzleKind, [vec2Kind, f32], v, 'xy'], [swizzleKind, f32, v, 'x']
 */
export const swizzleKind = 775;
/**
 * `component_or_swizzle_specifier`: `'[' expression ']'` on an array, vector or matrix.
 * e.g. [indexKind, f32, arr, i]
 */
export const indexKind = 776;
/**
 * Code in a target language with holes. `parts` alternate between text (strings) and nodes that
 * are printed in place. Only a target for the tagged language can print it, every other consumer
 * has to parse it first.
 * e.g. [rawExprKind, f32, 'wgsl', ['my_fn(', x, ')']]
 */
export const rawExprKind = 777;
/**
 * A value declared outside the IR, by its fixed identifier. Reserved like `externalNameKind`.
 * e.g. [externalValueKind, f32, 'time']
 */
export const externalValueKind = 778;

// Value declarations. Every one is `[kind, type, nameHint, ...]`.
// Keep paramKind..constKind contiguous and last in the block, `isValueDecl`, `isGlobalValueDecl`,
// `isLocalDecl` and `isStmt` rely on it.
/**
 * `param`: `attribute* ident ':' type_specifier`. e.g. [paramKind, f32, 'x', []]
 */
export const paramKind = 1017;
/**
 * `global_value_decl`: `attribute* 'override' optionally_typed_ident ('=' expression)?`
 * e.g. [overrideKind, u32, 'blockSize', [literalKind, u32, 64], [[idKind, 0]]]
 */
export const overrideKind = 1018;
/**
 * `global_variable_decl`: `attribute* 'var' template_list? optionally_typed_ident ('=' expression)?`
 * The address space is always given, 'handle' (textures and samplers) is printed as a bare `var`.
 * The access mode is given exactly when the address space is 'storage'.
 * e.g. [globalVarKind, Boids, 'boids', undefined, [[groupKind, 0], [bindingKind, 1]], 'storage', 'read_write']
 */
export const globalVarKind = 1019;
/**
 * `global_value_decl`: `'const' optionally_typed_ident '=' expression`
 * e.g. [globalConstKind, abstractFloat, 'PI', [literalKind, abstractFloat, 3.141592653589793]]
 */
export const globalConstKind = 1020;
/** `variable_or_value_statement`: `'let' optionally_typed_ident '=' expression`. e.g. [letKind, f32, 'x', init] */
export const letKind = 1021;
/**
 * `variable_or_value_statement`: `'var' optionally_typed_ident ('=' expression)?`. Function
 * scope only, so there is no address space. e.g. [varKind, f32, 'acc', undefined]
 */
export const varKind = 1022;
/** `variable_or_value_statement`: `'const' optionally_typed_ident '=' expression`. e.g. [constKind, i32, 'n', init] */
export const constKind = 1023;

// ---------------------------------------------------------------------------------------------
// Statements (TAG_STMT, 1024-1279)
//
// Local declarations (`letKind..constKind`) are statements as well. Keep blockKind..rawStmtKind
// contiguous, `isStmt` relies on it. Empty statements (`;`) don't exist in the IR.
// ---------------------------------------------------------------------------------------------

/** `compound_statement`: `attribute* '{' statement* '}'`. e.g. [blockKind, [stmt, stmt]] */
export const blockKind = 1024; // TAG_STMT | 0 (and so on)
/**
 * `assignment_statement` with a left-hand side: `lhs ('=' | compound_assignment_operator) expression`.
 * Phony assignment (`_ = e`) is `exprStmtKind`. e.g. [assignKind, '+=', acc, x]
 */
export const assignKind = 1025;
/** `increment_statement` and `decrement_statement`. e.g. [incDecKind, '++', i] */
export const incDecKind = 1026;
/**
 * `if_statement`: `'if' expression compound_statement ('else' 'if' ...)* ('else' compound_statement)?`
 * `else if` is an `ifKind` in the else slot. e.g. [ifKind, cond, thenBlock, undefined]
 */
export const ifKind = 1027;
/**
 * `switch_statement`: `'switch' expression switch_body`, the clauses are `caseClauseKind` nodes.
 * e.g. [switchKind, x, [clause0, defaultClause]]
 */
export const switchKind = 1028;
/**
 * `loop_statement`: `'loop' '{' statement* continuing_statement? '}'`. The continuing block may
 * end with a `breakIfKind`. e.g. [loopKind, body, undefined]
 */
export const loopKind = 1029;
/**
 * `for_statement`: `'for' '(' for_init? ';' expression? ';' for_update? ')' compound_statement`
 * e.g. [forKind, [varKind, i32, 'i', zero], [binaryKind, bool, '<', i, n], [incDecKind, '++', i], body]
 */
export const forKind = 1030;
/** `while_statement`: `'while' expression compound_statement`. e.g. [whileKind, cond, body] */
export const whileKind = 1031;
/** `break_statement` */
export const breakStmt = 1032;
/** `break_if_statement`, only last in a `continuing` block. e.g. [breakIfKind, cond] */
export const breakIfKind = 1033;
/** `continue_statement` */
export const continueStmt = 1034;
/** `return_statement`: `'return' expression?`. e.g. [returnKind, x] or [returnKind, undefined] */
export const returnKind = 1035;
/** `'discard'` */
export const discardStmt = 1036;
/**
 * An expression evaluated for its side effects, its value discarded. Covers both
 * `func_call_statement` (`f(x);`) and phony assignment (`_ = e;`). The printer picks the
 * spelling: a call with a `voidType` result is printed bare, anything else as `_ = e;`.
 * e.g. [exprStmtKind, [callKind, voidType, fn, []]]
 */
export const exprStmtKind = 1037;
/**
 * `const_assert_statement`: `'const_assert' expression`. Valid in a function body and as a
 * module root. e.g. [constAssertKind, [binaryKind, bool, '>', n, zero]]
 */
export const constAssertKind = 1038;
/**
 * Attributes on `if`, `switch`, `loop`, `for`, `while` and compound statements (WGSL only
 * allows `@diagnostic` there). e.g. [attributedStmtKind, [[diagnosticKind, 'off', 'derivative_uniformity']], ifStmt]
 */
export const attributedStmtKind = 1039;
/** A line comment, not part of the grammar. e.g. [commentKind, 'unrolled iteration #0'] */
export const commentKind = 1040;
/**
 * Prints nothing, but makes the enclosing function depend on a module-scope declaration that it
 * doesn't reference otherwise (e.g. `tgpu.declare`). e.g. [useKind, rawDecl]
 */
export const useKind = 1041;
/** Raw statements, see `rawExprKind`. e.g. [rawStmtKind, 'wgsl', ['foo(', x, ');']] */
export const rawStmtKind = 1042;
/**
 * `case_clause` or `default_alone_clause`, only in `switchKind`. Not a statement on its own.
 * `isDefault` also covers `default` written among the selectors (`case 1, default:`).
 * e.g. [caseClauseKind, false, [one, two], block], [caseClauseKind, true, [], block]
 */
export const caseClauseKind = 1043;

// ---------------------------------------------------------------------------------------------
// Module-scope declarations and directives (TAG_DECL, 1280-1535)
//
// Global value declarations are in the expression block above, struct types in the type block,
// and `constAssertKind` in the statement block. Declarations aren't listed anywhere, they're
// discovered by following references from `Module.roots`.
// ---------------------------------------------------------------------------------------------

/**
 * `function_decl`: `attribute* 'fn' ident '(' param_list? ')' ('->' attribute* template_elaborated_ident)? compound_statement`
 * e.g. [fnKind, f32, 'add', [a, b], body, [], []], [fnKind, voidType, 'main', [], body, [compute, [workgroupSizeKind, 64, 1, 1]], []]
 */
export const fnKind = 1280; // TAG_DECL | 0 (and so on)
/**
 * A module-scope declaration given as code, see `rawExprKind`. Wherever the declared name is
 * spelled out, the parts hold `rawSelf`, so the IR has no cycles. `type` is the type of the
 * declared value (the return type for functions), or `voidType`.
 * e.g. [rawDeclKind, f32, 'add', 'wgsl', ['fn ', rawSelf, '(a: f32, b: f32) -> f32 { return a + b; }']]
 */
export const rawDeclKind = 1281;
/**
 * `type_alias_decl`: `'alias' ident '=' type_specifier`. Type positions hold the aliased type, so
 * an alias only exists as a module root. e.g. [aliasKind, [vec3Kind, f32], 'Color']
 */
export const aliasKind = 1282;
/** `enable_directive`, one extension per node. e.g. [enableKind, 'f16'] */
export const enableKind = 1283;
/** `requires_directive`, one language extension per node. e.g. [requiresKind, 'pointer_composite_access'] */
export const requiresKind = 1284;
/** The name of the enclosing `rawDeclKind`, only valid in its parts. */
export const rawSelf = 1285;

export type IRNode = readonly [/*kind*/ number, ...unknown[]] | /*kind*/ number;

export type ScalarTypeNode = typeof f32 | typeof u32 | typeof i32 | typeof f16 | typeof bool;

/**
 * The component type is always given. Abstract vectors (the type of `vec2(1, 2)`) have an
 * abstract one, every expression needs a type that says which.
 */
export type VectorTypeNode = readonly [
  typeof vec2Kind | typeof vec3Kind | typeof vec4Kind,
  ScalarTypeNode | typeof abstractInt | typeof abstractFloat,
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
  typeof f32 | typeof f16 | typeof abstractFloat,
];

/**
 * Abstract scalars. Abstract vectors and matrices are vector and matrix nodes with an abstract
 * component, e.g. `[vec2Kind, abstractInt]`. There's no form without a component.
 */
export type AbstractTypeNode = typeof abstractInt | typeof abstractFloat;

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
  /**
   * 0 means runtime-sized. An expression (usually a reference to an override) for counts that
   * WGSL spells symbolically, e.g. `array<f32, capacity>`.
   */
  elementCount: number | ExprNode,
];

export type BufferTypeNode = readonly [
  typeof bufferKind,
  /** 0 means runtime-sized */
  byteSize: number | ExprNode,
];

export type AtomicTypeNode = readonly [
  typeof atomicKind,
  typeof i32 | typeof u32 | readonly [typeof vec2Kind, typeof u32],
];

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

export type UnknownTypeNode = typeof unknownType;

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
  | typeof unresolvedType
  | UnknownTypeNode
  | ScalarTypeNode
  | AbstractTypeNode
  | VectorTypeNode
  | MatrixTypeNode
  | StructTypeNode
  | ArrayTypeNode
  | AtomicTypeNode
  | BufferTypeNode
  | PtrTypeNode
  | ExternalNameNode
  | IntrinsicTypeNode
  | TextureTypeNode
  | SamplerTypeNode;

export type InterpolationType = 'perspective' | 'linear' | 'flat';
export type InterpolationSampling = 'center' | 'centroid' | 'sample' | 'first' | 'either';

/**
 * WGSL takes an expression wherever an attribute takes a number. Plain numbers stay numbers, the
 * IR only holds an expression when the value is spelled as one (e.g. a const or an override).
 */
export type AttributeValue = number | ExprNode;

export type AttributeNode =
  | readonly [
      (
        | typeof alignKind
        | typeof sizeKind
        | typeof locationKind
        | typeof idKind
        | typeof blendSrcKind
        | typeof subgroupSizeKind
      ),
      value: AttributeValue,
    ]
  | readonly [typeof interpolateKind, type: InterpolationType, sampling?: InterpolationSampling]
  | readonly [typeof builtinKind, name: string]
  | typeof invariant
  | GroupAttributeNode
  | BindingAttributeNode
  | WorkgroupSizeAttributeNode
  | DiagnosticAttributeNode
  | typeof mustUse
  | StageAttributeNode;

/**
 * `undefined` means the index depends on the module the node ends up in, and `Module.bindings`
 * maps the node to it. Declarations are memoized across resolves, so a number assigned by one
 * resolve must not be written into a node another resolve reads. Variables in the same bind group
 * share the node.
 */
export type GroupAttributeNode = readonly [typeof groupKind, index: AttributeValue | undefined];
/** `undefined` works like it does for {@link GroupAttributeNode}. */
export type BindingAttributeNode = readonly [typeof bindingKind, index: AttributeValue | undefined];

export type WorkgroupSizeAttributeNode = readonly [
  typeof workgroupSizeKind,
  x: AttributeValue,
  y: AttributeValue,
  z: AttributeValue,
];

export type DiagnosticSeverity = 'error' | 'warning' | 'info' | 'off';

export type DiagnosticAttributeNode = readonly [
  typeof diagnosticKind,
  severity: DiagnosticSeverity,
  /** e.g. 'derivative_uniformity' or 'chromium.unreachable_code' */
  rule: string,
];

export type StageAttributeNode = typeof vertex | typeof fragment | typeof compute;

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

export type UnaryOperator = '-' | '!' | '~' | '*' | '&';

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

/** Languages that raw code can be written in. */
export type Language = 'wgsl' | 'glsl';

/**
 * Text (strings) interleaved with nodes that are printed in place.
 * Bare-number nodes (e.g. `f32`) are nodes, never literal numbers.
 */
export type RawParts = readonly (string | Node)[];

export type LiteralNode = readonly [
  typeof literalKind,
  type: TypeNode,
  value: number | bigint | boolean,
];
export type ConstructNode = readonly [
  typeof constructKind,
  type: TypeNode,
  args: readonly ExprNode[],
];
export type UnaryNode = readonly [
  typeof unaryKind,
  type: TypeNode,
  op: UnaryOperator,
  operand: ExprNode,
];
export type BinaryNode = readonly [
  typeof binaryKind,
  type: TypeNode,
  op: BinaryOperator,
  lhs: ExprNode,
  rhs: ExprNode,
];
export type Callee = FnDecl | RawDecl | ExternalNameNode;
export type CallNode = readonly [
  typeof callKind,
  type: TypeNode,
  callee: Callee,
  args: readonly ExprNode[],
];
export type BuiltinCallNode = readonly [
  typeof builtinCallKind,
  type: TypeNode,
  /** The name of the builtin function in WGSL, e.g. 'textureSampleLevel' */
  name: string,
  args: readonly ExprNode[],
];
export type MemberNode = readonly [
  typeof memberKind,
  type: TypeNode,
  object: ExprNode,
  member: string,
];
export type SwizzleNode = readonly [
  typeof swizzleKind,
  type: TypeNode,
  object: ExprNode,
  /** e.g. 'x', 'xyz' or 'rgba' */
  components: string,
];
export type IndexNode = readonly [
  typeof indexKind,
  type: TypeNode,
  object: ExprNode,
  index: ExprNode,
];
export type RawExprNode = readonly [
  typeof rawExprKind,
  type: TypeNode,
  language: Language,
  parts: RawParts,
  /** Present together when the host declares the snippet to be a reference to memory. */
  addressSpace?: AddressSpace | undefined,
  access?: AccessMode | undefined,
];
export type ExternalValueNode = readonly [
  typeof externalValueKind,
  type: TypeNode,
  identifier: string,
];

export type ParamDecl = readonly [
  typeof paramKind,
  type: TypeNode,
  nameHint: string | undefined,
  attributes: readonly AttributeNode[],
];
export type OverrideDecl = readonly [
  typeof overrideKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: ExprNode | undefined,
  attributes: readonly AttributeNode[],
];
export type GlobalVarDecl = readonly [
  typeof globalVarKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: ExprNode | undefined,
  attributes: readonly AttributeNode[],
  addressSpace: Exclude<AddressSpace, 'function'>,
  /** Given exactly when the address space is 'storage' */
  access: AccessMode | undefined,
];
export type GlobalConstDecl = readonly [
  typeof globalConstKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: ExprNode,
];
export type LetDecl = readonly [
  typeof letKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: ExprNode,
];
export type VarDecl = readonly [
  typeof varKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: ExprNode | undefined,
];
export type ConstDecl = readonly [
  typeof constKind,
  type: TypeNode,
  nameHint: string | undefined,
  init: ExprNode,
];

export type LocalDecl = LetDecl | VarDecl | ConstDecl;
export type GlobalValueDecl = OverrideDecl | GlobalVarDecl | GlobalConstDecl;
/** Declarations that can be referenced in expression position. */
export type ValueDecl = ParamDecl | GlobalValueDecl | LocalDecl;

export type ExprNode =
  | LiteralNode
  | ConstructNode
  | UnaryNode
  | BinaryNode
  | CallNode
  | BuiltinCallNode
  | MemberNode
  | SwizzleNode
  | IndexNode
  | RawExprNode
  | ExternalValueNode
  | ValueDecl;

// ---------------------------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------------------------

export type BlockNode = readonly [
  typeof blockKind,
  statements: readonly StmtNode[],
  attributes?: readonly AttributeNode[],
];
export type AssignNode = readonly [
  typeof assignKind,
  op: AssignmentOperator,
  lhs: ExprNode,
  rhs: ExprNode,
];
export type IncDecNode = readonly [typeof incDecKind, op: '++' | '--', target: ExprNode];
export type IfNode = readonly [
  typeof ifKind,
  condition: ExprNode,
  then: BlockNode,
  otherwise: BlockNode | IfNode | undefined,
];
export type CaseClauseNode = readonly [
  typeof caseClauseKind,
  isDefault: boolean,
  selectors: readonly ExprNode[],
  body: BlockNode,
];
export type SwitchNode = readonly [
  typeof switchKind,
  selector: ExprNode,
  clauses: readonly CaseClauseNode[],
  bodyAttributes?: readonly AttributeNode[],
];
export type LoopNode = readonly [
  typeof loopKind,
  body: BlockNode,
  continuing: BlockNode | undefined,
];
export type ForNode = readonly [
  typeof forKind,
  init: StmtNode | undefined,
  condition: ExprNode | undefined,
  update: StmtNode | undefined,
  body: BlockNode,
];
export type WhileNode = readonly [typeof whileKind, condition: ExprNode, body: BlockNode];
export type BreakIfNode = readonly [typeof breakIfKind, condition: ExprNode];
export type ReturnNode = readonly [typeof returnKind, value: ExprNode | undefined];
export type ExprStmtNode = readonly [typeof exprStmtKind, expression: ExprNode];
export type ConstAssertNode = readonly [typeof constAssertKind, condition: ExprNode];
export type AttributedStmtNode = readonly [
  typeof attributedStmtKind,
  attributes: readonly AttributeNode[],
  statement: StmtNode,
];
export type CommentNode = readonly [typeof commentKind, text: string];
export type UseNode = readonly [typeof useKind, declaration: RootNode];
export type RawStmtNode = readonly [typeof rawStmtKind, language: Language, parts: RawParts];

export type StmtNode =
  | LocalDecl
  | BlockNode
  | AssignNode
  | IncDecNode
  | IfNode
  | SwitchNode
  | LoopNode
  | ForNode
  | WhileNode
  | typeof breakStmt
  | BreakIfNode
  | typeof continueStmt
  | ReturnNode
  | typeof discardStmt
  | ExprStmtNode
  | ConstAssertNode
  | AttributedStmtNode
  | CommentNode
  | UseNode
  | RawStmtNode;

// ---------------------------------------------------------------------------------------------
// Module-scope declarations, directives and the module
// ---------------------------------------------------------------------------------------------

export type FnDecl = readonly [
  typeof fnKind,
  returnType: TypeNode,
  nameHint: string | undefined,
  params: readonly ParamDecl[],
  body: BlockNode,
  /** e.g. [compute, [workgroupSizeKind, 64, 1, 1]] */
  attributes: readonly AttributeNode[],
  returnAttributes: readonly AttributeNode[],
];
export type RawDecl = readonly [
  typeof rawDeclKind,
  type: TypeNode,
  nameHint: string | undefined,
  language: Language,
  /** Holds `rawSelf` wherever the declared name is spelled out */
  parts: RawParts,
];
export type AliasDecl = readonly [typeof aliasKind, type: TypeNode, nameHint: string | undefined];

/** Declarations, i.e. nodes with a name hint at index 2. */
export type DeclNode = ValueDecl | FnDecl | RawDecl | AliasDecl;

/** Anything that is printed as a module-scope declaration, so anything that can be a root. */
export type RootNode =
  | FnDecl
  | RawDecl
  | AliasDecl
  | GlobalValueDecl
  | StructTypeNode
  | ConstAssertNode;

export type EnableDirective = readonly [typeof enableKind, extension: string];
export type RequiresDirective = readonly [typeof requiresKind, extension: string];
export type DirectiveNode = EnableDirective | RequiresDirective | DiagnosticAttributeNode;

export type Node =
  | TypeNode
  | AttributeNode
  | ExprNode
  | StmtNode
  | CaseClauseNode
  | DeclNode
  | EnableDirective
  | RequiresDirective
  | typeof rawSelf;

/**
 * A module is its roots, i.e. the declarations that were asked for (entry functions, explicit
 * declarations, or what `tgpu.resolve` was given), in order. Everything else is discovered by
 * following references from the roots. The IR has no cycles, so a walk ends without a visited
 * set (it should keep one anyway, nodes are shared).
 */
export interface Module {
  /** Features that generation observed as disabled in this output. */
  readonly disabledExtensions?: ReadonlySet<string> | undefined;
  /** Requested declarations with first choice of their name, even before dependencies. */
  readonly namePriority?: readonly RootNode[] | undefined;
  /** Fixed identifiers collected when raw parts were tokenized, if available. */
  readonly rawNames?: ReadonlyMap<RawParts, ReadonlySet<string>> | undefined;
  /** Names of provided specializations and anonymous externals in this module. */
  readonly externalHints?: ReadonlyMap<RootNode, string> | undefined;
  /** Late name hints for structs named after their type nodes were cached. */
  readonly structNames?: ReadonlyMap<StructTypeNode, string> | undefined;
  /** Leading comments from raw WGSL that travel with a hoisted directive. */
  readonly directiveComments?: ReadonlyMap<DirectiveNode, string> | undefined;
  /** Each directive at most once, in no particular order. */
  readonly directives: readonly DirectiveNode[];
  readonly roots: readonly RootNode[];
  /**
   * The indices of `@group` and `@binding` attributes without an index, keyed by the attribute
   * node. Numbers belong to one resolve, the declarations that carry these nodes are memoized
   * across resolves.
   */
  readonly bindings?: ReadonlyMap<GroupAttributeNode | BindingAttributeNode, number> | undefined;
}

// ---------------------------------------------------------------------------------------------
// Categories, as range checks
// ---------------------------------------------------------------------------------------------

export function kindOf(node: IRNode): number {
  return typeof node === 'number' ? node : node[0];
}

export function isType(node: IRNode): node is TypeNode {
  const kind = kindOf(node);
  return kind >= TAG_TYPE && kind < TAG_ATTRIBUTE;
}

export function isAttribute(node: IRNode): node is AttributeNode {
  const kind = kindOf(node);
  return kind >= TAG_ATTRIBUTE && kind < TAG_EXPR;
}

/** Whether the node is valid in expression position, references to value declarations included. */
export function isExpr(node: IRNode): node is ExprNode {
  return typeof node === 'object' && node[0] >= TAG_EXPR && node[0] < TAG_STMT;
}

/** Whether the node is valid in statement position, local declarations included. */
export function isStmt(node: IRNode): node is StmtNode {
  const kind = kindOf(node);
  return kind >= letKind && kind <= rawStmtKind;
}

export function isValueDecl(node: IRNode): node is ValueDecl {
  return typeof node === 'object' && node[0] >= paramKind && node[0] <= constKind;
}

export function isGlobalValueDecl(node: IRNode): node is GlobalValueDecl {
  return typeof node === 'object' && node[0] >= overrideKind && node[0] <= globalConstKind;
}

export function isLocalDecl(node: IRNode): node is LocalDecl {
  return typeof node === 'object' && node[0] >= letKind && node[0] <= constKind;
}

export function isDecl(node: IRNode): node is DeclNode {
  return (
    isValueDecl(node) || (typeof node === 'object' && node[0] >= fnKind && node[0] <= aliasKind)
  );
}

// A const_assert can also be a statement. Only these declarations are always module-scoped.
export function isModuleDecl(node: IRNode): node is Exclude<RootNode, ConstAssertNode> {
  if (typeof node !== 'object') {
    return false;
  }
  const kind = node[0];
  return (
    (kind >= overrideKind && kind <= globalConstKind) ||
    (kind >= fnKind && kind <= aliasKind) ||
    kind === structKind
  );
}

export function isRoot(node: IRNode): node is RootNode {
  return isModuleDecl(node) || (typeof node === 'object' && node[0] === constAssertKind);
}

export function isStageAttribute(node: IRNode): node is StageAttributeNode {
  return typeof node === 'number' && node >= vertex && node <= compute;
}

/**
 * The type of the value an expression evaluates to. For references to variables, that's the
 * store type of the variable (not a WGSL reference type).
 */
export function typeOf(expr: ExprNode): TypeNode {
  return expr[1];
}
