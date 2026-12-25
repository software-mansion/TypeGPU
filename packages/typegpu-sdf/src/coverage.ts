import { d, std, tgpu } from 'typegpu';

/** Returns how much the distance changes over one pixel. */
const perPixel = tgpu.fn(
  [d.f32],
  d.f32,
)((dist) => std.max(std.length(d.vec2f(std.dpdx(dist), std.dpdy(dist))), 1e-6));

/**
 * Share of the pixel inside a shape, from 0 to 1, for smooth edges at every size.
 * Multiply a premultiplied color by it.
 *
 * It reads derivatives, so call it in a fragment shader, outside of branches.
 *
 * @param dist Signed distance to the shape's edge, negative inside
 */
export const fill = tgpu.fn([d.f32], d.f32)((dist) => std.saturate(0.5 - dist / perPixel(dist)));

/**
 * Share of the pixel in a band along the inside of a shape's edge, from 0 to 1.
 * Add to `dist` to move the band inwards.
 *
 * It reads derivatives, so call it in a fragment shader, outside of branches.
 *
 * @param dist Signed distance to the shape's edge, negative inside
 * @param width Width of the band, in the units of `dist`
 */
export const stroke = tgpu.fn(
  [d.f32, d.f32],
  d.f32,
)((dist, width) => {
  const pixel = perPixel(dist);
  return std.saturate(0.5 - dist / pixel) - std.saturate(0.5 - (dist + width) / pixel);
});
