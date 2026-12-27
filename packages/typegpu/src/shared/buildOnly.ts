/**
 * Stands for what there is only while a build evaluates `precompile()` of `@typegpu/prune`,
 * though code that's left for runtime refers to it. Can be passed around, and using it in any way throws.
 */
export function buildOnly(reason: string): unknown {
  const fail = (): never => {
    throw new Error(`This only works at build time. ${reason}`);
  };
  return new Proxy(() => {}, {
    get: fail,
    set: fail,
    has: fail,
    apply: fail,
    construct: fail,
    ownKeys: fail,
    getOwnPropertyDescriptor: fail,
  });
}
