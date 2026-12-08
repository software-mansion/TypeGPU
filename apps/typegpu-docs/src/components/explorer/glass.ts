import { common, d, std, tgpu, type TgpuRoot } from 'typegpu';

/**
 * Glass blocks that grow behind generated code. Each generated span becomes a block, and blocks
 * melt into their neighbours as they age, until a finished function sits on one continuous slab.
 * The slab is mostly clear, with a rippled face like retro pressed glass near its edges, and
 * only catches a soft light from above.
 */

export const MAX_BLOCKS = 192;
export const MAX_GLOWS = 48;

const Block = d.struct({
  /** Center in xy, half size in zw, in CSS pixels. */
  box: d.vec4f,
  /**
   * Corner radius, how far it melts into its neighbours, frost, and its layer. Blocks only melt
   * into others on the same layer, and arrive sorted by it.
   */
  shape: d.vec4f,
  /** How far its underside shows beneath its face, which shrinks as it turns. */
  underside: d.f32,
});

const Params = d.struct({
  size: d.vec2f,
  /** Where the surface texture is anchored, so it moves along with the code. */
  origin: d.vec2f,
  tint: d.vec3f,
  /** The size of the surface ripples, in CSS pixels. */
  scale: d.f32,
  ink: d.vec3f,
  dark: d.f32,
  count: d.u32,
  /** The selected code glows in this colour, faded in by `glowAmount`. */
  glow: d.vec3f,
  glowAmount: d.f32,
  glowCount: d.u32,
});

const BEVEL = 7;
/**
 * The glass is seen orthographically from slightly below, so each block shows a sliver of its
 * underside: this many CSS pixels beneath its face.
 */
export const UNDERSIDE = 2.5;
/** The direction we look in: into the screen, and a little upwards. */
const VIEW = d.vec3f(0, -0.14, -1);

const roundedBox = (p: d.v2f, half: d.v2f, radius: number) => {
  'use gpu';
  const q = std.abs(p).sub(half).add(d.vec2f(radius));
  return std.length(std.max(q, d.vec2f())) + std.min(std.max(q.x, q.y), 0) - radius;
};

/** A smooth minimum: where two shapes come within `k` of each other, they flow together. */
const smoothMin = (a: number, b: number, k: number) => {
  'use gpu';
  const h = std.max(k - std.abs(a - b), 0) / k;
  return std.min(a, b) - h * h * k * 0.25;
};

/**
 * The only light the glass reflects: a soft light from above. Surfaces facing straight at us
 * reflect next to none of it, so the glass stays clear, while edges and ripples tilted upwards
 * catch it. Up is -y, like on screen.
 */
const lightFromAbove = (r: d.v3f) => {
  'use gpu';
  return std.pow(std.smoothstep(0.2, 0.95, -r.y), 1.5);
};

/** Premultiplied `top` composited over premultiplied `bottom`. */
const over = (top: d.v4f, bottom: d.v4f) => {
  'use gpu';
  return top.add(bottom.mul(1 - top.w));
};

export async function createGlass(root: TgpuRoot, canvas: HTMLCanvasElement) {
  const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });
  const blocks = root.createUniform(d.arrayOf(Block, MAX_BLOCKS));
  const params = root.createUniform(Params);
  /** Boxes around the selected code, laid out like blocks' `box`. */
  const glows = root.createUniform(d.arrayOf(d.vec4f, MAX_GLOWS));

  /** The distance to the selected code's glass. */
  const glowField = (p: d.v2f) => {
    'use gpu';
    let dist = d.f32(10000);
    for (let i = d.u32(0); i < params.$.glowCount; i++) {
      const box = glows.$[i];
      dist = smoothMin(dist, roundedBox(p.sub(box.xy), box.zw, 3), 8);
    }
    return dist;
  };

  const Field = d.struct({ dist: d.f32, second: d.f32, solid: d.f32, frost: d.f32 });
  /**
   * The distance to the nearest layer, and to the one after it. Blocks melt together within a
   * layer, while layers only meet at a hard crease. `solid` also covers each block's underside,
   * which is the block stretched down by its `underside`, at most `UNDERSIDE`.
   */
  const field = (p: d.v2f) => {
    'use gpu';
    let dist = d.f32(10000);
    let second = d.f32(10000);
    let current = d.f32(10000);
    let layer = d.f32(-1);
    let solid = d.f32(10000);
    let currentSolid = d.f32(10000);
    let frost = d.f32(0);
    for (let i = d.u32(0); i < params.$.count; i++) {
      const block = blocks.$[i];
      if (block.shape.w !== layer) {
        second = std.min(second, std.max(dist, current));
        dist = std.min(dist, current);
        current = 10000;
        solid = std.min(solid, currentSolid);
        currentSolid = 10000;
        layer = block.shape.w;
      }
      const di = roundedBox(p.sub(block.box.xy), block.box.zw, block.shape.x);
      current = smoothMin(current, di, block.shape.y);
      const drop = d.vec2f(0, block.underside / 2);
      const below = roundedBox(
        p.sub(block.box.xy).sub(drop),
        block.box.zw.add(drop),
        block.shape.x,
      );
      currentSolid = smoothMin(currentSolid, below, block.shape.y);
      frost = std.max(frost, block.shape.z * (1 - std.smoothstep(-3, 4, di)));
    }
    second = std.min(second, std.max(dist, current));
    dist = std.min(dist, current);
    solid = std.min(solid, currentSolid);
    return Field({ dist, second, solid, frost });
  };

  const fragment = tgpu.fragmentFn({
    in: { uv: d.vec2f },
    out: d.vec4f,
  })(({ uv }) => {
    const p = uv.mul(params.$.size);
    const shape = field(p);
    const dist = shape.dist;

    // Derivatives first, while every pixel in the quad still takes the same path.
    const grad = d.vec2f(std.dpdx(dist), std.dpdy(dist));
    const pixel = std.max(std.length(grad), 0.0001);
    const coverage = std.clamp(0.5 - dist / pixel, 0, 1);
    const outward = grad.div(pixel);
    const solidGrad = d.vec2f(std.dpdx(shape.solid), std.dpdy(shape.solid));
    const solidPixel = std.max(std.length(solidGrad), 0.0001);
    const solidCoverage = std.clamp(0.5 - shape.solid / solidPixel, 0, 1);
    const view = std.normalize(VIEW);

    // A rounded bevel along the slab's edge.
    const depth = std.clamp(-dist / BEVEL, 0, 1);
    const edgeTilt = (1 - depth) * (1 - depth) * 1.6;

    // The rippled face of pressed glass, one continuous surface with no tiles: interfering
    // waves, bent by slower ones so the ripples wander instead of repeating.
    const w = p.sub(params.$.origin).div(params.$.scale).mul(6.2832);
    const warp = d
      .vec2f(
        std.sin(w.y * 0.37 + std.sin(w.x * 0.23) * 1.3),
        std.cos(w.x * 0.31 + std.sin(w.y * 0.29) * 1.1),
      )
      .mul(1.4);
    const u = w.add(warp);
    const ripple = d
      .vec2f(
        std.sin(u.y * 1.6 + std.sin(u.x * 1.2) * 1.8),
        std.cos(u.x * 1.8 + std.sin(u.y * 0.9) * 1.5),
      )
      .mul(0.15);
    // Ripples show along the edges and fade out further in, keeping the middle clear enough
    // to read the code through.
    // Bending the normal less wouldn't fade the pattern, since reflected panes still cut in and
    // out sharply, so the rippled and the smooth reflections are blended instead.
    const rippleWeight = 0.05 + 0.95 * std.pow(1 - std.smoothstep(1, 12, -dist), 2);
    const smoothSlope = outward.mul(edgeTilt);
    const smoothNormal = std.normalize(d.vec3f(smoothSlope, 1));
    const normal = std.normalize(d.vec3f(smoothSlope.add(ripple.mul(depth)), 1));

    const reflected = std.reflect(view, normal);
    const facing = std.clamp(-std.dot(view, normal), 0, 1);
    const fresnel = 0.05 + 0.95 * std.pow(1 - facing, 5);
    const reflectivity = 0.2 + 0.8 * fresnel;

    // The glass is mostly see-through, tinted more where you look through more of it: towards
    // the edges, in seams, and while it's still frosted.
    const crease = shape.second - dist;
    const seam = std.exp(-(crease * crease) / 1.2) * std.clamp(-shape.second / 2, 0, 1);
    const thickness = (1 - depth) * (1 - depth);
    const body = std.mix(params.$.tint, params.$.ink, 0.15 + 0.35 * thickness + 0.3 * seam);
    const bodyAlpha = std.clamp(0.1 + 0.3 * thickness + 0.3 * seam + 0.5 * shape.frost, 0, 1);
    const lightColor = d.vec3f(1, 0.98, 0.95);
    const brightness = std.mix(0.85, 0.55, params.$.dark);

    const caught =
      std.mix(
        lightFromAbove(std.reflect(view, smoothNormal)),
        lightFromAbove(reflected),
        rippleWeight,
      ) *
      reflectivity *
      brightness;
    // A thin line of light along the top edges of the glass.
    const rim = std.exp(-((dist + 1.1) * (dist + 1.1)) / 0.7) * std.max(-outward.y, 0) * 0.5;
    const faceLight = std.clamp(caught + rim, 0, 1);
    const face = over(
      d.vec4f(lightColor.mul(faceLight), faceLight),
      d.vec4f(body.mul(bodyAlpha), bodyAlpha),
    );

    // The underside faces away from the light, so it's only the glass, seen edge-on.
    const across = std.clamp(dist / UNDERSIDE, 0, 1);
    const sideColor = std.mix(params.$.tint, params.$.ink, 0.5 + 0.2 * across);
    const sideAlpha = 0.45 - 0.15 * across;
    const side = d.vec4f(sideColor.mul(sideAlpha), sideAlpha);

    let result = std.mix(side, face, coverage).mul(solidCoverage);

    // The selected code lights up from within, and spills a soft glow around its glass.
    const glowDist = glowField(p);
    const amount = params.$.glowAmount;
    const within = std.clamp(0.5 - glowDist / pixel, 0, 1) * amount;
    const edgeGlow = std.exp(-(glowDist * glowDist) / 10);
    const inner = within * (0.07 + 0.16 * edgeGlow);
    result = over(d.vec4f(params.$.glow.mul(inner), inner), result);
    const halo =
      std.exp(-std.max(glowDist, 0) / 4) * (1 - within / std.max(amount, 0.001)) * 0.22 * amount;
    result = over(d.vec4f(params.$.glow.mul(halo), halo), result);
    return result;
  });

  const pipeline = root.createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment,
  });

  return {
    blocks,
    params,
    glows,
    fragment,
    draw() {
      pipeline
        .withColorAttachment({ view: context, clearValue: [0, 0, 0, 0], loadOp: 'clear' })
        .draw(3);
    },
    destroy() {
      blocks.buffer.destroy();
      params.buffer.destroy();
      glows.buffer.destroy();
    },
  };
}

export type Glass = Awaited<ReturnType<typeof createGlass>>;
export type BlockValue = d.Infer<typeof Block>;

let rootPromise: Promise<TgpuRoot | undefined> | undefined;

/** One device for every glass layer on the page, or none when WebGPU isn't available. */
export const glassRoot = () => {
  rootPromise ??=
    typeof navigator !== 'undefined' && navigator.gpu
      ? tgpu.init().catch(() => undefined)
      : Promise.resolve(undefined);
  return rootPromise;
};
