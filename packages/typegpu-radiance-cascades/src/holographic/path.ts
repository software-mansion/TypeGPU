export function getPath(level: number, direction: number) {
  const step = 2 ** level;
  const rise = 2 * direction - step;
  const length = Math.hypot(step, rise);
  const stride = [length / step, rise === 0 ? Infinity : length / Math.abs(rise)] as const;
  const crossing: [number, number] = [stride[0] / 2, stride[1] / 2];
  const path: { x: number; y: number; distance: number }[] = [];

  let [x, y, from] = [0, 0, 0];
  while (from < length - 1e-6) {
    const to = Math.min(length, ...crossing);
    path.push({ x, y, distance: to - from });
    if (crossing[0] < to + 1e-6) {
      x += 1;
      crossing[0] += stride[0];
    }
    if (crossing[1] < to + 1e-6) {
      y += Math.sign(rise);
      crossing[1] += stride[1];
    }
    from = to;
  }
  return path;
}
