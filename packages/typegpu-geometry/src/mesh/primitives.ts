import { d, std, tgpu } from 'typegpu';
import { concat, transform } from './combinators.ts';
import { type IndexedGeometry, Surface } from './geometry.ts';
import { frame, NX, NY, NZ, TAU, X, Y, Z } from './math.ts';
import { parametric, sampleGrid } from './parametric.ts';

export const surfaces = {
  sphere: tgpu.fn(
    [d.f32, d.f32],
    d.vec3f,
  )((u, v) => {
    'use gpu';
    const theta = v * Math.PI;
    const phi = u * TAU;
    const sinTheta = std.sin(theta);

    return d.vec3f(sinTheta * std.cos(phi), std.cos(theta), sinTheta * std.sin(phi));
  }),
  plane: tgpu.fn(
    [d.f32, d.f32],
    d.vec3f,
  )((u, v) => {
    'use gpu';
    return d.vec3f(u - 0.5, 0, 0.5 - v);
  }),
  disc: tgpu.fn(
    [d.f32, d.f32],
    d.vec3f,
  )((u, v) => {
    'use gpu';
    const phi = u * TAU;
    return d.vec3f(v * std.cos(phi), 0, v * std.sin(phi));
  }),
  cylinder: tgpu.fn(
    [d.f32, d.f32],
    d.vec3f,
  )((u, v) => {
    'use gpu';
    const phi = u * TAU;
    return d.vec3f(std.cos(phi), 0.5 - v, std.sin(phi));
  }),
  torus: tgpu.fn(
    [d.f32, d.f32, d.f32, d.f32],
    d.vec3f,
  )((u, v, radius, tube) => {
    'use gpu';
    const phi = u * TAU;
    const t = v * TAU;
    const ring = radius + tube * std.cos(t);

    return d.vec3f(ring * std.cos(phi), -tube * std.sin(t), ring * std.sin(phi));
  }),
};

export interface UvSphereOptions {
  radius?: number | undefined;
  /** Segments around the vertical axis, as in `cylinder` */
  radialSegments?: number | undefined;
  /** Segments from pole to pole, at least 2 */
  heightSegments?: number | undefined;
}

export function uvSphere({
  radius = 0.5,
  radialSegments = 32,
  heightSegments = 16,
}: UvSphereOptions = {}): IndexedGeometry {
  const grid = sampleGrid(
    (u, v) => {
      'use gpu';
      const normal = surfaces.sphere(u, v);
      return Surface({ position: normal * radius, normal, uv: d.vec2f(u, v) });
    },
    { cols: radialSegments, rows: heightSegments },
  );
  const fan = radialSegments * 3;

  // The grid's indices are valid, but in the pole rows one triangle of every quad collapses to a
  // point. Skip those so the mesh has no zero-area triangles
  return {
    ...grid,
    indexCount: 6 * radialSegments * (heightSegments - 1),
    indexAt: (i: number) => {
      'use gpu';
      if (i < fan) {
        return grid.indexAt(std.intdiv(i, 3) * 6 + (i % 3) + 3);
      }
      if (i >= grid.indexCount - 3 * fan) {
        const last = i - (grid.indexCount - 3 * fan);
        return grid.indexAt(
          (heightSegments - 1) * radialSegments * 6 + std.intdiv(last, 3) * 6 + (last % 3),
        );
      }
      return grid.indexAt(i + fan);
    },
  };
}

export interface PlaneOptions {
  width?: number | undefined;
  depth?: number | undefined;
  widthSegments?: number | undefined;
  depthSegments?: number | undefined;
}

export function plane({
  width = 1,
  depth = 1,
  widthSegments = 1,
  depthSegments = 1,
}: PlaneOptions = {}): IndexedGeometry {
  return parametric(
    {
      at: (u, v) => {
        'use gpu';
        return surfaces.plane(u, v) * d.vec3f(width, 1, depth);
      },
      normalAt: () => {
        'use gpu';
        return d.vec3f(0, 1, 0);
      },
    },
    { cols: widthSegments, rows: depthSegments },
  );
}

export interface BoxOptions {
  width?: number | undefined;
  height?: number | undefined;
  depth?: number | undefined;
  widthSegments?: number | undefined;
  heightSegments?: number | undefined;
  depthSegments?: number | undefined;
}

export function box({
  width = 1,
  height = 1,
  depth = 1,
  widthSegments = 1,
  heightSegments = 1,
  depthSegments = 1,
}: BoxOptions = {}): IndexedGeometry {
  const top = plane({ width, depth, widthSegments, depthSegments });
  const front = plane({ width, depth: height, widthSegments, depthSegments: heightSegments });
  const side = plane({
    width: depth,
    depth: height,
    widthSegments: depthSegments,
    depthSegments: heightSegments,
  });

  const x = width / 2;
  const y = height / 2;
  const z = depth / 2;

  return concat(
    transform(top, frame(X, Y, Z, d.vec3f(0, y, 0))),
    transform(top, frame(X, NY, NZ, d.vec3f(0, -y, 0))),
    transform(front, frame(X, Z, NY, d.vec3f(0, 0, z))),
    transform(front, frame(NX, NZ, NY, d.vec3f(0, 0, -z))),
    transform(side, frame(NZ, X, NY, d.vec3f(x, 0, 0))),
    transform(side, frame(Z, NX, NY, d.vec3f(-x, 0, 0))),
  );
}

function createCap(radialSegments: number, radius: number): IndexedGeometry {
  return {
    schema: Surface,
    topology: 'triangle-list',
    vertexCount: radialSegments + 1,
    indexCount: radialSegments * 3,
    vertexAt: (i: number) => {
      'use gpu';
      let direction = d.vec3f();
      if (i > 0) {
        direction = surfaces.disc((i - 1) / radialSegments, 1);
      }
      return Surface({
        position: direction * radius,
        normal: d.vec3f(0, 1, 0),
        uv: direction.xz * 0.5 + 0.5,
      });
    },
    indexAt: (i: number) => {
      'use gpu';
      const triangle = std.intdiv(i, 3);
      if (i % 3 === 0) {
        return 0;
      }
      if (i % 3 === 1) {
        return ((triangle + 1) % radialSegments) + 1;
      }
      return triangle + 1;
    },
  };
}

export interface CylinderOptions {
  radius?: number | undefined;
  height?: number | undefined;
  radialSegments?: number | undefined;
  heightSegments?: number | undefined;
  caps?: boolean | undefined;
}

export function cylinder({
  radius = 0.5,
  height = 1,
  radialSegments = 32,
  heightSegments = 1,
  caps = true,
}: CylinderOptions = {}): IndexedGeometry {
  const side = sampleGrid(
    (u, v) => {
      'use gpu';
      const p = surfaces.cylinder(u, v);
      return Surface({
        position: p * d.vec3f(radius, height, radius),
        normal: d.vec3f(p.x, 0, p.z),
        uv: d.vec2f(u, v),
      });
    },
    { cols: radialSegments, rows: heightSegments },
  );

  if (!caps) {
    return side;
  }

  const cap = createCap(radialSegments, radius);

  return concat(
    side,
    transform(cap, frame(X, Y, Z, d.vec3f(0, height / 2, 0))),
    transform(cap, frame(X, NY, NZ, d.vec3f(0, -height / 2, 0))),
  );
}

export interface ConeOptions {
  radius?: number;
  height?: number;
  radialSegments?: number;
  heightSegments?: number;
  caps?: boolean;
}

export function cone({
  radius = 0.5,
  height = 1,
  radialSegments = 32,
  heightSegments = 1,
  caps = true,
}: ConeOptions = {}): IndexedGeometry {
  const grid = sampleGrid(
    (u, v) => {
      'use gpu';
      const p = surfaces.disc(u, v);
      const dir = surfaces.disc(u, 1); // std.normalize(p) does not work for the tip

      return Surface({
        position: d.vec3f(p.x * radius, (0.5 - v) * height, p.z * radius),
        normal: std.normalize(dir * height + d.vec3f(0, radius, 0)),
        uv: d.vec2f(u, v),
      });
    },
    { cols: radialSegments, rows: heightSegments },
  );
  const fan = radialSegments * 3;

  // Skip zero area triangles.
  const side: IndexedGeometry = {
    ...grid,
    indexCount: grid.indexCount - fan,
    indexAt: (i: number) => {
      'use gpu';
      if (i < fan) {
        return grid.indexAt(std.intdiv(i, 3) * 6 + (i % 3) + 3);
      }
      return grid.indexAt(i + fan);
    },
  };

  if (!caps) {
    return side;
  }

  const cap = createCap(radialSegments, radius);

  return concat(side, transform(cap, frame(X, NY, NZ, d.vec3f(0, -height / 2, 0))));
}

export interface TorusOptions {
  radius?: number | undefined;
  tube?: number | undefined;
  ringSegments?: number | undefined;
  tubeSegments?: number | undefined;
}

export function torus({
  radius = 0.35,
  tube = 0.15,
  ringSegments = 48,
  tubeSegments = 24,
}: TorusOptions = {}): IndexedGeometry {
  return sampleGrid(
    (u, v) => {
      'use gpu';
      return Surface({
        position: surfaces.torus(u, v, radius, tube),
        normal: surfaces.torus(u, v, 0, 1),
        uv: d.vec2f(u, v),
      });
    },
    { cols: ringSegments, rows: tubeSegments },
  );
}
