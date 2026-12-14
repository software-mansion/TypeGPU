export { bake, bakeAsync, bakeIndices, bakeIndicesAsync } from './bake.ts';
export type {
  Baked,
  BakedIndexed,
  BakedIndices,
  BakeIndicesOptions,
  BakeOptions,
  IndexBuffer,
  VertexBuffer,
} from './bake.ts';
export { attach, concat, map, transform, unindexed } from './combinators.ts';
export type { Attached, Placed } from './combinators.ts';
export type { RecordOptions, UpdateOptions } from './fill.ts';
export { isIndexed, Surface } from './geometry.ts';
export type { ConstructibleSchema, Geometry, IndexedGeometry, Topology } from './geometry.ts';
export { parametric } from './parametric.ts';
export type { Parametric, ParametricOptions } from './parametric.ts';
export { box, cylinder, plane, surfaces, torus, uvSphere } from './primitives.ts';
export type {
  BoxOptions,
  CylinderOptions,
  PlaneOptions,
  TorusOptions,
  UvSphereOptions,
} from './primitives.ts';
export { capsule, icosphere, roundedBox } from './patchPrimitives.ts';
export type { TessellationOptions } from './patchPrimitives.ts';
export {
  tessellate,
  triangleBarycentrics,
  triangleIndexAt,
  triangleIndexCount,
  triangleIndices,
  triangleVertexCount,
} from './triangles.ts';
export type { PatchSurface } from './triangles.ts';
export * as interpolations from './interpolations.ts';
export * as patches from './patches/index.ts';
