/**
 * Prints an artifact as the TypeGPU calls that recreate it, with shaders as WGSL.
 * `EMITTED_IMPORTS` in transform.ts imports what they refer to (`__d`, `__tgpu`, ...).
 */

import type {
  Artifact,
  BindGroupArtifact,
  BufferArtifact,
  GroupArtifact,
  LayoutArtifact,
  RenderPipelineArtifact,
  SchemaArtifact,
  SurfaceNode,
} from '../artifact.ts';
import { PrecompileError } from './capture.ts';
import { packShaders } from './shaderChunks.ts';

export interface EmitOptions {
  async: boolean;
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
    switch (node.kind) {
      case 'object':
        return record(
          Object.entries(node.entries).map(([key, item]) => [
            key,
            this.#surface(item, `${path}.${key}`),
          ]),
        );
      case 'array':
        return `[${node.items.map((item, idx) => this.#surface(item, `${path}[${idx}]`)).join(', ')}]`;
      case 'value':
        return json(node.value);
      case 'number':
        return node.value;
      case 'undefined':
        return 'undefined';
      case 'bigint':
        return `${node.value}n`;
      case 'typedArray':
        return `new ${node.type}(${json(node.values)})`;
      case 'schema':
        return this.#schema(node.id);
      case 'arrayOf': {
        const array = schemas[node.id] as Extract<SchemaArtifact, { type: 'array' | 'disarray' }>;
        return `__d.${array.type}Of(${this.#describedSchema(array.element)})`;
      }
      case 'buffer':
        return node.as ? `buffer${node.id}.as(${json(node.as)})` : `buffer${node.id}`;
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
    return `${node.kind}${node.id}`;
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
  return new Emitter(artifact).emit(options);
}
