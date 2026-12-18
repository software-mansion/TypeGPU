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
 * to speed up writing data into buffers.
 *
 * - `'auto'` (default) - checks lazily if eval is allowed in the environment, and uses it if so.
 * - `'disabled'` - never uses eval, falls back to the default writer. Useful in environments
 *   with a strict Content Security Policy, where even probing for eval reports a violation.
 */
export function setGlobalJITPreference(preference: JITPreference): void {
  jitPreference = preference;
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

const scalarWriters = {
  u32: 'setUint32',
  i32: 'setInt32',
  f32: 'setFloat32',
  u16: 'setUint16',
  f16: 'setFloat16',
} as const;

// Vertex formats with the same component encoding differ only in their lane count.
// DataView method, bytes per component and optional normalization scale.
const vertexComponents = {
  uint8: ['setUint8', 1],
  sint8: ['setInt8', 1],
  unorm8: ['setUint8', 1, 255],
  snorm8: ['setInt8', 1, 127],
  uint16: ['setUint16', 2],
  sint16: ['setInt16', 2],
  unorm16: ['setUint16', 2, 65535],
  snorm16: ['setInt16', 2, 32767],
  float16: ['setFloat16', 2],
  float32: ['setFloat32', 4],
  uint32: ['setUint32', 4],
  sint32: ['setInt32', 4],
} as const;

const specialPackedFormats = {
  'unorm10-10-10-2': (offsetExpr: string, valueExpr: string) =>
    `output.setUint32(${offsetExpr}, (Math.round(Math.max(0, Math.min(1, ${valueExpr}.x))*1023)&0x3FF)|((Math.round(Math.max(0, Math.min(1, ${valueExpr}.y))*1023)&0x3FF)<<10)|((Math.round(Math.max(0, Math.min(1, ${valueExpr}.z))*1023)&0x3FF)<<20)|((Math.round(Math.max(0, Math.min(1, ${valueExpr}.w))*3)&3)<<30), littleEndian);\n`,
  'unorm8x4-bgra': (offsetExpr: string, valueExpr: string) => {
    const bgraComponents = ['z', 'y', 'x', 'w'];
    return bgraComponents
      .map(
        (c, idx) =>
          `output.setUint8((${offsetExpr} + ${idx}), Math.round(${valueExpr}.${c} * 255), littleEndian);\n`,
      )
      .join('');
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

      const componentSize = sizeOf(node.primitive);
      const writeFunc = scalarWriters[node.primitive.type];

      return Array.from({ length: node.componentCount }, (_, i) =>
        emitWrite(writeFunc, `(${offsetExpr} + ${i * componentSize})`, `${valueExpr}[${i}]`),
      ).join('');
    }

    if (wgsl.isMat(node)) {
      const writeFunc = scalarWriters[node.primitive.type];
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
        return emitBlock(`(${offsetExpr})`, handler(offsetExpr, valueExpr));
      }

      const component = formatName.split('x')[0] as keyof typeof vertexComponents;
      const [writeFunc, componentSize, scale] = vertexComponents[component];
      const wgslType = formatToWGSLType[formatName];
      const componentCount = wgsl.isVec(wgslType) ? wgslType.componentCount : 1;
      const components = ['x', 'y', 'z', 'w'];

      return Array.from({ length: componentCount }, (_, idx) => {
        const accessor = componentCount === 1 ? valueExpr : `${valueExpr}.${components[idx]}`;
        const value = scale ? `Math.round(${accessor} * ${scale})` : accessor;
        return emitWrite(writeFunc, `(${offsetExpr} + ${idx * componentSize})`, value);
      }).join('');
    }

    if (!Object.hasOwn(scalarWriters, node.type)) {
      throw new Error(`Primitive ${node.type} is unsupported by compiled writer`);
    }

    return emitWrite(scalarWriters[node.type as keyof typeof scalarWriters], offsetExpr, valueExpr);
  }

  return go(node, offsetExpr, valueExpr, depth);
}

export function getCompiledWriter(schema: wgsl.BaseData): CompiledWriter | undefined {
  if (jitPreference === 'disabled') {
    return undefined;
  }

  if (!isEvalAllowed()) {
    if (DEV && !didWarnAboutEvalFallback) {
      logger.warn(
        'fallback',
        'This environment does not allow eval - using default writer as fallback',
      );
      didWarnAboutEvalFallback = true;
    }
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
