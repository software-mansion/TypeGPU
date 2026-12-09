import type NodeFunction from 'three/src/nodes/core/NodeFunction.js';
import type NodeVarying from 'three/src/nodes/core/NodeVarying.js';
import type VaryingNode from 'three/src/nodes/core/VaryingNode.js';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import {
  tgpu,
  d,
  type Namespace,
  type RawCodeSnippetOrigin,
  type TgpuVar,
  type ResolvedDeclaration,
} from 'typegpu';
import { glOptions } from '@typegpu/gl';

/**
 * State held by the node, used during shader generation.
 */
interface TgpuFnNodeData extends THREE.NodeData {
  custom: {
    nodeFunction: NodeFunction;
    priorCode: THREE.Node;
    functionId: string;
    dependencies: TSLAccessor<d.AnyWgslData, THREE.Node>[];
  };
}

abstract class StageData {
  declare readonly type: 'analyze' | 'generate' | 'infer-type';
  readonly stage: 'vertex' | 'fragment' | 'compute' | null;
  readonly namespace: Namespace;

  constructor(stage: 'vertex' | 'fragment' | 'compute' | null) {
    this.stage = stage;
    this.namespace = tgpu['~unstable'].namespace();
  }
}

class GenerateStageData extends StageData {
  readonly type = 'generate';
  /**
   * Keeping track of all declarations resolved by a
   * specific builder, this helps to find the declaration
   * of a function that might have been previously used
   * transitively, but then is passed directly into toTSL
   */
  existingDeclarations: ResolvedDeclaration[];

  constructor(stage: 'vertex' | 'fragment' | 'compute' | null) {
    super(stage);
    this.existingDeclarations = [];
  }
}

class AnalyzeStageData extends StageData {
  readonly type = 'analyze';
}

/**
 * Used when Three.js asks for the type of a node, see {@link TgpuFnNode.getNodeType}.
 * TSL values are replaced with placeholders, since only the function's signature is used.
 */
class InferTypeStageData extends StageData {
  readonly type = 'infer-type';
}

class BuilderData {
  generateStageDataMap: Map<'vertex' | 'fragment' | 'compute' | null, GenerateStageData>;
  analyzeStageDataMap: Map<'vertex' | 'fragment' | 'compute' | null, AnalyzeStageData>;

  constructor() {
    this.generateStageDataMap = new Map();
    this.analyzeStageDataMap = new Map();
  }

  getGenerateStageData(stage: 'vertex' | 'fragment' | 'compute' | null): GenerateStageData {
    let stageData = this.generateStageDataMap.get(stage);
    if (!stageData) {
      stageData = new GenerateStageData(stage);
      this.generateStageDataMap.set(stage, stageData);
    }
    return stageData;
  }

  getAnalyzeStageData(stage: 'vertex' | 'fragment' | 'compute' | null): AnalyzeStageData {
    let stageData = this.analyzeStageDataMap.get(stage);
    if (!stageData) {
      stageData = new AnalyzeStageData(stage);
      this.analyzeStageDataMap.set(stage, stageData);
    }
    return stageData;
  }
}

const builderDataMap = new WeakMap<THREE.NodeBuilder, BuilderData>();

function isVaryingNode(node: THREE.Node): node is VaryingNode {
  return (node as { isVaryingNode?: boolean }).isVaryingNode === true;
}

function needsInterpolation(node: THREE.Node, builder: THREE.NodeBuilder): boolean {
  const properties = builder.getNodeProperties(node) as {
    varying?: NodeVarying;
  };

  return !!properties.varying?.needsInterpolation;
}

function isVaryingProperty(node: THREE.Node): boolean {
  const n = node as { isPropertyNode?: boolean; varying?: boolean };
  return n.isPropertyNode === true && n.varying === true;
}

/**
 * Whether the node refers to a varying that is declared globally in the current shader stage,
 * and can therefore be accessed (and mutated) directly.
 */
function isGlobalVarying(node: THREE.Node, builder: THREE.NodeBuilder): boolean {
  const webgl = isWebGL(builder);
  return (
    // WGSL: Varyings used by the fragment shader are available globally in the vertex stage
    // GLSL: Varyings are always available globally
    (builder.shaderStage === 'vertex' || webgl) &&
    // WGSL: Varyings are only declared globally if they're being used by the fragment shader
    // GLSL: Varyings are always available globally
    ((isVaryingNode(node) && (webgl || needsInterpolation(node, builder))) ||
      isVaryingProperty(node))
  );
}

type AccessKind = { kind: 'bridge' } | { kind: 'direct'; origin: RawCodeSnippetOrigin };

function getResourceOutput(dataType: d.AnyWgslData): string | undefined {
  if (dataType.type === 'sampler') {
    return 'sampler';
  }
  if (dataType.type === 'sampler_comparison') {
    return 'samplerComparison';
  }
  if (dataType.type === 'texture_external') {
    return 'texture';
  }
  if (dataType.type.startsWith('texture_storage')) {
    return 'storageTexture';
  }
  if (dataType.type.startsWith('texture_depth')) {
    return 'depthTexture';
  }
  if (dataType.type === 'texture_cube' || dataType.type === 'texture_cube_array') {
    return 'cubeTexture';
  }
  if (dataType.type === 'texture_3d') {
    return 'texture3D';
  }
  if (dataType.type.startsWith('texture_')) {
    return 'texture';
  }
  return undefined;
}

interface TgpuFnNodeContext {
  readonly builder: THREE.NodeBuilder;
  readonly stageData: StageData;
  readonly dependencies: TSLAccessor<d.AnyWgslData, THREE.Node>[];
}

let currentlyGeneratingFnNodeCtx: TgpuFnNodeContext | undefined;

function withGeneratingFnNodeCtx<T>(ctx: TgpuFnNodeContext, callback: () => T): T {
  const previous = currentlyGeneratingFnNodeCtx;
  currentlyGeneratingFnNodeCtx = ctx;
  try {
    return callback();
  } finally {
    currentlyGeneratingFnNodeCtx = previous;
  }
}

function forceExplicitVoidReturn(codeIn: string) {
  if (codeIn.includes('->')) {
    // Has return type, so we don't need to force it
    return codeIn;
  }

  const closingParen = codeIn.indexOf(')');
  if (closingParen === -1) {
    throw new Error('Invalid code: missing closing parenthesis');
  }

  return codeIn.substring(0, closingParen + 1) + '-> void' + codeIn.substring(closingParen + 1);
}

function isWebGL(builder: THREE.NodeBuilder): boolean {
  const backend = builder.renderer?.backend;
  return (backend as { isWebGLBackend?: boolean } | undefined)?.isWebGLBackend === true;
}

class TgpuFnNode<T> extends THREE.Node {
  #impl: () => T;
  /**
   * Functions resolved only to infer the type of the node, see {@link TgpuFnNode.getNodeType}
   */
  readonly #inferredFunctions = new WeakMap<THREE.NodeBuilder, NodeFunction>();

  constructor(impl: () => T) {
    super('typegpu-fn-node');
    this.#impl = impl;

    // TODO: Figure out what this does. Apparently it's used for global cache,
    // but I don't know the ramifications of that. The CodeNode sets this to true too.
    this.global = true;
  }

  static get type() {
    return 'TgpuFnNode';
  }

  getNodeType(builder: THREE.NodeBuilder) {
    // Three.js asks for the type of a node whenever it needs it, e.g. `NodeBuilder.flowNode()` does it
    // before setting up the flow that the node generates code into, and `GLSLNodeBuilder.buildCode()`
    // does it after resetting the build and shader stage to null. Resolving the function for real
    // builds the TSL nodes it depends on, which emits their code into the builder's current flow,
    // so that's only done in `generate()`. Here, we infer the type without building any TSL node.
    return this.#inferNodeFunction(builder).type;
  }

  #resolveImpl(ctx: TgpuFnNodeContext) {
    const webgl = isWebGL(ctx.builder);
    const names = ctx.stageData.namespace;

    return withGeneratingFnNodeCtx(ctx, () => {
      const { code, declarations } = tgpu.resolveWithContext([this.#impl], {
        names,
        ...(webgl ? glOptions() : {}),
      });

      // Resolving this.#impl as second time in the same
      // namespace resolved to only its identifier
      const functionId = tgpu.resolve({
        names,
        template: 'impl',
        externals: { impl: this.#impl },
        ...(webgl ? glOptions() : {}),
      });

      return {
        code,
        declarations,
        functionId,
      };
    });
  }

  #parseFunction(builder: THREE.NodeBuilder, fnDeclaration: string): NodeFunction {
    return builder.parser.parseFunction(
      // TODO: Upstream a fix to Three.js that accepts functions with no return type
      isWebGL(builder) ? fnDeclaration : forceExplicitVoidReturn(fnDeclaration),
    );
  }

  #inferNodeFunction(builder: THREE.NodeBuilder): NodeFunction {
    let nodeFunction = this.#inferredFunctions.get(builder);
    if (nodeFunction) {
      return nodeFunction;
    }

    const resolved = this.#resolveImpl({
      builder,
      stageData: new InferTypeStageData(builder.shaderStage),
      dependencies: [],
    });

    const fnDeclaration = resolved.declarations.find(
      (decl) => decl.name === resolved.functionId,
    )?.code;

    if (!fnDeclaration) {
      throw new Error(
        `[@typegpu/three] Internal error, function declaration wasn't found in the generated shader code.`,
      );
    }

    nodeFunction = this.#parseFunction(builder, fnDeclaration);
    this.#inferredFunctions.set(builder, nodeFunction);
    return nodeFunction;
  }

  #getNodeFunction(builder: THREE.NodeBuilder) {
    const nodeData = builder.getDataFromNode(this) as TgpuFnNodeData;
    let builderData = builderDataMap.get(builder);

    if (!builderData) {
      builderData = new BuilderData();
      builderDataMap.set(builder, builderData);
    }

    const stageData = builderData.getGenerateStageData(builder.shaderStage);

    if (!nodeData.custom) {
      const ctx: TgpuFnNodeContext = {
        builder,
        stageData,
        dependencies: [],
      };

      const resolved = this.#resolveImpl(ctx);

      stageData.existingDeclarations.push(...resolved.declarations);

      // Extracting the function code
      const fnDeclaration = stageData.existingDeclarations.find(
        (decl) => decl.name === resolved.functionId,
      )?.code;

      if (!fnDeclaration) {
        throw new Error(
          `[@typegpu/three] Internal error, function declaration wasn't found in the generated shader code.`,
        );
      }

      nodeData.custom = {
        functionId: resolved.functionId,
        nodeFunction: this.#parseFunction(builder, fnDeclaration),
        // Including code that was resolved before the function as another node
        // that this node depends on
        priorCode: TSL.code(resolved.code),
        dependencies: ctx.dependencies,
      };
    }

    return nodeData.custom.nodeFunction;
  }

  #analyzeFunction(builder: THREE.NodeBuilder) {
    const webgl = isWebGL(builder);
    let builderData = builderDataMap.get(builder);

    if (!builderData) {
      builderData = new BuilderData();
      builderDataMap.set(builder, builderData);
    }

    const stageData = builderData.getAnalyzeStageData(builder.shaderStage);

    const ctx: TgpuFnNodeContext = {
      builder,
      stageData,
      dependencies: [],
    };

    withGeneratingFnNodeCtx(ctx, () =>
      tgpu.resolve({
        names: stageData.namespace,
        template: 'impl',
        externals: { impl: this.#impl },
        ...(webgl ? glOptions() : {}),
      }),
    );
  }

  /**
   * Replicating Three.js `analyze` traversal.
   * Setting `needsInterpolation` flag to true in varying nodes
   */
  analyze(builder: THREE.NodeBuilder, output?: THREE.Node | null) {
    super.analyze(builder, output);
    this.#analyzeFunction(builder); // making sure it will find all TSL accessors
  }

  generate(
    builder: THREE.NodeBuilder,
    output: string | null | undefined,
  ): string | null | undefined {
    const webgl = isWebGL(builder);

    // Workaround for Three.js r181: the WGSL builder declares varyings that aren't interpolated as
    // variables of the vertex stage, but it assumes the stage's list of variables already exists,
    // which is only created when some node asks for a variable. TSL output usually gets cached into
    // one, but our function's result is used directly, so a vertex stage whose only variable is
    // such a varying (e.g. `vertexNode` reading `positionLocal`) would crash. Creating the list
    // upfront is harmless when it already exists.
    const vars = (builder as unknown as { vars: Record<string, unknown[] | undefined> }).vars;
    if (builder.shaderStage) {
      vars[builder.shaderStage] ??= [];
    }

    this.#getNodeFunction(builder); // making sure the node function exists

    const nodeData = builder.getDataFromNode(this) as TgpuFnNodeData;
    const builderData = builderDataMap.get(builder) as BuilderData;
    const stageData = builderData.getGenerateStageData(builder.shaderStage);

    // Building dependencies
    const uniqueDeps = [...new Set(nodeData.custom.dependencies)];
    for (const dep of uniqueDeps) {
      TSLAccessor.buildAccessorNode(dep, builder);
    }
    nodeData.custom.priorCode.build(builder);

    for (const dep of uniqueDeps) {
      const bridgeVar = TSLAccessor.getBridgeVar(dep, builder);
      if (!bridgeVar) {
        continue;
      }

      const varValue = dep.node.build(builder);

      const code = tgpu.resolve({
        names: stageData.namespace,
        // oxlint-disable-next-line typescript/no-base-to-string
        template: `$var$ = ${varValue};\n`,
        externals: { $var$: bridgeVar },
        ...(webgl ? glOptions() : {}),
      });

      // @ts-expect-error: it's there
      builder.addLineFlowCode(code, this);
    }

    return output === 'property' ? nodeData.custom.functionId : `${nodeData.custom.functionId}()`;
  }
}

export function toTSL(fn: () => unknown): THREE.TSL.NodeObject<THREE.Node> {
  return TSL.nodeObject(new TgpuFnNode(fn));
}

export class TSLAccessor<T extends d.AnyWgslData, TNode extends THREE.Node> {
  readonly #dataType: T;
  readonly #resourceOutput: string | undefined;
  readonly #validatedBuilders = new WeakSet<THREE.NodeBuilder>();

  readonly #var: TgpuVar<'private', T>;
  readonly node: THREE.TSL.NodeObject<TNode>;

  constructor(node: THREE.TSL.NodeObject<TNode>, dataType: T) {
    this.node = node;
    this.#dataType = dataType;
    this.#resourceOutput = getResourceOutput(dataType);
    this.#var = tgpu.privateVar(dataType);
  }

  /**
   * Decides how a TSL value is exposed to a TypeGPU function: either directly (with
   * the origin that describes its mutability), or through a private bridge variable.
   */
  static #classify(
    accessor: TSLAccessor<d.AnyWgslData, THREE.Node>,
    builder: THREE.NodeBuilder,
  ): AccessKind {
    if (accessor.#resourceOutput) {
      // The accessor reaches for a 'resource' (e.g. texture, sampler, etc.). We want
      // direct access, not a bridge variable.
      return { kind: 'direct', origin: 'handle' };
    }

    const node = accessor.node as typeof accessor.node & {
      isStorageBufferNode?: boolean;
      isTextureNode?: boolean;
      isUniformNode?: boolean;
      isWorkgroupInfoNode?: boolean;
      isWorkgroupInfoElementNode?: boolean;
      access?: string;
    };

    if (node.isStorageBufferNode) {
      const access = isWebGL(builder)
        ? node.access
        : // @ts-expect-error -- @types/three does not declare getNodeAccess
          builder.getNodeAccess(node, builder.shaderStage);
      return { kind: 'direct', origin: access === 'readOnly' ? 'readonly' : 'mutable' };
    }

    if (node.isWorkgroupInfoNode || node.isWorkgroupInfoElementNode) {
      return { kind: 'direct', origin: 'workgroup' };
    }

    // Texture nodes are also uniform nodes, but their values go through a bridge variable
    if (node.isUniformNode && !node.isTextureNode) {
      return { kind: 'direct', origin: 'uniform' };
    }

    // Varyings are global variables, which the stage can mutate
    if (isGlobalVarying(node, builder)) {
      return { kind: 'direct', origin: 'private' };
    }

    return { kind: 'bridge' };
  }

  /**
   * The origin used when inferring the type of a function. Unlike {@link TSLAccessor.#classify}, it
   * doesn't depend on the builder's shader stage, which might not be set at that point.
   */
  static #inferenceOrigin(accessor: TSLAccessor<d.AnyWgslData, THREE.Node>): RawCodeSnippetOrigin {
    if (accessor.#resourceOutput) {
      return 'handle';
    }

    const node = accessor.node as typeof accessor.node & {
      isStorageBufferNode?: boolean;
      isWorkgroupInfoNode?: boolean;
      isWorkgroupInfoElementNode?: boolean;
    };

    if (node.isStorageBufferNode) {
      // Storage is only writable in some stages, but we don't want to reject writes here
      return 'mutable';
    }

    if (node.isWorkgroupInfoNode || node.isWorkgroupInfoElementNode) {
      return 'workgroup';
    }

    return 'private';
  }

  /**
   * Returns the private variable used to pass a TSL value into a TypeGPU function.
   */
  static getBridgeVar<T extends d.AnyWgslData, TNode extends THREE.Node>(
    accessor: TSLAccessor<T, TNode>,
    builder: THREE.NodeBuilder,
  ): TgpuVar<'private', T> | undefined {
    return TSLAccessor.#classify(accessor, builder).kind === 'bridge' ? accessor.#var : undefined;
  }

  static buildAccessorNode(
    accessor: TSLAccessor<d.AnyWgslData, THREE.Node>,
    builder: THREE.NodeBuilder,
  ): string {
    accessor.#validateDataType(builder);

    const snippet = accessor.node.build(builder, accessor.#resourceOutput) as string;

    if (
      isWebGL(builder) &&
      (accessor.#dataType.type === 'sampler' || accessor.#dataType.type === 'sampler_comparison')
    ) {
      // Three.js represents a sampler accessor as `<texture>_sampler` for WGSL.
      // WebGL has combined texture/sampler uniforms, whose GLSL name is `<texture>`.
      return snippet.replace(/_sampler$/, '');
    }

    return snippet;
  }

  #validateDataType(builder: THREE.NodeBuilder): void {
    if (builder.getBuildStage() !== 'generate' || this.#resourceOutput) {
      return;
    }

    if (this.#validatedBuilders.has(builder)) {
      return;
    }
    this.#validatedBuilders.add(builder);

    let nodeType: string | null;
    try {
      nodeType = this.node.getNodeType(builder);
    } catch {
      console.warn(`fromTSL: failed to infer node type via getNodeType; skipping type comparison.`);
      return;
    }

    if (!nodeType) {
      return;
    }

    const wgslTypeFromTSL = convertTSLTypeToExplicit(nodeType);
    const wgslTypeFromTgpu = convertTypeToExplicit(
      d.isWgslArray(this.#dataType) ? this.#dataType.elementType.type : this.#dataType.type,
    );

    if (wgslTypeFromTSL !== wgslTypeFromTgpu) {
      const vec4warn = wgslTypeFromTSL.startsWith('vec4')
        ? ' Sometimes three.js promotes elements in arrays to align to 16 bytes.'
        : '';

      console.warn(
        `Suspected type mismatch between TSL type '${wgslTypeFromTSL}' (originally '${nodeType}') and TypeGPU type '${wgslTypeFromTgpu}'.${vec4warn}`,
      );
    }
  }

  get $(): d.InferGPU<T> {
    const ctx = currentlyGeneratingFnNodeCtx;

    if (!ctx) {
      throw new Error(
        `Cannot access fromTSL() nodes on the CPU. Do it through a 'use gpu' function that ends up being wrapped in toTSL().`,
      );
    }

    if (ctx.stageData.type === 'infer-type') {
      // dummy return, only the signature of the function is used. The node must not be built here
      // (see TgpuFnNode.getNodeType), and the shader stage might not be known, so we pick the
      // most permissive origin for the kind of value.
      return tgpu['~unstable'].rawCodeSnippet(
        '',
        this.#dataType,
        TSLAccessor.#inferenceOrigin(this),
      ).$;
    }

    if (ctx.stageData.type === 'analyze') {
      this.node.traverse((node: THREE.Node) => {
        node.analyze(ctx.builder);
      });
      // dummy return, only for types to match. Whether a varying is declared globally is only
      // known during generation, but either way (bridge variable or global varying) it's private.
      const access = TSLAccessor.#classify(this, ctx.builder);
      return tgpu['~unstable'].rawCodeSnippet(
        '',
        this.#dataType,
        access.kind === 'bridge' ? 'private' : access.origin,
      ).$;
    }

    // oxlint-disable-next-line typescript/no-explicit-any -- smh
    ctx.dependencies.push(this as any);

    const builtNode = TSLAccessor.buildAccessorNode(this, ctx.builder);
    const access = TSLAccessor.#classify(this, ctx.builder);

    if (access.kind === 'bridge') {
      return this.#var.$;
    }

    return tgpu['~unstable'].rawCodeSnippet(builtNode, this.#dataType, access.origin).$;
  }

  set $(_value: d.InferGPU<T>) {
    throw new Error(
      `Cannot update value of fromTSL() nodes on the CPU. Do it through a 'use gpu' function that ends up being wrapped in toTSL().`,
    );
  }
}

const typeMap = {
  f: 'f32',
  h: 'f16',
  i: 'i32',
  u: 'u32',
  b: 'bool',
} as const;

/**
 * Maps short type identifiers to their explicit WGSL type names.
 *
 * @example
 * convertTypeToExplicit('vec3f'); // 'vec3<f32>'
 */
function convertTypeToExplicit(type: string) {
  if (type.startsWith('vec') && type.indexOf('<') === -1) {
    const itemCount = type.charAt(3);
    const itemType = typeMap[type.charAt(4) as keyof typeof typeMap];
    return `vec${itemCount}<${itemType}>`;
  }
  if (type.startsWith('mat') && type.indexOf('<') === -1) {
    const itemCount = type.charAt(3);
    const itemType = typeMap[type.charAt(6) as keyof typeof typeMap];
    return `mat${itemCount}x${itemCount}<${itemType}>`;
  }
  return type;
}

const tslToWgslTypeMap: Record<string, string> = {
  float: 'f32',
  int: 'i32',
  uint: 'u32',
  bool: 'bool',
  vec2: 'vec2<f32>',
  vec3: 'vec3<f32>',
  vec4: 'vec4<f32>',
  ivec2: 'vec2<i32>',
  ivec3: 'vec3<i32>',
  ivec4: 'vec4<i32>',
  uvec2: 'vec2<u32>',
  uvec3: 'vec3<u32>',
  uvec4: 'vec4<u32>',
  bvec2: 'vec2<bool>',
  bvec3: 'vec3<bool>',
  bvec4: 'vec4<bool>',
  mat2: 'mat2x2<f32>',
  mat3: 'mat3x3<f32>',
  mat4: 'mat4x4<f32>',
  color: 'vec3<f32>',
};

function convertTSLTypeToExplicit(type: string) {
  return tslToWgslTypeMap[type] ?? type;
}

type FromTSL = (<T extends d.AnyWgslData, TNode extends THREE.Node>(
  node: THREE.TSL.NodeObject<TNode>,
  type: (length: number) => T,
) => TSLAccessor<T, TNode>) &
  (<T extends d.AnyWgslData, TNode extends THREE.Node>(
    node: THREE.TSL.NodeObject<TNode>,
    type: T,
  ) => TSLAccessor<T, TNode>) &
  (<T extends d.WgslTexture>(texture: THREE.Texture, type: T) => TSLAccessor<T, THREE.Node>);

export const fromTSL = tgpu.comptime(((
  node: THREE.TSL.NodeObject<THREE.Node> | THREE.Texture,
  type: d.AnyWgslData | ((length: number) => d.AnyWgslData),
) => {
  const tgpuType = d.isData(type) ? type : type(0);
  const tslNode = (node as THREE.Texture).isTexture
    ? TSL.texture(node as THREE.Texture)
    : (node as THREE.TSL.NodeObject<THREE.Node>);

  return new TSLAccessor(tslNode, tgpuType);
}) as FromTSL);
