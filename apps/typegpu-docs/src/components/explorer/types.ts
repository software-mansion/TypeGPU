import { d } from 'typegpu';
import { getName } from 'typegpu/~internal';

/** A piece of a printed type: plain text, or a reference to a struct in `TraceResult.structs`. */
export type TypeToken = string | { struct: number };

export interface TraceStructField {
  name: string;
  /** Attributes in WGSL syntax, e.g. `@align(16) @location(0)`. */
  attributes: string;
  type: TypeToken[];
  offset: number;
  size: number;
  align: number;
  /** Bytes between the end of this field and the start of the next one (or the struct's end). */
  padding: number;
}

export interface TraceStruct {
  id: number;
  name: string;
  /** Unstructs are tightly packed, and only exist in vertex buffers. */
  loose: boolean;
  size: number;
  align: number;
  fields: TraceStructField[];
}

interface Schema {
  type: string;
  [key: string]: unknown;
}

const storageAccess: Record<string, string> = {
  'write-only': 'write',
  'read-only': 'read',
  'read-write': 'read_write',
};

const isSchema = (value: unknown): value is Schema =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as { type?: unknown }).type === 'string';

export const isStructSchema = (value: unknown): value is Schema & { propTypes: object } =>
  isSchema(value) &&
  (value.type === 'struct' || value.type === 'unstruct') &&
  typeof value.propTypes === 'object';

/** Merges adjacent text tokens, so the result is easier to render and compare. */
function merge(tokens: TypeToken[]): TypeToken[] {
  const result: TypeToken[] = [];
  for (const token of tokens) {
    const last = result.at(-1);
    if (typeof token === 'string' && typeof last === 'string') {
      result[result.length - 1] = last + token;
    } else {
      result.push(token);
    }
  }
  return result;
}

export const typeText = (tokens: TypeToken[], structs: readonly TraceStruct[]) =>
  tokens
    .map((token) => (typeof token === 'string' ? token : (structs[token.struct]?.name ?? '?')))
    .join('');

/**
 * Describes schemas the way WGSL spells them, collecting the structs they use along the way.
 * Mirrors typegpu's `resolveData`, but without resolving anything.
 */
export class TypeCatalog {
  readonly structs: TraceStruct[] = [];
  #ids = new Map<object, number>();
  /** Names structs were actually declared under, which may have a suffix to stay unique. */
  #declaredNames = new Map<object, string>();

  noteDeclaredName(schema: unknown, name: string) {
    if (isStructSchema(schema)) {
      this.#declaredNames.set(schema, name);
      const id = this.#ids.get(schema);
      if (id !== undefined) this.structs[id].name = name;
    }
  }

  describe(schema: unknown): TypeToken[] {
    if (!isSchema(schema)) return ['unknown'];
    return merge(this.#tokens(schema));
  }

  structId(schema: Schema & { propTypes: object }): number {
    const known = this.#ids.get(schema);
    if (known !== undefined) return known;
    const id = this.structs.length;
    const loose = schema.type === 'unstruct';
    const entry: TraceStruct = {
      id,
      name: this.#declaredNames.get(schema) ?? getName(schema) ?? (loose ? 'unstruct' : 'struct'),
      loose,
      size: safe(() => d.sizeOf(schema as never)),
      align: loose ? 1 : safe(() => d.alignmentOf(schema as never)),
      fields: [],
    };
    this.#ids.set(schema, id);
    this.structs.push(entry);

    let cursor = 0;
    for (const [name, prop] of Object.entries(schema.propTypes as Record<string, Schema>)) {
      const align = loose ? (customAlign(prop) ?? 1) : safe(() => d.alignmentOf(prop as never), 1);
      const offset = Math.ceil(cursor / align) * align;
      const previous = entry.fields.at(-1);
      if (previous) previous.padding = offset - cursor;
      const size = safe(() => d.sizeOf(prop as never));
      entry.fields.push({
        name,
        attributes: attributesOf(prop),
        type: this.describe(prop),
        offset,
        size,
        align,
        padding: 0,
      });
      cursor = offset + size;
    }
    const last = entry.fields.at(-1);
    if (last) last.padding = Math.max(0, entry.size - cursor);
    return id;
  }

  #tokens(schema: Schema): TypeToken[] {
    const inner = () => (isSchema(schema.inner) ? this.#tokens(schema.inner) : ['unknown']);
    switch (schema.type) {
      case 'struct':
      case 'unstruct':
        return isStructSchema(schema) ? [{ struct: this.structId(schema) }] : [schema.type];
      case 'array':
      case 'disarray': {
        const element = isSchema(schema.elementType)
          ? this.#tokens(schema.elementType)
          : ['unknown'];
        // Runtime-sized arrays have no count.
        const count = typeof schema.elementCount === 'number' ? schema.elementCount : 0;
        return ['array<', ...element, count ? `, ${count}>` : '>'];
      }
      case 'atomic':
        return ['atomic<', ...inner(), '>'];
      case 'decorated':
      case 'loose-decorated':
        return inner();
      case 'ptr': {
        const space = String(schema.addressSpace);
        const access =
          space === 'storage' ? `, ${schema.access === 'read-write' ? 'read_write' : 'read'}` : '';
        return [`ptr<${space}, `, ...inner(), `${access}>`];
      }
    }
    if (schema.type.startsWith('texture_storage')) {
      return [
        `${schema.type}<${String(schema.format)}, ${storageAccess[String(schema.access)] ?? String(schema.access)}>`,
      ];
    }
    if (
      schema.type.startsWith('texture_') &&
      !schema.type.startsWith('texture_depth') &&
      schema.type !== 'texture_external' &&
      isSchema(schema.sampleType)
    ) {
      return [`${schema.type}<${schema.sampleType.type}>`];
    }
    return [schema.type];
  }
}

function safe(measure: () => number, fallback = 0) {
  try {
    return measure();
  } catch {
    return fallback;
  }
}

interface Attribute {
  type: string;
  params: unknown[];
}

const attribsOf = (schema: Schema): Attribute[] =>
  (schema.type === 'decorated' || schema.type === 'loose-decorated') &&
  Array.isArray(schema.attribs)
    ? (schema.attribs as Attribute[])
    : [];

/** Attributes in WGSL syntax, e.g. `@builtin(position)`, or an empty string. */
export function attributesOf(schema: unknown): string {
  if (!isSchema(schema)) return '';
  return attribsOf(schema)
    .map(({ type, params }) => (params.length ? `${type}(${params.join(', ')})` : type))
    .join(' ');
}

function customAlign(schema: Schema) {
  const align = attribsOf(schema).find((attribute) => attribute.type === '@align');
  return align ? Number(align.params[0]) : undefined;
}
