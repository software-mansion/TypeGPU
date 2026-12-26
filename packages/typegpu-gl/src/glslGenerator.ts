import { NodeTypeCatalog as NODE } from 'tinyest';
import type { Const, Expression, Return, ObjectExpression, ObjectProperty } from 'tinyest';
import { tgpu, d, type ShaderStage, std } from 'typegpu';
import { WebGLFallbackUnsupportedError } from './errors.ts';
import { DEV } from './env.ts';
import {
  abstractInt,
  concretize,
  getName,
  snip,
  stringifyNode,
  stringifyObjectProperty,
  UnknownData,
  unptr,
  WgslGenerator,
  withValue,
} from 'typegpu/~internal';
import type {
  AutoStruct,
  ResolutionCtx,
  FunctionDefinitionOptions,
  FunctionDeclarationOptions,
  ConstantDefinitionOptions,
  VariableDefinitionOptions,
  Origin,
  Snippet,
  ResolvedSnippet,
  ResolvedStatement,
  BinaryOperator,
} from 'typegpu/~internal';

const consoleLogFallbackSnippet = snip(
  '/* console.log() */',
  d.Void,
  /* origin */ 'runtime',
  /* possibleSideEffects */ false,
);

const vectorComparisonBuiltins: Partial<Record<BinaryOperator, string>> = {
  '==': 'equal',
  '!=': 'notEqual',
  '<': 'lessThan',
  '<=': 'lessThanEqual',
  '>': 'greaterThan',
  '>=': 'greaterThanEqual',
};

/**
 * Reference: https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf
 */
const reservedKeywords = [
  //
  // Defined keywords
  //
  'const',
  'uniform',
  'layout',
  'centroid',
  'flat',
  'smooth',
  'break',
  'continue',
  'do',
  'for',
  'while',
  'switch',
  'case',
  'default',
  'if',
  'else',
  'in',
  'out',
  'inout',
  'float',
  'int',
  'void',
  'bool',
  'true',
  'false',
  'invariant',
  'discard',
  'return',
  'mat2',
  'mat3',
  'mat4',
  'mat2x2',
  'mat2x3',
  'mat2x4',
  'mat3x2',
  'mat3x3',
  'mat3x4',
  'mat4x2',
  'mat4x3',
  'mat4x4',
  'vec2',
  'vec3',
  'vec4',
  'ivec2',
  'ivec3',
  'ivec4',
  'bvec2',
  'bvec3',
  'bvec4',
  'uint',
  'uvec2',
  'uvec3',
  'uvec4',
  'lowp',
  'mediump',
  'highp',
  'precision',
  'sampler2D',
  'sampler3D',
  'samplerCube',
  'sampler2DShadow',
  'samplerCubeShadow',
  'sampler2DArray',
  'sampler2DArrayShadow',
  'isampler2D',
  'isampler3D',
  'isamplerCube',
  'isampler2DArray',
  'usampler2D',
  'usampler3D',
  'usamplerCube',
  'usampler2DArray',
  'struct',
  //
  // Reserved for future use
  //
  'attribute',
  'varying',
  'coherent',
  'volatile',
  'restrict',
  'readonly',
  'writeonly',
  'resource',
  'atomic_uint',
  'noperspective',
  'patch',
  'sample',
  'subroutine',
  'common',
  'partition',
  'active',
  'asm',
  'class',
  'union',
  'enum',
  'typedef',
  'template',
  'this',
  'goto',
  'inline',
  'noinline',
  'public',
  'static',
  'extern',
  'external',
  'interface',
  'long',
  'short',
  'double',
  'half',
  'fixed',
  'unsigned',
  'superp',
  'input',
  'output',
  'hvec2',
  'hvec3',
  'hvec4',
  'dvec2',
  'dvec3',
  'dvec4',
  'fvec2',
  'fvec3',
  'fvec4',
  'sampler3DRect',
  'filter',
  'image1D',
  'image2D',
  'image3D',
  'imageCube',
  'iimage1D',
  'iimage2D',
  'iimage3D',
  'iimageCube',
  'uimage1D',
  'uimage2D',
  'uimage3D',
  'uimageCube',
  'image1DArray',
  'image2DArray',
  'iimage1DArray',
  'iimage2DArray',
  'uimage1DArray',
  'uimage2DArray',
  'imageBuffer',
  'iimageBuffer',
  'uimageBuffer',
  'sampler1D',
  'sampler1DShadow',
  'sampler1DArray',
  'sampler1DArrayShadow',
  'isampler1D',
  'isampler1DArray',
  'usampler1D',
  'usampler1DArray',
  'sampler2DRect',
  'sampler2DRectShadow',
  'isampler2DRect',
  'usampler2DRect',
  'samplerBuffer',
  'isamplerBuffer',
  'usamplerBuffer',
  'sampler2DMS',
  'isampler2DMS',
  'usampler2DMS',
  'sampler2DMSArray',
  'isampler2DMSArray',
  'usampler2DMSArray',
  'sizeof',
  'cast',
  'namespace',
  'using',
];

// ----------
// WGSL → GLSL type name mapping
// ----------

const WGSL_TO_GLSL_TYPE: Record<string, string> = {
  void: 'void',
  f32: 'float',
  u32: 'uint',
  i32: 'int',
  bool: 'bool',
  // GLSL ES 3.00 has no half-precision types that match WGSL's
  f16: 'float',
  vec2h: 'vec2',
  vec3h: 'vec3',
  vec4h: 'vec4',
  vec2f: 'vec2',
  vec3f: 'vec3',
  vec4f: 'vec4',
  vec2u: 'uvec2',
  vec3u: 'uvec3',
  vec4u: 'uvec4',
  vec2i: 'ivec2',
  vec3i: 'ivec3',
  vec4i: 'ivec4',
  'vec2<bool>': 'bvec2',
  'vec3<bool>': 'bvec3',
  'vec4<bool>': 'bvec4',
  mat2x2f: 'mat2',
  mat3x3f: 'mat3',
  mat4x4f: 'mat4',
  mat2x3f: 'mat2x3',
  mat2x4f: 'mat2x4',
  mat3x2f: 'mat3x2',
  mat3x4f: 'mat3x4',
  mat4x2f: 'mat4x2',
  mat4x3f: 'mat4x3',
};

export function translateWgslTypeToGlsl(wgslType: string): string {
  return WGSL_TO_GLSL_TYPE[wgslType] ?? wgslType;
}

/**
 * Resolves a struct and adds its declaration to the resolution context.
 * @param ctx - The resolution context.
 * @param struct - The struct to resolve.
 *
 * @returns The resolved struct name.
 */
function resolveStruct(ctx: ResolutionCtx, struct: d.WgslStruct) {
  const id = ctx.makeUniqueIdentifier(getName(struct), 'global');

  ctx.addDeclaration(
    `\
struct ${id} {
${Object.entries(struct.propTypes)
  .map(
    ([prop, type]) => `  ${ctx.resolve(type).value} ${prop}${resolveArraySizeSuffix(ctx, type)};\n`,
  )
  .join('')}\
};`,
    id,
  );

  return id;
}

function correspondingBooleanVectorSchema(dataType: d.BaseData) {
  if (dataType.type.includes('2')) {
    return d.vec2b;
  }
  if (dataType.type.includes('3')) {
    return d.vec3b;
  }
  if (dataType.type.includes('4')) {
    return d.vec4b;
  }
  throw new Error(
    `Internal error: schema of type '${dataType.type}' does not have a corresponding boolean vector.`,
  );
}

function resolveArraySizeSuffix(ctx: ResolutionCtx, schema: d.BaseData | UnknownData) {
  let suffix = '';
  let current = schema;
  while (typeof current !== 'symbol' && current.type === 'array') {
    const arraySchema = current as d.WgslArray;
    suffix = `[${arraySchema.elementCount}]${suffix}`;
    current = arraySchema.elementType;
  }
  return suffix;
}

const gl_PositionSnippet = tgpu['~unstable'].rawCodeSnippet('gl_Position', d.vec4f, 'private');

/**
 * WebGPU's clip space has Z in [0, w], GL's has it in [-w, w]. Without remapping, GL would
 * turn a WebGPU depth of z/w into (z/w + 1) / 2, so depth tests against anything but the
 * default clear value of 1, and slope-scaled depth bias, would come out wrong.
 * Runs after every write to gl_Position, right before the vertex shader returns.
 */
const GL_POSITION_DEPTH_REMAP = 'gl_Position.z = 2.0 * gl_Position.z - gl_Position.w;';

/**
 * GL's window Y points up, so without it, the first row of a render target would hold the
 * bottom of the image, unlike WebGPU's (and unlike textures written from the CPU). Flipping
 * clip space Y stores the top first, which also makes `gl_FragCoord.y`, `dFdy`, and the
 * viewport count from the top, like in WebGPU. Flipping reverses the winding of triangles,
 * which the root makes up for with the opposite front face.
 */
const GL_POSITION_Y_FLIP = 'gl_Position.y = -gl_Position.y;';

/** Inserts `lines` before the last `return;` of a generated block */
function insertBeforeReturn(block: string, lines: readonly string[]): string {
  const returnIdx = block.lastIndexOf('return;');
  if (returnIdx === -1) {
    throw new Error(`Expected the generated block to end with a return: ${block}`);
  }
  const lineStart = block.lastIndexOf('\n', returnIdx) + 1;
  const indent = block.slice(lineStart, returnIdx);
  const inserted = lines.map((line) => `${indent}${line}\n`).join('');
  return `${block.slice(0, lineStart)}${inserted}${block.slice(lineStart)}`;
}

interface OutVarInfo {
  varName: string;
  propName: string;
  dataType: d.BaseData;
}

interface EntryFnState {
  structPropToVarMap: Record<string, string>;
  outVars: OutVarInfo[];
  /** The first-fragment-color output name, if allocated. */
  fragColorName?: string;
}

/**
 * Origins of values that cannot be mutated for the whole duration of a shader's
 * execution. Taking a reference to them is equivalent to copying them.
 */
const immutableOrigins: readonly Origin[] = ['uniform', 'readonly', 'handle'];

/**
 * Adds every array and object in an expression tree to `out`, the node itself included.
 * Identifiers are strings and stay out: evaluating one has no side-effects.
 */
function collectObjectNodes(node: unknown, out: Set<object>): Set<object> {
  if (typeof node === 'object' && node !== null && !out.has(node)) {
    out.add(node);
    for (const child of Object.values(node)) {
      collectObjectNodes(child, out);
    }
  }
  return out;
}

function undecorateDataType(t: d.BaseData): d.BaseData {
  return d.isDecorated(t) ? t.inner : t;
}

/**
 * The struct of an entry function argument that holds its whole IO struct, be it
 * auto-detected (plain-function entry fns) or created from `in: {...}`.
 */
function ioStructOf(argType: d.BaseData): d.WgslStruct | undefined {
  if ((argType as { type?: string }).type === 'auto-struct') {
    return (argType as unknown as AutoStruct).completeStruct;
  }
  return d.isWgslStruct(argType) ? argType : undefined;
}

function getLocationFromDecorated(type: d.BaseData): number | undefined {
  if (!d.isDecorated(type)) return undefined;
  const attr = (type.attribs as d.AnyAttribute[]).find((a) => a.type === '@location');
  return attr ? attr.params[0] : undefined;
}

/** The builtins that entry functions with auto IO can return, by their property name */
const autoOutputBuiltins: Record<string, string | undefined> = {
  $position: 'position',
  $clipDistances: 'clip_distances',
  $fragDepth: 'frag_depth',
  $sampleMask: 'sample_mask',
};

function getBuiltinKindFromDecorated(type: d.BaseData): string | undefined {
  if (!d.isDecorated(type)) return undefined;
  const attr = (type.attribs as d.AnyAttribute[]).find((a) => a.type === '@builtin');
  return attr ? (attr.params[0] as string) : undefined;
}

const integerDataTypes = new Set([
  'i32',
  'u32',
  'vec2i',
  'vec3i',
  'vec4i',
  'vec2u',
  'vec3u',
  'vec4u',
]);

function glslInputForBuiltin(
  builtinKind: string,
  functionType: 'vertex' | 'fragment' | 'compute',
): string | undefined {
  if (functionType === 'vertex') {
    if (builtinKind === 'vertex_index') return 'uint(gl_VertexID)';
  } else if (functionType === 'fragment') {
    if (builtinKind === 'position') return 'gl_FragCoord';
    if (builtinKind === 'front_facing') return 'gl_FrontFacing';
    if (builtinKind === 'sample_index') return 'uint(gl_SampleID)';
    if (builtinKind === 'sample_mask') return 'uint(gl_SampleMaskIn[0])';
  }
  return undefined;
}

export interface VertexInputInfo {
  /** The identifier of the `in` variable in GLSL */
  readonly name: string;
  /** The attribute location, as declared with `layout(location=N)` */
  readonly location: number;
  readonly dataType: d.BaseData;
}

/**
 * State that is supposed to be shared between calls to tgpu.resolve.
 * Used to share identifiers given to uniforms across the vertex and
 * fragment shader stages.
 */
export class CrossShaderStageState {
  readonly globalIdentifierMap: Map<object, string>;
  readonly textureSamplerPairs: Map<string, string>;
  /**
   * Interpolation qualifiers of varyings, keyed by their GLSL identifier. Decided on the
   * vertex side, so that the fragment side can declare matching inputs.
   */
  readonly varyingQualifiers: Map<string, string>;
  /**
   * Vertex shader inputs (vertex attributes), keyed by the IO schema property they
   * represent, which is also the key of the matching attribute in the pipeline's `attribs`.
   */
  readonly vertexInputs: Map<string, VertexInputInfo>;
  /**
   * Swizzles to apply to vertex inputs when reading them, keyed like `vertexInputs`
   * (or `'*'` for all of them). Provided before resolution by the WebGL root, for vertex
   * formats that WebGL 2 reads in a different component order.
   */
  readonly vertexInputSwizzles: Map<string, string>;
  /**
   * Locations of the fragment shader's outputs, keyed by their names. Empty when the
   * fragment shader returns a single value, which is written to location 0.
   */
  readonly fragmentOutputs: Map<string, number>;
  /** Whether the vertex shader should write `gl_PointSize`, for drawing points */
  readonly writesPointSize: boolean;
  /**
   * Whether the vertex shader should flip clip space Y, see {@link GL_POSITION_Y_FLIP}.
   * Set by the WebGL root, which renders everything into textures. Shaders generated on
   * their own (e.g. with `glOptions()`) render the GL way, since nothing flips them back.
   */
  readonly flipsY: boolean;
  /**
   * The uniform holding a draw's `firstInstance`, declared when the vertex shader reads
   * `instance_index`. `gl_InstanceID` starts at 0 even when drawing with a base instance,
   * while WGSL's `instance_index` starts at `firstInstance`.
   */
  baseInstanceUniform: string | undefined;

  constructor(options: { writesPointSize?: boolean; flipsY?: boolean } = {}) {
    this.writesPointSize = options.writesPointSize ?? false;
    this.flipsY = options.flipsY ?? false;
    this.globalIdentifierMap = new Map();
    this.textureSamplerPairs = new Map();
    this.varyingQualifiers = new Map();
    this.vertexInputs = new Map();
    this.vertexInputSwizzles = new Map();
    this.fragmentOutputs = new Map();
  }
}

/**
 * The shader stage each namespace was used to emit. Each stage is a separate GLSL shader,
 * so a second stage resolved in the same namespace would leave out anything memoized there.
 */
const namespaceToEmittedStageMap = new WeakMap<ResolutionCtx['namespace'], 'vertex' | 'fragment'>();

const ctxToCrossShaderStageStateMap = new WeakMap<ResolutionCtx, CrossShaderStageState>();

/**
 * Allows resolvables to query the cross shader stage state that has been associated
 * with the current resolution context.
 */
export function getCrossShaderStageState(ctx: ResolutionCtx) {
  const state = ctxToCrossShaderStageStateMap.get(ctx);
  if (!state) {
    throw new Error(
      `[@typegpu/gl] Internal error, mismatch between WebGL fallback and shader generator`,
    );
  }
  return state;
}

function isTextureSchema(schema: d.BaseData): boolean {
  return schema.type.startsWith('texture_');
}

function isF32VecfSchema(
  schema: d.BaseData | UnknownData,
): schema is d.F32 | d.Vec2f | d.Vec3f | d.Vec4f {
  return (
    schema !== UnknownData &&
    (schema.type === 'f32' ||
      schema.type === 'vec2f' ||
      schema.type === 'vec3f' ||
      schema.type === 'vec4f')
  );
}

const HELPERS = {
  // TODO(#2821): Make signature more accurate when std.sign and std.abs
  // accept a wider union
  remainder: (x: number, y: number): number => {
    'use gpu';
    const truncDiv = std.sign(x / y) * std.floor(std.abs(x / y));
    return x - y * truncDiv;
  },
  // WGSL specifies floor(x + 0.5); GLSL round leaves half ties implementation-defined.
  pack4x8unorm: (value: d.v4f): number => {
    'use gpu';
    const bytes = d.vec4u(std.floor(std.clamp(value, d.vec4f(0), d.vec4f(1)) * 255 + 0.5));
    return bytes.x | (bytes.y << 8) | (bytes.z << 16) | (bytes.w << 24);
  },
  pack4x8snorm: (value: d.v4f): number => {
    'use gpu';
    const quantized = d.vec4i(std.floor(std.clamp(value, d.vec4f(-1), d.vec4f(1)) * 127 + 0.5));
    const bytes = d.vec4u(
      quantized.x & 255,
      quantized.y & 255,
      quantized.z & 255,
      quantized.w & 255,
    );
    return bytes.x | (bytes.y << 8) | (bytes.z << 16) | (bytes.w << 24);
  },
  pack4xI8: (value: d.v4i): number => {
    'use gpu';
    const bytes = d.vec4u(value.x & 255, value.y & 255, value.z & 255, value.w & 255);
    return bytes.x | (bytes.y << 8) | (bytes.z << 16) | (bytes.w << 24);
  },
  pack4xU8: (value: d.v4u): number => {
    'use gpu';
    const bytes = d.vec4u(value.x & 255, value.y & 255, value.z & 255, value.w & 255);
    return bytes.x | (bytes.y << 8) | (bytes.z << 16) | (bytes.w << 24);
  },
  pack4xI8Clamp: (value: d.v4i): number => {
    'use gpu';
    const clamped = std.clamp(value, d.vec4i(-128), d.vec4i(127));
    const bytes = d.vec4u(clamped.x & 255, clamped.y & 255, clamped.z & 255, clamped.w & 255);
    return bytes.x | (bytes.y << 8) | (bytes.z << 16) | (bytes.w << 24);
  },
  pack4xU8Clamp: (value: d.v4u): number => {
    'use gpu';
    const bytes = std.min(value, d.vec4u(255));
    return bytes.x | (bytes.y << 8) | (bytes.z << 16) | (bytes.w << 24);
  },
  unpack4x8unorm: (value: number): d.v4f => {
    'use gpu';
    const bytes = d.vec4u(
      value & 255,
      (value >>> 8) & 255,
      (value >>> 16) & 255,
      (value >>> 24) & 255,
    );
    return d.vec4f(bytes) / 255;
  },
  unpack4x8snorm: (value: number): d.v4f => {
    'use gpu';
    const bytes = d.vec4u(
      value & 255,
      (value >>> 8) & 255,
      (value >>> 16) & 255,
      (value >>> 24) & 255,
    );
    return std.max(
      d.vec4f(
        d.vec4i(
          (bytes.x ^ 128) - 128,
          (bytes.y ^ 128) - 128,
          (bytes.z ^ 128) - 128,
          (bytes.w ^ 128) - 128,
        ),
      ) / 127,
      d.vec4f(-1),
    );
  },
  unpack4xI8: (value: number): d.v4i => {
    'use gpu';
    const bytes = d.vec4u(
      value & 255,
      (value >>> 8) & 255,
      (value >>> 16) & 255,
      (value >>> 24) & 255,
    );
    return d.vec4i(
      (bytes.x ^ 128) - 128,
      (bytes.y ^ 128) - 128,
      (bytes.z ^ 128) - 128,
      (bytes.w ^ 128) - 128,
    );
  },
  unpack4xU8: (value: number): d.v4u => {
    'use gpu';
    const bytes = d.vec4u(
      value & 255,
      (value >>> 8) & 255,
      (value >>> 16) & 255,
      (value >>> 24) & 255,
    );
    return bytes;
  },
};

/**
 * A GLSL ES 3.0 shader generator that extends WgslGenerator.
 * Overrides `dataType` to emit GLSL type names instead of WGSL ones,
 * and overrides variable declaration emission to use `type name = rhs` syntax.
 */
export class GlslGenerator extends WgslGenerator {
  // Shared by all GLSL generators, so each warning is printed once per process.
  static #warnedAboutConsoleLog = false;
  static #warnedAboutSampleInterpolation = false;

  /**
   * Picks the GLSL interpolation qualifier (including a trailing space, or an empty string)
   * of a vertex output/fragment input. The qualifiers have to match between the two shader stages.
   */
  static #interpolationQualifier(dataType: d.BaseData): string {
    const interpolate = d.isDecorated(dataType)
      ? (dataType.attribs as d.AnyAttribute[]).find((a) => a.type === '@interpolate')
      : undefined;
    const [type, sampling] = interpolate
      ? (interpolate.params[0] as string).split(',').map((part) => part.trim())
      : [];

    // Both WGSL and GLSL ES 3.00 require integer varyings to be flat. TypeGPU already rejects
    // them otherwise, so instead of silently making them flat (which WebGPU wouldn't accept),
    // we throw if one slips through.
    if (integerDataTypes.has(undecorateDataType(dataType).type) && type !== 'flat') {
      throw new Error(
        `Integer varyings require flat interpolation. Wrap the schema in d.interpolate('flat', ...) or d.interpolate('flat, either', ...).`,
      );
    }

    if (!type) {
      return '';
    }
    if (type === 'flat') {
      return 'flat ';
    }
    if (type === 'linear') {
      throw new WebGLFallbackUnsupportedError(
        'linear interpolation',
        "GLSL ES 3.00 has no 'noperspective' qualifier, use 'perspective' or 'flat' instead",
      );
    }
    // 'sample' interpolation needs OES_shader_multisample_interpolation, which isn't part of
    // core WebGL 2. Falling back to 'center' only makes a difference with multisampling.
    if (sampling === 'sample' && !GlslGenerator.#warnedAboutSampleInterpolation) {
      GlslGenerator.#warnedAboutSampleInterpolation = true;
      console.warn(
        "WebGL fallback: 'sample' interpolation sampling isn't supported by WebGL 2, falling back to 'center'.",
      );
    }
    return sampling === 'centroid' ? 'centroid ' : '';
  }

  readonly #shaderStageToEmit: 'neutral' | 'vertex' | 'fragment';
  readonly #crossShaderStageState: CrossShaderStageState;

  #functionType: ShaderStage | 'normal' | undefined;
  #entryFnState: EntryFnState | undefined;
  #vertexOutPropToVarMap: Record<string, string> = {};
  /**
   * The nodes of the right-hand side of the `const` statement being generated, and the snippets
   * they evaluated to. See `_constStatement`.
   */
  #constRhs: { nodes: Set<object>; snippets: Map<object, Snippet> } | undefined;
  /**
   * The function whose body is currently being generated, with the indices of its
   * texture parameters by identifier.
   */
  #currentFn:
    | {
        readonly name: string;
        readonly textureParams: Map<string, number>;
      }
    | undefined;
  /**
   * For every helper function that samples one of its texture parameters, the sampler
   * that parameter is sampled with, keyed by function name and then by parameter index.
   * Resolved to concrete textures at each call site, see {@link emitCall}.
   */
  readonly #textureParamSamplers = new Map<string, Map<number, string>>();

  static {
    GlslGenerator.prototype.languageKey = 'glsl';
  }

  constructor(
    shaderStageToEmit: 'neutral' | 'vertex' | 'fragment',
    crossShaderStageState: CrossShaderStageState,
  ) {
    super();
    this.#shaderStageToEmit = shaderStageToEmit;
    this.#crossShaderStageState = crossShaderStageState;

    this.#vertexOutPropToVarMap = {};
  }

  override initGenerator(ctx: ResolutionCtx): void {
    const stage = this.#shaderStageToEmit;
    // Checked before initializing, so that the generator can be retried with another namespace.
    const otherStage =
      stage === 'neutral' ? undefined : namespaceToEmittedStageMap.get(ctx.namespace);
    if (otherStage !== undefined) {
      throw new Error(
        `The ${stage} stage can't be resolved in a namespace that was already used to emit a ${otherStage} stage. ` +
          `Each stage is a separate GLSL shader, so it would leave out anything the ${otherStage} stage already emitted. ` +
          'Resolve each stage in its own namespace.',
      );
    }

    super.initGenerator(ctx);
    ctxToCrossShaderStageStateMap.set(ctx, this.#crossShaderStageState);

    if (stage !== 'neutral') {
      namespaceToEmittedStageMap.set(ctx.namespace, stage);
    }

    // Reserving GLSL keywords
    for (const keyword of reservedKeywords) {
      ctx.reserveIdentifier(keyword, 'global');
    }
    // Entry functions are declared as `main`
    ctx.reserveIdentifier('main', 'global');

    // Reserving any identifiers produced by previous shader stages
    for (const id of this.#crossShaderStageState.globalIdentifierMap.values()) {
      ctx.reserveIdentifier(id, 'global');
    }
  }

  protected override _generateLog(): Snippet {
    // Logs are read back from storage buffers, which WebGL 2 doesn't have, so the call
    // becomes a no-op. Same as in WGSL when logging outside of a pipeline.
    if (DEV && !GlslGenerator.#warnedAboutConsoleLog) {
      GlslGenerator.#warnedAboutConsoleLog = true;
      console.warn(
        "WebGL fallback: 'console.log' isn't supported by WebGL 2, the call will be omitted.",
      );
    }
    return consoleLogFallbackSnippet;
  }

  override declareGlobalConst(options: ConstantDefinitionOptions): ResolvedSnippet {
    if (options.id.startsWith('gl_')) {
      throw new Error(`User-defined constants cannot start with 'gl_'`);
    }

    const initStr = this.ctx.resolveSnippet(options.init).value;
    const typeStr = this.ctx.resolve(options.dataType).value;

    this.ctx.addDeclaration(
      `const ${typeStr} ${options.id}${resolveArraySizeSuffix(this.ctx, options.dataType)} = ${initStr};`,
      options.id,
    );

    return snip(options.id, options.dataType, 'constant-immutable-def');
  }

  override declareGlobalVar(options: VariableDefinitionOptions): ResolvedSnippet {
    if (options.id.startsWith('gl_')) {
      throw new Error(`User-defined variables cannot start with 'gl_'`);
    }

    if (options.scope === 'handle') {
      if (options.dataType.type === 'sampler' || options.dataType.type === 'sampler_comparison') {
        // WebGPU models textures and samplers as separate bindings. GLSL ES combines
        // both in the texture uniform, so a standalone sampler declaration is not needed.
        return snip(options.id, options.dataType, 'handle');
      }

      if (options.dataType.type === 'texture_2d') {
        const sampleType = (options.dataType as d.WgslTexture2d).sampleType.type;
        const glslType =
          sampleType === 'u32' ? 'usampler2D' : sampleType === 'i32' ? 'isampler2D' : 'sampler2D';
        this.ctx.addDeclaration(`uniform ${glslType} ${options.id};`, options.id);
        return snip(options.id, options.dataType, 'handle');
      }

      throw new Error(`Cannot define a '${options.dataType.type}' handle when generating GLSL.`);
    }

    let pre = `${this.ctx.resolve(options.dataType).value} ${options.id}${resolveArraySizeSuffix(this.ctx, options.dataType)}`;

    if (options.scope === 'private') {
      // Nothing to add
    } else if (options.scope === 'uniform') {
      pre = 'uniform ' + pre;
    } else {
      throw new Error(`Cannot define ${options.scope} variables when generating GLSL.`);
    }

    this.ctx.addDeclaration(
      options.init ? `${pre} = ${this.ctx.resolveSnippet(options.init).value};` : `${pre};`,
      options.id,
    );

    return snip(options.id, options.dataType, options.scope);
  }

  override emitTypeAnnotation(data: d.BaseData): string {
    if (data.type === 'texture_2d') {
      const sampleType = (data as d.WgslTexture2d).sampleType.type;
      return sampleType === 'u32'
        ? 'usampler2D'
        : sampleType === 'i32'
          ? 'isampler2D'
          : 'sampler2D';
    }

    if (data.type === 'sampler' || data.type === 'sampler_comparison') {
      throw new Error(`Samplers by themselves aren't represented in GLSL`);
    }

    if (!d.isLooseData(data)) {
      const glslName = WGSL_TO_GLSL_TYPE[data.type];
      if (glslName !== undefined) {
        return glslName;
      }
    }

    if (d.isWgslArray(data)) {
      // The array size suffix is handled elsewhere. Resolving through the context, so that
      // element structs are declared once, and have the same name wherever they're used.
      return this.ctx.resolve(data.elementType).value;
    }

    if (d.isWgslStruct(data)) {
      return resolveStruct(this.ctx, data);
    }

    return super.emitTypeAnnotation(data);
  }

  #normalizeTextureArrayArguments(args: readonly Snippet[]): Snippet[] {
    const [texture] = args;
    const newArgs = [...args];
    if (!texture) {
      // Opt out of normalization
      return newArgs;
    }

    if ((texture.dataType as d.WgslTexture).dimension !== '2d-array') {
      return newArgs;
    }

    // Find the first vector parameter (the uv coordinates)
    const coordsIdx = args.findIndex((arg) => (arg.dataType as d.AnyWgslData).type.includes('vec'));
    const coords = args[coordsIdx];
    // We need to merge the array_index parameter with the preceding coordinates
    const arrayIdx = args[coordsIdx + 1];
    if (!coords || !arrayIdx) {
      // Opt out of normalization
      return newArgs;
    }

    const coordsType = coords.dataType as d.Vec2f | d.Vec2u | d.Vec2i;
    if (coordsType.primitive.type === 'f32') {
      newArgs.splice(coordsIdx, 2, this.typeInstantiation(d.vec3f, [coords, arrayIdx]));
    }
    if (coordsType.primitive.type === 'u32') {
      newArgs.splice(coordsIdx, 2, this.typeInstantiation(d.vec3u, [coords, arrayIdx]));
    }
    if (coordsType.primitive.type === 'i32') {
      newArgs.splice(coordsIdx, 2, this.typeInstantiation(d.vec3i, [coords, arrayIdx]));
    }

    return newArgs;
  }

  /**
   * Records that `textureName` is sampled with `samplerName`. If the texture is a parameter
   * of the function being generated, the pair is recorded against that parameter instead, and
   * becomes concrete once the function is called with an actual texture.
   */
  #pairTextureWithSampler(textureName: string, samplerName: string) {
    const currentFn = this.#currentFn;
    const paramIdx = currentFn?.textureParams.get(textureName);
    let pairs: Map<string | number, string>;
    let key: string | number;
    if (currentFn && paramIdx !== undefined) {
      let paramPairs = this.#textureParamSamplers.get(currentFn.name);
      if (!paramPairs) {
        paramPairs = new Map();
        this.#textureParamSamplers.set(currentFn.name, paramPairs);
      }
      pairs = paramPairs;
      key = paramIdx;
    } else {
      pairs = this.#crossShaderStageState.textureSamplerPairs;
      key = textureName;
    }

    const existingSampler = pairs.get(key);
    if (existingSampler && existingSampler !== samplerName) {
      throw new Error(
        `WebGL fallback does not support sampling the same texture with multiple samplers in one pipeline ('${textureName}').`,
      );
    }
    pairs.set(key, samplerName);
  }

  override emitCall(
    name: string,
    templateParams: readonly Snippet[],
    args: readonly Snippet[],
  ): string {
    // A helper that samples one of its texture parameters passes the pairing on to
    // whatever texture it's called with (which may itself be a parameter of the caller).
    // The helper has been generated by now, along with its pairings. Helpers never share
    // a name with the built-ins below, since those names are reserved.
    for (const [paramIdx, samplerName] of this.#textureParamSamplers.get(name) ?? []) {
      const arg = args[paramIdx];
      if (arg) {
        this.#pairTextureWithSampler(this.ctx.resolveSnippet(arg).value, samplerName);
      }
    }

    if (name === 'inverseSqrt') {
      return super.emitCall('inversesqrt', templateParams, args);
    }
    if (name === 'dpdx') {
      return super.emitCall('dFdx', templateParams, args);
    }
    if (name === 'dpdy') {
      return super.emitCall('dFdy', templateParams, args);
    }
    if (
      name === 'pack4x8unorm' ||
      name === 'pack4x8snorm' ||
      name === 'pack4xI8' ||
      name === 'pack4xU8' ||
      name === 'pack4xI8Clamp' ||
      name === 'pack4xU8Clamp' ||
      name === 'unpack4x8unorm' ||
      name === 'unpack4x8snorm' ||
      name === 'unpack4xI8' ||
      name === 'unpack4xU8'
    ) {
      const result = this._callShellless(HELPERS[name], args);
      if (!result) {
        throw new Error(`Invalid argument passed to ${name}()`);
      }
      return result.value;
    }

    if (name === 'textureSample' || name === 'textureSampleBias' || name === 'textureSampleLevel') {
      const [texture, sampler, coords, ...rest] = this.#normalizeTextureArrayArguments(args);
      if (!texture || !sampler || !coords) {
        throw new Error(`Invalid number of arguments for '${name}'`);
      }

      const textureName = this.ctx.resolveSnippet(texture).value;
      const samplerName = this.ctx.resolveSnippet(sampler).value;
      const coordsValue = this.ctx.resolveSnippet(coords).value;
      this.#pairTextureWithSampler(textureName, samplerName);

      if (name === 'textureSampleLevel') {
        const [level, offset] = rest;
        if (!level) throw new Error(`Invalid number of arguments for '${name}'`);

        const levelValue = this.ctx.resolveSnippet(level).value;
        return offset
          ? `textureLodOffset(${textureName}, ${coordsValue}, ${levelValue}, ${this.ctx.resolveSnippet(offset).value})`
          : `textureLod(${textureName}, ${coordsValue}, ${levelValue})`;
      }
      if (name === 'textureSampleBias') {
        const [bias, offset] = rest;
        if (!bias) throw new Error(`Invalid number of arguments for '${name}'`);
        const biasValue = this.ctx.resolveSnippet(bias).value;
        return offset
          ? `textureOffset(${textureName}, ${coordsValue}, ${this.ctx.resolveSnippet(offset).value}, ${biasValue})`
          : `texture(${textureName}, ${coordsValue}, ${biasValue})`;
      }

      const [offset] = rest;
      return offset
        ? `textureOffset(${textureName}, ${coordsValue}, ${this.ctx.resolveSnippet(offset).value})`
        : `texture(${textureName}, ${coordsValue})`;
    }

    if (name === 'textureLoad') {
      const [texture, coords, level] = args;
      if (!texture || !coords || !level) {
        throw new Error(`Invalid number of arguments for '${name}'`);
      }
      const textureName = this.ctx.resolveSnippet(texture).value;
      const coordsValue = this.ctx.resolveSnippet(coords).value;
      const levelValue = this.ctx.resolveSnippet(level).value;
      return `texelFetch(${textureName}, ${coordsValue}, ${levelValue})`;
    }

    if (name === 'textureDimensions') {
      const [texture, level] = args;
      if (!texture) throw new Error(`Invalid number of arguments for '${name}'`);
      return `uvec2(textureSize(${this.ctx.resolveSnippet(texture).value}, ${level ? this.ctx.resolveSnippet(level).value : '0'}))`;
    }

    if (name === 'bitcast') {
      const [target] = templateParams;
      if (!target || !d.isWgslData(target.value)) {
        throw new Error(`Expected bitcast() to be called with a data type template parameter`);
      }
      const [source] = args;
      if (!source || source.dataType === UnknownData) {
        throw new Error(`Invalid argument passed to bitcast()`);
      }
      const targetSchema = target.value;
      const sourceSchema = source.dataType;
      const targetPrimitive = targetSchema.type.startsWith('vec')
        ? (targetSchema as d.Vec3f).primitive
        : targetSchema;
      const sourcePrimitive = sourceSchema.type.startsWith('vec')
        ? (sourceSchema as d.Vec3f).primitive
        : sourceSchema;

      if (sourcePrimitive.type === 'u32' && targetPrimitive.type === 'f32') {
        return super.emitCall('uintBitsToFloat', [], [source]);
      }
      if (sourcePrimitive.type === 'i32' && targetPrimitive.type === 'f32') {
        return super.emitCall('intBitsToFloat', [], [source]);
      }
      if (sourcePrimitive.type === 'f32' && targetPrimitive.type === 'u32') {
        return super.emitCall('floatBitsToUint', [], [source]);
      }
      if (sourcePrimitive.type === 'f32' && targetPrimitive.type === 'i32') {
        return super.emitCall('floatBitsToInt', [], [source]);
      }
      if (sourceSchema.type === targetSchema.type) {
        return this.ctx.resolveSnippet(source).value;
      }

      throw new Error(`Cannot bitcast from ${String(sourceSchema)} to ${String(targetSchema)}`);
    }

    if (name === 'select') {
      const [falsy, truthy, cond] = args;
      if (!falsy || !truthy || !cond) {
        throw new Error(`Invalid number of arguments for 'select'`);
      }

      if (falsy.dataType !== UnknownData && falsy.dataType.type.startsWith('vec')) {
        if (cond.dataType !== UnknownData && cond.dataType.type.startsWith('vec')) {
          return super.emitCall('mix', templateParams, args);
        }
        return super.emitCall('mix', templateParams, [
          falsy,
          truthy,
          this.typeInstantiation(correspondingBooleanVectorSchema(falsy.dataType), [cond]),
        ]);
      }

      // Generating a ternary expression, which is supported in GLSL (scalar condition only)
      if (cond.dataType !== UnknownData && cond.dataType.type.startsWith('vec')) {
        throw new Error(`GLSL select() with scalar branches requires a scalar boolean condition`);
      }

      return `(${this.ctx.resolveSnippet(cond).value} ? ${this.ctx.resolveSnippet(truthy).value} : ${this.ctx.resolveSnippet(falsy).value})`;
    }

    if (name === 'saturate') {
      const [arg] = args;
      if (!arg) {
        throw new Error(`Invalid number of arguments for 'saturate'`);
      }
      return super.emitCall(
        'clamp',
        [],
        [arg, snip(0, d.f32, 'constant'), snip(1, d.f32, 'constant')],
      );
    }

    return super.emitCall(name, templateParams, args);
  }

  /** Statements that turn a WebGPU clip space position in `gl_Position` into a GL one */
  #positionFixups(): string[] {
    return this.#crossShaderStageState.flipsY
      ? [GL_POSITION_Y_FLIP, GL_POSITION_DEPTH_REMAP]
      : [GL_POSITION_DEPTH_REMAP];
  }

  override typeInstantiation(schema: d.BaseData, args: Snippet[]): ResolvedSnippet {
    // Empty vector constructors `vecN()` are illegal in GLSL; replacing with vecN(0).
    if (schema.type.startsWith('vec') && args.length === 0) {
      return super.typeInstantiation(schema, [snip(0, abstractInt, 'constant')]);
    }

    if (schema.type === 'bool' && args.length === 0) {
      return withValue('false', super.typeInstantiation(schema, args));
    }

    if (schema.type === 'f32' && args.length === 0) {
      return withValue('0.0', super.typeInstantiation(schema, args));
    }

    if (schema.type === 'i32' && args.length === 0) {
      return withValue('0', super.typeInstantiation(schema, args));
    }

    if (schema.type === 'u32' && args.length === 0) {
      return withValue('0u', super.typeInstantiation(schema, args));
    }

    if (schema.type === 'array') {
      const superSnippet = super.typeInstantiation(schema, args);
      const arraySchema = schema as d.WgslArray;
      const element = this.ctx.resolve(arraySchema.elementType).value;
      let completeArgs = args;
      if (completeArgs.length === 0) {
        // Zero-argument constructors aren't supported in GLSL. To zero-initialize an array,
        // we need to pass all zero-initialzed elements.
        const zeroElement = this.typeInstantiation(arraySchema.elementType, args);
        completeArgs = Array.from({ length: arraySchema.elementCount }, (_) => zeroElement);
      }
      const resolvedArgs = completeArgs.map((arg) => this.ctx.resolveSnippet(arg).value).join(', ');

      return withValue(
        `${element}${resolveArraySizeSuffix(this.ctx, schema)}(${resolvedArgs})`,
        superSnippet,
      );
    }

    return super.typeInstantiation(schema, args);
  }

  public numericLiteral(value: number, schema: d.BaseData): ResolvedSnippet {
    if (!Number.isFinite(value)) {
      throw new Error(`Value '${value}' (${schema.type}) is not representable in GLSL.`);
    }

    if (schema.type === 'abstractInt' || schema.type === 'i32') {
      return snip(`${value}`, schema, /* origin */ 'constant', false);
    }
    if (schema.type === 'u32') {
      return snip(`${value}u`, schema, /* origin */ 'constant', false);
    }

    const exp = value.toExponential();
    const decimal = Number.isInteger(value) ? `${value}.0` : `${value}`;

    // Just picking the shorter one
    const base = exp.length < decimal.length ? exp : decimal;
    return snip(base, schema, /* origin */ 'constant', false);
  }

  override _emitVarDecl(
    _keyword: 'var' | 'let' | 'const',
    name: string,
    dataType: d.BaseData,
    rhsStr: string,
  ): string {
    if (name.startsWith('gl_')) {
      throw new Error(`User-defined variables cannot start with 'gl_'`);
    }

    const glslTypeName = this.ctx.resolve(dataType).value;
    return `${this.ctx.pre}${glslTypeName} ${name}${resolveArraySizeSuffix(this.ctx, dataType)} = ${rhsStr};`;
  }

  override _emitSwitchStatement(
    discriminantExpr: Snippet,
    groupedCaseExprs: [tests: Snippet[], consequent: ResolvedStatement[]][],
  ): string {
    this.ctx.indent();
    // For some nightmarish reason (https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf),
    // it is an error to have no statement between a label and the end of the switch statement.
    const last = groupedCaseExprs.at(-1);
    if (last && last[1].length === 0) {
      this.ctx.indent();
      last[1].push({ code: `${this.ctx.pre}break;`, definesInNearestScope: false });
      this.ctx.dedent();
    }

    const cases = groupedCaseExprs.map(([tests, consequent]) => {
      const resolvedTests: string[] = tests.map(
        (test) =>
          `${this.ctx.pre}${test.value === 'default' ? 'default' : `case ${this.ctx.resolveSnippet(test).value}`}:`,
      );
      const resolvedConsequent: string = consequent.map((s) => s.code).join('\n');
      return `${resolvedTests.join('\n')}\n${resolvedConsequent}`;
    });
    this.ctx.dedent();

    const resolvedDiscriminant = this.ctx.resolveSnippet(discriminantExpr).value;
    return `${this.ctx.pre}switch (${resolvedDiscriminant}) {\n${cases.join('\n')}\n${this.ctx.pre}}`;
  }

  override emitBinaryOp(lhs: Snippet, op: BinaryOperator, rhs: Snippet): string {
    const comparisonBuiltin = vectorComparisonBuiltins[op];
    if (
      comparisonBuiltin &&
      lhs.dataType !== UnknownData &&
      rhs.dataType !== UnknownData &&
      lhs.dataType.type.startsWith('vec') &&
      rhs.dataType.type.startsWith('vec')
    ) {
      return super.emitCall(comparisonBuiltin, [], [lhs, rhs]);
    }

    if (op === '%' && (isF32VecfSchema(lhs.dataType) || isF32VecfSchema(rhs.dataType))) {
      const result = this._callShellless(HELPERS.remainder, [lhs, rhs]);
      if (!result) {
        const lhsStr = this.ctx.resolveSnippet(lhs).value;
        const rhsStr = this.ctx.resolveSnippet(rhs).value;
        throw new Error(
          `[@typegpu/gl] Invalid use of '%', incompatible with the GLSL generator: ${lhsStr} (type: ${String(lhs.dataType)}) ${op} ${rhsStr} (type: ${String(rhs.dataType)})`,
        );
      }
      return result.value;
    }

    return super.emitBinaryOp(lhs, op, rhs);
  }

  /**
   * `const x = <alias>;` walks its right-hand side a second time in `_aliasConstStatement`, and
   * resolves the result a third time. Comptime code in that expression (e.g. `tgpu.comptime`
   * calls) must still run once, so every node of the right-hand side keeps the snippet it
   * evaluated to the first time. Only those nodes are cached: a function body generated while
   * evaluating them can be evaluated again with different argument types.
   */
  protected override _constStatement(statement: Const): ResolvedStatement {
    const eqNode = statement[2];
    if (eqNode === undefined) {
      return super._constStatement(statement);
    }

    const previous = this.#constRhs;
    this.#constRhs = { nodes: collectObjectNodes(eqNode, new Set()), snippets: new Map() };
    try {
      return super._constStatement(statement);
    } finally {
      this.#constRhs = previous;
    }
  }

  protected override _expression(expression: Expression): Snippet {
    const rhs = this.#constRhs;
    if (typeof expression !== 'object' || !rhs?.nodes.has(expression)) {
      return super._expression(expression);
    }
    let snippet = rhs.snippets.get(expression);
    if (snippet === undefined) {
      snippet = super._expression(expression);
      rhs.snippets.set(expression, snippet);
    }
    return snippet;
  }

  /**
   * GLSL has no pointers, so `const x = <alias>;` cannot be turned into an implicit
   * pointer definition like it is in WGSL. Instead:
   * - if the aliased memory is immutable for the whole shader run (uniforms, ...), we
   *   copy the value, which is indistinguishable from referencing it,
   * - otherwise `x` becomes an alias, meaning every use of it is replaced with the
   *   expression it points to. Index expressions are hoisted into variables first, so
   *   that they're evaluated exactly once, at the point of the declaration.
   */
  protected override _aliasConstStatement(
    rawId: string,
    eqNode: Expression,
    eq: Snippet,
    originOverride?: Origin,
  ): ResolvedStatement {
    if (rawId.startsWith('gl_')) {
      throw new Error(`User-defined variables cannot start with 'gl_'`);
    }

    if (immutableOrigins.includes(eq.origin)) {
      const dataType = eq.dataType as d.BaseData;
      const name = this.ctx.makeUniqueIdentifier(rawId, 'block');
      this.ctx.defineVariable(
        rawId,
        snip(name, dataType, originOverride ?? 'runtime-immutable-def', false),
      );
      return {
        code: this._emitVarDecl('let', name, dataType, this.ctx.resolveSnippet(eq).value),
        definesInNearestScope: true,
      };
    }

    // The aliased memory can change over time, so copying would alter the semantics.
    const hoisted: string[] = [];
    const aliased = this._expression(this.#hoistIndexAccesses(eqNode, hoisted));

    this.ctx.defineVariable(
      rawId,
      snip(
        this.ctx.resolveSnippet(aliased).value,
        aliased.dataType as d.BaseData,
        originOverride ?? aliased.origin,
        false,
      ),
    );

    return {
      code: hoisted.join('\n'),
      definesInNearestScope: true,
    };
  }

  /**
   * Replaces every index expression in `node` that could change value over time with a
   * reference to a freshly declared variable, whose declaration is appended to `out`.
   *
   * @example
   * ```
   * arr[foo()].prop[idx]  =>  arr[item].prop[item_1]
   * // out: ['int item = foo();', 'int item_1 = idx;']
   * ```
   */
  #hoistIndexAccesses(node: Expression, out: string[]): Expression {
    if (typeof node !== 'object') {
      return node;
    }

    if (node[0] === NODE.memberAccess) {
      return [NODE.memberAccess, this.#hoistIndexAccesses(node[1], out), node[2]];
    }

    if (node[0] === NODE.indexAccess) {
      const target = this.#hoistIndexAccesses(node[1], out);
      const index = this._expression(node[2]);

      if (
        !index.possibleSideEffects &&
        (index.origin === 'constant' || index.origin === 'constant-immutable-def')
      ) {
        // Known at comptime, so it cannot change between now and the uses of the alias.
        // It also cannot have side-effects, so it can just be copied in many places.
        return [NODE.indexAccess, target, node[2]];
      }

      const resolved = this.ctx.resolveSnippet(index);
      const name = this.ctx.makeUniqueIdentifier('idx', 'block');
      out.push(this._emitVarDecl('let', name, resolved.dataType, resolved.value));
      this.ctx.defineVariable(name, snip(name, resolved.dataType, 'runtime-immutable-def', false));
      return [NODE.indexAccess, target, name];
    }

    return node;
  }

  override _return(statement: Return): string {
    const exprNode = statement[1];

    if (
      exprNode === undefined ||
      this.#functionType === 'normal' ||
      this.#functionType === undefined
    ) {
      // Default behavior
      return super._return(statement);
    }

    const entryFnState = this.#entryFnState as EntryFnState;
    const expectedReturnType = this.ctx.topFunctionReturnType;

    // Case 1: Object literal return like `return { $position: ..., uv: ... }`.
    if (typeof exprNode === 'object' && exprNode[0] === NODE.objectExpr) {
      return this.#handleStructReturn(exprNode, expectedReturnType, entryFnState);
    }

    // Non-literal return: inspect type to decide how to assign.
    const expr = expectedReturnType
      ? this._expressionWithTypeConversion(exprNode, expectedReturnType)
      : this._expression(exprNode);

    if (expr.dataType === UnknownData) {
      return super._return(statement);
    }

    const exprType = expr.dataType.type;

    if (
      this.#functionType === 'fragment' &&
      typeof exprType === 'string' &&
      exprType.startsWith('vec')
    ) {
      // Fragment returning a vec directly (typically vec4). Assign to frag color output.
      const name =
        entryFnState.fragColorName ?? this.ctx.makeUniqueIdentifier('_fragColor', 'global');
      entryFnState.fragColorName = name;
      const colorSnippet = tgpu['~unstable'].rawCodeSnippet(
        name,
        expr.dataType as d.AnyData,
        'private',
      );
      const block = super._block(
        [NODE.block, [[NODE.assignmentExpr, name, '=', exprNode], [NODE.return]]],
        /* allowInlining */ true,
        { [name]: colorSnippet.$ },
      );
      return `${this.ctx.pre}${block.code}`;
    }

    if (
      this.#functionType === 'vertex' &&
      typeof exprType === 'string' &&
      exprType.startsWith('vec')
    ) {
      // Vertex returning a vec directly -> gl_Position.
      const block = super._block(
        [NODE.block, [[NODE.assignmentExpr, 'gl_Position', '=', exprNode], [NODE.return]]],
        /* allowInlining */ true,
        { gl_Position: gl_PositionSnippet.$ },
      );
      return `${this.ctx.pre}${insertBeforeReturn(block.code, this.#positionFixups())}`;
    }

    return super._return(statement);
  }

  #handleStructReturn(
    exprNode: ObjectExpression,
    expectedReturnType: d.BaseData | undefined,
    entryFnState: EntryFnState,
  ): string {
    // Normalize to `objectProperty[]`
    const properties = Array.isArray(exprNode[1])
      ? exprNode[1]
      : Object.entries(exprNode[1]).map(
          ([key, value]) => [key, value, false] satisfies ObjectProperty,
        );

    const seenKeys = new Map<string, ObjectProperty>();
    const resolveUniqueKey = (prop: ObjectProperty): string => {
      const key = this._resolveObjectPropertyKey(prop);
      const dupProp = seenKeys.get(key);
      if (dupProp) {
        throw new Error(
          `Duplicate object property key found: '${stringifyObjectProperty(dupProp)}' and '${stringifyObjectProperty(prop)}'.`,
        );
      }
      seenKeys.set(key, prop);
      return key;
    };

    // Is this an auto-detected output struct? If so, register each prop so the
    // output struct's propTypes reflects what the body actually returns.
    const isAutoStruct = expectedReturnType?.type === 'auto-struct';
    const autoStruct = isAutoStruct ? (expectedReturnType as unknown as AutoStruct) : undefined;

    // Resolve each RHS first so module-level references get reserved (and types become
    // available) before we allocate our LHS output identifiers.
    const resolved: {
      prop: string;
      rhsStr: string;
      dataType: d.BaseData;
      declaredType: d.BaseData | undefined;
    }[] = [];
    for (const prop of properties) {
      const key = resolveUniqueKey(prop);
      const rhsNode = prop[1];
      // Converting to the declared output type, as GLSL doesn't convert implicitly
      // (e.g. `float x = 0;` is invalid), and abstract types can't be declared.
      const rawDeclaredType =
        expectedReturnType && d.isWgslStruct(expectedReturnType)
          ? expectedReturnType.propTypes[key]
          : autoStruct?.accessProp(key)?.type;
      const declaredType = rawDeclaredType && undecorateDataType(rawDeclaredType);
      const rhsExpr = declaredType
        ? this._expressionWithTypeConversion(rhsNode, declaredType)
        : this._expression(rhsNode);
      // Auto-struct props take the concrete type of the first value returned for them,
      // same as in WGSL.
      const dataType = declaredType ?? unptr(concretize(rhsExpr.dataType as d.BaseData));
      const rhsStr = this.ctx.resolve(rhsExpr.value, dataType).value;

      // Register the prop on the auto-struct so the caller's completeStruct picks it up.
      if (autoStruct && !declaredType) {
        autoStruct.provideProp(key, dataType);
      }

      if (
        expectedReturnType &&
        d.isWgslStruct(expectedReturnType) &&
        expectedReturnType.propTypes[key] === undefined
      ) {
        if (rhsExpr.possibleSideEffects) {
          // TODO(#3157): warn via tgpuLogger
          console.warn(`\
Object property '${stringifyObjectProperty(prop)}' in '${stringifyNode(exprNode)}' does not exist on type '${String(expectedReturnType)}'.
The generated shader will omit it, so its runtime side effects will not occur.`);
        }
        continue;
      }

      resolved.push({ prop: key, rhsStr, dataType, declaredType: rawDeclaredType });
    }

    const lines: string[] = [];
    let writesPosition = false;
    for (const { prop, rhsStr, dataType, declaredType } of resolved) {
      let name: string | undefined = entryFnState.structPropToVarMap[prop];
      if (name === undefined) {
        const builtinKind =
          autoOutputBuiltins[prop] ??
          (declaredType ? getBuiltinKindFromDecorated(declaredType) : undefined);
        if (builtinKind === 'position') {
          name = 'gl_Position';
        } else if (builtinKind === 'frag_depth') {
          // Both are in [0, 1], and the depth range is never changed from its default
          name = 'gl_FragDepth';
        } else if (builtinKind !== undefined) {
          throw new WebGLFallbackUnsupportedError(`the '${builtinKind}' output builtin`);
        } else {
          name = this.ctx.makeUniqueIdentifier(`vary_${prop}`, 'global');
          entryFnState.outVars.push({
            varName: name,
            propName: prop,
            dataType,
          });
          if (this.#functionType === 'vertex') {
            // The declared type carries decorations like `d.interpolate`, the value's type doesn't.
            // Auto-struct props have no declared type, and TypeGPU infers flat interpolation for
            // their integers, same as for shellless entry functions in WGSL.
            this.#crossShaderStageState.varyingQualifiers.set(
              name,
              declaredType
                ? GlslGenerator.#interpolationQualifier(declaredType)
                : integerDataTypes.has(dataType.type)
                  ? 'flat '
                  : '',
            );
          }
        }
        entryFnState.structPropToVarMap[prop] = name;
        if (this.#functionType === 'vertex') {
          this.#vertexOutPropToVarMap[prop] = name;
        }
      }

      lines.push(`${this.ctx.pre}  ${name} = ${rhsStr};`);
      writesPosition ||= name === 'gl_Position';
    }

    if (writesPosition) {
      lines.push(...this.#positionFixups().map((line) => `${this.ctx.pre}  ${line}`));
    }
    lines.push(`${this.ctx.pre}  return;`);

    return `${this.ctx.pre}{\n${lines.join('\n')}\n${this.ctx.pre}}`;
  }

  override declareFunction(options: FunctionDeclarationOptions): void {
    if (options.functionType === 'normal') {
      super.declareFunction(options);
      return;
    }

    // Entry functions that aren't part of the emitted stage generate no code, so there's
    // nothing to declare. The one that is gets declared as `main`.
    if (options.functionType === this.#shaderStageToEmit) {
      this.ctx.addDeclaration(options.code, 'main');
    }
  }

  override functionDefinition(options: FunctionDefinitionOptions): string {
    const lastFunctionType = this.#functionType;
    const lastEntryFnState = this.#entryFnState;
    const lastFn = this.#currentFn;
    this.#functionType = options.functionType;
    this.#currentFn = {
      name: options.name,
      textureParams: new Map(
        options.args.flatMap((arg, idx) =>
          isTextureSchema(arg.decoratedType) ? [[arg.name, idx] as const] : [],
        ),
      ),
    };
    if (options.functionType !== 'normal') {
      if (this.#entryFnState) {
        throw new Error('Cannot nest entry functions');
      }
      this.#entryFnState = { structPropToVarMap: {}, outVars: [] };
    }

    try {
      const body = this._block(
        options.body,
        /* allowInlining */ false,
        /* externalMap */ undefined,
        options.omittedParams,
      ).code;
      const returnType = options.determineReturnType();

      if (options.functionType !== 'normal') {
        if (
          this.#shaderStageToEmit === 'neutral' ||
          this.#shaderStageToEmit !== options.functionType
        ) {
          // Not the entry function this generation is supposed to generate
          return '';
        }

        const entryFnState = this.#entryFnState as EntryFnState;

        // TypeGPU's IO schemas assign a location to every output, but if one is ever
        // missing, we take the lowest free one instead of colliding with another output.
        const declaredLocations = new Map(
          entryFnState.outVars.map(({ propName }) => {
            const declared = d.isWgslStruct(returnType)
              ? returnType.propTypes[propName]
              : undefined;
            return [propName, declared && getLocationFromDecorated(declared)] as const;
          }),
        );
        const outputLocations = new Set(
          [...declaredLocations.values()].filter((location) => location !== undefined),
        );
        for (const { varName, propName, dataType } of entryFnState.outVars) {
          const glslType = this.ctx.resolve(undecorateDataType(dataType)).value;
          if (options.functionType === 'fragment') {
            // Fragment outputs keep their locations, as they select the draw buffer
            // (color attachment) they're written into.
            let location = declaredLocations.get(propName);
            if (location === undefined) {
              location = 0;
              while (outputLocations.has(location)) location++;
              outputLocations.add(location);
            }
            this.#crossShaderStageState.fragmentOutputs.set(propName, location);
            this.ctx.addDeclaration(
              `layout(location=${location}) out ${glslType} ${varName};`,
              varName,
            );
          } else {
            // Varyings (vertex -> fragment) in GLSL ES 3.00 are matched by name,
            // so we don't emit layout(location=N) qualifiers here.
            const qualifier =
              this.#crossShaderStageState.varyingQualifiers.get(varName) ??
              GlslGenerator.#interpolationQualifier(dataType);
            this.ctx.addDeclaration(`${qualifier}out ${glslType} ${varName};`, varName);
          }
        }

        // Fragment color output
        if (entryFnState.fragColorName) {
          this.ctx.addDeclaration(
            `layout(location=0) out vec4 ${entryFnState.fragColorName};`,
            entryFnState.fragColorName,
          );
        }

        // --- Emit input-side setup: declare layout(location) in vars, and initialize
        //     struct-shaped or scalar-shaped arg variables used by the body ---
        const prelude: string[] = [];
        const stage = options.functionType as 'vertex' | 'fragment' | 'compute';
        if (stage === 'vertex' && this.#crossShaderStageState.writesPointSize) {
          prelude.push('  gl_PointSize = 1.0;');
        }

        // Every vertex input gets an explicit location, which the WebGL root uses to bind
        // vertex attributes. TypeGPU's IO schemas already assign them, but if one is ever
        // missing, we take the lowest free one instead of colliding with another input.
        const takenLocations = new Set<number>();
        for (const arg of options.args) {
          const ioStruct = ioStructOf(arg.decoratedType);
          const fields = ioStruct ? Object.values(ioStruct.propTypes) : [arg.decoratedType];
          for (const field of fields) {
            const location = getLocationFromDecorated(field);
            if (location !== undefined) takenLocations.add(location);
          }
        }
        const allocateLocation = () => {
          let location = 0;
          while (takenLocations.has(location)) location++;
          takenLocations.add(location);
          return location;
        };

        const resolveInputForField = (prop: string, propType: d.BaseData): string => {
          const builtinKind = getBuiltinKindFromDecorated(propType);
          if (builtinKind === 'instance_index' && stage === 'vertex') {
            let baseInstance = this.#crossShaderStageState.baseInstanceUniform;
            if (baseInstance === undefined) {
              baseInstance = this.ctx.makeUniqueIdentifier('_baseInstance', 'global');
              this.#crossShaderStageState.baseInstanceUniform = baseInstance;
              this.ctx.addDeclaration(`uniform uint ${baseInstance};`, baseInstance);
            }
            return `(uint(gl_InstanceID) + ${baseInstance})`;
          }
          if (builtinKind) {
            const mapped = glslInputForBuiltin(builtinKind, stage);
            if (mapped === undefined) {
              throw new Error(`Unsupported builtin for ${stage} shader: ${builtinKind}`);
            }
            return mapped;
          }
          const glslType = this.ctx.resolve(undecorateDataType(propType)).value;
          if (stage === 'vertex') {
            const location = getLocationFromDecorated(propType) ?? allocateLocation();
            const inName = this.ctx.makeUniqueIdentifier(`_in_${prop}`, 'global');
            const swizzles = this.#crossShaderStageState.vertexInputSwizzles;
            const swizzle = swizzles.get(prop) ?? swizzles.get('*');
            // Swizzled formats have 4 components, while the input can have fewer, like
            // in WebGPU. Scalars can't be swizzled, so the attribute is read as a vec4.
            this.ctx.addDeclaration(
              `layout(location=${location}) in ${swizzle ? 'vec4' : glslType} ${inName};`,
              inName,
            );
            this.#crossShaderStageState.vertexInputs.set(prop, {
              name: inName,
              location,
              dataType: undecorateDataType(propType),
            });
            if (!swizzle) {
              return inName;
            }
            const componentCount =
              (undecorateDataType(propType) as { componentCount?: number }).componentCount ?? 1;
            return `${inName}.${swizzle.slice(0, componentCount)}`;
          }
          const inName = this.#vertexOutPropToVarMap[prop];
          if (!inName) {
            throw new Error(`Unknown varying: ${prop}`);
          }
          const qualifier =
            this.#crossShaderStageState.varyingQualifiers.get(inName) ??
            GlslGenerator.#interpolationQualifier(propType);
          this.ctx.addDeclaration(`${qualifier}in ${glslType} ${inName};`, inName);
          return inName;
        };

        for (const arg of options.args) {
          if (!arg.used) continue;
          const argType = arg.decoratedType;

          // IO struct, either auto-detected (plain-function entry fns) or created from
          // `in: {...}`, with @builtin / @location decorated fields.
          const ioStruct = ioStructOf(argType);
          if (ioStruct) {
            const structTypeName = this.ctx.resolve(ioStruct).value;
            const initArgs: string[] = [];
            for (const [prop, propType] of Object.entries(ioStruct.propTypes)) {
              initArgs.push(resolveInputForField(prop, propType));
            }
            prelude.push(
              `  ${structTypeName} ${arg.name} = ${structTypeName}(${initArgs.join(', ')});`,
            );
            continue;
          }

          // Shell entry-fn positional arg: a single decorated scalar/vector (builtin or varying).
          if (d.isDecorated(argType)) {
            // The name can be an alias, the schema key is what attributes are matched by.
            const inputExpr = resolveInputForField(arg.ioSchemaKey ?? arg.name, argType);
            const glslType = this.ctx.resolve(undecorateDataType(argType)).value;
            prelude.push(`  ${glslType} ${arg.name} = ${inputExpr};`);
          }
        }

        // Inject prelude into the body: body looks like "{\n<lines>\n}" — we insert after the opening brace.
        if (prelude.length > 0) {
          const firstNewlineIdx = body.indexOf('\n');
          const before = body.slice(0, firstNewlineIdx + 1);
          const after = body.slice(firstNewlineIdx + 1);
          return `void main() ${before}${prelude.join('\n')}\n${after}`;
        }
        return `void main() ${body || '{}'}`;
      }

      const argList = options.args
        .map((arg) => `${this.ctx.resolve(arg.decoratedType).value} ${arg.name}`)
        .join(', ');

      return `${this.ctx.resolve(returnType).value} ${options.name}(${argList}) ${body}`;
    } finally {
      this.#functionType = lastFunctionType;
      this.#entryFnState = lastEntryFnState;
      this.#currentFn = lastFn;
    }
  }
}
