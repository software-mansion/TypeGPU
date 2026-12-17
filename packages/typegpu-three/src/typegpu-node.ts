import type NodeFunction from 'three/src/nodes/core/NodeFunction.js';
import type NodeVarying from 'three/src/nodes/core/NodeVarying.js';
import type VaryingNode from 'three/src/nodes/core/VaryingNode.js';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import {
  tgpu,
  d,
  unstable_linker,
  type DeclarationRecord,
  type LinkDescription,
  type RawCodeSnippetOrigin,
  type TgpuLinker,
  type TgpuVar,
} from 'typegpu';
import { recordDirectives } from 'typegpu/~internal';
import { glLinkOptions } from '@typegpu/gl';

type ShaderStage = 'vertex' | 'fragment' | 'compute' | null;

/**
 * State held by the node, used during shader generation.
 */
interface TgpuFnNodeData extends THREE.NodeData {
  custom?: {
    description: LinkDescription;
    entry: DeclarationRecord;
    nodeFunction: NodeFunction;
    dependencies: TSLAccessor<d.AnyWgslData, THREE.Node>[];
  };
  tgpuAnalyzed?: boolean;
}

/**
 * What Three.js declares at module scope in the shaders it assembles. Not all of it: the names it
 * numbers (`nodeVar0`, `nodeUniform0`, `nodeVarying0`, `NodeBuffer_1`, ...) can't be listed.
 */
const threeNames = [
  'main',
  // WGSL
  'output',
  'OutputStruct',
  'varyings',
  'VaryingsStruct',
  'object',
  'objectStruct',
  'render',
  'renderStruct',
  'frame',
  'frameStruct',
  'instanceIndex',
  'vertexIndex',
  // GLSL
  'fragColor',
  'positionLocal',
];

/**
 * The TypeGPU declarations of one shader stage of one builder. Every declaration is linked
 * once, and installed through one canonical code node, so Three.js puts each of them in the
 * stage exactly once, after its dependencies, whichever node builds it first.
 */
class StageCatalogue {
  readonly linker: TgpuLinker;
  /**
   * Generates functions for the analysis pass, where TSL values are placeholders. Its own
   * linker, so that helpers shared by many nodes are generated once per stage there too, and
   * nothing of it ends up in the shader.
   */
  readonly analysis: TgpuLinker;
  readonly #includes = new WeakMap<DeclarationRecord, THREE.Node>();
  /** The records of bridge variables, and the TSL values that are assigned to them */
  readonly #bridges = new Map<DeclarationRecord, TSLAccessor<d.AnyWgslData, THREE.Node>>();

  constructor(webgl: boolean) {
    // A new object for each linker: GLSL options carry state of their own
    const options = () => ({
      reservedNames: threeNames,
      ...(webgl && glLinkOptions()),
    });
    this.linker = unstable_linker(options());
    this.analysis = unstable_linker(options());
  }

  include(record: DeclarationRecord, builder: THREE.NodeBuilder): THREE.Node {
    let node = this.#includes.get(record);
    if (!node) {
      if (!isWebGL(builder)) {
        for (const directive of recordDirectives(this.linker, record)) {
          installDirective(builder as WGSLBuilder, directive);
        }
      }
      node = TSL.code(
        record.code,
        record.deps.map((dep) => this.include(dep, builder)),
      );
      this.#includes.set(record, node);
    }
    return node;
  }

  addBridge(accessor: TSLAccessor<d.AnyWgslData, THREE.Node>, variable: TgpuVar<'private'>) {
    // Described while the function that reads the variable is being generated. This commits
    // first, and the function's record gets the variable as a dependency.
    const record = this.linker.describe([variable]).entry;
    if (record) this.#bridges.set(record, accessor);
  }

  /** The bridge variables `roots` read, directly or through their dependencies */
  bridgesOf(roots: readonly DeclarationRecord[]) {
    const bridges: [DeclarationRecord, TSLAccessor<d.AnyWgslData, THREE.Node>][] = [];
    const seen = new Set<DeclarationRecord>();
    const stack = [...roots];
    while (stack.length > 0) {
      const record = stack.pop() as DeclarationRecord;
      if (seen.has(record)) continue;
      seen.add(record);
      const accessor = this.#bridges.get(record);
      if (accessor) bridges.push([record, accessor]);
      stack.push(...record.deps);
    }
    return bridges;
  }
}

// Three only exposes enableDirective. Its getDirectives is the insertion point
// before structs and uniforms, where requires and diagnostic must also go.
interface WGSLBuilder extends THREE.NodeBuilder {
  enableDirective(extension: string): void;
  getDirectives(stage: ShaderStage): string;
}

const extraDirectives = new WeakMap<WGSLBuilder, Map<ShaderStage, Map<string, string>>>();

function installDirective(
  builder: WGSLBuilder,
  { extension, key, rule }: ReturnType<typeof recordDirectives>[number],
) {
  if (extension) {
    builder.enableDirective(extension);
    return;
  }
  let stages = extraDirectives.get(builder);
  if (!stages) {
    stages = new Map();
    extraDirectives.set(builder, stages);
    const byStage = stages;
    const original = builder.getDirectives.bind(builder);
    builder.getDirectives = (stage) => {
      const extra = byStage.get(stage);
      const enables = original(stage);
      return extra ? [enables, ...extra.values()].filter(Boolean).join('\n') : enables;
    };
  }
  let directives = stages.get(builder.shaderStage);
  if (!directives) {
    directives = new Map();
    stages.set(builder.shaderStage, directives);
  }
  if (rule && directives.has(rule) && directives.get(rule) !== key) {
    throw new Error(`Conflicting severities for diagnostic rule '${rule}' in one shader stage.`);
  }
  directives.set(rule ?? key, key);
}

const catalogues = new WeakMap<THREE.NodeBuilder, Map<ShaderStage, StageCatalogue>>();

function catalogueOf(builder: THREE.NodeBuilder): StageCatalogue {
  let stages = catalogues.get(builder);
  if (!stages) {
    stages = new Map();
    catalogues.set(builder, stages);
  }
  let catalogue = stages.get(builder.shaderStage);
  if (!catalogue) {
    catalogue = new StageCatalogue(isWebGL(builder));
    stages.set(builder.shaderStage, catalogue);
  }
  return catalogue;
}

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
  /** `undefined` while analyzing, which generates code only to reach the TSL values */
  readonly catalogue: StageCatalogue | undefined;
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
    return this.#describe(builder).nodeFunction.type;
  }

  #describe(builder: THREE.NodeBuilder) {
    const nodeData = builder.getDataFromNode(this) as TgpuFnNodeData;
    if (!nodeData.custom) {
      const ctx: TgpuFnNodeContext = {
        builder,
        catalogue: catalogueOf(builder),
        dependencies: [],
      };
      const description = withGeneratingFnNodeCtx(ctx, () =>
        ctx.catalogue?.linker.describe([this.#impl]),
      ) as LinkDescription;
      const entry = description.entry;
      if (!entry) {
        throw new Error('[@typegpu/three] Internal error, the function has no declaration.');
      }
      const code = entry.code;

      nodeData.custom = {
        description,
        entry,
        nodeFunction: builder.parser.parseFunction(
          // TODO: Upstream a fix to Three.js that accepts functions with no return type
          isWebGL(builder) ? code : forceExplicitVoidReturn(code),
        ),
        dependencies: ctx.dependencies,
      };
    }
    return nodeData.custom;
  }

  /**
   * Replicating Three.js `analyze` traversal.
   * Setting `needsInterpolation` flag to true in varying nodes
   */
  analyze(builder: THREE.NodeBuilder, output?: THREE.Node | null) {
    super.analyze(builder, output);

    const nodeData = builder.getDataFromNode(this) as TgpuFnNodeData;
    if (nodeData.tgpuAnalyzed) {
      return;
    }
    nodeData.tgpuAnalyzed = true;
    // Generating the function makes it reach every TSL value it reads. The result is thrown
    // away (the values are placeholders), so it doesn't touch the stage's catalogue.
    const ctx: TgpuFnNodeContext = { builder, catalogue: undefined, dependencies: [] };
    const analysis = catalogueOf(builder).analysis;
    try {
      withGeneratingFnNodeCtx(ctx, () => analysis.describe([this.#impl]));
    } catch (err) {
      // Nothing was committed, and the values that weren't reached still have to be
      nodeData.tgpuAnalyzed = false;
      throw err;
    }
  }

  generate(
    builder: THREE.NodeBuilder,
    output: string | null | undefined,
  ): string | null | undefined {
    const { description, entry, dependencies, nodeFunction } = this.#describe(builder);
    const catalogue = catalogueOf(builder);
    // Bridge variables are found in the declarations the function needs, so a helper that was
    // generated for another node (and reused) still gets its values assigned
    const bridges = catalogue.bridgesOf(description.roots);

    for (const dep of new Set([...dependencies, ...bridges.map(([, accessor]) => accessor)])) {
      TSLAccessor.buildAccessorNode(dep, builder);
    }
    for (const root of description.roots) {
      catalogue.include(root, builder).build(builder);
    }

    for (const [variable, accessor] of bridges) {
      const value = accessor.node.build(builder) as string;
      // @ts-expect-error: it's there
      builder.addLineFlowCode(`${variable.name} = ${value};\n`, this);
    }

    const name = entry.name as string;
    if (output === 'property') {
      return name;
    }
    if (nodeFunction.type === 'void') {
      // A call of a void function is a statement. Like Three's own void expressions, it goes
      // into the flow, or nothing calls it (a stack, for one, drops the snippet of its nodes).
      // @ts-expect-error: it's there
      builder.addLineFlowCode(`${name}()`, this);
      return '';
    }
    return `${name}()`;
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

    if (!ctx.catalogue) {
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
      ctx.catalogue.addBridge(this, this.#var);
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
