export function workgroups(...args: [count: number, size: number]): number[] {
  return [Math.ceil(args[0] / args[1])];
}
