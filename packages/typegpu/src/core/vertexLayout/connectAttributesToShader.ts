import { invariant } from '../../errors.ts';
import { isBuiltin } from '../../data/attributes.ts';
import { getCustomLocation } from '../../data/dataTypes.ts';
import { isData } from '../../data/dataTypes.ts';
import type { AnyVertexAttribs, TgpuVertexAttrib } from '../../shared/vertexFormat.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { withLocations } from '../function/ioSchema.ts';
import type { TgpuVertexFn } from '../function/tgpuVertexFn.ts';
import type { INTERNAL_TgpuVertexAttrib, TgpuVertexLayout } from './vertexLayout.ts';

export interface ConnectAttributesToShaderResult {
  usedVertexLayouts: TgpuVertexLayout[];
  bufferDefinitions: GPUVertexBufferLayout[];
}

export function isAttribute(value: unknown): value is TgpuVertexAttrib & INTERNAL_TgpuVertexAttrib {
  return typeof (value as TgpuVertexAttrib & INTERNAL_TgpuVertexAttrib)?.format === 'string';
}

export function connectAttributesToShader(
  shaderInputLayout: TgpuVertexFn.In | Map<string, number>,
  attributes: AnyVertexAttribs,
): ConnectAttributesToShaderResult {
  const usedVertexLayouts: TgpuVertexLayout[] = [];

  if (isData(shaderInputLayout)) {
    // Expecting a single attribute, no record.
    if (!isAttribute(attributes)) {
      throw new Error(
        'Shader expected a single attribute, not a record of attributes to be passed in.',
      );
    }

    usedVertexLayouts.push(attributes._layout);

    return {
      usedVertexLayouts,
      bufferDefinitions: [
        {
          arrayStride: attributes._layout.stride,
          stepMode: attributes._layout.stepMode,
          attributes: [
            {
              format: attributes.format,
              offset: attributes.offset,
              shaderLocation: getCustomLocation(shaderInputLayout) ?? 0,
            },
          ],
        },
      ],
    };
  }

  const bufferDefinitions: GPUVertexBufferLayout[] = [];
  const layoutToAttribListMap = new WeakMap<TgpuVertexLayout, GPUVertexAttribute[]>();

  const members =
    shaderInputLayout instanceof Map
      ? shaderInputLayout
      : Object.entries(withLocations(shaderInputLayout as Record<string, BaseData>));
  for (const [key, member] of members) {
    if (typeof member !== 'number' && isBuiltin(member)) {
      continue;
    }

    const matchingAttribute = (attributes as Record<string, TgpuVertexAttrib>)[key] as
      | (TgpuVertexAttrib & INTERNAL_TgpuVertexAttrib)
      | undefined;

    if (!matchingAttribute) {
      throw new Error(`An attribute by the name of '${key}' was not provided to the shader.`);
    }

    const layout = matchingAttribute._layout;
    let attribList = layoutToAttribListMap.get(layout);
    if (!attribList) {
      // First time seeing this layout
      usedVertexLayouts.push(layout);

      attribList = [];
      bufferDefinitions.push({
        arrayStride: layout.stride,
        stepMode: layout.stepMode,
        attributes: attribList,
      });
      layoutToAttribListMap.set(layout, attribList);
    }

    const shaderLocation = typeof member === 'number' ? member : getCustomLocation(member);
    // withLocations gives every input that isn't a builtin one
    invariant(shaderLocation !== undefined, () => `Missing location for vertex input '${key}'.`);

    attribList.push({
      format: matchingAttribute.format,
      offset: matchingAttribute.offset,
      shaderLocation,
    });
  }

  return { usedVertexLayouts, bufferDefinitions };
}
