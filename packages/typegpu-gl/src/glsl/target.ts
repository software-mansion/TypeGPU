import {
  flattenWith,
  isGlobalDecl,
  lowerEntryIo,
  lowerRaw,
  pairTextureSamplers,
  removePointers,
  Rewriter,
  wgsir as ir,
  type FlattenedDeclaration,
  type FlattenResult,
  type FlattenState,
  type IoVariable,
  type PrintContext,
  type SamplerPairs,
  type Target,
} from 'typegpu/~internal';
import { flipOf, helperParts, lowerGlslBuiltins } from './lower.ts';
import { glslPrinter, ioDeclaration, type GlslModuleInfo, type GlslStage } from './printer.ts';

/** Kept in the flatten state, so that a linker's requests share it and a failed one drops it */
const PAIRS = Symbol('glslSamplerPairs');
/**
 * What earlier flattenings into the same state lowered each replaced declaration to. A later
 * request that reaches the declaration again gets the copy that was printed already, not a new
 * one under a new name.
 */
const LOWERED = Symbol('glslLowered');

type Copies = ReadonlyMap<ir.RootNode, ir.RootNode>;

function track(origins: Map<ir.RootNode, ir.RootNode>, copies: Copies) {
  for (const [from, to] of copies) {
    origins.set(to, origins.get(from) ?? from);
  }
}

const vec4f: ir.VectorTypeNode = [ir.vec4Kind, ir.f32];

function external(type: ir.TypeNode, name: string): ir.ExternalValueNode {
  return [ir.externalValueKind, type, name];
}

function toUint(value: ir.ExprNode): ir.ExprNode {
  return [ir.constructKind, ir.u32, [value]];
}

/** GLSL's variables for WGSL's builtin inputs and outputs */
function builtin(name: string, stage: string, direction: 'in' | 'out'): ir.ExprNode {
  switch (`${stage} ${direction} ${name}`) {
    case 'vertex in vertex_index':
      return toUint(external(ir.i32, 'gl_VertexID'));
    case 'vertex in instance_index':
      return toUint(external(ir.i32, 'gl_InstanceID'));
    case 'vertex out position':
      return external(vec4f, 'gl_Position');
    case 'fragment in position':
      return external(vec4f, 'gl_FragCoord');
    case 'fragment in front_facing':
      return external(ir.bool, 'gl_FrontFacing');
    case 'fragment in sample_index':
      return toUint(external(ir.i32, 'gl_SampleID'));
    case 'fragment in sample_mask':
      return toUint([
        ir.indexKind,
        ir.i32,
        external([ir.arrayKind, ir.i32, 1], 'gl_SampleMaskIn'),
        [ir.literalKind, ir.i32, 0],
      ]);
    case 'fragment out frag_depth':
      return external(ir.f32, 'gl_FragDepth');
  }
  throw new Error(
    `Unsupported builtin for ${stage} shader: ${name}${direction === 'out' ? ' (as an output)' : ''}`,
  );
}

const ioHints: Record<string, string> = {
  'vertex in': '_in_',
  'vertex out': 'vary_',
  'fragment in': 'vary_',
};

/** What lowering a module for GLSL produced */
export interface LoweredGlsl {
  readonly module: ir.Module;
  readonly info: GlslModuleInfo;
  readonly pairs: SamplerPairs;
  /**
   * The declaration of `module` each lowered declaration was made from, for the ones the passes
   * replaced (raw WGSL parsed into a declaration included)
   */
  readonly origins: ReadonlyMap<ir.RootNode, ir.RootNode>;
}

/**
 * The passes, in order: raw WGSL parsed into nodes, entry-point inputs and outputs into
 * variables, samplers paired with their textures, pointers removed (all shared with other targets),
 * then the GLSL-only lowerings.
 */
export function lowerForGlsl(
  module: ir.Module,
  previousPairs?: SamplerPairs,
  earlier?: Copies,
): LoweredGlsl {
  const origins = new Map<ir.RootNode, ir.RootNode>();
  const parsed = lowerRaw(module, undefined, origins);
  const io = lowerEntryIo(parsed, {
    builtin: (name, stage, direction) => builtin(name, stage, direction),
    hint: (entryIo, stage, direction) => {
      const name = entryIo.member ?? entryIo.param?.[2];
      if (stage === 'fragment' && direction === 'out') {
        return entryIo.member === undefined ? '_fragColor' : `vary_${name}`;
      }
      return name === undefined ? undefined : `${ioHints[`${stage} ${direction}`] ?? ''}${name}`;
    },
  });
  const paired = pairTextureSamplers(io.module, previousPairs);
  const direct = removePointers(paired.module);
  const builtins = lowerGlslBuiltins(direct.module);
  track(origins, io.copies);
  track(origins, paired.copies);
  track(origins, direct.copies);
  track(origins, builtins.copies);
  let lowered = builtins.module;
  if (earlier !== undefined && earlier.size > 0) {
    const reuse = new Rewriter({
      pre(node) {
        if (!isGlobalDecl(node)) return undefined;
        const before = earlier.get(origins.get(node) ?? node);
        return before !== undefined && before !== node ? before : undefined;
      },
    });
    lowered = reuse.module(lowered);
    track(origins, reuse.declarations());
  }
  const rawNames = new Map(lowered.rawNames);
  for (const parts of helperParts) rawNames.set(parts, new Set());
  // The passes after `lowerEntryIo` copy the entry functions they change, so they're found again
  const entries = new Map<ir.FnDecl, string>();
  for (const root of lowered.roots) {
    const stage = root[0] === ir.fnKind ? root[5].find(ir.isStageAttribute) : undefined;
    if (stage !== undefined) {
      entries.set(
        root as ir.FnDecl,
        stage === ir.vertex ? 'vertex' : stage === ir.fragment ? 'fragment' : 'compute',
      );
    }
  }
  return {
    module: { ...lowered, rawNames },
    info: { entries, io: io.variables, byReference: direct.byReference },
    pairs: paired.pairs,
    origins,
  };
}

/** The declarations each stage needs: what its entry function reaches, and what no entry reaches */
function stageDeclarations(
  declarations: readonly FlattenedDeclaration[],
  info: GlslModuleInfo,
  stage: GlslStage,
): FlattenedDeclaration[] {
  const deps = new Map(declarations.map((d) => [d.node, d.deps]));
  const reach = (from: ir.RootNode, into: Set<ir.RootNode>) => {
    const stack = [from];
    while (stack.length > 0) {
      const node = stack.pop() as ir.RootNode;
      if (into.has(node)) continue;
      into.add(node);
      stack.push(...(deps.get(node) ?? []));
    }
  };
  const own = new Set<ir.RootNode>();
  const others = new Set<ir.RootNode>();
  for (const [fn, fnStage] of info.entries) {
    reach(fn, fnStage === stage ? own : others);
  }
  return declarations.filter((d) => own.has(d.node) || !others.has(d.node));
}

/** Declarations joined like the shared flattener does, without directives (GLSL has none) */
function join(declarations: readonly FlattenedDeclaration[]): string {
  return declarations.map((d) => d.code).join('\n\n');
}

/** A program flattened once for both stages: same names in both, each stage with what it needs */
export interface GlslProgram {
  readonly vertex: string;
  readonly fragment: string;
  /** Names of the module-scope declarations of both stages */
  readonly names: ReadonlyMap<ir.RootNode, string>;
  /** Which sampler each texture is sampled with */
  readonly pairs: SamplerPairs;
  /** Whether a varying is flat (WebGL picks the provoking vertex differently than WebGPU) */
  readonly hasFlatVaryings: boolean;
}

function flattenProgram(module: ir.Module, state: FlattenState) {
  const previous = state.getData(PAIRS) as SamplerPairs | undefined;
  const earlier = state.getData(LOWERED) as Copies | undefined;
  const lowered = lowerForGlsl(module, previous, earlier);
  const result = flattenWith(glslPrinter(lowered.info), lowered.module, state);
  // Only after the flattening committed: a request that throws records nothing
  if (lowered.pairs !== previous) {
    state.setData(PAIRS, lowered.pairs);
  }
  let printed: Map<ir.RootNode, ir.RootNode> | undefined;
  for (const { node } of result.declarations) {
    const origin = lowered.origins.get(node);
    if (origin !== undefined) {
      printed ??= new Map(earlier);
      printed.set(origin, node);
    }
  }
  if (printed !== undefined) {
    state.setData(LOWERED, printed);
  }
  return { lowered, result };
}

/** Declarations under the nodes of the module the target was given, as a linker records them */
function reported(result: FlattenResult, origins: ReadonlyMap<ir.RootNode, ir.RootNode>) {
  if (origins.size === 0) {
    return result;
  }
  const back = (node: ir.RootNode) => origins.get(node) ?? node;
  return {
    ...result,
    declarations: result.declarations.map(
      (d): FlattenedDeclaration => ({ ...d, node: back(d.node), deps: d.deps.map(back) }),
    ),
  };
}

/**
 * One stage's declarations, with the declarations of its input and output variables printed for
 * that stage (a varying is `out` in one and `in` in the other).
 */
function stageResult(
  declarations: readonly FlattenedDeclaration[],
  info: GlslModuleInfo,
  stage: GlslStage,
  module: ir.Module,
): FlattenResult {
  const selected = stageDeclarations(declarations, info, stage).map((d): FlattenedDeclaration => {
    const variable = info.io.get(d.node as ir.GlobalVarDecl);
    return variable && d.name !== undefined
      ? { ...d, code: ioDeclaration(variable, d.name, stage, typeContext(module, d.node)) }
      : d;
  });
  return { code: join(selected), directives: [], declarations: selected };
}

/** IO variables are scalars and vectors, so spelling their type needs no names */
function typeContext(module: ir.Module, decl: ir.RootNode): PrintContext {
  return {
    module,
    decl,
    name: () => {
      throw new Error('Internal error: an input or output variable of a struct type');
    },
    bindingIndex: () => 0,
  };
}

function isVarying(variable: IoVariable): boolean {
  return variable.output === 'vertex' || variable.input === 'fragment';
}

export function createGlslProgram(module: ir.Module, state: FlattenState): GlslProgram {
  const { lowered, result } = flattenProgram(module, state);
  const names = new Map<ir.RootNode, string>();
  for (const d of result.declarations) {
    if (d.name !== undefined) names.set(d.node, d.name);
  }
  let hasFlatVaryings = false;
  for (const variable of lowered.info.io.values()) {
    if (
      isVarying(variable) &&
      variable.attributes.some(
        (a) => typeof a === 'object' && a[0] === ir.interpolateKind && a[1] === 'flat',
      )
    ) {
      hasFlatVaryings = true;
    }
  }
  return {
    vertex: stageResult(result.declarations, lowered.info, 'vertex', lowered.module).code,
    fragment: stageResult(result.declarations, lowered.info, 'fragment', lowered.module).code,
    names,
    pairs: lowered.pairs,
    hasFlatVaryings,
  };
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * A GLSL ES 3.00 target. Without a stage, it prints the whole module (one entry function at
 * most, as `main`). With a stage, it flattens every entry function of the module at once, so that
 * both stages agree on names, and prints what that stage needs.
 */
export function glslTarget(stage?: GlslStage): Target {
  return {
    languageKey: 'glsl',
    flatten(module, state) {
      const { lowered, result } = flattenProgram(module, state);
      if (stage === undefined) {
        if (lowered.info.entries.size > 1) {
          throw new Error(
            'A GLSL source has one entry function. Use dualGlOptions() to generate a vertex and a fragment stage.',
          );
        }
        const [entryStage] = lowered.info.entries.values();
        return reported(
          entryStage === 'vertex' || entryStage === 'fragment'
            ? stageResult(result.declarations, lowered.info, entryStage, lowered.module)
            : {
                code: join(result.declarations),
                directives: [],
                declarations: result.declarations,
              },
          lowered.origins,
        );
      }
      return reported(
        stageResult(result.declarations, lowered.info, stage, lowered.module),
        lowered.origins,
      );
    },
  };
}

/** A target that keeps the program of its last flattening, for the WebGL root */
export function glslProgramTarget(): Target & { readonly program: GlslProgram } {
  let program: GlslProgram | undefined;
  return {
    languageKey: 'glsl',
    flatten(module, state) {
      program = createGlslProgram(module, state);
      return { code: program.vertex, directives: [], declarations: [] };
    },
    get program() {
      if (!program) throw new Error('Internal error: no GLSL program was flattened');
      return program;
    },
  };
}

export { flipOf };
