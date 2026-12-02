import { opSmoothUnion, sdRoundedBox2d } from '@typegpu/sdf';
import { useLayoutEffect, useRef } from 'react';
import { common, d, std, tgpu, type TgpuRoot } from 'typegpu';

/** How long the outgoing cover takes to dissolve into the incoming one */
export const DITHER_TRANSITION_MS = 500;

/** The size of a dither cell, in CSS pixels */
const CELL = 22;
/** The part of the transition over which the cells start growing, by their dither threshold */
const STAGGER = 0.6;
/**
 * How long each cell takes to grow, as a part of the transition. Together with `STAGGER` it adds
 * up to the whole transition, so even the last cell has fully grown when the overlay goes away.
 * Anything left of the outgoing cover by then would vanish in a single frame.
 */
const GROW = 1 - STAGGER;
/** How far a cell is moved off its spot in the grid at most, relative to its spacing */
const JITTER = 0.15;
/**
 * How big a cell gets, relative to its spacing. Past 1, neighbors overlap and fill every gap. It
 * grows with the jitter, so cells pushed apart still close up by the end.
 */
const MAX_CELL_SCALE = 1.15 + 2 * JITTER;
/** How far apart two cells can be and still melt into each other, in CSS pixels */
const GOO = CELL * 0.35;
/**
 * How much the order follows a sweep from the top-left corner to the bottom-right one, instead of
 * the dither. At 0 the cells start evenly all over, at 1 they start strictly corner to corner.
 */
const DIAGONAL_BIAS = 0.7;
/** The color around a contained cover, same as the banner's background */
const BACKGROUND = d.vec3f(0x0b / 255, 0x0d / 255, 0x14 / 255);

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export interface DitherTransitionState {
  /** Changes for every transition, restarting the animation */
  id: number;
  /** The outgoing cover */
  src: string;
  fit: 'cover' | 'contain';
  /** The size of the banner, in CSS pixels */
  width: number;
  height: number;
}

// GPU side

const Params = d.struct({
  /** The size of the banner, in CSS pixels */
  size: d.vec2f,
  /** Picks the order the cells go in, so every transition gets its own */
  seed: d.u32,
  /** Where the cover is drawn, in CSS pixels, so it fits like `object-fit` would */
  imageMin: d.vec2f,
  imageSize: d.vec2f,
  progress: d.f32,
});

const layout = tgpu.bindGroupLayout({
  params: { uniform: Params },
  cover: { texture: d.texture2d(d.f32) },
  sampler: { sampler: 'filtering' },
});

/** A well-mixed integer hash (lowbias32 by Chris Wellons) */
const hash = (value: number) => {
  'use gpu';
  let x = d.u32(value);
  x = x ^ (x >> 16);
  x = x * d.u32(0x7feb352d);
  x = x ^ (x >> 15);
  x = x * d.u32(0x846ca68b);
  x = x ^ (x >> 16);
  return x;
};

/**
 * Shuffles the 16 cells of a block, given a random key. Every step maps 4-bit numbers onto
 * 4-bit numbers one to one, so each block still gets every level exactly once.
 */
const shuffle16 = (index: number, key: number) => {
  'use gpu';
  let x = d.u32(index);
  x = (x * ((key & 15) | 1)) & 15;
  x = x ^ ((key >> 4) & 15);
  x = x ^ (x >> 2);
  x = (x * (((key >> 8) & 15) | 1)) & 15;
  x = x ^ ((key >> 12) & 15);
  x = x ^ (x >> 1);
  return x;
};

/** Where a cell sits relative to its spot in the grid, a random offset of up to `JITTER` */
const cellJitter = (cell: d.v2i) => {
  'use gpu';
  const h = hash(d.u32(cell.x) ^ hash(d.u32(cell.y) ^ hash(layout.$.params.seed + 1)));
  const unit = d.vec2f(d.f32(h & 0xffff), d.f32(h >> 16)) / 65535;
  return (unit * 2 - 1) * JITTER;
};

/**
 * When a cell starts growing, between 0 and 1. The cells are split into 4x4 blocks, and each block
 * gets the 16 levels in its own random order. No two blocks look alike, yet every block dissolves
 * at the same pace, so no part of the cover lags behind. It's blended with the cell's position
 * along the banner's diagonal, so the cover dissolves from the top-left corner.
 */
const cellThreshold = (cell: d.v2i, center: d.v2f) => {
  'use gpu';
  const params = layout.$.params;
  // Shifting right rounds down, negative cells included, and converting to u32 keeps the bits
  const blockX = d.u32(cell.x >> 2);
  const blockY = d.u32(cell.y >> 2);
  const key = hash(blockX ^ hash(blockY ^ hash(params.seed)));
  const index = d.u32((cell.y & 3) * 4 + (cell.x & 3));
  const dither = (d.f32(shuffle16(index, key)) + 0.5) / 16;
  // 0 at the top-left corner, 1 at the bottom-right one
  const diagonal = std.saturate(std.dot(center / params.size, d.vec2f(0.5)));
  return std.mix(dither, diagonal, DIAGONAL_BIAS);
};

/**
 * Distance to a cell at a given point of the transition. It starts as a dot, grows into a circle,
 * then a squircle, and finally overlaps its neighbors. Growing from nothing, rather than popping
 * in, is what keeps the cells from appearing abruptly.
 */
const cellDistance = (offset: d.v2f, threshold: number, progress: number) => {
  'use gpu';
  const local = std.saturate((progress - threshold * STAGGER) / GROW);
  // Easing out, so the dots show up right away and the last ones settle in gently
  const eased = 1 - (1 - local) * (1 - local);
  const half = eased * (CELL * MAX_CELL_SCALE * 0.5);
  // A circle while small, rounding off less and less as it grows
  const roundness = 1 - 0.65 * std.smoothstep(0.3, 0.8, eased);
  // Pushed out by a pixel while tiny, so a cell that hasn't started yet doesn't leave a speck at
  // its center, and a new one fades in as it grows instead
  return sdRoundedBox2d(offset, d.vec2f(half), half * roundness) + (1 - eased);
};

const ditherFragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  'use gpu';
  const params = layout.$.params;
  const p = uv * params.size;
  // Antialiasing over a single device pixel
  const aa = std.fwidth(p.x);

  const imageUv = (p - params.imageMin) / params.imageSize;
  const sampled = std.textureSampleLevel(layout.$.cover, layout.$.sampler, imageUv, 0);
  const insideImage = std.all(std.ge(imageUv, d.vec2f(0))) && std.all(std.le(imageUv, d.vec2f(1)));
  const color = std.select(BACKGROUND, sampled.xyz, insideImage);

  // The grid of cells is centered on the banner. Only the nearest cell and its neighbors can reach
  // this pixel, even jittered, a cell reaches less than one spacing away from its spot.
  const origin = params.size * 0.5;
  const nearest = d.vec2i(std.floor((p - origin) / CELL + 0.5));
  let dist = d.f32(1e4);
  for (const dy of tgpu.unroll([-1, 0, 1])) {
    for (const dx of tgpu.unroll([-1, 0, 1])) {
      const cell = nearest + d.vec2i(dx, dy);
      const center = origin + (d.vec2f(cell) + cellJitter(cell)) * CELL;
      const cellDist = cellDistance(p - center, cellThreshold(cell, center), params.progress);
      dist = opSmoothUnion(dist, cellDist, GOO);
    }
  }

  // The cells eat away at the outgoing cover, uncovering the incoming one underneath
  const alpha = std.smoothstep(-aa * 0.5, aa * 0.5, dist);
  return d.vec4f(color * alpha, alpha);
});

interface Renderer {
  root: TgpuRoot;
  pipeline: ReturnType<typeof createPipeline>;
  sampler: ReturnType<TgpuRoot['createSampler']>;
}

function createPipeline(root: TgpuRoot) {
  return root.createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment: ditherFragment,
    targets: { format: navigator.gpu.getPreferredCanvasFormat() },
  });
}

let rendererPromise: Promise<Renderer> | undefined;

/**
 * Sets up the GPU once for every transition on the page. Worth calling ahead of the first one, so
 * it doesn't have to wait for the device.
 */
export function prepareDitherTransition(): Promise<Renderer> {
  rendererPromise ??= (async () => {
    if (!navigator.gpu) throw new Error('WebGPU is not supported');
    const root = await tgpu.init();
    const pipeline = createPipeline(root);
    await pipeline.initAsync();
    const sampler = root.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    return { root, pipeline, sampler };
  })();
  return rendererPromise;
}

async function loadImage(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

/** Where an image is drawn in a box, like `object-fit` */
function fitImage(
  fit: 'cover' | 'contain',
  width: number,
  height: number,
  image: HTMLImageElement,
) {
  const scaleX = width / image.naturalWidth;
  const scaleY = height / image.naturalHeight;
  const scale = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const size: [number, number] = [image.naturalWidth * scale, image.naturalHeight * scale];
  const min: [number, number] = [(width - size[0]) / 2, (height - size[1]) / 2];
  return { min, size };
}

/**
 * Draws the outgoing cover over the banner, and dissolves it with a dithered mask of growing
 * blobs, uncovering the incoming cover underneath. The mask is rendered by a fragment shader, as a
 * smooth union of rounded boxes, one for each cell.
 */
export function DitherTransition({
  transition,
  onReady,
  onDone,
}: {
  transition: DitherTransitionState;
  /** The outgoing cover is drawn, the slide underneath can switch to the incoming one */
  onReady: () => void;
  onDone: () => void;
}) {
  const { id, src, fit, width, height } = transition;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const callbacksRef = useRef({ onReady, onDone });
  useLayoutEffect(() => {
    callbacksRef.current = { onReady, onDone };
  });

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let frame = 0;
    const cleanups: (() => void)[] = [];

    const run = async () => {
      const [{ root, pipeline, sampler }, image] = await Promise.all([
        prepareDitherTransition(),
        loadImage(src),
      ]);
      if (disposed) return;

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });
      cleanups.push(() => context.unconfigure());

      const texture = root
        .createTexture({ size: [image.naturalWidth, image.naturalHeight], format: 'rgba8unorm' })
        .$usage('sampled', 'render');
      texture.write(image);
      cleanups.push(() => texture.destroy());

      const placement = fitImage(fit, width, height, image);
      const params = root
        .createBuffer(Params, {
          size: d.vec2f(width, height),
          seed: id,
          imageMin: d.vec2f(...placement.min),
          imageSize: d.vec2f(...placement.size),
          progress: 0,
        })
        .$usage('uniform');
      cleanups.push(() => params.destroy());

      const bindGroup = root.createBindGroup(layout, {
        params,
        cover: texture,
        sampler,
      });

      const draw = (progress: number) => {
        params.patch({ progress });
        pipeline.with(bindGroup).withColorAttachment({ view: context }).draw(3);
      };

      // The outgoing cover goes up as it is, and only once it's on screen does the slide
      // underneath switch, and the clock start. Otherwise, the new cover would blink through.
      draw(0);
      frame = requestAnimationFrame((start) => {
        callbacksRef.current.onReady();
        const tick = (now: number) => {
          const progress = clamp01((now - start) / DITHER_TRANSITION_MS);
          draw(progress);
          if (progress < 1) {
            frame = requestAnimationFrame(tick);
          } else {
            callbacksRef.current.onDone();
          }
        };
        frame = requestAnimationFrame(tick);
      });
    };

    run().catch((error: unknown) => {
      if (disposed) return;
      // Without WebGPU, or the outgoing cover, there's nothing to dissolve, so the covers just swap
      console.warn('Skipping the showcase cover transition:', error);
      callbacksRef.current.onReady();
      callbacksRef.current.onDone();
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      for (const cleanup of cleanups) cleanup();
    };
  }, [id, src, fit, width, height]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 z-20 size-full"
      aria-hidden="true"
    />
  );
}
