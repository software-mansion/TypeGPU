import { buildReader, buildWriter, deserializeDataSchema } from 'typegpu/~internal';
import type {
  ArrayCodecArtifact,
  Artifact,
  CaptureNode,
  ComputePipelineArtifact,
  FunctionArtifact,
  RenderPipelineArtifact,
  ScalarKind,
  SchemaArtifact,
  SurfaceNode,
  TemplateEntries,
} from '../artifact.ts';
import { NodeTypeCatalog as N } from 'tinyest';
import { type Func, JsNodeTypeCatalog as J } from '../ir/nodes.ts';
import { PrunedRoot } from '../runtime/root.ts';
import { printFunction } from '../ir/print.ts';
import { PrecompileError } from './capture.ts';
import { packShaders } from './shaderChunks.ts';

export interface EmitOptions {
  async: boolean;
}

function literal(value: unknown): string {
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

const SCALARS: readonly string[] = ['f32', 'f16', 'u32', 'i32'] satisfies ScalarKind[];

function isScalarKind(key: string): key is ScalarKind {
  return SCALARS.includes(key);
}

function isScalarElement(described: SchemaArtifact): boolean {
  return described.type === 'd' && isScalarKind(described.key);
}

function codec(described: SchemaArtifact): string {
  // Texture schemas carry what creating a view of them needs
  if (described.type === 'sampled-texture' || described.type === 'storage-texture') {
    const format = described.type === 'storage-texture' ? described.format : undefined;
    return `{ size: 0, align: 0, dimension: ${JSON.stringify(described.dimension)}${
      format !== undefined ? `, format: ${JSON.stringify(format)}` : ''
    } }`;
  }
  // Runtime-sized arrays are data, each length read and written per element by the runtime
  if ((described.type === 'array' || described.type === 'disarray') && described.count === 0) {
    const element = described.element as SchemaArtifact;
    const elementCodec = isScalarElement(element)
      ? JSON.stringify((element as { key: string }).key)
      : codec(element);
    return `{ size: 0, align: ${described.align}, runtimeArray: { element: ${elementCodec}, stride: ${described.stride ?? 0} } }`;
  }
  // Fixed-size arrays of scalars are data, read and written by the runtime's array codec
  if (
    described.type === 'array' &&
    described.count > 0 &&
    described.element.type === 'd' &&
    isScalarKind(described.element.key)
  ) {
    const array: ArrayCodecArtifact['array'] = {
      element: described.element.key,
      count: described.count,
      stride: described.stride ?? 0,
    };
    return `{ size: ${described.size}, align: ${described.align}, array: { element: ${JSON.stringify(array.element)}, count: ${array.count}, stride: ${array.stride} } }`;
  }
  const schema = deserializeDataSchema(described);
  let write = 'undefined';
  let read = 'undefined';
  try {
    const full = buildWriter(schema, 'offset', 'value', 0, false);
    const partial = buildWriter(schema, 'offset', 'value', 0, true);
    write = `function (output, offset, value, littleEndian = true, endOffset = output.byteLength) {\nif (offset > 0 || endOffset < output.byteLength) {\n${partial}} else {\n${full}}\n}`;
  } catch {
    // Not every schema can be written by a generated writer (e.g. runtime-sized arrays)
  }
  try {
    read = `function (input, offset, littleEndian = true) {\nreturn ${buildReader(schema, 'offset')};\n}`;
  } catch {
    // Same as above
  }
  const isU16 =
    described.type === 'array' && described.element.type === 'd' && described.element.key === 'u16';
  return `{ size: ${described.size}, align: ${described.align}, write: ${write}, read: ${read}${isU16 ? ', u16: true' : ''} }`;
}

function runtimePipeline({
  immediate: _immediate,
  logs: _logs,
  targetKeys: _targetKeys,
  ...rest
}: ComputePipelineArtifact & Partial<RenderPipelineArtifact>): object {
  return rest;
}

/** An import of something runtime functions call, which stays an import */
export interface KeptImport {
  local: string;
  source: string;
  name: string;
}

export function emit(artifact: Artifact, options: EmitOptions): string {
  return emitWithImports(artifact, options).code;
}

/** Objects in the tables, which functions refer to by a variable instead of looking them up on each call */
const RESOURCES: readonly string[] = [
  'schema',
  'arrayOf',
  'buffer',
  'sampler',
  'layout',
  'bindGroup',
  'vertexLayout',
  'computePipeline',
  'guardedPipeline',
  'renderPipeline',
  'texture',
  'textureView',
  'vector',
  'typedArray',
  'object',
  'array',
  'map',
  'set',
] satisfies SurfaceNode['kind'][];

function hash(text: string): string {
  let value = 5381;
  for (let i = 0; i < text.length; i++) {
    value = ((value * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return value.toString(36);
}

/** Reports members of the root that the pruned one doesn't have, instead of leaving it for runtime */
function checkRootUse(ir: unknown, captures: Record<string, CaptureNode>, location: string): void {
  if (!Array.isArray(ir)) {
    if (typeof ir === 'object' && ir !== null) {
      Object.values(ir).forEach((item) => checkRootUse(item, captures, location));
    }
    return;
  }
  const [type, object, member] = ir as [unknown, unknown, unknown];
  if (
    type === N.memberAccess &&
    Array.isArray(object) &&
    object[0] === J.captured &&
    captures[object[1] as string]?.kind === 'root' &&
    !((member as string) in PrunedRoot.prototype) &&
    member !== 'device'
  ) {
    throw new PrecompileError(
      `${location}: root.${String(member)} isn't available at runtime. Call it outside of the runtime function.`,
    );
  }
  ir.forEach((item) => checkRootUse(item, captures, location));
}

/** The ids of matching items of a table */
const where = <T>(table: readonly T[] | undefined, test: (item: T) => boolean) =>
  (table ?? []).flatMap((item, id) => (test(item) ? [id] : []));

/** Everything that refers to buffers and textures of a template, directly or not */
function templateEntries(
  artifact: Artifact,
  { buffers, textures }: NonNullable<FunctionArtifact['template']>,
): TemplateEntries {
  const textureView = where(artifact.textureViews, ({ texture }) => textures.includes(texture));
  const bindGroup = where(artifact.bindGroups, ({ entries }) =>
    entries.some(
      (ref) =>
        ref !== null &&
        ('buffer' in ref
          ? buffers.includes(ref.buffer)
          : 'textureView' in ref && textureView.includes(ref.textureView)),
    ),
  );
  const isBound = ({ groups }: Pick<ComputePipelineArtifact, 'groups'>) =>
    groups.some((group) => group?.bindGroup !== undefined && bindGroup.includes(group.bindGroup));
  const compute = where(artifact.computePipelines, isBound);
  return {
    buffer: buffers,
    binding: buffers,
    texture: textures,
    textureView,
    bindGroup,
    compute,
    guarded: where(
      artifact.guardedPipelines,
      ({ pipeline, sizeBuffer }) => compute.includes(pipeline) || buffers.includes(sizeBuffer),
    ),
    render: where(
      artifact.renderPipelines,
      (pipeline) =>
        isBound(pipeline) || pipeline.vertexBuffers.some(([, buffer]) => buffers.includes(buffer)),
    ),
  };
}

export function emitWithImports(
  artifact: Artifact,
  options: EmitOptions,
): { code: string; imports: KeptImport[] } {
  const codecIds = new Map<number, number>();
  const codecOf = (schema: number) => {
    let id = codecIds.get(schema);
    if (id === undefined) {
      id = codecIds.size;
      codecIds.set(schema, id);
    }
    return id;
  };
  const buffers = artifact.buffers.map((buffer) =>
    buffer.codec === undefined ? buffer : { ...buffer, codec: codecOf(buffer.codec) },
  );

  const rejectImmediate = (pipeline: { immediate?: unknown } | undefined, path: string) => {
    if (pipeline?.immediate) {
      throw new PrecompileError(`${path}: immediates are not supported yet.`);
    }
  };

  const { functions = [], cells = [], heap = [], inits = [] } = artifact;
  const imports = new Map<string, KeptImport>();
  /** Heap objects in the order they can be created in */
  const heapCode: string[] = [];
  const heapState = new Map<number, 'pending' | 'done'>();
  /** Assignments that close cycles between heap objects */
  const patches: string[] = [];

  const heapObject = (id: number, path: string): boolean => {
    const state = heapState.get(id);
    if (state) {
      return state === 'done';
    }
    heapState.set(id, 'pending');
    const node = heap[id] as SurfaceNode;
    // References back to objects that are being created are filled in once every object exists
    const describe = (item: SurfaceNode, at: string): string => {
      if (item.kind === 'heap') {
        if (heapObject(item.id, path)) {
          return `__h${item.id}`;
        }
        patches.push(`__h${id}${at} = __h${item.id};`);
        return 'undefined';
      }
      if (item.kind === 'object') {
        return `{ ${Object.entries(item.entries)
          .map(([key, value]) => {
            const name = JSON.stringify(key);
            return `${name}: ${describe(value, `${at}[${name}]`)}`;
          })
          .join(', ')} }`;
      }
      if (item.kind === 'array') {
        return `[${item.items.map((value, idx) => describe(value, `${at}[${idx}]`)).join(', ')}]`;
      }
      return expression(item, path);
    };
    const code = describe(node, '');
    heapCode.push(`const __h${id} = ${code};`);
    heapState.set(id, 'done');
    return true;
  };

  const expression = (node: SurfaceNode, path: string): string => {
    switch (node.kind) {
      case 'root':
        return 'c.root';
      case 'function':
        return `__f${node.id}`;
      case 'heap':
        if (!heapObject(node.id, path)) {
          throw new PrecompileError(
            `${path}: objects that contain themselves are not supported here.`,
          );
        }
        return `__h${node.id}`;
      case 'texture':
        return `c.texture(${node.id})`;
      case 'textureView':
        return `c.textureView(${node.id})`;
      case 'vector':
        return `c.vector(${JSON.stringify(node.type)}, ${JSON.stringify(node.values)})`;
      case 'map':
        return `new Map([${node.entries
          .map(([key, item]) => `[${expression(key, path)}, ${expression(item, path)}]`)
          .join(', ')}])`;
      case 'set':
        return `new Set([${node.items.map((item) => expression(item, path)).join(', ')}])`;
      case 'object':
        return `{ ${Object.entries(node.entries)
          .map(([key, item]) => `${JSON.stringify(key)}: ${expression(item, `${path}.${key}`)}`)
          .join(', ')} }`;
      case 'array':
        return `[${node.items.map((item, idx) => expression(item, `${path}[${idx}]`)).join(', ')}]`;
      case 'value':
        return literal(node.value);
      case 'number':
        return node.value;
      case 'undefined':
        return 'undefined';
      case 'bigint':
        return `${node.value}n`;
      case 'typedArray':
        return `new ${node.type}(${JSON.stringify(node.values)})`;
      case 'schema':
        return `c.codec(${codecOf(node.id)})`;
      case 'arrayOf':
        return `c.arrayOf(${codecOf(node.id)})`;
      case 'buffer':
        return `c.${node.binding ? 'binding' : 'buffer'}(${node.id})`;
      case 'sampler':
        return `c.sampler(${node.id})`;
      case 'layout':
        return `c.layout(${node.id})`;
      case 'bindGroup':
        return `c.bindGroup(${node.id})`;
      case 'vertexLayout':
        return `c.vertexLayout(${node.id})`;
      case 'computePipeline':
        rejectImmediate(artifact.computePipelines[node.id], path);
        return `c.compute(${node.id})`;
      case 'guardedPipeline':
        rejectImmediate(
          artifact.computePipelines[artifact.guardedPipelines[node.id]?.pipeline ?? -1],
          path,
        );
        return `c.guarded(${node.id})`;
      case 'renderPipeline':
        rejectImmediate(artifact.renderPipelines[node.id], path);
        return `c.render(${node.id})`;
    }
  };
  const resources = new Map<string, string>();
  const captured = (node: CaptureNode, path: string): string => {
    if (node.kind === 'cell') {
      return `__v${node.id}`;
    }
    if (node.kind === 'import') {
      const local = `__tgpuImport_${hash(`${node.source}:${node.name}`)}`;
      imports.set(local, { local, source: node.source, name: node.name });
      return local;
    }
    if (node.kind === 'root') {
      return 'c.root';
    }
    if (!RESOURCES.includes(node.kind)) {
      const text = expression(node, path);
      return text.startsWith('-') ? `(${text})` : text;
    }
    let code: string;
    if (node.kind === 'schema') {
      const described = artifact.schemas[node.id] as SchemaArtifact;
      const key = described.type === 'd' ? described.key : described.type;
      code = `c.schema(${codecOf(node.id)}, ${JSON.stringify(key)})`;
    } else {
      code = expression(node, path);
    }
    // Objects in the tables are the same one each time, while others belong to the one function
    const unique = 'id' in node ? code : `${resources.size}:${code}`;
    const name = resources.get(unique) ?? `__r${resources.size}`;
    resources.set(unique, name);
    return name;
  };

  const functionCode = functions.map(({ ir, captures, location, template }, id) => {
    const entries = template && templateEntries(artifact, template);
    let usesTemplate = false;
    const names = new Map(
      Object.entries(captures).map(([name, node]) => {
        const path = `${location}: '${name}'`;
        const getter = /^c(\.(\w+)\((\d+)\))$/.exec(
          entries && 'id' in node && RESOURCES.includes(node.kind)
            ? expression(node as SurfaceNode, path)
            : '',
        );
        const [, access, kind, entry] = getter ?? [];
        if (entries?.[kind as keyof TemplateEntries]?.includes(Number(entry))) {
          usesTemplate = true;
          return [name, `__own${access}`];
        }
        return [name, captured(node, path)];
      }),
    );
    checkRootUse(ir, captures, location);
    const code = printFunction(ir as Func, (name) => names.get(name) ?? name);
    return `const __f${id} = ${
      usesTemplate
        ? code.replace('{\n', `{\nconst __own = c.fork(${JSON.stringify(entries)});\n`)
        : code
    };`;
  });
  const cellCode = cells.map(
    (cell, id) =>
      `${cell.mutable ? 'let' : 'const'} __v${id} = ${expression(cell.value, cell.name)};`,
  );
  const surface = expression(artifact.surface, 'result');
  const setup = [
    ...functionCode,
    ...heapCode,
    ...patches,
    ...Array.from(resources, ([key, name]) => `const ${name} = ${key.replace(/^\d+:/, '')};`),
    ...cellCode,
    ...inits.map((id) => `__f${id}();`),
  ];
  const value = setup.length > 0 ? `{\n${setup.join('\n')}\nreturn ${surface};\n}` : `(${surface})`;

  const codecs = [...codecIds.keys()].map((id) => codec(artifact.schemas[id] as SchemaArtifact));
  const tables = `{
  codecs: [${codecs.join(',\n')}],
  shaders: ${JSON.stringify(packShaders(artifact.shaders))},
  buffers: ${JSON.stringify(buffers)},
  samplers: ${JSON.stringify(artifact.samplers)},
  layouts: ${JSON.stringify(artifact.layouts.map(({ keys, entries }) => ({ keys, entries })))},
  bindGroups: ${JSON.stringify(artifact.bindGroups)},
  vertexLayouts: ${JSON.stringify(
    artifact.vertexLayouts.map(({ arrayStride, stepMode }) => ({ arrayStride, stepMode })),
  )},
  computePipelines: ${JSON.stringify(artifact.computePipelines.map(runtimePipeline))},
  guardedPipelines: ${JSON.stringify(artifact.guardedPipelines)},
  renderPipelines: ${JSON.stringify(artifact.renderPipelines.map(runtimePipeline))},${
    artifact.textures
      ? `\n  textures: ${JSON.stringify(artifact.textures)},\n  textureViews: ${JSON.stringify(artifact.textureViews ?? [])},`
      : ''
  }
}`;
  return {
    code: `__tgpuPruneAttach(${tables}, (c) => ${value}, ${options.async})`,
    imports: [...imports.values()],
  };
}
