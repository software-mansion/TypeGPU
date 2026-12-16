import {
  createFlattenState,
  wgsir,
  type FlattenResult,
  type FlattenState,
  type ShaderTarget,
} from 'typegpu/~internal';
import {
  GlslFlattener,
  Helper,
  unsupported,
  type Output,
  type TextureInfo,
  type UniformInfo,
} from './flattener.ts';
import { analyzeMapKernel, lowerMapKernel, type MapKernel } from './mapKernel.ts';
import { DATA_TEXTURE_WIDTH } from './helper.ts';
import {
  lowerReadonlyStorage,
  type ArrayLengthInfo,
  type DataTextureInfo,
} from './storageTextures.ts';

/** Prepended to both stages. Precision of samplers is spelled out where they're declared. */
export const GLSL_HEADER = `#version 300 es
precision highp float;
precision highp int;

`;

export interface GlslStages {
  /** The complete vertex shader, if the module has a vertex entry function */
  readonly vertex: string | undefined;
  /** The complete fragment shader, if the module has a fragment entry function */
  readonly fragment: string | undefined;
  readonly manifest: GlslManifest;
}

/** Everything a WebGL root needs to know to bind resources to a program made of the stages */
export interface GlslManifest {
  readonly uniforms: readonly UniformInfo[];
  /** Texture uniforms, with the samplers they're sampled with */
  readonly textures: readonly TextureInfo[];
  readonly vertexInputs: readonly StageIO[];
  readonly fragmentOutputs: readonly StageIO[];
  /** Whether a varying is `flat`, which takes the value of the provoking vertex */
  readonly hasFlatVaryings: boolean;
  /**
   * A `float` uniform for the height of the render target, which the fragment stage needs to
   * turn `gl_FragCoord` (bottom-up) into WGSL's `position` (top-down)
   */
  readonly targetHeightName?: string | undefined;
  /**
   * A `uint` uniform added to `gl_InstanceID` for the `instance_index` builtin, which WebGPU
   * counts from the first instance of a draw, and WebGL 2 from 0
   */
  readonly instanceBaseName?: string | undefined;
  /**
   * An `int` uniform added to `gl_VertexID` for the `vertex_index` builtin, which WebGPU offsets
   * by the base vertex of an indexed draw, and WebGL 2 doesn't
   */
  readonly vertexBaseName?: string | undefined;
  /** Read-only storage buffers, read through textures (see `storageTextures.ts`) */
  readonly dataTextures: readonly DataTextureInfo[];
  /** Uniforms that hold the length of runtime-sized arrays in read-only storage buffers */
  readonly arrayLengths: readonly ArrayLengthInfo[];
}

export interface StageIO {
  readonly location: number;
  readonly name: string;
  readonly type: wgsir.TypeNode;
  /**
   * The member of the entry function's input or output struct, which is also the key of the
   * vertex attribute in `attribs: { [key]: ... }`, or of the color attachment in
   * `withColorAttachment({ [key]: ... })`. Absent for a single value.
   */
  readonly key?: string | undefined;
}

/**
 * Flattens a module into GLSL as a stage-less collection of declarations, for `tgpu.resolve`.
 * Entry functions are flattened like any other function.
 */
export const glslTarget: ShaderTarget = {
  languageKey: 'glsl',
  flatten(input: wgsir.Module, state: FlattenState): FlattenResult {
    const { module } = lowerReadonlyStorage(
      input,
      state.record && (state.targetData ??= new Map()),
    );
    const fl = new GlslFlattener(state);
    return fl.run(() => {
      const output = fl.beginOutput();
      const rootDeps = state.record && fl.trackRoots();
      for (const root of module.roots) {
        fl.nameOf(root);
      }
      // Like in WGSL, the template follows the declarations as is, and brings its own whitespace
      const template = module.template ? fl.raw(module.template) : '';
      state.record?.(undefined, { name: undefined, code: template }, rootDeps ?? []);
      return {
        code: output.declarations.map((decl) => decl.code).join('\n\n') + template,
        declarations: output.declarations,
      };
    });
  },
};

/**
 * Flattens the vertex and the fragment entry function of a module into a pair of shaders that
 * link together. Both stages are named in one pass, so they agree on the names of everything they
 * share, and each stage only contains what its entry function reaches.
 *
 * The entry functions themselves are flattened as ordinary functions, and called from a `main()`
 * that reads the stage's inputs, and writes its outputs. Varyings are matched by location, so the
 * stages agree on them by construction.
 */
export function flattenGlslStages(
  input: wgsir.Module,
  state: FlattenState = createFlattenState('strict'),
): GlslStages {
  const { module, dataTextures, arrayLengths } = lowerReadonlyStorage(input);
  // `main` is the entry point of GLSL, and belongs to the function written below
  const fl = new GlslFlattener(state, ['main']);
  return fl.run(() => {
    const lowering = new StageLowering(fl);

    let vertex: string | undefined;
    let fragment: string | undefined;
    for (const root of module.roots) {
      // Entry functions written in WGSL are only recognizable once parsed
      const fn = root[0] === wgsir.rawDeclKind ? fl.lowerDecl(root) : root;
      if (fn[0] !== wgsir.fnKind) {
        continue;
      }
      if (fn[5].includes(wgsir.vertex)) {
        vertex = lowering.stage(root, fn, 'vertex');
      } else if (fn[5].includes(wgsir.fragment)) {
        fragment = lowering.stage(root, fn, 'fragment');
      } else if (fn[5].includes(wgsir.compute)) {
        unsupported(
          'compute shaders in render pipelines',
          'WebGL 2 only has vertex and fragment shaders, map-style compute pipelines are run separately',
        );
      }
    }

    return {
      vertex,
      fragment,
      manifest: {
        uniforms: fl.uniforms,
        textures: [...fl.textures.values()],
        vertexInputs: lowering.vertexInputs,
        fragmentOutputs: lowering.fragmentOutputs,
        hasFlatVaryings: lowering.hasFlatVaryings,
        targetHeightName: lowering.targetHeightName,
        instanceBaseName: lowering.instanceBaseName,
        vertexBaseName: lowering.vertexBaseName,
        dataTextures,
        arrayLengths,
      },
    };
  });
}

type Stage = 'vertex' | 'fragment';

function attributeOf<K extends number>(
  attributes: readonly wgsir.AttributeNode[],
  kind: K,
): Extract<wgsir.AttributeNode, readonly [K, ...unknown[]]> | undefined {
  return attributes.find((a) => typeof a === 'object' && a[0] === kind) as
    | Extract<wgsir.AttributeNode, readonly [K, ...unknown[]]>
    | undefined;
}

const builtinInputs: Record<Stage, Record<string, string>> = {
  // vertex_index and instance_index are offset by uniforms, see StageLowering.#input
  vertex: {},
  fragment: {
    // position is flipped to be top-down, see StageLowering.#input
    front_facing: 'gl_FrontFacing',
  },
};

/**
 * WebGPU's clip space has depths from 0 to w, and GL's from -w to w. The vertex stage maps one to
 * the other, so depths (and `position.z` in the fragment stage) come out the same as in WebGPU.
 */
function remapDepth(target: string): string {
  return target === 'gl_Position'
    ? '  gl_Position.z = ((2.0 * gl_Position.z) - gl_Position.w);\n'
    : '';
}

const builtinOutputs: Record<Stage, Record<string, string>> = {
  vertex: { position: 'gl_Position' },
  fragment: { frag_depth: 'gl_FragDepth' },
};

class StageLowering {
  readonly vertexInputs: StageIO[] = [];
  readonly fragmentOutputs: StageIO[] = [];
  hasFlatVaryings = false;
  targetHeightName: string | undefined;
  instanceBaseName: string | undefined;
  vertexBaseName: string | undefined;

  readonly #fl: GlslFlattener;
  /**
   * Varyings by location, the same in both stages. The qualifiers are decided by the stage that
   * declares the varying first (the vertex stage), so a fragment input that leaves out
   * `d.interpolate` still matches.
   */
  readonly #varyings = new Map<number, { name: string; qualifier: string }>();

  constructor(fl: GlslFlattener) {
    this.#fl = fl;
  }

  /** `root` is the entry function as found in the module, and `entry` its parsed form */
  stage(root: wgsir.GlobalDecl, entry: wgsir.FnDecl, stage: Stage): string {
    const fl = this.#fl;
    const output = fl.beginOutput();
    const entryName = fl.nameOf(root);

    const main = new Helper(
      'main',
      () =>
        fl.inFunction(() => {
          // Inputs are separate parameters, named after the members of the input struct
          const args = entry[3].map((param) =>
            this.#input(stage, param[1], param[3], param[2], param[2]),
          );
          const call = `${entryName}(${args.join(', ')})`;
          const returnType = entry[1];
          if (returnType === wgsir.voidType) {
            return `void main() {\n  ${call};\n}`;
          }

          const struct =
            typeof returnType === 'object' && returnType[0] === wgsir.structKind
              ? returnType
              : undefined;
          if (struct === undefined) {
            const target = this.#output(stage, returnType, entry[6], 'out', undefined);
            return `void main() {\n  ${target} = ${call};\n${remapDepth(target)}}`;
          }

          const result = fl.freshLocal('result');
          let body = `  ${fl.typeName(returnType)} ${result} = ${call};\n`;
          let remap = '';
          for (const [memberName, type, attributes] of struct[2]) {
            const target = this.#output(stage, type, attributes, memberName, memberName);
            body += `  ${target} = ${result}.${fl.memberName(struct, memberName)};\n`;
            remap += remapDepth(target);
          }
          body += remap;
          return `void main() {\n${body}}`;
        }),
      'main',
    );
    fl.nameOf(main);

    return this.#source(output);
  }

  #source(output: Output): string {
    return `${GLSL_HEADER}${output.declarations.map((decl) => decl.code).join('\n\n')}`;
  }

  /** The value passed to the entry function for one of its parameters */
  #input(
    stage: Stage,
    type: wgsir.TypeNode,
    attributes: readonly wgsir.AttributeNode[],
    hint = 'in',
    key: string | undefined = undefined,
  ): string {
    const fl = this.#fl;
    const builtin = attributeOf(attributes, wgsir.builtinKind);
    if (builtin !== undefined && stage === 'fragment' && builtin[1] === 'position') {
      // GL counts rows from the bottom of the target, WebGPU from the top
      const height = fl.nameOf(
        fl.helper(
          'targetHeight',
          () => new Helper('targetHeight', (name) => `uniform float ${name};`),
        ),
      );
      this.targetHeightName = height;
      return `vec4(gl_FragCoord.x, (${height} - gl_FragCoord.y), gl_FragCoord.zw)`;
    }
    if (builtin !== undefined && stage === 'vertex' && builtin[1] === 'instance_index') {
      // WebGL 2 has no base instance, the root sets the first instance of each draw
      const base = fl.nameOf(
        fl.helper(
          'instanceBase',
          () => new Helper('instanceBase', (name) => `uniform uint ${name};`),
        ),
      );
      this.instanceBaseName = base;
      return `(uint(gl_InstanceID) + ${base})`;
    }
    if (builtin !== undefined && stage === 'vertex' && builtin[1] === 'vertex_index') {
      // `gl_VertexID` is the index read from the index buffer, without the base vertex
      const base = fl.nameOf(
        fl.helper('vertexBase', () => new Helper('vertexBase', (name) => `uniform int ${name};`)),
      );
      this.vertexBaseName = base;
      return `uint((gl_VertexID + ${base}))`;
    }
    if (builtin !== undefined) {
      const input = builtinInputs[stage][builtin[1]];
      if (input === undefined) {
        unsupported(`the '${builtin[1]}' builtin as a ${stage} input`);
      }
      return input;
    }

    const location = attributeOf(attributes, wgsir.locationKind);
    if (location !== undefined) {
      const index = location[1];
      if (stage === 'vertex') {
        const name = fl.reserveGlobal(`_in_${hint}`);
        fl.nameOf(
          new Helper(
            name,
            () => `layout(location=${index}) in ${fl.declarator(type, name)};`,
            name,
          ),
        );
        this.vertexInputs.push({ location: index, name, type, key });
        return name;
      }
      return this.#varying(stage, index, type, attributes, hint);
    }

    // A struct of inputs is put together from its members
    const struct = typeof type === 'object' && type[0] === wgsir.structKind ? type : undefined;
    if (struct === undefined) {
      throw new Error(`Internal error, an entry function input without a location or a builtin.`);
    }
    const members = struct[2].map(([name, memberType, memberAttributes]) =>
      this.#input(stage, memberType, memberAttributes, name, name),
    );
    return `${fl.typeName(type)}(${members.join(', ')})`;
  }

  /** What an output of the entry function is assigned to */
  #output(
    stage: Stage,
    type: wgsir.TypeNode,
    attributes: readonly wgsir.AttributeNode[],
    hint: string,
    key: string | undefined,
  ): string {
    const fl = this.#fl;
    const builtin = attributeOf(attributes, wgsir.builtinKind);
    if (builtin !== undefined) {
      const output = builtinOutputs[stage][builtin[1]];
      if (output === undefined) {
        unsupported(`the '${builtin[1]}' builtin as a ${stage} output`);
      }
      if (output === 'gl_Position' && attributes.includes(wgsir.invariant)) {
        fl.nameOf(
          fl.helper('invariant', () => new Helper('invariant', () => 'invariant gl_Position;', '')),
        );
      }
      return output;
    }

    const location = attributeOf(attributes, wgsir.locationKind);
    if (location === undefined) {
      throw new Error(`Internal error, an entry function output without a location or a builtin.`);
    }
    const index = location[1];
    if (stage === 'vertex') {
      return this.#varying(stage, index, type, attributes, hint);
    }
    const name = fl.reserveGlobal('_fragColor');
    fl.nameOf(
      new Helper(name, () => `layout(location=${index}) out ${fl.declarator(type, name)};`, name),
    );
    this.fragmentOutputs.push({ location: index, name, type, key });
    return name;
  }

  #varying(
    stage: Stage,
    location: number,
    type: wgsir.TypeNode,
    attributes: readonly wgsir.AttributeNode[],
    hint: string,
  ): string {
    const fl = this.#fl;
    let varying = this.#varyings.get(location);
    if (varying === undefined) {
      varying = {
        name: fl.reserveGlobal(`vary_${hint}`),
        qualifier: this.#interpolation(type, attributes),
      };
      this.#varyings.set(location, varying);
    }
    const { name, qualifier } = varying;
    const direction = stage === 'vertex' ? 'out' : 'in';
    fl.nameOf(
      new Helper(name, () => `${qualifier}${direction} ${fl.declarator(type, name)};`, name),
    );
    return name;
  }

  /** Both stages read the qualifiers from their own attributes, WGSL requires them to match */
  #interpolation(type: wgsir.TypeNode, attributes: readonly wgsir.AttributeNode[]): string {
    const interpolate = attributeOf(attributes, wgsir.interpolateKind);
    if (interpolate?.[1] === 'linear') {
      unsupported('linear interpolation', 'GLSL ES 3.00 has no noperspective qualifier');
    }
    const scalar = wgsir.getScalarBasis(type);
    // Integers can't be interpolated, WGSL requires `flat` for them too
    if (interpolate?.[1] === 'flat' || scalar === wgsir.i32 || scalar === wgsir.u32) {
      this.hasFlatVaryings = true;
      return 'flat ';
    }
    if (interpolate?.[2] === 'sample') {
      console.warn(
        "WebGL fallback: 'sample' interpolation sampling isn't supported by WebGL 2, falling back to 'center'.",
      );
    }
    return interpolate?.[2] === 'centroid' ? 'centroid ' : '';
  }
}

export interface GlslMapKernel {
  readonly vertex: string;
  readonly fragment: string;
  readonly manifest: GlslManifest;
  readonly kernel: MapKernel;
  /** Stands for what the written buffer held before the dispatch, see `lowerMapKernel` */
  readonly previous: wgsir.GlobalVarDecl;
  /** The `u32` uniform with the number of invocations */
  readonly invocationCountName: string | undefined;
}

/** A triangle that covers the target, without vertex attributes */
const FULLSCREEN_VERTEX = `${GLSL_HEADER}void main() {
  gl_Position = vec4(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0, 0.0, 1.0);
}`;

/**
 * Flattens a compute entry function that only writes the element of a storage buffer at its own
 * invocation index (see `analyzeMapKernel`) into a fragment pass. Each fragment computes one
 * texel of the written buffer's data texture (16 bytes of it), and writes it to an RGBA32UI
 * target laid out like the data texture, which then becomes the buffer's data texture.
 */
export function flattenGlslMapKernel(
  input: wgsir.Module,
  state: FlattenState = createFlattenState('strict'),
): GlslMapKernel {
  const fl = new GlslFlattener(state, ['main']);
  return fl.run(() => {
    let entry: wgsir.FnDecl | undefined;
    for (const root of input.roots) {
      const fn = root[0] === wgsir.rawDeclKind ? fl.lowerDecl(root) : root;
      if (fn[0] === wgsir.fnKind && fn[5].includes(wgsir.compute)) {
        entry = fn;
      }
    }
    if (entry === undefined) {
      throw new Error('Internal error, a compute pipeline without a compute entry function.');
    }
    const kernel = analyzeMapKernel(entry);
    const lowered = lowerMapKernel(input, kernel);
    const { module, dataTextures, arrayLengths } = lowerReadonlyStorage(lowered.module);

    const output = fl.beginOutput();
    const main = module.roots[0] as wgsir.GlobalDecl;
    const helper = new Helper(
      'main',
      () => {
        const mapMain = fl.nameOf(main);
        const color = fl.reserveGlobal('_texel');
        fl.nameOf(new Helper(color, () => `layout(location=0) out uvec4 ${color};`, color));
        const shift = Math.log2(DATA_TEXTURE_WIDTH);
        return `void main() {\n  ${color} = ${mapMain}(((uint(gl_FragCoord.y) << ${shift}u) + uint(gl_FragCoord.x)));\n}`;
      },
      'main',
    );
    fl.nameOf(helper);
    const invocationCountName = fl.uniforms.find((u) => u.node === lowered.invocationCount)?.name;

    return {
      vertex: FULLSCREEN_VERTEX,
      fragment: `${GLSL_HEADER}${output.declarations.map((decl) => decl.code).join('\n\n')}`,
      manifest: {
        uniforms: fl.uniforms,
        textures: [...fl.textures.values()],
        vertexInputs: [],
        fragmentOutputs: [],
        hasFlatVaryings: false,
        dataTextures,
        arrayLengths,
      },
      kernel,
      previous: lowered.previous,
      invocationCountName,
    };
  });
}
