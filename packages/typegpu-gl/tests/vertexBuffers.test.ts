import { describe, expect, vi } from 'vitest';
import { d, tgpu } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

const Vertex = d.unstruct({ pos: d.float32x2, color: d.unorm8x4 });
const vertexLayout = tgpu.vertexLayout((n) => d.disarrayOf(Vertex, n));
const instanceLayout = tgpu.vertexLayout((n) => d.arrayOf(d.vec2i, n), 'instance');

const vertex = tgpu.vertexFn({
  in: { pos: d.vec2f, color: d.vec4f, cell: d.vec2i, instance: d.builtin.instanceIndex },
  out: { position: d.builtin.position, color: d.vec4f },
})(({ pos, color, cell, instance }) => {
  'use gpu';
  return { position: d.vec4f(pos + d.vec2f(cell), d.f32(instance), 1), color };
});

const fragment = tgpu.fragmentFn({ in: { color: d.vec4f }, out: d.vec4f })(({ color }) => {
  'use gpu';
  return color;
});

function locationOf(gl: WebGL2RenderingContext, name: string): number {
  const source = vi.mocked(gl.shaderSource).mock.calls[0]?.[1] ?? '';
  const match = new RegExp(`layout\\(location=(\\d+)\\) in \\w+ _in_${name};`).exec(source);
  if (!match) throw new Error(`No vertex input '${name}' in:\n${source}`);
  return Number(match[1]);
}

function setup(gl: WebGL2RenderingContext) {
  const root = initWithGL({ gl });
  const vertices = root
    .createBuffer(d.disarrayOf(Vertex, 3), [
      { pos: d.vec2f(0, 0), color: d.vec4f(1, 0, 0, 1) },
      { pos: d.vec2f(1, 0), color: d.vec4f(0, 1, 0, 1) },
      { pos: d.vec2f(0, 1), color: d.vec4f(0, 0, 1, 1) },
    ])
    .$usage('vertex');
  const cells = root
    .createBuffer(d.arrayOf(d.vec2i, 2), [d.vec2i(1, 2), d.vec2i(3, 4)])
    .$usage('vertex');
  const pipeline = root
    .createRenderPipeline({
      vertex,
      fragment,
      attribs: { ...vertexLayout.attrib, cell: instanceLayout.attrib },
    })
    .with(vertexLayout, vertices)
    .with(instanceLayout, cells);
  return { root, vertices, cells, pipeline };
}

describe('TgpuRootWebGL - vertex buffers', () => {
  it('points each vertex input at its attribute, with the layout of its format', ({ gl }) => {
    const { pipeline } = setup(gl);
    pipeline.draw(3, 2);

    const [pos, color, cell] = ['pos', 'color', 'cell'].map((name) => locationOf(gl, name));
    // unstruct: no padding, so the stride is 8 + 4
    expect(gl.vertexAttribPointer).toHaveBeenCalledWith(pos, 2, gl.FLOAT, false, 12, 0);
    expect(gl.vertexAttribPointer).toHaveBeenCalledWith(color, 4, gl.UNSIGNED_BYTE, true, 12, 8);
    expect(gl.vertexAttribIPointer).toHaveBeenCalledWith(cell, 2, gl.INT, 8, 0);
    expect(gl.vertexAttribDivisor).toHaveBeenCalledWith(pos, 0);
    expect(gl.vertexAttribDivisor).toHaveBeenCalledWith(cell, 1);
    for (const location of [pos, color, cell]) {
      expect(gl.enableVertexAttribArray).toHaveBeenCalledWith(location);
      // The vertex array is shared by every pipeline of the root
      expect(gl.disableVertexAttribArray).toHaveBeenCalledWith(location);
    }
    expect(gl.drawArraysInstanced).toHaveBeenCalledWith(gl.TRIANGLES, 0, 3, 2);
  });

  it('uploads a buffer once, and again only after it changed', ({ gl }) => {
    const { pipeline, vertices } = setup(gl);
    pipeline.draw(3, 2);
    pipeline.draw(3, 2);
    expect(
      vi.mocked(gl.bufferData).mock.calls.filter(([target]) => target === gl.ARRAY_BUFFER),
    ).toHaveLength(2);

    vertices.patch({ 0: { pos: d.vec2f(5, 5) } });
    pipeline.draw(3, 2);
    const uploads = vi
      .mocked(gl.bufferData)
      .mock.calls.filter(([target]) => target === gl.ARRAY_BUFFER);
    expect(uploads).toHaveLength(3);
    expect([...new Float32Array((uploads[2]?.[1] as Uint8Array).buffer, 0, 2)]).toEqual([5, 5]);
  });

  it('starts instance attributes at the first instance, and tells the shader', ({ gl }) => {
    const { pipeline } = setup(gl);
    pipeline.draw(3, 1, 0, 1);

    expect(gl.vertexAttribIPointer).toHaveBeenCalledWith(locationOf(gl, 'cell'), 2, gl.INT, 8, 8);
    const source = vi.mocked(gl.shaderSource).mock.calls[0]?.[1] ?? '';
    expect(source).toContain('uniform uint instanceBase;');
    expect(source).toContain('(uint(gl_InstanceID) + instanceBase)');
    expect(gl.uniform1ui).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'instanceBase' }),
      1,
    );
  });

  it('draws indexed with u16 and u32 indices, from the first index and base vertex', ({ gl }) => {
    const { root, pipeline } = setup(gl);
    const u16 = root.createBuffer(d.arrayOf(d.u16, 4), [0, 1, 2, 0]).$usage('index');
    const u32 = root.createBuffer(d.arrayOf(d.u32, 3), [0, 1, 2]).$usage('index');

    pipeline.withIndexBuffer(u16, 1).drawIndexed(3, 1, 0);
    expect(gl.drawElements).toHaveBeenLastCalledWith(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 2);
    expect(gl.bufferData).toHaveBeenCalledWith(
      gl.ELEMENT_ARRAY_BUFFER,
      expect.any(Uint8Array),
      gl.DYNAMIC_DRAW,
    );

    pipeline.withIndexBuffer(u32).drawIndexed(2, 4, 1, 1, 0);
    expect(gl.drawElementsInstanced).toHaveBeenLastCalledWith(
      gl.TRIANGLES,
      2,
      gl.UNSIGNED_INT,
      4,
      4,
    );
    // The base vertex moves the per-vertex attributes, not the per-instance ones
    expect(gl.vertexAttribPointer).toHaveBeenLastCalledWith(
      locationOf(gl, 'color'),
      4,
      gl.UNSIGNED_BYTE,
      true,
      12,
      20,
    );
    expect(gl.vertexAttribIPointer).toHaveBeenLastCalledWith(
      locationOf(gl, 'cell'),
      2,
      gl.INT,
      8,
      0,
    );
  });

  it('adds the base vertex to vertex_index', ({ gl }) => {
    const root = initWithGL({ gl });
    const indices = root.createBuffer(d.arrayOf(d.u32, 3), [0, 1, 2]).$usage('index');
    root
      .createRenderPipeline({
        vertex: ({ $vertexIndex }) => {
          'use gpu';
          return { $position: d.vec4f(d.f32($vertexIndex), 0, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f(1);
        },
      })
      .withIndexBuffer(indices)
      .drawIndexed(3, 1, 0, 7);
    const source = vi.mocked(gl.shaderSource).mock.calls[0]?.[1] ?? '';
    expect(source).toContain('uniform int vertexBase;');
    expect(source).toContain('uint((gl_VertexID + vertexBase))');
    expect(gl.uniform1i).toHaveBeenCalledWith(expect.objectContaining({ name: 'vertexBase' }), 7);
  });

  it('reads 10-10-10-2 attributes as packed normalized integers', ({ gl }) => {
    const root = initWithGL({ gl });
    const layout = tgpu.vertexLayout((n) => d.disarrayOf(d.unorm10_10_10_2, n));
    const buffer = root.createBuffer(d.disarrayOf(d.unorm10_10_10_2, 3)).$usage('vertex');
    root
      .createRenderPipeline({
        vertex: tgpu.vertexFn({ in: { v: d.vec4f }, out: { position: d.builtin.position } })(
          ({ v }) => {
            'use gpu';
            return { position: v };
          },
        ),
        fragment: () => {
          'use gpu';
          return d.vec4f(1);
        },
        attribs: { v: layout.attrib },
      })
      .with(layout, buffer)
      .draw(3);
    expect(gl.vertexAttribPointer).toHaveBeenCalledWith(
      0,
      4,
      gl.UNSIGNED_INT_2_10_10_10_REV,
      true,
      4,
      0,
    );
  });

  it('deletes its GL buffers when destroyed, and with the root', ({ gl }) => {
    const { root, pipeline, vertices, cells } = setup(gl);
    pipeline.draw(3, 2);
    const created = vi.mocked(gl.createBuffer).mock.results.map((r) => r.value);
    expect(created).toHaveLength(2);
    vertices.destroy();
    expect(gl.deleteBuffer).toHaveBeenCalledExactlyOnceWith(created[0]);
    root.destroy();
    expect(gl.deleteBuffer).toHaveBeenLastCalledWith(created[1]);
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(2);
    expect(cells.destroyed).toBe(true);
  });
});

describe('TgpuRootWebGL - vertex buffer errors', () => {
  const plain = (format: Parameters<typeof d.disarrayOf>[0]) => {
    const layout = tgpu.vertexLayout((n) => d.disarrayOf(format, n));
    return {
      layout,
      descriptor: {
        vertex: tgpu.vertexFn({ in: { v: d.vec4f }, out: { position: d.builtin.position } })(
          ({ v }) => {
            'use gpu';
            return { position: v };
          },
        ),
        fragment: () => {
          'use gpu';
          return d.vec4f(1);
        },
        // oxlint-disable-next-line typescript/no-explicit-any -- any format, checked at runtime
        attribs: { v: layout.attrib as any },
      },
    };
  };

  it('rejects BGRA attributes, which WebGL 2 has no format for', ({ gl }) => {
    const root = initWithGL({ gl });
    const { descriptor } = plain(d.unorm8x4_bgra);
    expect(() => root.createRenderPipeline(descriptor)).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'the 'unorm8x4-bgra' vertex format' (WebGL 2 has no BGRA vertex attributes). Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('rejects strides over 255 bytes', ({ gl }) => {
    const root = initWithGL({ gl });
    const Big = d.struct({
      v: d.vec4f,
      ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`pad${i}`, d.vec4f])),
    });
    const layout = tgpu.vertexLayout((n) => d.arrayOf(Big, n));
    expect(() =>
      root.createRenderPipeline({ ...plain(d.vec4f).descriptor, attribs: { v: layout.attrib.v } }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'a vertex layout with a stride of 272 bytes' (WebGL 2 strides are at most 255 bytes). Use WebGPU for full TypeGPU functionality.]`,
    );
  });

  it('rejects an integer format for a float input, which WebGL would read as garbage', ({ gl }) => {
    const root = initWithGL({ gl });
    const { descriptor } = plain(d.uint32x4);
    expect(() => root.createRenderPipeline(descriptor)).toThrowErrorMatchingInlineSnapshot(
      `[Error: The 'uint32x4' vertex format of the 'v' attribute can't be read as f32 in the shader, it needs u32.]`,
    );
  });

  it('needs every layout bound, and an index buffer for indexed draws', ({ gl }) => {
    const root = initWithGL({ gl });
    const { layout, descriptor } = plain(d.float32x4);
    const pipeline = root.createRenderPipeline(descriptor);
    expect(() => pipeline.draw(3)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Missing vertex buffer for layout 'layout'. Please provide it using pipeline.with(layout, buffer).]`,
    );
    const buffer = root.createBuffer(d.disarrayOf(d.float32x4, 3)).$usage('vertex');
    // drawIndexed without an index buffer, which the types don't allow
    const withoutIndices = pipeline.with(layout, buffer) as unknown as {
      drawIndexed(count: number): void;
    };
    expect(() => withoutIndices.drawIndexed(3)).toThrowErrorMatchingInlineSnapshot(
      `[Error: No index buffer was set for this draw call. Call .withIndexBuffer() first.]`,
    );
    const notVertex = root.createBuffer(d.disarrayOf(d.float32x4, 3));
    // The types require the usage, the root checks it anyway
    expect(() =>
      pipeline.with(layout, notVertex as unknown as typeof buffer).draw(3),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: buffer:<unnamed> is used as a vertex buffer, but it doesn't have the 'vertex' usage. Call .$usage('vertex') when creating the buffer.]`,
    );
  });

  it('rejects indirect buffers and bind groups', ({ gl }) => {
    const root = initWithGL({ gl });
    expect(() =>
      root.createBuffer(d.arrayOf(d.u32, 4)).$usage('indirect'),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'the 'indirect' buffer usage'. Use WebGPU for full TypeGPU functionality.]`,
    );
    const pipeline = root.createRenderPipeline(plain(d.float32x4).descriptor);
    // oxlint-disable-next-line typescript/no-explicit-any -- a bind group the root can't have made
    expect(() => pipeline.with({} as any)).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'pipeline.with() for anything but vertex layouts' (resources are bound to WebGL pipelines by the shader that uses them). Use WebGPU for full TypeGPU functionality.]`,
    );
  });
});
