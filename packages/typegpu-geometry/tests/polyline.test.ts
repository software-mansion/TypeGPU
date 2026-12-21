import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { LineControlPoint, lines } from '@typegpu/geometry';
import { shaderCodes } from './fixtures.ts';

const points = [
  [-0.7, -0.2],
  [0, 0.6],
  [0.7, -0.2],
] as const;

const fragment = () => {
  'use gpu';
  return d.vec4f(1);
};

it('draws one indexed instance per segment using the default vertex shader', ({
  root,
  renderPassEncoder,
  device,
}) => {
  const view = root.createTexture({ size: [64, 64], format: 'rgba8unorm' }).$usage('render');
  const path = lines.bakeIndices(
    root,
    lines.polyline({
      points: [
        [-0.7, -0.2],
        [0, 0.6],
        [0.7, -0.2],
      ],
      width: 0.04,
      startCap: lines.buttCap(),
      endCap: lines.arrowCap({ length: 5.5 }),
    }),
  );
  const pipeline = root.createRenderPipeline({ vertex: path.vertex, fragment }).pipe(path.inject());
  pipeline.withColorAttachment({ view }).drawIndexed(path.indexCount, path.instanceCount);
  expect(renderPassEncoder.drawIndexed).toHaveBeenCalledWith(
    84,
    2,
    undefined,
    undefined,
    undefined,
  );
  const code = shaderCodes(device).join('\n');
  expect(code).toContain('fn butt');
  expect(code).toContain('join.fw * 5.5f');
  expect(code).toContain('max(i, 1u) - 1u');
  expect(code).toContain('min((i + 2u), 2u)');
  path.destroy();
  expect(path.indices.destroyed).toBe(true);
});

it('can specialize the built-in arrow independently at each end', ({ root }) => {
  const path = lines.bakeIndices(
    root,
    lines.polyline({
      points,
      width: 0.04,
      startCap: lines.arrowCap(),
      endCap: lines.arrowCap({ length: 4 }),
    }),
  );
  const code = tgpu.resolve([path.vertex]);
  expect(code).toContain('join.fw * 7.5f');
  expect(code).toContain('join.fw * 4f');
  expect(code.match(/join.fw \* 0\.8f/g)).toHaveLength(2);
  expect(code.match(/\* 1\.5f/g)).toHaveLength(2);
});

it('reuses one arrow shader for equivalent options', ({ root }) => {
  const path = lines.bakeIndices(
    root,
    lines.polyline({
      points: [
        [0, 0],
        [1, 0],
      ],
      width: 0.04,
      startCap: lines.arrowCap({ width: 2.5, slant: 0 }),
      endCap: lines.arrowCap({ slant: 0, width: 2.5, length: 7.5 }),
    }),
  );
  const code = tgpu.resolve([path.vertex]);
  expect(code.match(/join.fw \* 7\.5f/g)).toHaveLength(1);
  expect(code).toContain('join.fw * 0f');
  expect(code).toContain('* 2.5f');
});

it('borrows variable-width points and specializes a pair to a standalone segment', ({ root }) => {
  const source = root.createReadonly(d.arrayOf(LineControlPoint, 2));
  const path = lines.bakeIndices(root, lines.polyline({ points: source }));
  const code = tgpu.resolve([path.vertex]);
  expect(code).toContain('fn lineVariableWidth');
  expect(code).not.toContain('fn polylineVariableWidth');
  expect(path.instanceCount).toBe(1);
  path.destroy();
  expect(source.buffer.destroyed).toBe(false);
  expect(path.indices.destroyed).toBe(true);
});

it('batches procedural points with a custom cap and exposes vertex data to user shaders', ({
  root,
  device,
  renderPassEncoder,
}) => {
  const paths = lines.bakeIndices(
    root,
    lines.polyline({
      pointCount: 20,
      pathCount: 1000,
      subdivisions: 3,
      startCap: (join) => {
        'use gpu';
        return join.C.position + join.fw * 0.125;
      },
      pointAt: (path, i) => {
        'use gpu';
        return LineControlPoint({ position: d.vec2f(i, path) * 0.01, radius: 0.003 });
      },
    }),
  );
  const view = root.createTexture({ size: [64, 64], format: 'rgba8unorm' }).$usage('render');
  const pipeline = root
    .createRenderPipeline({
      vertex: ({ $vertexIndex, $instanceIndex }) => {
        'use gpu';
        const p = paths.vertexAt($vertexIndex, $instanceIndex);
        return { $position: p.clipPosition, data: d.vec3f(p.pathIndex, p.segmentIndex, p.across) };
      },
      fragment: ({ data }) => {
        'use gpu';
        return d.vec4f(data, 1);
      },
    })
    .pipe(paths.inject());
  pipeline.withColorAttachment({ view }).drawIndexed(paths.indexCount, paths.instanceCount);
  expect(renderPassEncoder.drawIndexed).toHaveBeenCalledWith(
    48,
    19000,
    undefined,
    undefined,
    undefined,
  );
  const code = shaderCodes(device).join('\n');
  expect(code).toContain('join.fw * 0.125f');
  expect(code).toContain('instanceIndex / 19u');
  expect(code).toContain('instanceIndex % 19u');
  expect(code).toContain('next, v, 3u');
});

for (const mode of ['fill', 'left', 'wireframe'] as const) {
  it(`wraps both neighbors of a closed ${mode} path`, ({ root }) => {
    const path = lines.bakeIndices(
      root,
      lines.polyline({ points, width: 0.04, closed: true, mode }),
    );
    expect(path.topology).toBe(mode === 'wireframe' ? 'line-list' : 'triangle-list');
    expect(path.indexCount).toBe({ fill: 84, left: 42, wireframe: 114 }[mode]);
    expect(path.instanceCount).toBe(3);
    const code = tgpu.resolve([path.vertex]);
    expect(code).toContain('((i + 3u) - 1u) % 3u');
    expect(code).toContain('(i + 1u) % 3u');
    expect(code).toContain('(i + 2u) % 3u');
  });
}

it('rejects invalid counts, widths and index overflow before creating buffers', ({
  root,
  device,
}) => {
  const options = { points, width: 0.04 };
  expect(() => lines.polyline({ ...options, points: [[0, 0]] as const })).toThrow(/2 points/);
  expect(() => lines.polyline({ ...options, closed: true, points: points.slice(1) })).toThrow(
    /3 points/,
  );
  expect(() => lines.polyline({ ...options, width: 0 })).toThrow(/width/);
  for (const subdivisions of [0, 2.5, 16383]) {
    expect(() => lines.polyline({ ...options, subdivisions })).toThrow(/subdivisions/);
  }
  expect(() =>
    lines.polyline({
      pathCount: 0,
      pointCount: 2,
      pointAt: () => LineControlPoint(),
    }),
  ).toThrow(/path count/);
  const mutable = [...points];
  const source = lines.polyline({ points: mutable, width: 0.1 });
  mutable.pop();
  expect(() => lines.bakeIndices(root, source)).toThrow(/Point count changed/);
  expect(device.createBuffer).not.toHaveBeenCalled();
});

it('bakes the same description into independent instanced and expanded paths', ({
  root,
  device,
  renderPassEncoder,
  computePassEncoder,
}) => {
  const source = lines.polyline({ points, width: 0.05, endCap: lines.arrowCap({ length: 4 }) });
  expect(device.createBuffer).not.toHaveBeenCalled();
  const path = lines.bakeIndices(root, source);
  const mesh = lines.bake(root, source, { pass: computePassEncoder });
  expect(mesh.schema).toBe(lines.Vertex);
  expect(mesh.vertexCount).toBe(60);
  expect(mesh.indexCount).toBe(path.indexCount * path.instanceCount);
  expect(mesh.topology).toBe(path.topology);
  expect(computePassEncoder.mock.dispatchWorkgroups).toHaveBeenCalledTimes(2);
  const code = shaderCodes(device).join('\n');
  expect(code).toContain('join.fw * 4f');
  expect(code).toContain('i % 30u');
  expect(code).toContain('i / 30u');
  expect(code).toContain('i / 84u');
  expect(code).toContain('i % 84u');

  path.destroy();
  const pipeline = root
    .createRenderPipeline({
      attribs: mesh.layout.attrib,
      vertex: ({ position, w }) => {
        'use gpu';
        return { $position: d.vec4f(position * w, 0, w) };
      },
    })
    .pipe(mesh.inject());
  pipeline.with(renderPassEncoder).drawIndexed(mesh.indexCount);
  expect(renderPassEncoder.mock.setIndexBuffer).toHaveBeenCalledWith(
    root.unwrap(mesh.indices),
    'uint32',
    undefined,
    undefined,
  );
  expect(renderPassEncoder.mock.setVertexBuffer).toHaveBeenCalledOnce();
  mesh.destroy();
  expect(mesh.vertices.destroyed).toBe(true);
  expect(mesh.indices.destroyed).toBe(true);
});

it('updates fully baked vertices and keeps borrowed point and output buffers alive', ({
  root,
  computePassEncoder,
}) => {
  const input = root.createReadonly(d.arrayOf(LineControlPoint, 3));
  const vertices = root.createBuffer(d.arrayOf(lines.Vertex, 128)).$usage('vertex', 'storage');
  const indices = root.createBuffer(d.arrayOf(d.u32, 512)).$usage('index', 'storage');
  const source = lines.polyline({ points: input, closed: true, mode: 'wireframe' });
  const mesh = lines.bake(root, source, {
    vertices,
    indices,
    baseVertex: 3,
    firstIndex: 6,
    pass: computePassEncoder,
  });
  expect(mesh.topology).toBe('line-list');
  expect([mesh.vertexCount, mesh.indexCount]).toEqual([90, 342]);
  expect([mesh.baseVertex, mesh.firstIndex]).toEqual([3, 6]);
  input.patch({ 1: { radius: 0.12 } });
  mesh.updateVertices({ pass: computePassEncoder });
  expect(computePassEncoder.mock.dispatchWorkgroups).toHaveBeenCalledTimes(3);
  mesh.destroy();
  expect(input.buffer.destroyed).toBe(false);
  expect(vertices.destroyed).toBe(false);
  expect(indices.destroyed).toBe(false);
});

it('compiles a full bake asynchronously for multiple procedural paths', async ({ root }) => {
  const source = lines.polyline({
    pointCount: 4,
    pathCount: 2,
    mode: 'left',
    subdivisions: 3,
    pointAt: (path, i) => {
      'use gpu';
      return LineControlPoint({ position: d.vec2f(i, path), radius: 0.02 });
    },
  });
  const mesh = await lines.bakeAsync(root, source);
  expect([mesh.vertexCount, mesh.indexCount]).toEqual([18 * 6, 24 * 6]);
  mesh.destroy();
});

it('checks expanded draw counts before allocating a mesh', ({ root, device }) => {
  const source = lines.polyline({
    pointCount: 2,
    pathCount: 0xffffffff,
    pointAt: () => LineControlPoint(),
  });
  expect(() => lines.bake(root, source)).toThrow(/bakeIndices/);
  expect(device.createBuffer).not.toHaveBeenCalled();
});
