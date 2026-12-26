import { roundUp } from '../mathUtils.ts';
import { DEV } from '../shared/env.ts';
import { logger } from '../tgpuLogger.ts';
import { isDisarray, isLooseDecorated, isUnstruct } from './dataTypes.ts';
import { offsetsForProps } from './offsets.ts';
import { sizeOf } from './sizeOf.ts';
import { strideOf } from './schemaMemoryLayout.ts';
import { formatToWGSLType, isPackedData } from './vertexFormatData.ts';
import * as wgsl from './wgslTypes.ts';

export type JITPreference = 'auto' | 'disabled';

let jitPreference: JITPreference = 'auto';
let evalAllowedInEnv: boolean | undefined;

/**
 * Controls whether TypeGPU is allowed to generate code at runtime (via `new Function`)
 * to speed up writing data into buffers and reading it back.
 *
 * - `'auto'` (default) - checks lazily if eval is allowed in the environment, and uses it if so.
 * - `'disabled'` - never uses eval, falls back to the default reader and writer. Useful in environments
 *   with a strict Content Security Policy, where even probing for eval reports a violation.
 *
 * @returns The previous preference, useful for restoring it later.
 */
export function setGlobalJITPreference(preference: JITPreference): JITPreference {
  const previous = jitPreference;
  jitPreference = preference;
  return previous;
}

function isEvalAllowed(): boolean {
  if (evalAllowedInEnv === undefined) {
    try {
      // oxlint-disable-next-line typescript-eslint/no-implied-eval typescript-eslint/no-new
      new Function('return true');
      evalAllowedInEnv = true;
    } catch {
      evalAllowedInEnv = false;
    }
  }
  return evalAllowedInEnv;
}

export type CompiledWriter = (
  output: DataView,
  offset: number,
  value: unknown,
  littleEndian?: boolean,
  endOffset?: number,
) => void;

const compiledWriters = new WeakMap<wgsl.BaseData, CompiledWriter>();

let didWarnAboutEvalFallback = false;

const typeToPrimitive = {
  u32: 'u32',
  vec2u: 'u32',
  vec3u: 'u32',
  vec4u: 'u32',
  u16: 'u16',

  i32: 'i32',
  vec2i: 'i32',
  vec3i: 'i32',
  vec4i: 'i32',

  f32: 'f32',
  vec2f: 'f32',
  vec3f: 'f32',
  vec4f: 'f32',

  f16: 'f16',
  vec2h: 'f16',
  vec3h: 'f16',
  vec4h: 'f16',

  mat2x2f: 'f32',
  mat3x3f: 'f32',
  mat4x4f: 'f32',
} as const;

const vertexFormatToPrimitive = {
  uint8: 'u8',
  uint8x2: 'u8',
  uint8x4: 'u8',
  sint8: 'i8',
  sint8x2: 'i8',
  sint8x4: 'i8',
  unorm8: 'u8',
  unorm8x2: 'u8',
  unorm8x4: 'u8',
  snorm8: 'i8',
  snorm8x2: 'i8',
  snorm8x4: 'i8',
  uint16: 'u16',
  uint16x2: 'u16',
  uint16x4: 'u16',
  sint16: 'i16',
  sint16x2: 'i16',
  sint16x4: 'i16',
  unorm16: 'u16',
  unorm16x2: 'u16',
  unorm16x4: 'u16',
  snorm16: 'i16',
  snorm16x2: 'i16',
  snorm16x4: 'i16',
  float16: 'f16',
  float16x2: 'f16',
  float16x4: 'f16',
  float32: 'f32',
  float32x2: 'f32',
  float32x3: 'f32',
  float32x4: 'f32',
  uint32: 'u32',
  uint32x2: 'u32',
  uint32x3: 'u32',
  uint32x4: 'u32',
  sint32: 'i32',
  sint32x2: 'i32',
  sint32x3: 'i32',
  sint32x4: 'i32',
} as const;

const primitiveToWriteFunction = {
  u32: 'setUint32',
  i32: 'setInt32',
  f32: 'setFloat32',
  u16: 'setUint16',
  i16: 'setInt16',
  f16: 'setFloat16',
  u8: 'setUint8',
  i8: 'setInt8',
} as const;

/**
 * @privateRemarks
 * based on the `Channel Formats` table https://www.w3.org/TR/WGSL/#texel-formats
 */
const vertexFormatValueTransform = {
  unorm8: (value: string) => `Math.round(${value} * 255)`,
  unorm8x2: (value: string) => `Math.round(${value} * 255)`,
  unorm8x4: (value: string) => `Math.round(${value} * 255)`,
  snorm8: (value: string) => `Math.round(${value} * 127)`,
  snorm8x2: (value: string) => `Math.round(${value} * 127)`,
  snorm8x4: (value: string) => `Math.round(${value} * 127)`,
  unorm16: (value: string) => `Math.round(${value} * 65535)`,
  unorm16x2: (value: string) => `Math.round(${value} * 65535)`,
  unorm16x4: (value: string) => `Math.round(${value} * 65535)`,
  snorm16: (value: string) => `Math.round(${value} * 32767)`,
  snorm16x2: (value: string) => `Math.round(${value} * 32767)`,
  snorm16x4: (value: string) => `Math.round(${value} * 32767)`,
} as const;

const specialPackedFormats = {
  'unorm10-10-10-2': {
    writeFunction: 'setUint32',
    generator: (offsetExpr: string, valueExpr: string) =>
      `output.setUint32(${offsetExpr}, (Math.round(Math.max(0, Math.min(1, ${valueExpr}.x))*1023)&0x3FF)|((Math.round(Math.max(0, Math.min(1, ${valueExpr}.y))*1023)&0x3FF)<<10)|((Math.round(Math.max(0, Math.min(1, ${valueExpr}.z))*1023)&0x3FF)<<20)|((Math.round(Math.max(0, Math.min(1, ${valueExpr}.w))*3)&3)<<30), littleEndian);\n`,
  },
  'unorm8x4-bgra': {
    writeFunction: 'setUint8',
    generator: (offsetExpr: string, valueExpr: string) => {
      const bgraComponents = ['z', 'y', 'x', 'w'];
      return bgraComponents
        .map(
          (c, idx) =>
            `output.setUint8((${offsetExpr} + ${idx}), Math.round(${valueExpr}.${c} * 255), littleEndian);\n`,
        )
        .join('');
    },
  },
} as const;

export function buildWriter(
  node: wgsl.BaseData,
  offsetExpr: string,
  valueExpr: string,
  depth = 0,
  partial = false,
): string {
  const emitWrite = (writeFunc: string, addr: string, value: string): string =>
    partial
      ? `if (${addr} < endOffset) { output.${writeFunc}(${addr}, ${value}, littleEndian); }\n`
      : `output.${writeFunc}(${addr}, ${value}, littleEndian);\n`;

  const emitBlock = (addr: string, block: string): string =>
    partial ? `if (${addr} < endOffset) {\n${block}}\n` : block;

  function go(node: wgsl.BaseData, offsetExpr: string, valueExpr: string, depth: number): string {
    const loopVar = ['i', 'j', 'k'][depth] || `i${depth}`;

    if (wgsl.isAtomic(node) || wgsl.isDecorated(node) || isLooseDecorated(node)) {
      return go(node.inner, offsetExpr, valueExpr, depth);
    }

    if (wgsl.isWgslStruct(node) || isUnstruct(node)) {
      return Object.entries(offsetsForProps(node))
        .map(([key, propOffset]) => {
          const subSchema = node.propTypes[key];
          return subSchema
            ? go(subSchema, `(${offsetExpr} + ${propOffset.offset})`, `${valueExpr}.${key}`, depth)
            : '';
        })
        .join('');
    }

    if (wgsl.isWgslArray(node) || isDisarray(node)) {
      if (node.elementCount === 0) {
        throw new Error('Cannot write using a runtime-sized schema.');
      }

      const elementSize = strideOf(node);
      const totalSize = node.elementCount * elementSize;

      const copyLen = partial
        ? `Math.min(${valueExpr}.byteLength, Math.max(0, endOffset - (${offsetExpr})))`
        : `Math.min(${valueExpr}.byteLength, ${totalSize})`;

      let code = `if (ArrayBuffer.isView(${valueExpr})) {\n`;
      code += `  new Uint8Array(output.buffer).set(new Uint8Array(${valueExpr}.buffer, ${valueExpr}.byteOffset, ${copyLen}), output.byteOffset + (${offsetExpr}));\n`;
      code += `} else {\n`;
      code += `for (let ${loopVar} = 0; ${loopVar} < ${node.elementCount}; ${loopVar}++) {\n`;
      if (partial) {
        code += `if ((${offsetExpr} + ${loopVar} * ${elementSize}) >= endOffset) return;\n`;
      }
      code += go(
        node.elementType,
        `(${offsetExpr} + ${loopVar} * ${elementSize})`,
        `${valueExpr}[${loopVar}]`,
        depth + 1,
      );
      code += '}\n';
      code += '}\n';
      return code;
    }

    if (wgsl.isVec(node)) {
      if (wgsl.isVecBool(node)) {
        throw new Error('Compiled writers do not support boolean vectors');
      }

      const primitive = typeToPrimitive[node.type];
      const componentSize = sizeOf(node.primitive);
      const writeFunc = primitiveToWriteFunction[primitive];

      return Array.from({ length: node.componentCount }, (_, i) =>
        emitWrite(writeFunc, `(${offsetExpr} + ${i * componentSize})`, `${valueExpr}[${i}]`),
      ).join('');
    }

    if (wgsl.isMat(node)) {
      const primitive = typeToPrimitive[node.type];
      const writeFunc = primitiveToWriteFunction[primitive];
      const matSize = wgsl.isMat2x2f(node) ? 2 : wgsl.isMat3x3f(node) ? 3 : 4;
      const components = ['x', 'y', 'z', 'w'];
      const wgslElementStride = roundUp(matSize, 2);

      return Array.from({ length: matSize * wgslElementStride }, (_, idx) => {
        const col = Math.floor(idx / wgslElementStride);
        const row = idx % wgslElementStride;
        const addr = `(${offsetExpr} + ${idx * 4})`;
        if (row >= matSize) {
          // mat3x3f padding
          return emitWrite(writeFunc, addr, '0');
        }
        const packedIndex = col * matSize + row;
        return emitWrite(
          writeFunc,
          addr,
          `ArrayBuffer.isView(${valueExpr}) ? ${valueExpr}[${
            idx
          }] : Array.isArray(${valueExpr}) ? ${valueExpr}[${packedIndex}] : ${valueExpr}.columns[${
            col
          }].${components[row]}`,
        );
      }).join('');
    }

    if (isPackedData(node)) {
      const formatName = node.type;

      if (formatName in specialPackedFormats) {
        const handler = specialPackedFormats[formatName as keyof typeof specialPackedFormats];
        return emitBlock(`(${offsetExpr})`, handler.generator(offsetExpr, valueExpr));
      }

      const primitive = vertexFormatToPrimitive[formatName as keyof typeof vertexFormatToPrimitive];
      const writeFunc = primitiveToWriteFunction[primitive];
      const wgslType = formatToWGSLType[formatName];
      const componentCount = wgsl.isVec(wgslType) ? wgslType.componentCount : 1;
      const componentSize =
        primitive === 'u8' || primitive === 'i8'
          ? 1
          : primitive === 'u16' || primitive === 'i16' || primitive === 'f16'
            ? 2
            : 4;
      const components = ['x', 'y', 'z', 'w'];
      const transform =
        vertexFormatValueTransform[formatName as keyof typeof vertexFormatValueTransform];

      return Array.from({ length: componentCount }, (_, idx) => {
        const accessor = componentCount === 1 ? valueExpr : `${valueExpr}.${components[idx]}`;
        const value = transform ? transform(accessor) : accessor;
        return emitWrite(writeFunc, `(${offsetExpr} + ${idx * componentSize})`, value);
      }).join('');
    }

    if (!Object.hasOwn(typeToPrimitive, node.type)) {
      throw new Error(`Primitive ${node.type} is unsupported by compiled writer`);
    }

    const primitive = typeToPrimitive[node.type as keyof typeof typeToPrimitive];
    return emitWrite(primitiveToWriteFunction[primitive], offsetExpr, valueExpr);
  }

  return go(node, offsetExpr, valueExpr, depth);
}

export function canGenerateCode(): boolean {
  if (jitPreference === 'disabled') {
    return false;
  }

  if (!isEvalAllowed()) {
    if (DEV && !didWarnAboutEvalFallback) {
      logger.warn(
        'fallback',
        'This environment does not allow eval - using slower readers and writers as fallback',
      );
      didWarnAboutEvalFallback = true;
    }
    return false;
  }

  return true;
}

export function getCompiledWriter(schema: wgsl.BaseData): CompiledWriter | undefined {
  if (!canGenerateCode()) {
    return undefined;
  }

  const cached = compiledWriters.get(schema);
  if (cached) {
    return cached;
  }

  try {
    const fullBody = buildWriter(schema, 'offset', 'value', 0, false);
    const partialBody = buildWriter(schema, 'offset', 'value', 0, true);
    const body = `if (offset > 0 || endOffset < output.byteLength) {\n${partialBody}} else {\n${fullBody}}\n`;

    // oxlint-disable-next-line typescript-eslint/no-implied-eval
    const fn = new Function(
      'output',
      'offset',
      'value',
      'littleEndian=true',
      'endOffset=output.byteLength',
      body,
    ) as CompiledWriter;

    compiledWriters.set(schema, fn);
    return fn;
  } catch (error) {
    if (DEV) {
      logger.warn(
        'fallback',
        `Failed to compile writer for schema: ${schema}\nReason: ${
          error instanceof Error ? error.message : String(error)
        }\nFalling back to default writer`,
      );
    }
  }
}

export type CompiledReader = (input: DataView, offset: number, littleEndian: boolean) => unknown;

const compiledReaders = new WeakMap<wgsl.BaseData, CompiledReader | null>();

// Schemas the compiled reader does not cover on purpose; they use the default reader without a warning
class UnsupportedByReader extends Error {}

// Where the default reader stops reading: it skips trailing padding of structs and arrays without reading it
function readEndOf(node: wgsl.BaseData): number {
  if (wgsl.isAtomic(node) || wgsl.isDecorated(node) || isLooseDecorated(node)) {
    return readEndOf(node.inner);
  }
  if (wgsl.isWgslStruct(node) || isUnstruct(node)) {
    return Math.max(
      0,
      ...Object.entries(offsetsForProps(node)).map(
        ([key, { offset }]) => offset + readEndOf(node.propTypes[key] as wgsl.BaseData),
      ),
    );
  }
  if (wgsl.isWgslArray(node) || isDisarray(node)) {
    return (node.elementCount - 1) * strideOf(node) + readEndOf(node.elementType);
  }
  return sizeOf(node);
}

function compileReader(schema: wgsl.BaseData): CompiledReader {
  const constructors: Record<string, unknown> = {};
  const helpers: Record<string, string> = {};
  let code = '';
  let arrayCount = 0;

  const read = (type: string, addr: string) => {
    const primitive = typeToPrimitive[type as keyof typeof typeToPrimitive];
    const readFunc = primitiveToWriteFunction[primitive]?.replace('set', 'get');
    if (!readFunc || !(readFunc in DataView.prototype)) {
      throw new UnsupportedByReader(`Type ${type} is unsupported by compiled reader`);
    }
    return `input.${readFunc}(${addr}, littleEndian)`;
  };

  // Emits the loops that fill arrays into `code`, and returns the expression for the value
  function go(node: wgsl.BaseData, offsetExpr: string): string {
    if (wgsl.isAtomic(node) || wgsl.isDecorated(node) || isLooseDecorated(node)) {
      return go(node.inner, offsetExpr);
    }

    if (wgsl.isWgslStruct(node) || isUnstruct(node)) {
      const props = Object.entries(offsetsForProps(node)).map(
        ([key, { offset }]) =>
          `${JSON.stringify(key)}: ${go(node.propTypes[key] as wgsl.BaseData, `${offsetExpr} + ${offset}`)}`,
      );
      return `{ ${props.join(', ')} }`;
    }

    if (wgsl.isWgslArray(node) || isDisarray(node)) {
      if (node.elementCount === 0) {
        throw new UnsupportedByReader('Cannot read using a runtime-sized schema.');
      }
      const id = arrayCount++;
      code += `const a${id} = [];\nfor (let i${id} = 0; i${id} < ${node.elementCount}; i${id}++) {\n`;
      const element = go(node.elementType, `${offsetExpr} + i${id} * ${strideOf(node)}`);
      code += `a${id}.push(${element});\n}\n`;
      return `a${id}`;
    }

    if (wgsl.isVec(node) || wgsl.isMat(node)) {
      // 'vec3f', 'mat3x3f' and their f16 versions all keep the dimension at index 3
      const rows = Number(node.type[3]);
      const columns = wgsl.isVec(node) ? 1 : rows;
      const columnStride = sizeOf(node) / columns;
      const scalarSize = sizeOf(node.primitive);
      const elements = Array.from({ length: columns * rows }, (_, i) =>
        read(
          node.type,
          `${offsetExpr} + ${Math.floor(i / rows) * columnStride + (i % rows) * scalarSize}`,
        ),
      );
      // The schema call copies its arguments, which costs more than reading them
      constructors[node.type] = (node as unknown as () => object)().constructor;
      // Values from the buffer skip the casts, but non-finite floats still go through them to throw
      const args = elements.map((_, i) => `v${i}`).join(', ');
      const finite = node.primitive.type.startsWith('f')
        ? `Number.isFinite(${args.replaceAll(', ', ' + ')})`
        : 'true';
      helpers[node.type] =
        `const make_${node.type} = (${args}) => ${finite} ? new ${node.type}(${args}, true) : new ${node.type}(${args});`;
      return `make_${node.type}(${elements.join(', ')})`;
    }

    return read(node.type, offsetExpr);
  }

  const result = go(schema, 'offset');
  // A buffer too short for what the default reader reads is an error in both
  const bounds = `if (offset + ${readEndOf(schema)} > input.byteLength) throw new RangeError('Buffer too short for the schema');\n`;
  // oxlint-disable-next-line typescript-eslint/no-implied-eval
  return new Function(
    `{ ${Object.keys(constructors).join(', ')} }`,
    `${Object.values(helpers).join('\n')}\nreturn (input, offset, littleEndian) => {\n${bounds}${code}return ${result};\n}`,
  )(constructors) as CompiledReader;
}

export function getCompiledReader(schema: wgsl.BaseData): CompiledReader | null {
  if (!canGenerateCode()) {
    return null;
  }

  let reader = compiledReaders.get(schema);
  if (reader === undefined) {
    try {
      reader = compileReader(schema);
    } catch (error) {
      reader = null;
      if (DEV && !(error instanceof UnsupportedByReader)) {
        logger.warn(
          'fallback',
          `Failed to compile reader for schema: ${schema}\nReason: ${
            error instanceof Error ? error.message : String(error)
          }\nFalling back to default reader`,
        );
      }
    }
    compiledReaders.set(schema, reader);
  }
  return reader;
}
