import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import {
  bake as bakeMesh,
  bakeAsync as bakeMeshAsync,
  type BakedIndexed,
  type BakedIndices as MeshBakedIndices,
  type BakeOptions,
} from '../mesh/bake.ts';
import type { IndexedGeometry } from '../mesh/geometry.ts';
import { type Polyline, prepareVertices } from './polyline.ts';

export type BakedIndices = ReturnType<typeof bakeIndices>;

/** Uploads one segment's indices and evaluates its vertices at draw time. */
export function bakeIndices(root: TgpuRoot, source: Polyline) {
  const { segmentIndices, instanceCount, topology } = source;
  const { vertexAt, destroy: releasePoints } = prepareVertices(root, source);
  const indexCount = segmentIndices.length;
  const indices = root.createBuffer(d.arrayOf(d.u16, indexCount), segmentIndices).$usage('index');
  const inject: MeshBakedIndices<typeof Vertex>['inject'] = () => (pipeline) =>
    pipeline.withIndexBuffer(indices);
  const vertex = tgpu.vertexFn({
    in: { vertexIndex: d.builtin.vertexIndex, instanceIndex: d.builtin.instanceIndex },
    out: { position: d.builtin.position },
  })(({ vertexIndex, instanceIndex }) => {
    'use gpu';
    return { position: vertexAt(vertexIndex, instanceIndex).clipPosition };
  });

  return {
    /** Default vertex shader for clip-space points in a square viewport. */
    vertex,
    /** Expand a segment vertex in a custom vertex shader. */
    vertexAt,
    topology,
    indices,
    indexCount,
    instanceCount,
    inject,
    destroy() {
      indices.destroy();
      releasePoints();
    },
  };
}

/** Vertex attributes of a fully baked stroke. */
export const Vertex = d.struct({
  position: d.vec2f,
  w: d.f32,
  across: d.f32,
  pathIndex: d.u32,
  segmentIndex: d.u32,
});

function prepareMesh(root: TgpuRoot, source: Polyline) {
  const { segmentIndices, verticesPerSegment, instanceCount, topology } = source;
  const indicesPerSegment = segmentIndices.length;
  const vertexCount = verticesPerSegment * instanceCount;
  const indexCount = indicesPerSegment * instanceCount;
  if (indexCount > 0xffffffff || vertexCount > 0xffffffff) {
    throw new Error('Baked polyline exceeds the u32 draw range. Use bakeIndices instead.');
  }

  const { vertexAt, destroy: releasePoints } = prepareVertices(root, source);
  // Repeat the same segment template as bakeIndices, offset into the expanded vertex buffer.
  const template = root.createReadonly(d.arrayOf(d.u32, indicesPerSegment), segmentIndices);
  const geometry: IndexedGeometry<typeof Vertex> = {
    schema: Vertex,
    topology,
    vertexCount,
    indexCount,
    vertexAt: (i) => {
      'use gpu';
      const p = vertexAt(i % verticesPerSegment, std.intdiv(i, verticesPerSegment));
      return Vertex({
        position: p.vertexPosition,
        w: p.w,
        across: p.across,
        pathIndex: p.pathIndex,
        segmentIndex: p.segmentIndex,
      });
    },
    indexAt: (i) => {
      'use gpu';
      const base = std.intdiv(i, indicesPerSegment) * verticesPerSegment;
      return base + (template.$[i % indicesPerSegment] as number);
    },
  };
  return {
    geometry,
    destroy() {
      template.buffer.destroy();
      releasePoints();
    },
  };
}

function withSource(mesh: BakedIndexed<typeof Vertex>, source: ReturnType<typeof prepareMesh>) {
  return {
    ...mesh,
    destroy() {
      mesh.destroy();
      source.destroy();
    },
  };
}

/** Expands every segment into an indexed mesh. Call updateVertices() after changing the points. */
export function bake(
  root: TgpuRoot,
  source: Polyline,
  options?: BakeOptions<typeof Vertex>,
): BakedIndexed<typeof Vertex> {
  const prepared = prepareMesh(root, source);
  try {
    return withSource(bakeMesh(root, prepared.geometry, options), prepared);
  } catch (error) {
    prepared.destroy();
    throw error;
  }
}

/** Like bake, but compiles the mesh fill pipelines asynchronously. */
export async function bakeAsync(
  root: TgpuRoot,
  source: Polyline,
  options?: BakeOptions<typeof Vertex>,
): Promise<BakedIndexed<typeof Vertex>> {
  const prepared = prepareMesh(root, source);
  try {
    return withSource(await bakeMeshAsync(root, prepared.geometry, options), prepared);
  } catch (error) {
    prepared.destroy();
    throw error;
  }
}
