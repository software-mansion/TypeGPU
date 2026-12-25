/**
 * Prints an artifact as the TypeGPU calls that recreate it, with shaders as WGSL.
 * `EMITTED_IMPORTS` in transform.ts imports what they refer to (`__d`, `__tgpu`, ...).
 */

import type {
  Artifact,
  CaptureNode,
  ComputePipelineArtifact,
  FunctionArtifact,
  NumberArtifact,
  RenderPipelineArtifact,
  SchemaArtifact,
  SurfaceNode,
} from '../artifact.ts';
import { NodeTypeCatalog as N } from 'tinyest';
import { type Func, JsNodeTypeCatalog as J } from '../ir/nodes.ts';
import {
  PrunedBindGroup,
  PrunedBuffer,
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

const BUFFER_USAGES = { index: 0x10, vertex: 0x20, uniform: 0x40, storage: 0x80, indirect: 0x100 };
const COPY_SRC_DST = 0x4 | 0x8;
const SHADER_STAGES = { vertex: 0x1, fragment: 0x2, compute: 0x4 };

const json = (value: unknown) => JSON.stringify(value);
/** `texture_storage_2d` to `textureStorage2d`, as schemas and builtins are named in `d` */
const camelCase = (name: string) => name.replace(/_(.)/g, (_, char: string) => char.toUpperCase());
const named = (expr: string, name: string | undefined) =>
  name === undefined ? expr : `${expr}.$name(${json(name)})`;
const record = (entries: [string, string][]) =>
  `{ ${entries.map(([key, value]) => `${json(key)}: ${value}`).join(', ')} }`;
const namesOf = (flags: Record<string, number>, value: number) =>
  Object.keys(flags).filter((name) => value & (flags[name] as number));

/** `items` as an array, with holes for groups no shader uses, as TypeGPU has them */
const sparseArray = (items: (string | null)[]) => `[${items.map((item) => item ?? '').join(', ')}]`;

class Emitter {
  readonly #artifact: Artifact;
  readonly #lines: string[] = [];
  /** Variables of schemas, by the expression that makes them */
  readonly #schemas = new Map<string, string>();

  constructor(artifact: Artifact) {
    this.#artifact = artifact;
  }

  emit({ async }: EmitOptions): string {
    const art = this.#artifact;
    const shaders = packShaders(art.shaders);
    if (Array.isArray(shaders)) {
      shaders.forEach((code, id) => this.#const(`shader${id}`, json(code)));
    } else {
      this.#const('chunks', json(shaders.chunks));
      shaders.shaders.forEach((ids, id) =>
        this.#const(`shader${id}`, `${json(ids)}.map((id) => chunks[id]).join('')`),
      );
    }
    art.layouts.forEach((layout, id) => this.#const(`layout${id}`, this.#layout(layout)));
    art.vertexLayouts.forEach(({ schema, packed, stepMode, name }, id) => {
      const array = `__d.${packed ? 'disarrayOf' : 'arrayOf'}(${this.#schema(schema)})`;
      this.#const(
        `vertexLayout${id}`,
        named(`__tgpu.vertexLayout(${array}, ${json(stepMode)})`, name),
      );
    });
    art.buffers.forEach((buffer, id) => this.#const(`buffer${id}`, this.#buffer(buffer)));
    art.samplers.forEach(({ label, ...props }, id) => {
      const create = props.compare === undefined ? 'createSampler' : 'createComparisonSampler';
      const name = label === '<unnamed>' ? undefined : label;
      this.#const(`sampler${id}`, named(`root.${create}(${json(props)})`, name));
    });
    art.bindGroups.forEach((group, id) => this.#const(`bindGroup${id}`, this.#bindGroup(group)));
    art.computePipelines.forEach(({ shader, groups, name }, id) =>
      this.#const(
        `computePipeline${id}`,
        named(
          `__computePipeline(root, { code: shader${shader}, bindGroupLayouts: ${this.#layouts(groups)} })`,
          name,
        ) + this.#bound(groups),
      ),
    );
    art.guardedPipelines.forEach(({ pipeline, sizeBuffer, workgroupSize }, id) =>
      this.#const(
        `guardedPipeline${id}`,
        `__guardedPipeline(root, computePipeline${pipeline}, buffer${sizeBuffer}.as('uniform'), ${json(workgroupSize)})`,
      ),
    );
    art.renderPipelines.forEach((pipeline, id) =>
      this.#const(`renderPipeline${id}`, this.#renderPipeline(pipeline)),
    );
    const result = this.#surface(art.surface, 'result');
    return `${async ? 'async ' : ''}(root) => {\n${this.#lines.join('\n')}\nreturn ${result};\n}`;
  }

  #const(name: string, expr: string): string {
    this.#lines.push(`const ${name} = ${expr};`);
    return name;
  }

  #schema(id: number): string {
    return this.#describedSchema(this.#artifact.schemas[id] as SchemaArtifact);
  }

  #describedSchema(schema: SchemaArtifact): string {
    if (schema.type === 'd') {
      return `__d.${schema.key}`;
    }
    const expr = this.#schemaCall(schema);
    let name = this.#schemas.get(expr);
    if (name === undefined) {
      name = this.#const(`schema${this.#schemas.size}`, expr);
      this.#schemas.set(expr, name);
    }
    return name;
  }

  #schemaCall(schema: Exclude<SchemaArtifact, { type: 'd' }>): string {
    switch (schema.type) {
      case 'struct':
      case 'unstruct': {
        const props = schema.props.map(([key, prop]): [string, string] => [
          key,
          this.#describedSchema(prop),
        ]);
        return named(`__d.${schema.type}(${record(props)})`, schema.name);
      }
      case 'array':
      case 'disarray':
        return `__d.${schema.type}Of(${this.#describedSchema(schema.element)}, ${schema.count})`;
      case 'atomic':
        return `__d.atomic(${this.#describedSchema(schema.inner)})`;
      case 'buffer':
        return `__d.buffer(${schema.byteSize})`;
      case 'decorated':
        return schema.attribs.reduceRight((inner, attrib) => {
          if (attrib.type === 'builtin') {
            return `__d.builtin.${camelCase(attrib.value)}`;
          }
          return attrib.type === 'invariant'
            ? `__d.invariant(${inner})`
            : `__d.${attrib.type}(${json(attrib.value)}, ${inner})`;
        }, this.#describedSchema(schema.inner));
      case 'sampled-texture':
        return `__d.${camelCase(schema.kind)}(${
          schema.kind.startsWith('texture_depth') ? '' : this.#describedSchema(schema.sampleType)
        })`;
      case 'storage-texture':
        return `__d.${camelCase(schema.kind)}(${json(schema.format)}, ${json(schema.access)})`;
      case 'external-texture':
        return '__d.textureExternal()';
    }
  }

  #layout({ keys, entries, schemas, index, name }: LayoutArtifact): string {
    const props = keys.map((key, binding): [string, string] => {
      const entry = entries.find((entry) => entry.binding === binding);
      if (!entry) {
        return [key ?? `_${binding}`, 'null'];
      }
      if (key === null) {
        throw new PrecompileError(
          "Bind group layouts created on the raw device can't be precompiled. Create them with tgpu.bindGroupLayout().",
        );
      }
      const schemaId = schemas?.[binding];
      const schema = typeof schemaId === 'number' ? this.#schema(schemaId) : '';
      return [
        key,
        record([
          ...layoutEntry(entry, schema),
          ['visibility', json(namesOf(SHADER_STAGES, entry.visibility))],
        ]),
      ];
    });
    const layout = named(`__tgpu.bindGroupLayout(${record(props)})`, name);
    return index === undefined ? layout : `${layout}.$idx(${index})`;
  }

  #buffer({ codec, size, usage, bytes, name }: BufferArtifact): string {
    // Buffers created on the raw device have no schema
    const schema = codec === undefined ? `__d.arrayOf(__d.u32, ${size / 4})` : this.#schema(codec);
    // Without the padding that makes the size of GPU buffers a multiple of 4
    const contentSize = (codec !== undefined && this.#artifact.schemas[codec]?.size) || size;
    const initial =
      bytes === undefined
        ? ''
        : `, (buffer) => buffer.write(Uint8Array.from(atob(${json(btoa(atob(bytes).slice(0, contentSize)))}), (char) => char.charCodeAt(0)))`;

    const usages = namesOf(BUFFER_USAGES, usage);
    const known = usages.reduce(
      (flags, name) => flags | BUFFER_USAGES[name as keyof typeof BUFFER_USAGES],
      COPY_SRC_DST,
    );
    return named(
      [
        `root.createBuffer(${schema}${initial})`,
        usages.length > 0 ? `.$usage(${usages.map(json).join(', ')})` : '',
        usage & ~known ? `.$addFlags(${usage & ~known})` : '',
      ].join(''),
      name,
    );
  }

  #bindGroup({ layout, entries }: BindGroupArtifact): string {
    const { keys } = this.#artifact.layouts[layout] as LayoutArtifact;
    const props = entries.flatMap((ref, binding): [string, string][] => {
      if (!ref) {
        return [];
      }
      if ('buffer' in ref && (ref.offset !== undefined || ref.size !== undefined)) {
        throw new PrecompileError("Bind groups of a part of a buffer can't be precompiled yet.");
      }
      const resource = 'buffer' in ref ? `buffer${ref.buffer}` : `sampler${ref.sampler}`;
      return [[keys[binding] as string, resource]];
    });
    return `root.createBindGroup(layout${layout}, ${record(props)})`;
  }

  #layouts(groups: (GroupArtifact | null)[]): string {
    return sparseArray(groups.map((group) => group && `layout${group.layout}`));
  }

  /** Binds the bind groups that are already known */
  #bound(groups: (GroupArtifact | null)[]): string {
    return groups
      .filter((group) => group?.bindGroup !== undefined)
      .map((group) => `.with(layout${group?.layout}, bindGroup${group?.bindGroup})`)
      .join('');
  }

  #renderPipeline(pipeline: RenderPipelineArtifact): string {
    const { shader, groups, vertexSlots, vertexBuffers, targetKeys, name } = pipeline;
    const { vertex, fragment, primitive, depthStencil, multisample } = pipeline.descriptor;
    const targets =
      fragment &&
      [...fragment.targets].map(
        (target, idx) => target && { key: targetKeys?.[idx] ?? undefined, target },
      );
    const states = Object.entries({ targets, primitive, depthStencil, multisample })
      .filter(([, state]) => state !== undefined)
      .map(([key, state]): [string, string] => [key, json(state)]);
    const resolved = record([
      ['code', `shader${shader}`],
      ['bindGroupLayouts', this.#layouts(groups)],
      ['vertexLayouts', `[${vertexSlots.map((id) => `vertexLayout${id}`).join(', ')}]`],
      ['vertexBuffers', json(vertex.buffers ?? [])],
      ...states,
    ]);
    const bound = vertexBuffers.map(
      ([layout, buffer]) => `.with(vertexLayout${layout}, buffer${buffer})`,
    );
    return [named(`__renderPipeline(root, ${resolved})`, name), this.#bound(groups), ...bound].join(
      '',
    );
  }

  #surface(node: SurfaceNode, path: string): string {
    const { computePipelines, guardedPipelines, renderPipelines, schemas } = this.#artifact;
    const rejectImmediate = (pipeline: { immediate?: unknown } | undefined) => {
      if (pipeline?.immediate) {
        throw new PrecompileError(`${path}: immediates are not supported yet.`);
      }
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

/** Accessors as members of an object literal, calling the functions they were made from */
function printAccessors(
  accessors: Record<string, { get?: number; set?: number }> | undefined,
): string[] {
  return Object.entries(accessors ?? {}).flatMap(([key, { get, set }]) => {
    const name = JSON.stringify(key);
    return [
      ...(get !== undefined ? [`get ${name}() { return __f${get}.call(this); }`] : []),
      ...(set !== undefined ? [`set ${name}(value) { __f${set}.call(this, value); }`] : []),
    ];
  });
}

function hash(text: string): string {
  let value = 5381;
  for (let i = 0; i < text.length; i++) {
    value = ((value * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return value.toString(36);
}

/** What pruned resources have, by the kind of what is captured. Schemas have nothing left to read */
const MEMBERS: Partial<Record<CaptureNode['kind'], { prototype?: object; fields: string[] }>> = {
  root: { prototype: PrunedRoot.prototype, fields: ['device'] },
  buffer: { prototype: PrunedBuffer.prototype, fields: ['root', 'dataType'] },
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
    const members = name !== undefined ? MEMBERS[captures[name]?.kind ?? 'value'] : undefined;
    if (
      members &&
      typeof member === 'string' &&
      !(members.prototype && member in members.prototype) &&
      !members.fields.includes(member)
    ) {
      throw new PrecompileError(
        `${location}: ${name}.${member} isn't available at runtime. ${
          captures[name as string]?.kind === 'root' ? 'Call' : 'Read'
        } it outside of the runtime function.`,
      );
    }
  });
}

const numbers = (values: readonly NumberArtifact[]) => `[${values.join(', ')}]`;
const items = (nodes: readonly SurfaceNode[], print: (node: SurfaceNode, idx: number) => string) =>
  // A comma after the last element adds nothing, so a hole there needs one more
  `[${nodes.map((node, idx) => (node.kind === 'hole' ? '' : print(node, idx))).join(', ')}${
    nodes.at(-1)?.kind === 'hole' ? ',' : ''
  }]`;
const props = (
  { entries, bare }: SurfaceNode & { kind: 'object' },
  print: (node: SurfaceNode, key: string) => string,
) =>
  `{ ${[
    ...(bare ? ['__proto__: null'] : []),
    ...Object.entries(entries).map(([key, item]) => `${JSON.stringify(key)}: ${print(item, key)}`),
  ].join(', ')} }`;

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
  while (new RegExp(`"${prefix}(?:c|[fhrsv]\\d+)"`).test(names)) {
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
        return /^(?:vec\d|[fiu]\d\d$|bool$)/.test(described.key)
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
        return props(item, (value, key) => describe(value, `${at}[${JSON.stringify(key)}]`));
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
        const code = props(node, (item, key) => expression(item, `${path}.${key}`));
        return node.frozen ? `${globalName('Object')}.freeze(${code})` : code;
      }
      case 'array': {
        const code = items(node.items, (item, idx) => expression(item, `${path}[${idx}]`));
        return node.frozen ? `${globalName('Object')}.freeze(${code})` : code;
      }
      case 'hole':
        throw new PrecompileError(`${path}: internal: an element that isn't there was used.`);
      case 'value':
        return json(node.value);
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
        if (!path.startsWith('result')) {
          called.add(node.id);
        }
        return schemaName(node.id);
      case 'arrayOf':
        return `${ctx}.arrayOf(${codecOf(node.id)})`;
      case 'buffer':
        return `c.${node.binding ? 'binding' : 'buffer'}(${node.id})`;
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
    const { ir, captures, location } = fn;
    const names = new Map(
      Object.entries(captures).map(([name, node]) => [
        name,
        captured(node, `${location}: '${name}'`),
      ]),
    );
    checkMembers(fn);
    return `const ${prefix}f${id} = ${printFunction(ir as Func, (name) => names.get(name) ?? name)};`;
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
    code: `__tgpuPruneAttach(${tables}, (${ctx}) => ${value}, ${options.async})`,
    imports: [...imports.values()],
  };
}
