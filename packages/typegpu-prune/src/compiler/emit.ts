import { buildReader, buildWriter, deserializeDataSchema } from 'typegpu/~internal';
import type {
  ArrayCodecArtifact,
  Artifact,
  CaptureNode,
  ComputePipelineArtifact,
  FunctionArtifact,
  NumberArtifact,
  RenderPipelineArtifact,
  ScalarKind,
  SchemaArtifact,
  SurfaceNode,
  TemplateEntries,
} from '../artifact.ts';
import { NodeTypeCatalog as N } from 'tinyest';
import { type Func, JsNodeTypeCatalog as J } from '../ir/nodes.ts';
import {
  PrunedBindGroup,
  PrunedBuffer,
  PrunedBufferBinding,
  PrunedLayout,
  PrunedRoot,
  PrunedTexture,
  PrunedTextureView,
  PrunedVertexLayout,
} from '../runtime/root.ts';
import {
  PrunedComputePipeline,
  PrunedGuardedComputePipeline,
  PrunedRenderPipeline,
} from '../runtime/pipelines.ts';
import { printFunction } from '../ir/print.ts';
import { PrecompileError } from './capture.ts';
import { packShaders } from './shaderChunks.ts';

export interface EmitOptions {
  async: boolean;
  /** Names that mean something else where the code goes, so globals can't be reached by them */
  reserved?: readonly string[] | undefined;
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

/** `patched` is whether `buffer.patch()` is used, which needs to know where fields are */
function codec(described: SchemaArtifact, patched: boolean): string {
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
      : codec(element, patched);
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
  let fields = '';
  if (patched && described.type === 'struct') {
    const { offsets = [] } = described;
    const each = (described.props as [string, SchemaArtifact][]).map(
      ([key, field], idx) =>
        `${JSON.stringify(key)}: [${offsets[idx]}, ${offsets[idx + 1] ?? described.size}, ${codec(field, patched)}]`,
    );
    fields = `, fields: { ${each.join(', ')} }`;
  }
  return `{ size: ${described.size}, align: ${described.align}, write: ${write}, read: ${read}${isU16 ? ', u16: true' : ''}${fields} }`;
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

/** What pruned resources have, by the kind of what is captured. Schemas have nothing left to read */
const MEMBERS: Partial<
  Record<CaptureNode['kind'] | 'binding', { prototype?: object; fields: string[] }>
> = {
  root: { prototype: PrunedRoot.prototype, fields: ['device'] },
  buffer: { prototype: PrunedBuffer.prototype, fields: ['root', 'dataType'] },
  binding: { prototype: PrunedBufferBinding.prototype, fields: ['buffer'] },
  layout: { prototype: PrunedLayout.prototype, fields: [] },
  vertexLayout: { prototype: PrunedVertexLayout.prototype, fields: ['stride', 'stepMode'] },
  bindGroup: { prototype: PrunedBindGroup.prototype, fields: ['layout'] },
  texture: {
    prototype: PrunedTexture.prototype,
    fields: ['resourceType', 'props', 'usableAsSampled', 'usableAsStorage', 'usableAsRender'],
  },
  textureView: { prototype: PrunedTextureView.prototype, fields: ['resourceType', 'descriptor'] },
  computePipeline: { prototype: PrunedComputePipeline.prototype, fields: [] },
  guardedPipeline: { prototype: PrunedGuardedComputePipeline.prototype, fields: [] },
  renderPipeline: { prototype: PrunedRenderPipeline.prototype, fields: [] },
  schema: { fields: [] },
  arrayOf: { fields: [] },
};

/** Calls `visit` with every node of an IR */
function walk(ir: unknown, visit: (node: readonly unknown[]) => void): void {
  if (Array.isArray(ir)) {
    visit(ir);
    ir.forEach((item) => walk(item, visit));
  } else if (typeof ir === 'object' && ir !== null) {
    Object.values(ir).forEach((item) => walk(item, visit));
  }
}

const capturedName = (node: unknown): string | undefined =>
  Array.isArray(node) && node[0] === J.captured ? (node[1] as string) : undefined;

/** Reports members that what is captured doesn't have once pruned, instead of leaving it for runtime */
function checkMembers({ ir, captures, location }: FunctionArtifact): void {
  walk(ir, (node) => {
    const [object, member] =
      node[0] === N.memberAccess
        ? [node[1], node[2]]
        : node[0] === J.chain && node[1] === 'm'
          ? [node[2], node[4]]
          : [];
    const name = capturedName(object);
    const captured = name !== undefined ? captures[name] : undefined;
    const members =
      captured &&
      MEMBERS[captured.kind === 'buffer' && captured.binding ? 'binding' : captured.kind];
    if (
      members &&
      typeof member === 'string' &&
      !(members.prototype && member in members.prototype) &&
      !members.fields.includes(member)
    ) {
      throw new PrecompileError(
        `${location}: ${name}.${member} isn't available at runtime. ${
          captured?.kind === 'root' ? 'Call' : 'Read'
        } it outside of the runtime function.`,
      );
    }
  });
}

/** Whether calling a schema makes a vector or a scalar */
const isMaker = (schema: SchemaArtifact) =>
  schema.type === 'd' && /^(?:vec\d|[fiu]\d\d$|bool$)/.test(schema.key);

const numbers = (values: readonly NumberArtifact[]) => `[${values.join(', ')}]`;
const items = (nodes: readonly SurfaceNode[], print: (node: SurfaceNode, idx: number) => string) =>
  // A comma after the last element adds nothing, so a hole there needs one more
  `[${nodes.map((node, idx) => (node.kind === 'hole' ? '' : print(node, idx))).join(', ')}${
    nodes.at(-1)?.kind === 'hole' ? ',' : ''
  }]`;
const props = (
  { entries, bare }: SurfaceNode & { kind: 'object' },
  prefix: string,
  print: (node: SurfaceNode, key: string) => string,
) =>
  `{ ${[
    ...(bare ? ['__proto__: null'] : []),
    ...Object.entries(entries).flatMap(([key, item]) => {
      const name = JSON.stringify(key);
      if (item.kind !== 'accessor') {
        return `${name}: ${print(item, key)}`;
      }
      const { get, set } = item;
      return [
        ...(get !== undefined ? [`get ${name}() { return ${prefix}f${get}.call(this); }`] : []),
        ...(set !== undefined
          ? [`set ${name}(value) { ${prefix}f${set}.call(this, value); }`]
          : []),
      ];
    }),
  ].join(', ')} }`;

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
  /** What generated names start with: anything that no function has a name like */
  let prefix = '__';
  const names = JSON.stringify(functions.map(({ ir }) => ir));
  while (new RegExp(`"${prefix}(?:c|own|[fhrsv]\\d+)"`).test(names)) {
    prefix += '_';
  }
  const ctx = functions.length > 0 ? `${prefix}c` : 'c';
  const reserved = new Set(options.reserved);
  const globalName = (name: string) => (reserved.has(name) ? `globalThis.${name}` : name);

  /** Variables of schemas, one for each, for them to be the same object everywhere */
  const schemas = new Map<number, string>();
  /** Schemas called at runtime, or that may be since they are in an object */
  const called = new Set<number>();
  for (const { ir, captures } of functions) {
    walk(ir, (node) => {
      const callee = node[0] === N.call ? captures[capturedName(node[1]) ?? ''] : undefined;
      if (callee?.kind === 'schema') {
        called.add(callee.id);
      }
    });
  }
  /** Code of what calling a schema does */
  const make = (described: SchemaArtifact): string => {
    switch (described.type) {
      case 'd':
        return isMaker(described)
          ? `${ctx}.make(${JSON.stringify(described.key)})`
          : `() => { throw new ${globalName('Error')}("[@typegpu/prune] d.${described.key} can't be called at runtime."); }`;
      case 'struct':
        return `(value) => ({ ${described.props
          .map(([key, prop]) => {
            const name = JSON.stringify(key);
            return `${name}: (${make(prop as SchemaArtifact)})(value?.[${name}])`;
          })
          .join(', ')} })`;
      case 'array':
        return `${ctx}.makeArray(${described.count}, ${make(described.element as SchemaArtifact)})`;
      default:
        // The rest can't be called in TypeGPU either, and values of them are left as they are
        return '(value) => value';
    }
  };
  const schemaName = (id: number): string => {
    const name = schemas.get(id) ?? `${prefix}s${schemas.size}`;
    schemas.set(id, name);
    return name;
  };
  const imports = new Map<string, KeptImport>();
  /** Heap objects in the order they can be created in */
  const heapCode: string[] = [];
  const heapState = new Map<number, 'pending' | 'done'>();
  /** Assignments that close cycles between heap objects */
  const patches: string[] = [];
  /** Freezing waits until everything is filled in */
  const freezes: string[] = [];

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
          return `${prefix}h${item.id}`;
        }
        patches.push(`${prefix}h${id}${at} = ${prefix}h${item.id};`);
        return 'undefined';
      }
      if ((item.kind === 'object' || item.kind === 'array') && item.frozen) {
        freezes.push(`${globalName('Object')}.freeze(${prefix}h${id}${at});`);
      }
      if (item.kind === 'object') {
        return props(item, prefix, (value, key) =>
          describe(value, `${at}[${JSON.stringify(key)}]`),
        );
      }
      if (item.kind === 'array') {
        return items(item.items, (value, idx) => describe(value, `${at}[${idx}]`));
      }
      return expression(item, path);
    };
    const code = describe(node, '');
    heapCode.push(`const ${prefix}h${id} = ${code};`);
    heapState.set(id, 'done');
    return true;
  };

  const expression = (node: SurfaceNode, path: string): string => {
    switch (node.kind) {
      case 'root':
        return `${ctx}.root`;
      case 'device':
        return `${ctx}.root.device${node.member ? `.${node.member}` : ''}`;
      case 'function':
        return `${prefix}f${node.id}`;
      case 'heap':
        if (!heapObject(node.id, path)) {
          throw new PrecompileError(
            `${path}: objects that contain themselves are not supported here.`,
          );
        }
        return `${prefix}h${node.id}`;
      case 'weakMap':
        return `${ctx}.weakMap(${node.id})`;
      case 'regexp':
        return `${ctx}.regexp(${node.id}, ${JSON.stringify(node.source)}, ${JSON.stringify(node.flags)})`;
      case 'symbol':
        return `${ctx}.symbol(${node.id}, ${JSON.stringify(node.description)})`;
      case 'buildOnly':
        return `${ctx}.buildOnly(${JSON.stringify(node.name)})`;
      case 'texture':
        return `${ctx}.texture(${node.id})`;
      case 'textureView':
        return `${ctx}.textureView(${node.id})`;
      case 'vector':
        return `${ctx}.vector(${JSON.stringify(node.type)}, ${numbers(node.values)})`;
      case 'map':
        return `new ${globalName('Map')}([${node.entries
          .map(([key, item]) => `[${expression(key, path)}, ${expression(item, path)}]`)
          .join(', ')}])`;
      case 'set':
        return `new ${globalName('Set')}([${node.items.map((item) => expression(item, path)).join(', ')}])`;
      case 'object': {
        const code = props(node, prefix, (item, key) => expression(item, `${path}.${key}`));
        return node.frozen ? `${globalName('Object')}.freeze(${code})` : code;
      }
      case 'array': {
        const code = items(node.items, (item, idx) => expression(item, `${path}[${idx}]`));
        return node.frozen ? `${globalName('Object')}.freeze(${code})` : code;
      }
      case 'hole':
      case 'accessor':
        throw new PrecompileError(`${path}: internal: '${node.kind}' was used as a value.`);
      case 'value':
        return literal(node.value);
      case 'number':
        return node.value;
      case 'undefined':
        return 'undefined';
      case 'bigint':
        return `${node.value}n`;
      case 'typedArray':
        return `new ${globalName(node.type)}(${numbers(node.values)})`;
      case 'schema':
        if (functions.length === 0) {
          return `c.codec(${codecOf(node.id)})`;
        }
        // Those of vectors and scalars are often used as constructors, and cost next to nothing
        if (!path.startsWith('result') || isMaker(artifact.schemas[node.id] as SchemaArtifact)) {
          called.add(node.id);
        }
        return schemaName(node.id);
      case 'arrayOf':
        return `${ctx}.arrayOf(${codecOf(node.id)})`;
      case 'buffer':
        return `${ctx}.${node.binding ? 'binding' : 'buffer'}(${node.id})`;
      case 'sampler':
        return `${ctx}.sampler(${node.id})`;
      case 'layout':
        return `${ctx}.layout(${node.id})`;
      case 'bindGroup':
        return `${ctx}.bindGroup(${node.id})`;
      case 'vertexLayout':
        return `${ctx}.vertexLayout(${node.id})`;
      case 'computePipeline':
        rejectImmediate(artifact.computePipelines[node.id], path);
        return `${ctx}.compute(${node.id})`;
      case 'guardedPipeline':
        rejectImmediate(
          artifact.computePipelines[artifact.guardedPipelines[node.id]?.pipeline ?? -1],
          path,
        );
        return `${ctx}.guarded(${node.id})`;
      case 'renderPipeline':
        rejectImmediate(artifact.renderPipelines[node.id], path);
        return `${ctx}.render(${node.id})`;
    }
  };
  const resources = new Map<string, string>();
  const captured = (node: CaptureNode, path: string): string => {
    if (node.kind === 'cell') {
      return `${prefix}v${node.id}`;
    }
    if (node.kind === 'import') {
      const local = `__tgpuImport_${hash(`${node.source}:${node.name}`)}`;
      imports.set(local, { local, source: node.source, name: node.name });
      return local;
    }
    if (node.kind === 'global') {
      return globalName(node.name);
    }
    if (node.kind === 'schema') {
      return schemaName(node.id);
    }
    if (!RESOURCES.includes(node.kind)) {
      const text = expression(node, path);
      return text.startsWith('-') ? `(${text})` : text;
    }
    const code = expression(node, path);
    // Objects in the tables are the same one each time, while others belong to the one function
    const unique = 'id' in node ? code : `${resources.size}:${code}`;
    const name = resources.get(unique) ?? `${prefix}r${resources.size}`;
    resources.set(unique, name);
    return name;
  };

  const functionCode = functions.map((fn, id) => {
    const { ir, captures, location, template } = fn;
    const entries = template && templateEntries(artifact, template);
    let usesTemplate = false;
    const names = new Map(
      Object.entries(captures).map(([name, node]) => {
        const path = `${location}: '${name}'`;
        const getter = /^\w+(\.(\w+)\((\d+)\))$/.exec(
          entries && 'id' in node && RESOURCES.includes(node.kind)
            ? expression(node as SurfaceNode, path)
            : '',
        );
        const [, access, kind, entry] = getter ?? [];
        if (entries?.[kind as keyof TemplateEntries]?.includes(Number(entry))) {
          usesTemplate = true;
          return [name, `${prefix}own${access}`];
        }
        return [name, captured(node, path)];
      }),
    );
    checkMembers(fn);
    const code = printFunction(ir as Func, (name) => names.get(name) ?? name);
    return `const ${prefix}f${id} = ${
      usesTemplate
        ? code.replace('{\n', `{\nconst ${prefix}own = ${ctx}.fork(${JSON.stringify(entries)});\n`)
        : code
    };`;
  });
  const cellCode = cells.map(
    (cell, id) =>
      `${cell.mutable ? 'let' : 'const'} ${prefix}v${id} = ${expression(cell.value, cell.name)};`,
  );
  const surface = expression(artifact.surface, 'result');
  const schemaCode = Array.from(schemas, ([id, name]) => {
    const making = called.has(id) ? `, ${make(artifact.schemas[id] as SchemaArtifact)}` : '';
    return `const ${name} = ${ctx}.schema(${codecOf(id)}${making});`;
  });
  const setup = [
    ...schemaCode,
    ...functionCode,
    ...heapCode,
    ...patches,
    ...freezes,
    ...Array.from(resources, ([key, name]) => `const ${name} = ${key.replace(/^\d+:/, '')};`),
    ...cellCode,
    ...inits.map((id) => `${prefix}f${id}();`),
  ];
  const value = setup.length > 0 ? `{\n${setup.join('\n')}\nreturn ${surface};\n}` : `(${surface})`;

  let patched = false;
  functions.forEach(({ ir }) =>
    walk(ir, (node) => {
      patched ||= node[0] === N.memberAccess && node[2] === 'patch';
    }),
  );
  const codecs = [...codecIds.keys()].map((id) =>
    codec(artifact.schemas[id] as SchemaArtifact, patched),
  );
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
    code: `__tgpuPruneAttach(${tables}, (${ctx}) => ${value}, ${options.async})`,
    imports: [...imports.values()],
  };
}
