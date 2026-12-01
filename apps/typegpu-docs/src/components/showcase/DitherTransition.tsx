import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

/** How long the outgoing cover takes to dissolve into the incoming one */
export const DITHER_TRANSITION_MS = 500;

/** The size of a dither cell, in CSS pixels */
const CELL = 22;
/** Extra cells around the banner, so the blobs near its edges aren't cut off by the filter */
const MARGIN_CELLS = 2;
/** The part of the transition over which the cells start growing, by their dither threshold */
const STAGGER = 0.6;
/**
 * How long each cell takes to grow, as a part of the transition. Together with `STAGGER` it adds
 * up to the whole transition, so even the last cell has fully grown when the overlay goes away.
 * Anything left of the outgoing cover by then would vanish in a single frame.
 */
const GROW = 1 - STAGGER;
/** How big a cell gets, relative to its spacing. Past 1, neighbors overlap and fill every gap */
const MAX_CELL_SCALE = 1.15;
/** How much the cells are blurred before thresholding, which is what melts neighbors together */
const GOO_BLUR = CELL * 0.2;

/** A 4x4 Bayer matrix, the thresholds of an ordered dither */
const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** How far each threshold is nudged at random, in steps of the Bayer matrix */
const THRESHOLD_JITTER = 3;

/** A small seeded random number generator (mulberry32), so every transition gets its own pattern */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Looks up the Bayer matrix, mirrored and rotated by one of its 8 symmetries. Picking a different
 * one for every 4x4 tile breaks up the repetition, while each tile still dithers evenly.
 */
function bayer(x: number, y: number, symmetry: number) {
  let u = x;
  let v = y;
  if (symmetry & 1) u = 3 - u;
  if (symmetry & 2) v = 3 - v;
  if (symmetry & 4) [u, v] = [v, u];
  return BAYER_4[v * 4 + u] ?? 0;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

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

interface Cell {
  cx: number;
  cy: number;
  /** When the cell starts growing, between 0 and 1 */
  threshold: number;
}

function layoutCells(width: number, height: number, seed: number): Cell[] {
  const rand = random(seed);
  const cols = Math.ceil(width / CELL) + MARGIN_CELLS * 2;
  const rows = Math.ceil(height / CELL) + MARGIN_CELLS * 2;
  // Centering the grid on the banner
  const x0 = (width - cols * CELL) / 2 + CELL / 2;
  const y0 = (height - rows * CELL) / 2 + CELL / 2;
  const tileCols = Math.ceil(cols / 4);
  const symmetries = Array.from({ length: tileCols * Math.ceil(rows / 4) }, () =>
    Math.floor(rand() * 8),
  );
  const cells: Cell[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const symmetry = symmetries[Math.floor(row / 4) * tileCols + Math.floor(col / 4)] ?? 0;
      const level = bayer(col % 4, row % 4, symmetry) + (rand() * 2 - 1) * THRESHOLD_JITTER;
      cells.push({
        cx: x0 + col * CELL,
        cy: y0 + row * CELL,
        threshold: clamp01((level + 0.5) / 16),
      });
    }
  }
  return cells;
}

/**
 * Where a cell is at a given point of the transition. It starts as a dot, grows into a circle,
 * then a squircle, and finally overlaps its neighbors. The goo filter takes care of melting them
 * together along the way.
 */
function cellShape(cell: Cell, progress: number) {
  const local = clamp01((progress - cell.threshold * STAGGER) / GROW);
  // Easing out, so the dots show up right away and the last ones settle in gently
  const eased = 1 - (1 - local) * (1 - local);
  const size = eased * CELL * MAX_CELL_SCALE;
  // A circle while small, rounding off less and less as it grows
  const roundness = 1 - 0.65 * smoothstep(0.3, 0.8, eased);
  return { x: cell.cx - size / 2, y: cell.cy - size / 2, size, radius: (size / 2) * roundness };
}

/**
 * Draws the outgoing cover over the banner, and dissolves it with a dithered mask of growing
 * blobs, uncovering the incoming cover underneath.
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
  const baseId = useId();
  const filterId = `${baseId}-goo`;
  const maskId = `${baseId}-mask`;

  const cells = useMemo(() => layoutCells(width, height, id), [width, height, id]);
  const cellsRef = useRef<SVGGElement>(null);
  const callbacksRef = useRef({ onReady, onDone });
  useLayoutEffect(() => {
    callbacksRef.current = { onReady, onDone };
  });

  // An SVG image loads on its own, even when the browser has it cached. Until it does, the
  // overlay stays hidden and the clock doesn't start, otherwise the outgoing cover would blink.
  const [loaded, setLoaded] = useState(false);
  useLayoutEffect(() => {
    setLoaded(false);
  }, [id]);

  useLayoutEffect(() => {
    if (!loaded) return;
    callbacksRef.current.onReady();
    const rects = Array.from(cellsRef.current?.children ?? []) as SVGRectElement[];
    const start = performance.now();
    let frame = 0;

    const draw = (now: number) => {
      const progress = clamp01((now - start) / DITHER_TRANSITION_MS);
      rects.forEach((rect, i) => {
        const cell = cells[i];
        if (!cell) return;
        const { x, y, size, radius } = cellShape(cell, progress);
        rect.setAttribute('x', String(x));
        rect.setAttribute('y', String(y));
        rect.setAttribute('width', String(size));
        rect.setAttribute('height', String(size));
        rect.setAttribute('rx', String(radius));
      });
      if (progress < 1) {
        frame = requestAnimationFrame(draw);
      } else {
        callbacksRef.current.onDone();
      }
    };

    // The first frame is drawn before the browser paints, so the outgoing cover never flickers
    draw(start);
    return () => cancelAnimationFrame(frame);
  }, [loaded, cells]);

  return (
    <svg
      className="pointer-events-none absolute inset-0 z-20 size-full"
      visibility={loaded ? 'visible' : 'hidden'}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <filter
          id={filterId}
          x="-10%"
          y="-10%"
          width="120%"
          height="120%"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur in="SourceGraphic" stdDeviation={GOO_BLUR} />
          {/* Sharpening the blurred alpha back into crisp edges, wherever blobs add up enough */}
          <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 16 -6" />
        </filter>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
          <rect width={width} height={height} fill="white" />
          <g ref={cellsRef} filter={`url(#${filterId})`}>
            {cells.map((cell) => (
              <rect key={`${cell.cx},${cell.cy}`} width={0} height={0} fill="black" />
            ))}
          </g>
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        {/* The bars around a contained cover */}
        <rect width={width} height={height} fill="#0b0d14" />
        <image
          href={src}
          width={width}
          height={height}
          preserveAspectRatio={fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice'}
          onLoad={() => setLoaded(true)}
          // Without the outgoing cover, there's nothing to dissolve, so the covers just swap
          onError={() => {
            callbacksRef.current.onReady();
            callbacksRef.current.onDone();
          }}
        />
      </g>
    </svg>
  );
}
