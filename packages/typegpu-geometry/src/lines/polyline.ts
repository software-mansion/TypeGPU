import {
  type Configurable,
  d,
  std,
  tgpu,
  type TgpuReadonly,
  type TgpuRenderPipeline,
  type TgpuRoot,
} from 'typegpu';
import {
  lineSegmentIndices,
  lineSegmentLeftIndices,
  lineSegmentWireframeIndices,
} from './indices.ts';
import { lineVariableWidth } from './lineVariableWidth.ts';
import { polylineVariableWidth } from './polylineVariableWidth.ts';
import { endCapSlot, joinSlot, startCapSlot } from './slots.ts';
import { type JoinInput, LineControlPoint } from './types.ts';

type PointBuffer = TgpuReadonly<d.WgslArray<typeof LineControlPoint>>;
type PointAt = (pathIndex: number, pointIndex: number) => LineControlPoint;
type Join = (join: JoinInput, joinVertexIndex: number, maxJoinCount: number) => d.v2f;

type Source =
  | {
      /** A single path in 2D coordinates. */
      points: readonly (readonly [number, number])[];
      /** Full stroke width, in the same units as the positions. */
      width: number;
    }
  | {
      /** One path with per-point radii. The caller retains ownership of this buffer. */
      points: PointBuffer;
      width?: never;
    }
  | {
      points?: never;
      width?: never;
      /** Number of points per path. */
      pointCount: number;
      /** Number of equal-length paths in the draw. Defaults to one. */
      pathCount?: number;
      /** GPU function called for each control point needed by a vertex. */
      pointAt: PointAt;
    };

export type PolylineOptions = Source & {
  /** Join the last point to the first. Supply each point only once. */
  closed?: boolean;
  /** GPU functions for the joins and caps. Each defaults to round. */
  join?: Join;
  startCap?: Join;
  endCap?: Join;
  /** Triangles per half-join or half-cap, from 2 to 16382. Defaults to 6. */
  subdivisions?: number;
  /** Draw the full stroke, just its left half, or the edges of its triangles. */
  mode?: 'fill' | 'left' | 'wireframe';
};

const Vertex = d.struct({
  vertexPosition: d.vec2f,
  w: d.f32,
  clipPosition: d.vec4f,
  pathIndex: d.u32,
  segmentIndex: d.u32,
  /** Interpolates from zero on the centerline to one on the boundary. */
  across: d.f32,
});

function readPoints(points: PointBuffer): PointAt {
  return (_path, i) => {
    'use gpu';
    return LineControlPoint(points.$[i]);
  };
}

function configure(options: PolylineOptions) {
  return (cfg: Configurable) => {
    if (options.join) cfg = cfg.with(joinSlot, options.join);
    if (options.startCap) cfg = cfg.with(startCapSlot, options.startCap);
    if (options.endCap) cfg = cfg.with(endCapSlot, options.endCap);
    return cfg;
  };
}

export type Polyline = ReturnType<typeof polyline>;

/**
 * Creates an indexed, instanced stroke. Use `vertex` for positions already in clip space
 * with square units, or call `vertexAt` in a custom vertex shader. Pass `primitive` to
 * the pipeline for wireframes. The path owns its index buffer and any uploaded positions.
 */
export function polyline(root: TgpuRoot, options: PolylineOptions) {
  const { closed = false, mode = 'fill', subdivisions = 6 } = options;
  const pointCount =
    'pointAt' in options
      ? options.pointCount
      : options.width !== undefined
        ? options.points.length
        : options.points.buffer.dataType.elementCount;
  const pathCount = 'pointAt' in options ? (options.pathCount ?? 1) : 1;
  const segments = closed ? pointCount : pointCount - 1;
  const instanceCount = segments * pathCount;
  const minimum = closed ? 3 : 2;
  if (!Number.isInteger(pointCount) || pointCount < minimum) {
    throw new Error(`A polyline needs at least ${minimum} points`);
  }
  if (!Number.isInteger(pathCount) || pathCount < 1 || instanceCount > 0xffffffff) {
    throw new Error('Expected a positive integer path count and at most 2^32 - 1 segments');
  }
  // Six core vertices and four more per subdivision must fit in the u16 index buffer.
  if (!Number.isInteger(subdivisions) || subdivisions < 2 || 6 + 4 * subdivisions > 65536) {
    throw new Error('Expected an integer between 2 and 16382 subdivisions');
  }

  let uploaded: PointBuffer | undefined;
  let pointAt: PointAt;
  if ('pointAt' in options) {
    pointAt = options.pointAt;
  } else if (options.width !== undefined) {
    if (!Number.isFinite(options.width) || options.width <= 0) {
      throw new Error('Expected a finite positive width');
    }
    const radius = options.width / 2;
    uploaded = root.createReadonly(
      d.arrayOf(LineControlPoint, pointCount),
      options.points.map(([x, y]) => ({ position: d.vec2f(x, y), radius })),
    );
    pointAt = readPoints(uploaded);
  } else {
    pointAt = readPoints(options.points);
  }

  const indices = {
    fill: lineSegmentIndices,
    left: lineSegmentLeftIndices,
    wireframe: lineSegmentWireframeIndices,
  }[mode](subdivisions);
  const indexCount = indices.length;
  const indexBuffer = root.createBuffer(d.arrayOf(d.u16, indexCount), indices).$usage('index');
  const primitive: GPUPrimitiveState = {
    topology: mode === 'wireframe' ? 'line-list' : 'triangle-list',
  };

  // Bind the style to the expansion functions so a custom vertex shader can mix paths.
  const style = configure(options);
  const line = lineVariableWidth.pipe(style);
  const joined = polylineVariableWidth.pipe(style);
  const segmentAt = (v: number, path: number, i: number) => {
    'use gpu';
    const b = pointAt(path, i);
    const c = pointAt(path, closed ? (i + 1) % pointCount : i + 1);
    if (pointCount === 2) {
      return line(b, c, v, subdivisions);
    }
    // Repeat the end points of open paths to request caps from the join solver.
    const a = pointAt(path, closed ? (i + pointCount - 1) % pointCount : std.max(i, 1) - 1);
    const next = pointAt(path, closed ? (i + 2) % pointCount : std.min(i + 2, pointCount - 1));
    return joined(a, b, c, next, v, subdivisions);
  };

  const vertexAt = (vertexIndex: number, instanceIndex: number) => {
    'use gpu';
    const pathIndex = std.intdiv(instanceIndex, segments);
    const segmentIndex = instanceIndex % segments;
    const p = segmentAt(vertexIndex, pathIndex, segmentIndex);
    return Vertex({
      vertexPosition: p.vertexPosition,
      w: p.w,
      clipPosition: d.vec4f(p.vertexPosition * p.w, 0, p.w),
      pathIndex,
      segmentIndex,
      across: std.select(d.f32(0), d.f32(1), vertexIndex > 1),
    });
  };

  const vertex = tgpu.vertexFn({
    in: { vertexIndex: d.builtin.vertexIndex, instanceIndex: d.builtin.instanceIndex },
    out: { position: d.builtin.position },
  })(({ vertexIndex, instanceIndex }) => {
    'use gpu';
    return { position: vertexAt(vertexIndex, instanceIndex).clipPosition };
  });

  return {
    /** Default vertex shader for a square viewport. */
    vertex,
    /** GPU function returning the expanded position, interpolation and path data. */
    vertexAt,
    primitive,
    indexBuffer,
    indexCount,
    instanceCount,
    /** Bind the segment indices and draw all paths on the configured pipeline. */
    draw(pipeline: TgpuRenderPipeline) {
      pipeline.withIndexBuffer(indexBuffer).drawIndexed(indexCount, instanceCount);
    },
    /** Releases the index buffer and any positions uploaded by this path. */
    destroy() {
      indexBuffer.destroy();
      uploaded?.buffer.destroy();
    },
  };
}
