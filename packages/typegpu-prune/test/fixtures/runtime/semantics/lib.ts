import { runtime } from '@typegpu/prune';

export const defaults = { step: 1 };

export function createCounter(start: number) {
  let count = start;
  // Never marked, and pulled in by the ones that are
  function bump(by: number) {
    count += by;
  }
  return {
    add: runtime(() => bump(defaults.step)),
    get: runtime(() => count),
  };
}

interface Node {
  name: string;
  self?: Node;
  children: { parent: Node }[];
}

export function makeNode(name: string): Node {
  const node: Node = { name, children: [] };
  node.self = node;
  node.children.push({ parent: node });
  return node;
}

export const table = {
  double: (n: number) => n * 2,
  square: (n: number) => n ** 2,
};

runtime(() => {});
