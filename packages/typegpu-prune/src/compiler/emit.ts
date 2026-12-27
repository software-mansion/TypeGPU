/**
 * Prints an artifact as the TypeGPU calls that recreate it, with shaders as WGSL.
 * `EMITTED_IMPORTS` in transform.ts imports what they refer to (`__d`, `__tgpu`, ...).
 */

import type {
  Artifact,
  BindGroupArtifact,
  BufferArtifact,
  CaptureNode,
  CellArtifact,
  ComputePipelineArtifact,
  FunctionArtifact,
  GroupArtifact,
  GuardedPipelineArtifact,
  LayoutArtifact,
  NumberArtifact,
  RenderPipelineArtifact,
  SchemaArtifact,
  SurfaceNode,
  TextureViewArtifact,
  VertexLayoutArtifact,
} from '../artifact.ts';
import { printFunction } from '../ir/print.ts';
import { PrecompileError } from './capture.ts';
import { packShaders } from './shaderChunks.ts';

export interface EmitOptions {
  async: boolean;
  /** Names that mean something else where the code goes, so globals can't be reached by them */
  reserved?: readonly string[] | undefined;
}

/** An import of something runtime functions call, which stays an import */
export interface KeptImport {
  local: string;
  source: string;
  name: string;
}

const BUFFER_USAGES = { index: 0x10, vertex: 0x20, uniform: 0x40, storage: 0x80, indirect: 0x100 };
const COPY_SRC_DST = 0x4 | 0x8;
const TEXTURE_USAGES = { sampled: 0x4, storage: 0x8, render: 0x10 };
/** What TypeGPU describes textures with unless told otherwise */
const TEXTURE_DEFAULTS = { dimension: '2d', viewFormats: [], mipLevelCount: 1, sampleCount: 1 };
const SHADER_STAGES = { vertex: 0x1, fragment: 0x2, compute: 0x4 };

const json = (value: unknown) => JSON.stringify(value);
/** `texture_storage_2d` to `textureStorage2d`, as schemas and builtins are named in `d` */
const camelCase = (name: string) => name.replace(/_(.)/g, (_, char: string) => char.toUpperCase());
const named = (expr: string, name: string | undefined) =>
  name === undefined || name === '<unnamed>' ? expr : `${expr}.$name(${json(name)})`;
const record = (entries: [string, string][]) =>
  `{ ${entries.map(([key, value]) => `${json(key)}: ${value}`).join(', ')} }`;
const namesOf = (flags: Record<string, number>, value: number) =>
  Object.keys(flags).filter((name) => value & (flags[name] as number));

/** `items` as an array, with holes for groups no shader uses, as TypeGPU has them */
const sparseArray = (items: (string | null)[]) => `[${items.map((item) => item ?? '').join(', ')}]`;

const numbers = (values: readonly NumberArtifact[]) => `[${values.join(', ')}]`;
const items = (nodes: readonly SurfaceNode[], print: (node: SurfaceNode, idx: number) => string) =>
  // A comma after the last element adds nothing, so a hole there needs one more
  `[${nodes.map((node, idx) => (node.kind === 'hole' ? '' : print(node, idx))).join(', ')}${
    nodes.at(-1)?.kind === 'hole' ? ',' : ''
  }]`;

function hash(text: string): string {
  let value = 5381;
  for (let i = 0; i < text.length; i++) {
    value = ((value * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return value.toString(36);
}

/** What is made by a TypeGPU call, and kept in a variable of its own, named after the kind and id */
const RESOURCES = [
  'shader',
  'layout',
  'vertexLayout',
  'buffer',
  'uniform',
  'mutable',
  'readonly',
  'texture',
  'textureView',
  'sampler',
  'bindGroup',
  'computeBase',
  'computePipeline',
  'guardedPipeline',
  'renderBase',
  'renderPipeline',
] as const;
type Resource = (typeof RESOURCES)[number];
/** The rest of the variables, other than the root */
const VARIABLES = [
  ...RESOURCES,
  'schema',
  'symbol',
  'weakMap',
  'regexp',
  'fn',
  'object',
  'value',
  'cell',
];

/** Declarations of resources, in the order they can be made in */
class Scope {
  readonly lines: string[] = [];
  readonly declared = new Set<string>();
}

/** The ids of matching items of a table */
const where = <T>(table: readonly T[] | undefined, test: (item: T) => boolean) =>
  (table ?? []).flatMap((item, id) => (test(item) ? [id] : []));

/** Buffers and textures of a template, and everything that refers to them, directly or not */
function ownedBy(
  artifact: Artifact,
  { buffers, textures }: NonNullable<FunctionArtifact['template']>,
): Set<string> {
  const textureViews = where(artifact.textureViews, ({ texture }) => textures.includes(texture));
  const bindGroups = where(artifact.bindGroups, ({ entries }) =>
    entries.some(
      (ref) =>
        ref !== null &&
        ('buffer' in ref
          ? buffers.includes(ref.buffer)
          : 'textureView' in ref && textureViews.includes(ref.textureView)),
    ),
  );
  const isBound = ({ groups }: Pick<ComputePipelineArtifact, 'groups'>) =>
    groups.some((group) => group?.bindGroup !== undefined && bindGroups.includes(group.bindGroup));
  const compute = where(artifact.computePipelines, isBound);
  const owned: Partial<Record<Resource, number[]>> = {
    buffer: buffers,
    uniform: buffers,
    mutable: buffers,
    readonly: buffers,
    texture: textures,
    textureView: textureViews,
    bindGroup: bindGroups,
    computePipeline: compute,
    guardedPipeline: where(
      artifact.guardedPipelines,
      ({ pipeline, sizeBuffer }) => compute.includes(pipeline) || buffers.includes(sizeBuffer),
    ),
    renderPipeline: where(
      artifact.renderPipelines,
      (pipeline) =>
        isBound(pipeline) || pipeline.vertexBuffers.some(([, buffer]) => buffers.includes(buffer)),
    ),
  };
  return new Set(Object.entries(owned).flatMap(([kind, ids]) => ids.map((id) => `${kind}${id}`)));
}

class Emitter {
  readonly imports = new Map<string, KeptImport>();
  readonly #artifact: Artifact;
  readonly #reserved: Set<string>;
  readonly #shaders: ReturnType<typeof packShaders>;
  /** What generated names start with: nothing, unless a function has a name like them */
  #prefix = '';
  #root = 'root';
  readonly #scope = new Scope();
  /** Set while a function that has its own resources is printed: they are made on each call */
  #call: { scope: Scope; owned: Set<string> } | undefined;
  /** Of each function that has its own resources */
  readonly #owned: (Set<string> | undefined)[];
  /** Variables of schemas, by the expression that makes them */
  readonly #schemas = new Map<string, string>();
  /** Variables of objects only one function refers to */
  readonly #values: string[] = [];
  /** Objects in the order they can be created in */
  readonly #objects: string[] = [];
  readonly #objectState = new Map<number, 'pending' | 'done'>();
  /** Assignments that close cycles between objects */
  readonly #patches: string[] = [];
  /** Freezing waits until everything is filled in */
  readonly #freezes: string[] = [];

  constructor(artifact: Artifact, reserved: readonly string[] = []) {
    this.#artifact = artifact;
    this.#reserved = new Set(reserved);
    this.#shaders = packShaders(artifact.shaders);
    const { functions = [] } = artifact;
    this.#owned = functions.map(({ template }) => template && ownedBy(artifact, template));

    const names = json(functions.map(({ ir }) => ir));
    while (new RegExp(`"${this.#prefix}(?:chunks|(?:${VARIABLES.join('|')})\\d+)"`).test(names)) {
      this.#prefix += '_';
    }
    while (names.includes(json(this.#root))) {
      this.#root = `_${this.#root}`;
    }
  }

  emit(async: boolean): string {
    const { functions = [], cells = [], inits = [], surface } = this.#artifact;
    const functionCode = functions.map((fn, id) => this.#function(fn, id));
    const cellCode = cells.map((cell, id) => this.#cell(cell, id));
    const result = this.#surface(surface, 'result');
    return [
      `${async ? 'async ' : ''}(${this.#root}) => {`,
      ...this.#scope.lines,
      ...functionCode,
      ...this.#objects,
      ...this.#patches,
      ...this.#freezes,
      ...this.#values,
      ...cellCode,
      ...inits.map((id) => `${this.#name('fn', id)}();`),
      `return ${result};`,
      '}',
    ].join('\n');
  }

  #name(kind: string, id: number | string): string {
    return `${this.#prefix}${kind}${id}`;
  }

  /** A global, by a name that reaches it from where the code goes */
  #global(name: string): string {
    return this.#reserved.has(name) ? `globalThis.${name}` : name;
  }

  /** The variable `name` of whatever `make` gives, declared once */
  #const(name: string, make: () => string, scope = this.#scope): string {
    if (!scope.declared.has(name)) {
      scope.declared.add(name);
      const expr = make();
      scope.lines.push(`const ${name} = ${expr};`);
    }
    return name;
  }

  /** The variable of something in the tables */
  #use(kind: Resource, id: number): string {
    const isOwned = this.#call?.owned.has(`${kind}${id}`);
    return this.#const(
      this.#name(kind, id),
      () => this.#make(kind, id),
      isOwned ? this.#call?.scope : this.#scope,
    );
  }

  #make(kind: Resource, id: number): string {
    const art = this.#artifact;
    switch (kind) {
      case 'shader': {
        const packed = this.#shaders;
        if (Array.isArray(packed)) {
          return json(packed[id]);
        }
        const chunks = this.#const(this.#name('chunks', ''), () => json(packed.chunks));
        return `${json(packed.shaders[id])}.map((id) => ${chunks}[id]).join('')`;
      }
      case 'layout':
        return this.#layout(art.layouts[id] as LayoutArtifact);
      case 'vertexLayout': {
        const { schema, packed, stepMode, name } = art.vertexLayouts[id] as VertexLayoutArtifact;
        const array = `__d.${packed ? 'disarrayOf' : 'arrayOf'}(${this.#schema(schema)})`;
        return named(`__tgpu.vertexLayout(${array}, ${json(stepMode)})`, name);
      }
      case 'buffer':
        return this.#buffer(art.buffers[id] as BufferArtifact);
      case 'uniform':
      case 'mutable':
      case 'readonly':
        return `${this.#use('buffer', id)}.as(${json(kind)})`;
      case 'texture':
        return this.#texture(art.textures?.[id] as GPUTextureDescriptor);
      case 'textureView':
        return this.#textureView(art.textureViews?.[id] as TextureViewArtifact);
      case 'sampler': {
        const { label, ...props } = art.samplers[id] as GPUSamplerDescriptor;
        const create = props.compare === undefined ? 'createSampler' : 'createComparisonSampler';
        return named(`${this.#root}.${create}(${json(props)})`, label);
      }
      case 'bindGroup':
        return this.#bindGroup(art.bindGroups[id] as BindGroupArtifact);
      case 'computeBase': {
        const { shader, groups, name } = art.computePipelines[id] as ComputePipelineArtifact;
        const resolved = record([
          ['code', this.#use('shader', shader)],
          ['bindGroupLayouts', this.#layouts(groups)],
        ]);
        return named(`__computePipeline(${this.#root}, ${resolved})`, name);
      }
      case 'renderBase':
        return this.#renderBase(art.renderPipelines[id] as RenderPipelineArtifact);
      case 'computePipeline': {
        const { groups } = art.computePipelines[id] as ComputePipelineArtifact;
        return this.#base('computePipeline', id) + this.#bound(groups);
      }
      case 'renderPipeline': {
        const { groups, vertexBuffers } = art.renderPipelines[id] as RenderPipelineArtifact;
        const bound = vertexBuffers.map(
          ([layout, buffer]) =>
            `.with(${this.#use('vertexLayout', layout)}, ${this.#use('buffer', buffer)})`,
        );
        return [this.#base('renderPipeline', id), this.#bound(groups), ...bound].join('');
      }
      case 'guardedPipeline': {
        const { pipeline, sizeBuffer, workgroupSize } = art.guardedPipelines[
          id
        ] as GuardedPipelineArtifact;
        return `__guardedPipeline(${[
          this.#root,
          this.#use('computePipeline', pipeline),
          this.#use('uniform', sizeBuffer),
          json(workgroupSize),
        ].join(', ')})`;
      }
    }
  }

  /** What a pipeline is before anything is bound to it, in a variable if other ones have the same */
  #base(kind: 'computePipeline' | 'renderPipeline', id: number): string {
    const table: { sharedWith?: number | undefined }[] = this.#artifact[`${kind}s`];
    const first = table[id]?.sharedWith ?? id;
    const base = kind === 'computePipeline' ? 'computeBase' : 'renderBase';
    const isShared = table.some(({ sharedWith }) => sharedWith === first);
    return isShared || this.#owned.some((owned) => owned?.has(`${kind}${id}`))
      ? this.#use(base, first)
      : this.#make(base, first);
  }

  #schema(id: number): string {
    return this.#describedSchema(this.#artifact.schemas[id] as SchemaArtifact);
  }

  #describedSchema(schema: SchemaArtifact): string {
    if (schema.type === 'd') {
      return `__d.${schema.key}`;
    }
    const expr = this.#schemaCall(schema);
    return this.#sharedSchema(expr);
  }

  #sharedSchema(expr: string): string {
    const name = this.#schemas.get(expr) ?? this.#name('schema', this.#schemas.size);
    this.#schemas.set(expr, name);
    return this.#const(name, () => expr);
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
        `${this.#root}.createBuffer(${schema}${initial})`,
        usages.length > 0 ? `.$usage(${usages.map(json).join(', ')})` : '',
        usage & ~known ? `.$addFlags(${usage & ~known})` : '',
      ].join(''),
      name,
    );
  }

  #texture({ label, format, size, usage, ...props }: GPUTextureDescriptor): string {
    const changed = Object.entries(props).filter(
      ([key, value]) =>
        json(value) !== json(TEXTURE_DEFAULTS[key as keyof typeof TEXTURE_DEFAULTS]),
    );
    const usages = namesOf(TEXTURE_USAGES, usage);
    const known = usages.reduce(
      (flags, name) => flags | TEXTURE_USAGES[name as keyof typeof TEXTURE_USAGES],
      0x1 | 0x2,
    );
    return named(
      [
        `${this.#root}.createTexture(${json({ size, format, ...Object.fromEntries(changed) })})`,
        usages.length > 0 ? `.$usage(${usages.map(json).join(', ')})` : '',
        usage & ~known ? `.$overrideFlags(${usage})` : '',
      ].join(''),
      label,
    );
  }

  #textureView({ texture, schema, name, descriptor }: TextureViewArtifact): string {
    // Views of a schema have its dimension
    const { dimension: _dimension, ...rest } = descriptor;
    const view = schema === undefined ? descriptor : rest;
    const args = [schema === undefined ? json('render') : this.#schema(schema)];
    if (Object.keys(view).length > 0) {
      args.push(json(view));
    }
    const code = `${this.#use('texture', texture)}.createView(${args.join(', ')})`;
    // Views of render attachments can't be named
    return schema === undefined ? code : named(code, name);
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
      const resource =
        'buffer' in ref
          ? this.#use('buffer', ref.buffer)
          : 'sampler' in ref
            ? this.#use('sampler', ref.sampler)
            : this.#use('textureView', ref.textureView);
      return [[keys[binding] as string, resource]];
    });
    return `${this.#root}.createBindGroup(${this.#use('layout', layout)}, ${record(props)})`;
  }

  #layouts(groups: (GroupArtifact | null)[]): string {
    return sparseArray(groups.map((group) => group && this.#use('layout', group.layout)));
  }

  /** Binds the bind groups that are already known */
  #bound(groups: (GroupArtifact | null)[]): string {
    return groups
      .flatMap((group) =>
        group?.bindGroup === undefined
          ? []
          : [
              `.with(${this.#use('layout', group.layout)}, ${this.#use('bindGroup', group.bindGroup)})`,
            ],
      )
      .join('');
  }

  #renderBase(pipeline: RenderPipelineArtifact): string {
    const { shader, groups, vertexSlots, targetKeys, name } = pipeline;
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
      ['code', this.#use('shader', shader)],
      ['bindGroupLayouts', this.#layouts(groups)],
      ['vertexLayouts', `[${vertexSlots.map((id) => this.#use('vertexLayout', id)).join(', ')}]`],
      ['vertexBuffers', json(vertex.buffers ?? [])],
      ...states,
    ]);
    return named(`__renderPipeline(${this.#root}, ${resolved})`, name);
  }

  #surface(node: SurfaceNode, path: string): string {
    const { computePipelines, guardedPipelines, renderPipelines, schemas } = this.#artifact;
    const rejectImmediate = (pipeline: { immediate?: unknown } | undefined) => {
      if (pipeline?.immediate) {
        throw new PrecompileError(`${path}: immediates are not supported yet.`);
      }
    };
    const frozen = (code: string, isFrozen: boolean | undefined) =>
      isFrozen ? `${this.#global('Object')}.freeze(${code})` : code;
    switch (node.kind) {
      case 'object':
        return frozen(
          this.#props(node, (item, key) => this.#surface(item, `${path}.${key}`)),
          node.frozen,
        );
      case 'array':
        return frozen(
          items(node.items, (item, idx) => this.#surface(item, `${path}[${idx}]`)),
          node.frozen,
        );
      case 'map': {
        const entries = node.entries.map(
          ([key, item]) => `[${this.#surface(key, path)}, ${this.#surface(item, path)}]`,
        );
        return `new ${this.#global('Map')}([${entries.join(', ')}])`;
      }
      case 'set':
        return `new ${this.#global('Set')}(${items(node.items, (item) => this.#surface(item, path))})`;
      case 'hole':
      case 'accessor':
        throw new PrecompileError(`${path}: internal: '${node.kind}' was used as a value.`);
      case 'heap':
        if (!this.#object(node.id, path)) {
          throw new PrecompileError(
            `${path}: objects that contain themselves are not supported here.`,
          );
        }
        return this.#name('object', node.id);
      case 'function':
        return this.#name('fn', node.id);
      case 'root':
        return this.#root;
      case 'device':
        return `${this.#root}.device${node.member ? `.${node.member}` : ''}`;
      case 'buildOnly':
        return `__buildOnly(${json(node.name)})`;
      case 'value':
        return json(node.value);
      case 'number':
        return node.value;
      case 'undefined':
        return 'undefined';
      case 'bigint':
        return `${node.value}n`;
      case 'typedArray':
        return `new ${this.#global(node.type)}(${numbers(node.values)})`;
      case 'vector': {
        const isBool = node.type.endsWith('<bool>');
        const values = isBool ? node.values.map((value) => value !== 0) : node.values;
        return `__d.${node.type.replace('<bool>', 'b')}(${values.join(', ')})`;
      }
      case 'symbol':
        return this.#const(
          this.#name('symbol', node.id),
          () => `${this.#global('Symbol')}(${json(node.description)})`,
        );
      case 'weakMap':
        return this.#const(
          this.#name('weakMap', node.id),
          () => `new ${this.#global('WeakMap')}()`,
        );
      case 'regexp':
        return this.#const(
          this.#name('regexp', node.id),
          () => `new ${this.#global('RegExp')}(${json(node.source)}, ${json(node.flags)})`,
        );
      case 'schema':
        return this.#schema(node.id);
      case 'arrayOf': {
        const array = schemas[node.id] as Extract<SchemaArtifact, { type: 'array' | 'disarray' }>;
        return this.#sharedSchema(`__d.${array.type}Of(${this.#describedSchema(array.element)})`);
      }
      case 'buffer':
        return this.#use(node.as ?? 'buffer', node.id);
      case 'computePipeline':
        rejectImmediate(computePipelines[node.id]);
        break;
      case 'guardedPipeline':
        rejectImmediate(computePipelines[guardedPipelines[node.id]?.pipeline ?? -1]);
        break;
      case 'renderPipeline':
        rejectImmediate(renderPipelines[node.id]);
        break;
    }
    return this.#use(node.kind, node.id);
  }

  #props(
    { entries, bare }: SurfaceNode & { kind: 'object' },
    print: (node: SurfaceNode, key: string) => string,
  ): string {
    const props = Object.entries(entries).flatMap(([key, item]) => {
      const name = json(key);
      if (item.kind !== 'accessor') {
        return `${name}: ${print(item, key)}`;
      }
      const { get, set } = item;
      return [
        ...(get !== undefined
          ? [`get ${name}() { return ${this.#name('fn', get)}.call(this); }`]
          : []),
        ...(set !== undefined
          ? [`set ${name}(value) { ${this.#name('fn', set)}.call(this, value); }`]
          : []),
      ];
    });
    return `{ ${[...(bare ? ['__proto__: null'] : []), ...props].join(', ')} }`;
  }

  /** Declares an object that's referenced more than once. Returns whether it's there already, or being made */
  #object(id: number, path: string): boolean {
    const state = this.#objectState.get(id);
    if (state) {
      return state === 'done';
    }
    this.#objectState.set(id, 'pending');
    const name = this.#name('object', id);
    // References back to objects that are being created are filled in once every object exists
    const describe = (item: SurfaceNode, at: string): string => {
      if (item.kind === 'heap') {
        if (this.#object(item.id, path)) {
          return this.#name('object', item.id);
        }
        this.#patches.push(`${name}${at} = ${this.#name('object', item.id)};`);
        return 'undefined';
      }
      if ((item.kind === 'object' || item.kind === 'array') && item.frozen) {
        this.#freezes.push(`${this.#global('Object')}.freeze(${name}${at});`);
      }
      if (item.kind === 'object') {
        return this.#props(item, (value, key) => describe(value, `${at}[${json(key)}]`));
      }
      if (item.kind === 'array') {
        return items(item.items, (value, idx) => describe(value, `${at}[${idx}]`));
      }
      return this.#surface(item, path);
    };
    const code = describe(this.#artifact.heap?.[id] as SurfaceNode, '');
    this.#objects.push(`const ${name} = ${code};`);
    this.#objectState.set(id, 'done');
    return true;
  }

  #cell({ name, value, mutable }: CellArtifact, id: number): string {
    return `${mutable ? 'let' : 'const'} ${this.#name('cell', id)} = ${this.#surface(value, name)};`;
  }

  #function({ ir, captures, location }: FunctionArtifact, id: number): string {
    const owned = this.#owned[id];
    const call = owned && { scope: new Scope(), owned };
    const names = new Map(
      Object.entries(captures).map(([name, node]) => {
        const path = `${location}: '${name}'`;
        // Objects are made once, with resources that don't belong to the call
        this.#call = RESOURCES.includes(node.kind as Resource) ? call : undefined;
        return [name, this.#captured(node, path)];
      }),
    );
    this.#call = undefined;
    const code = printFunction(ir, (name) => names.get(name) ?? name);
    const own = call?.scope.lines ?? [];
    return `const ${this.#name('fn', id)} = ${
      own.length > 0 ? code.replace('{\n', () => `{\n${own.join('\n')}\n`) : code
    };`;
  }

  #captured(node: CaptureNode, path: string): string {
    switch (node.kind) {
      case 'cell':
        return this.#name('cell', node.id);
      case 'global':
        return this.#global(node.name);
      case 'import': {
        const { source, name } = node;
        const local = `__tgpuImport_${hash(`${source}:${name}`)}`;
        this.imports.set(local, { local, source, name });
        return local;
      }
      case 'vector':
      case 'typedArray':
      case 'object':
      case 'array':
      case 'map':
      case 'set': {
        const code = this.#surface(node, path);
        const name = this.#name('value', this.#values.length);
        this.#values.push(`const ${name} = ${code};`);
        return name;
      }
      default: {
        const code = this.#surface(node, path);
        return code.startsWith('-') ? `(${code})` : code;
      }
    }
  }
}

function layoutEntry(entry: GPUBindGroupLayoutEntry, schema: string): [string, string][] {
  if (entry.buffer) {
    const { type } = entry.buffer;
    return type === 'uniform'
      ? [['uniform', schema]]
      : [
          ['storage', schema],
          ['access', json(type === 'storage' ? 'mutable' : 'readonly')],
        ];
  }
  if (entry.sampler) {
    return [['sampler', json(entry.sampler.type)]];
  }
  if (entry.texture) {
    return [
      ['texture', schema],
      ['sampleType', json(entry.texture.sampleType)],
    ];
  }
  return [[entry.storageTexture ? 'storageTexture' : 'externalTexture', schema]];
}

export function emit(artifact: Artifact, options: EmitOptions): string {
  return emitWithImports(artifact, options).code;
}

export function emitWithImports(
  artifact: Artifact,
  { async, reserved }: EmitOptions,
): { code: string; imports: KeptImport[] } {
  const emitter = new Emitter(artifact, reserved);
  return { code: emitter.emit(async), imports: [...emitter.imports.values()] };
}
