import { common, d, std, tgpu, type TgpuRoot } from 'typegpu';
import { perlin3d } from '@typegpu/noise';
import { hexToRgb, linearRgbToOklab, oklabToLinearRgb } from '@typegpu/color';

export const MAX_RIPPLES = 4;

/** How far apart (in radians) the hills are sampled to measure how fast they change. */
const RIDGE_EPSILON = 0.002;
/**
 * The pixel size (in orb space) the ridges are tuned for: the orb's original
 * 680px canvas. Fixed, so the ridges look the same at every resolution.
 */
const RIDGE_PIXEL_SIZE = 4 / 680;

export const OrbParams = d.struct({
  /** Seconds since start. */
  time: d.f32,
  /** Time that flows faster while the voice is speaking. */
  flow: d.f32,
  /** Maps uv (0..1) to the orb's coordinate space. */
  viewScale: d.vec2f,
  /** The pointer, in uv space. */
  pointer: d.vec2f,
  /** 0 when the pointer is away, 1 when it hovers the canvas. */
  hover: d.f32,
  /** How hard the pointer is pressed, eased. */
  press: d.f32,
  /** Where the orb's center is pulled to, in orb space (springy). */
  offset: d.vec2f,
  /** Uniform squash and stretch, from clicks and loud syllables (springy). */
  pulse: d.f32,
  /** Overall loudness of the speech, 0..1. */
  level: d.f32,
  /** Loudness of the low, mid and high bands, 0..1. */
  bands: d.vec3f,
  /** Eases in while the orb is speaking and out when it stops, 0..1. Slower than `level`. */
  talk: d.f32,
});

/** A ripple on the orb: xy is where it started (in orb space), z when, w how strong. */
export const Ripples = d.arrayOf(d.vec4f, MAX_RIPPLES);

/** Rotates the hue of a color in OKLab, so its perceived lightness stays the same. */
const shiftHue = (color: d.v3f, angle: number): d.v3f => {
  'use gpu';
  const lab = linearRgbToOklab(color);
  const c = std.cos(angle);
  const s = std.sin(angle);
  const ab = d.vec2f(lab.y * c - lab.z * s, lab.y * s + lab.z * c);
  return std.max(oklabToLinearRgb(d.vec3f(lab.x, ab)), d.vec3f());
};

const ACESFilm = (x: d.v3f): d.v3f => {
  'use gpu';
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const dVal = 0.59;
  const e = 0.01;
  return std.saturate((x * (x * a + b)) / (x * (x * c + dVal) + e));
};

export function createOrb(root: TgpuRoot) {
  const cache = perlin3d.staticCache({ root, size: d.vec3u(16, 16, 16) });

  const params = root.createUniform(OrbParams);
  const ripples = root.createUniform(Ripples);

  const toOrbSpace = (uv: d.v2f) => {
    'use gpu';
    return (uv * 2 - 1) * params.$.viewScale;
  };

  /** The rings of "hills" sweeping over the orb's surface. */
  const hills = (p: d.v2f, t: number, density: number) => {
    'use gpu';
    const scroll = d.vec2f(0, t * 0.3);
    const dispX = perlin3d.sample(d.vec3f(p * 2, t * 0.05)) * 0.5 + 0.5;
    const waves = d.vec3f(p * 0.5 + scroll + dispX * 0.1, t * 0.05);
    const height = perlin3d.sample(waves);
    return std.sin(height * density);
  };

  /**
   * Bends space around the orb: the orb reaches for the pointer, ripples run
   * out of the spots that were clicked, and the whole thing breathes with the voice.
   */
  const warp = (p: d.v2f) => {
    'use gpu';
    const P = params.$;
    let q = p - P.offset;

    // Reaching for the pointer: points near the pointer sample from closer to
    // the center, so the surface there bulges out towards the pointer.
    const pointer = toOrbSpace(P.pointer) - P.offset;
    const pointerDist = std.length(pointer);
    const reach = pointer * (std.min(pointerDist, 1.6) / std.max(pointerDist, 0.0001));
    const falloff = std.exp(-std.dot(q - pointer, q - pointer) * 1.6);
    const pull = P.hover * (0.32 - P.press * 0.14);
    q -= reach * falloff * pull;
    // Pressing dents the surface right under the pointer.
    q += (q - pointer) * falloff * P.press * 0.35;

    // Click ripples, traveling outwards.
    for (const i of tgpu.unroll(std.range(MAX_RIPPLES))) {
      const ripple = ripples.$[i];
      const age = P.time - ripple.z;
      const rel = q - ripple.xy;
      const r = std.length(rel);
      const front = (r - age * 1.4) * 5;
      const wave = std.sin(front * 2.4) * std.exp(-front * front) * std.exp(-age * 1.6);
      q += (rel / std.max(r, 0.0001)) * wave * ripple.w * 0.06;
    }

    // Breathing, plus the voice making the orb swell.
    const breath = std.sin(P.time * 1.3) * 0.01;
    const swell = 1 + breath + P.pulse + P.level * 0.1 + P.bands.x * 0.06;
    return q / swell;
  };

  const pipeline = root.pipe(cache.inject()).createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment: ({ uv }) => {
      'use gpu';
      const P = params.$;
      const t = P.flow;
      const raw = toOrbSpace(uv);
      const p = warp(raw);

      // The louder the voice, the denser and taller the hills.
      const density = 50 + P.bands.y * 30;
      const hillHeight = 0.015 + P.level * 0.05;

      // The ridges: the orb shrinks a little wherever the hills around it change slowly,
      // and keeps its full size where they change quickly. Measured as how fast the
      // hills change between neighboring directions (in sizes of a reference pixel),
      // so it's smooth everywhere, and looks the same at every resolution.
      const dir = p / std.max(std.length(p), 0.0001);
      const side = d.vec2f(-dir.y, dir.x) * RIDGE_EPSILON;
      const angularSlope =
        std.abs(hills(dir + side, t, density) - hills(dir - side, t, density)) /
        (2 * RIDGE_EPSILON);
      const slopePerPixel = (angularSlope * RIDGE_PIXEL_SIZE) / std.max(std.length(p), 0.001);
      const smoothness = std.saturate(1 - slopePerPixel * 12);
      const modelRadius = 1 - smoothness * (0.02 + P.level * 0.02);

      // The outline: hills along the rim, also depending only on the direction from
      // the center. Dividing by it maps the bumpy blob back onto a perfect unit disk,
      // to be shaded as a sphere.
      const rimHills = hills(dir * 0.5, t, density);
      const outline = modelRadius * (1 + rimHills * hillHeight);
      const s = p / outline;
      const radial = std.length(s);

      const onSphere = std.min(radial, 1);
      const normal = d.vec3f(s / std.max(radial, 1), std.sqrt(1 - onSphere * onSphere));
      const worldPos = normal + d.vec3f(0, 0, 2);
      const projected = worldPos.xy / worldPos.z;

      const prongs = hills(projected, t, density);
      const edge = std.saturate(1 - std.fwidth(prongs) * 10);

      // Anti-aliased over about one pixel, measured on the outline itself.
      const aa = std.max(std.fwidth(radial), 0.00001);
      const mask = 1 - std.smoothstep(-aa, aa, radial - 1);
      const fresnel = std.saturate(radial ** 6);
      const fresnelSoft = std.saturate(radial ** 3);

      // While speaking, the palette drifts around the color wheel, and the gradient
      // over the surface spans a wider range of it.
      const hueAngle = -P.talk * (1.6 + std.sin(P.time * 0.7) * 0.8 + P.bands.y * 0.9);
      const gradientSpread = 1 + P.talk * 0.7;
      const gradientT =
        perlin3d.sample(d.vec3f(projected * 2, t * 0.1)) * 0.5 * gradientSpread +
        0.5 +
        P.bands.z * 0.4;
      const gradient = shiftHue(
        std.mix(hexToRgb('#ff1155'), hexToRgb('#1511ff'), std.saturate(gradientT)),
        hueAngle - (gradientT - 0.5) * P.talk * 1.2,
      );

      const att = std.max(0, std.dot(normal, d.vec3f(-0.5, -1, 0.8)));
      const ambient = gradient * 0.8 * std.saturate(0.7 + prongs * 0.2);
      const diffuse = shiftHue(hexToRgb('#ff5522'), hueAngle) * att * 0.8;

      const hillColor = d.vec3f(1 + P.level * 0.6);
      const rim = fresnel * (1 + P.bands.z * 1.5);

      const orb = std.pow(
        std.mix(ambient + diffuse, hillColor, std.saturate((edge * fresnelSoft) ** 2)) + rim,
        d.vec3f(1.5),
      );

      let background = std.pow(
        std.mix(hexToRgb('#df99ff') * 0.9, hexToRgb('#ddeeff') * 4, uv.y),
        d.vec3f(1.2),
      );
      background *= std.smoothstep(0.4, 1.2, std.length(raw - d.vec2f(0, 0.6))) * 0.7 + 0.3;

      // A soft halo that lights up while the orb speaks.
      const halo = std.exp(-std.max(std.length(p) - 1, 0) * 4) * (0.15 + P.level * 1.4);
      background +=
        shiftHue(std.mix(hexToRgb('#ff3388'), hexToRgb('#5544ff'), uv.x), hueAngle) * halo;

      return d.vec4f(ACESFilm(std.mix(background, orb, mask)), 1);
    },
  });

  return {
    params,
    ripples,
    draw(context: GPUCanvasContext) {
      pipeline.withColorAttachment({ view: context }).draw(3);
    },
  };
}
