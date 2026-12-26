/** Stands for what there is only at build time. Can be passed around, and using it in any way throws */
export function buildOnly(reason: string): unknown {
  const fail = (): never => {
    throw new Error(`[@typegpu/prune] This only works at build time. ${reason}`);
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
