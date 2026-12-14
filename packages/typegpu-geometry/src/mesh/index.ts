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
export { box, cone, cylinder, plane, surfaces, torus, uvSphere } from './primitives.ts';
export type {
  BoxOptions,
  ConeOptions,
  CylinderOptions,
  PlaneOptions,
  TorusOptions,
  UvSphereOptions,
} from './primitives.ts';
