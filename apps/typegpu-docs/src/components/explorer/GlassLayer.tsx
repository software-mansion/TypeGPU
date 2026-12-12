import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { d } from 'typegpu';
import {
  glassRoot,
  createGlass,
  MAX_BLOCKS,
  MAX_GLOWS,
  UNDERSIDE,
  type BlockValue,
  type Glass,
} from './glass.ts';

interface Box {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

/** A box to cover, and the layer it melts within. */
interface Target extends Box {
  layer: string;
  /** Grows in over this many seconds, instead of flipping over. */
  grow?: number;
  /** The code on it, so a block whose code only moved can move along with it. */
  text?: string;
}

interface Block {
  current: Box;
  target: Box;
  layer: string;
  born: number;
  /** When it started shrinking away, once its code is no longer generated. */
  dying?: number;
  /** How long it takes to grow in, in seconds; flips over instead when unset. */
  grow?: number;
  text?: string;
}

const SHRINK = 0.12;
/** How long fresh glass stays frosted, in seconds. */
const FROST = 0.35;
const HULL = 'hull';

/**
 * Clear, colourless glass: near-white on a light page, plum-grey on a dark one. `ink` is what it
 * deepens to where you look through more of it.
 */
const GLASS = {
  light: {
    tint: d.vec3f(0.985, 0.98, 0.99),
    ink: d.vec3f(0.55, 0.5, 0.57),
    glow: d.vec3f(0.5, 0.5, 0.52),
  },
  dark: {
    tint: d.vec3f(0.23, 0.21, 0.25),
    ink: d.vec3f(0.55, 0.5, 0.58),
    glow: d.vec3f(1, 1, 1),
  },
};

const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
};
/** Settles without overshooting, so the glass reads as rigid rather than springy. */
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/**
 * New glass arrives edge-on and turns a quarter turn about its horizontal axis, slowing down as
 * it comes to rest face up, while the code that was there before turns away (see `GHOST`).
 */
/** How long the flip takes, in seconds. */
const FLIP = 0.6;
/** How far it's turned over, in radians, `age` seconds after it was born. */
const flipAngle = (age: number) => (Math.PI / 2) * (1 - easeOutCubic(Math.min(age / FLIP, 1)));
/** How thick the glass is, in CSS pixels, which shows as its side while it turns. */
const THICKNESS = 12;
/**
 * How a block looks `angle` radians into its flip, seen head-on: its face squashes to `turn` of
 * its height, while its side grows from the sliver of underside we always see to its full
 * thickness edge-on. The face rises by `lift` pixels so that face and side stay centred on the
 * axis it turns about.
 */
const flipPose = (angle: number) => {
  const turn = Math.abs(Math.cos(angle));
  const edge = THICKNESS * Math.abs(Math.sin(angle));
  return { turn, side: UNDERSIDE * turn + edge, lift: edge / 2 };
};
/**
 * The same flip for the code on the glass. Each line turns about its own middle, just like the
 * line of glass behind it.
 */
const FLIP_KEYFRAMES: Keyframe[] = Array.from({ length: 61 }, (_, index) => {
  const angle = flipAngle((index / 60) * FLIP);
  return {
    offset: index / 60,
    transform: `translateY(${-flipPose(angle).lift}px) rotateX(${(angle * 180) / Math.PI}deg)`,
  };
});
/**
 * The code a flip replaces sinks, squashes and fades out, as if turning away below the new
 * face. It squashes towards its own middle.
 */
const GHOST: Keyframe[] = [
  { transform: 'translateY(0) scaleY(1)', opacity: 1 },
  { transform: 'translateY(12px) scaleY(0.2)', opacity: 0 },
];
const GHOST_DURATION = 0.2;
/** The node a block's key belongs to. */
const nodeOf = (key: string) => key.slice(0, key.lastIndexOf(':'));
/** The code itself, without copies of it that are on their way out. */
const SOURCE = '.code-trace-source:not(.flip-ghost)';

const probe = typeof document !== 'undefined' ? document.createElement('canvas') : undefined;
/** Any CSS colour, as linear-ish 0..1 RGB. */
function parseColor(value: string): [number, number, number] | undefined {
  const ctx = probe?.getContext('2d', { willReadFrequently: true });
  if (!ctx || !value) return undefined;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = '#000';
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

class GlassScene {
  blocks = new Map<string, Block>();
  size = { width: 0, height: 0 };
  origin = { x: 0, y: 0 };
  dark = false;
  /** Boxes around the selected generated code; kept while the glow fades out. */
  #glows: Box[] = [];
  #glowAmount = 0;
  #glowTarget = 0;
  #frame = 0;
  #last = 0;
  #disposed = false;
  /** Small numbers for layer keys, which the shader compares. */
  #layers = new Map<string, number>();

  constructor(
    readonly glass: Glass,
    readonly canvas: HTMLCanvasElement,
  ) {}

  /**
   * Replaces what should be covered in glass; blocks that are no longer wanted shrink away.
   * Code that only moved, now under another key, takes its block along with it instead.
   * Returns the keys of the blocks that just started to flip in, and the old keys of the blocks
   * that moved.
   */
  update(targets: Map<string, Target>) {
    const now = performance.now() / 1000;
    const flipping = new Set<string>();
    const moved = new Set<string>();
    // Blocks about to go, by the code on them, which new blocks with the same code take over.
    const leaving = new Map<string, [string, Block][]>();
    for (const [key, block] of this.blocks) {
      if (targets.has(key) || block.dying !== undefined || !block.text) continue;
      leaving.set(block.text, [...(leaving.get(block.text) ?? []), [key, block]]);
    }
    for (const [key, target] of targets) {
      const block = this.blocks.get(key);
      if (block && block.dying === undefined) {
        block.target = target;
        block.layer = target.layer;
        block.text = target.text;
        continue;
      }
      // The nearest block that had the same code on it.
      const candidates = (target.text && leaving.get(target.text)) || [];
      const distance = ([, other]: [string, Block]) =>
        Math.hypot(other.current.cx - target.cx, other.current.cy - target.cy);
      const nearest = candidates.reduce<[string, Block] | undefined>(
        (best, candidate) => (!best || distance(candidate) < distance(best) ? candidate : best),
        undefined,
      );
      if (nearest) {
        candidates.splice(candidates.indexOf(nearest), 1);
        const [oldKey, old] = nearest;
        this.blocks.delete(oldKey);
        moved.add(oldKey);
        this.blocks.set(key, { ...old, target, layer: target.layer, text: target.text });
        continue;
      }
      this.blocks.set(key, {
        current: block?.current ?? target,
        target,
        layer: target.layer,
        born: now,
        grow: target.grow,
        text: target.text,
      });
      if (target.grow === undefined) flipping.add(key);
    }
    for (const [key, block] of this.blocks) {
      if (!targets.has(key) && block.dying === undefined) block.dying = now;
    }
    this.wake();
    return { flipping, moved };
  }

  /** Glows around these boxes, or fades the glow out when there are none. */
  highlight(boxes: Box[]) {
    const changed =
      boxes.length !== (this.#glowTarget ? this.#glows.length : 0) ||
      boxes.some((box, index) => {
        const old = this.#glows[index];
        return !old || (['cx', 'cy', 'hw', 'hh'] as const).some((prop) => box[prop] !== old[prop]);
      });
    if (!changed) return;
    if (boxes.length) {
      // A new selection lights up from scratch rather than sliding over from the old one.
      if (this.#glowTarget) this.#glowAmount = 0;
      this.#glows = boxes;
    }
    this.#glowTarget = boxes.length ? 1 : 0;
    this.wake();
  }

  resize(width: number, height: number) {
    if (width === this.size.width && height === this.size.height) return;
    this.size = { width, height };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Very long functions would otherwise exceed the largest texture a device can render to.
    const scale = Math.min(dpr, 8192 / Math.max(width, height, 1));
    this.canvas.width = Math.max(1, Math.round(width * scale));
    this.canvas.height = Math.max(1, Math.round(height * scale));
    this.wake();
  }

  wake() {
    if (this.#frame || this.#disposed) return;
    this.#last = performance.now() / 1000;
    this.#frame = requestAnimationFrame(this.#tick);
  }

  dispose() {
    this.#disposed = true;
    cancelAnimationFrame(this.#frame);
    this.glass.destroy();
  }

  #tick = () => {
    this.#frame = 0;
    const now = performance.now() / 1000;
    const dt = Math.min(now - this.#last, 0.1);
    this.#last = now;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const follow = reduced ? 1 : 1 - Math.exp(-dt * 40);

    let busy = false;
    const values: (BlockValue & { order: number })[] = [];
    /** Blocks partway through a flip, which the glow inside them turns along with. */
    const turning: (Box & { turn: number; lift: number })[] = [];
    for (const [key, block] of this.blocks) {
      const age = reduced ? Infinity : now - block.born;
      let scale =
        block.grow === undefined ? 1 : 0.7 + 0.3 * easeOutCubic(Math.min(age / block.grow, 1));
      const { turn, side, lift } = flipPose(block.grow === undefined ? flipAngle(age) : 0);
      if (block.dying !== undefined) {
        const gone = reduced ? 1 : (now - block.dying) / SHRINK;
        if (gone >= 1) {
          this.blocks.delete(key);
          continue;
        }
        scale *= 1 - gone;
        busy = true;
      }
      const { current, target } = block;
      let moving = false;
      for (const prop of ['cx', 'cy', 'hw', 'hh'] as const) {
        const delta = target[prop] - current[prop];
        current[prop] += delta * follow;
        if (Math.abs(delta) > 0.05) moving = true;
      }
      if (moving || age < Math.max(block.grow ?? FLIP, FROST)) busy = true;
      if (values.length >= MAX_BLOCKS) continue;

      // Blocks reach across to the lines around them right away, and fuse with them.
      const hw = Math.max(current.hw + 4, 0) * scale;
      const hh = Math.max(current.hh + 6, 0) * scale * turn;
      if (turn < 1) turning.push({ ...current, turn, lift });
      let layer = this.#layers.get(block.layer);
      if (layer === undefined) {
        layer = this.#layers.size;
        this.#layers.set(block.layer, layer);
      }
      values.push({
        order: layer,
        box: d.vec4f(current.cx, current.cy - lift, hw, hh),
        shape: d.vec4f(Math.min(3, hh, hw), 8, 1 - smoothstep(0, FROST, age), layer),
        underside: side,
      });
    }
    const glowStep = reduced ? 1 : dt / 0.18;
    this.#glowAmount += Math.max(
      -glowStep,
      Math.min(glowStep, this.#glowTarget - this.#glowAmount),
    );
    if (this.#glowAmount !== this.#glowTarget) busy = true;
    const glows = this.#glows.slice(0, MAX_GLOWS).map((box) => {
      // Rotating about its block's middle, the glow squashes towards it as the block turns.
      const block = turning.find(
        (b) => Math.abs(box.cx - b.cx) <= b.hw && Math.abs(box.cy - b.cy) <= b.hh,
      );
      const turn = block?.turn ?? 1;
      const cy = block ? block.cy - block.lift + (box.cy - block.cy) * turn : box.cy;
      return d.vec4f(box.cx, cy, box.hw + 4, (box.hh + 6) * turn);
    });

    // The shader melts consecutive blocks of the same layer together.
    values.sort((a, b) => a.order - b.order);

    const padded = values
      .map(({ box, shape, underside }) => ({ box, shape, underside }))
      .concat(
        Array.from({ length: MAX_BLOCKS - values.length }, () => ({
          box: d.vec4f(-1e4, -1e4, 0, 0),
          shape: d.vec4f(0, 1, 0, -1),
          underside: 0,
        })),
      );
    this.glass.blocks.write(padded);
    this.glass.params.write({
      size: d.vec2f(this.size.width, this.size.height),
      origin: d.vec2f(this.origin.x, this.origin.y),
      tint: this.dark ? GLASS.dark.tint : GLASS.light.tint,
      scale: 24,
      ink: this.dark ? GLASS.dark.ink : GLASS.light.ink,
      dark: this.dark ? 1 : 0,
      count: Math.min(values.length, MAX_BLOCKS),
      glow: this.dark ? GLASS.dark.glow : GLASS.light.glow,
      glowAmount: this.#glowAmount,
      glowCount: this.#glowAmount > 0 ? glows.length : 0,
    });
    this.glass.glows.write(
      glows.concat(
        Array.from({ length: MAX_GLOWS - glows.length }, () => d.vec4f(-1e4, -1e4, 0, 0)),
      ),
    );
    this.glass.draw();
    if (busy) this.wake();
  };
}

/**
 * Lays a copy of the code as it was, `before`, over the code as it is, showing only the `nodes`
 * that were just generated, and has them turn away. Code in them that only `moved` stays hidden,
 * since it's still there.
 */
function turnAway(
  host: HTMLElement,
  box: DOMRect,
  source: HTMLElement,
  before: HTMLElement,
  nodes: Set<string>,
  moved: Set<string>,
) {
  const shown: HTMLElement[] = [];
  for (const id of nodes) {
    const node = before.querySelector<HTMLElement>(`[data-node="${id}"]`);
    if (!node) continue;
    node.style.visibility = 'visible';
    shown.push(node);
  }
  if (!shown.length) return;
  for (const id of moved) {
    const node = before.querySelector<HTMLElement>(`[data-node="${id}"]`);
    if (node) node.style.visibility = 'hidden';
  }
  // The copy shouldn't be mistaken for the code by anything looking for nodes in it.
  for (const node of before.querySelectorAll('[data-node]')) node.removeAttribute('data-node');
  const rect = source.getBoundingClientRect();
  before.classList.add('flip-ghost');
  before.setAttribute('aria-hidden', 'true');
  Object.assign(before.style, {
    position: 'absolute',
    left: `${rect.left - box.left}px`,
    top: `${rect.top - box.top}px`,
    width: `${rect.width}px`,
    boxSizing: 'border-box',
    margin: '0',
  });
  host.append(before);
  const top = Math.min(...shown.map((node) => node.getBoundingClientRect().top));
  const bottom = Math.max(...shown.map((node) => node.getBoundingClientRect().bottom));
  before.style.transformOrigin = `center ${(top + bottom) / 2 - rect.top}px`;
  const animation = before.animate(GHOST, {
    duration: GHOST_DURATION * 1000,
    easing: 'ease-out',
    fill: 'forwards',
  });
  animation.onfinish = () => before.remove();
}

/**
 * Renders generated code in `host` as glass, by measuring its generated spans after every
 * render. Toggles the `glass` class on `host` once it's running, so the flat highlight can
 * step aside; without WebGPU nothing changes.
 */
export function GlassLayer({
  host,
  complete,
}: {
  host: RefObject<HTMLElement | null>;
  /** Whether the whole function has been generated, which joins it into a single slab. */
  complete: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<GlassScene>(undefined);
  const measure = useRef<() => void>(() => {});
  /** The code as of the last measure, to show what a flip replaces. */
  const before = useRef<HTMLElement>(undefined);

  measure.current = () => {
    const element = host.current;
    const glass = scene.current;
    if (!element || !glass) return;
    const box = element.getBoundingClientRect();
    glass.resize(element.offsetWidth, element.offsetHeight);

    const styles = getComputedStyle(element);
    const surface = parseColor(styles.getPropertyValue('--surface').trim());
    if (surface) glass.dark = surface[0] + surface[1] + surface[2] < 1.5;
    const source = element.querySelector<HTMLElement>(SOURCE);
    if (source) {
      const rect = source.getBoundingClientRect();
      glass.origin = {
        x: rect.left - box.left + parseFloat(getComputedStyle(source).paddingLeft || '0'),
        y: rect.top - box.top,
      };
    }

    const targets = new Map<string, Target>();
    /** The line of code on each block, to turn over along with it. */
    const lines = new Map<string, HTMLElement>();
    let hull: { left: number; top: number; right: number; bottom: number } | undefined;
    let hullLayer = '';
    for (const node of element.querySelectorAll<HTMLElement>(
      `${SOURCE} .code-node.resolved:not(.comptime)`,
    )) {
      // Only the outermost generated code; whatever it contains is already covered. Code inside
      // a compile-time value still gets its own glass, since the value shows no code over it.
      if (node.parentElement?.closest('.code-node.resolved:not(.comptime)')) continue;
      const id = node.getAttribute('data-node');
      // Siblings melt together, but only when they're the same sort of thing: expressions with
      // expressions, statements with statements.
      const parent = node.parentElement?.closest('[data-node]')?.getAttribute('data-node');
      const sort = node.dataset.kind === 'expression' || node.dataset.kind === 'parameter';
      const layer = `${parent ?? 'top'}:${sort ? 'expression' : 'statement'}`;
      hullLayer = layer;
      const flipLines = Array.from(
        node.querySelectorAll<HTMLElement>(':scope > .flip-line'),
        (el) => {
          const rect = el.getBoundingClientRect();
          return { el, middle: rect.top + rect.height / 2 };
        },
      );
      Array.from(node.getClientRects()).forEach((rect, line) => {
        if (rect.width < 1) return;
        const left = rect.left - box.left;
        const top = rect.top - box.top;
        const key = `${id}:${line}`;
        const flipLine = flipLines.find(
          ({ middle }) => middle >= rect.top && middle <= rect.bottom,
        )?.el;
        if (flipLine) lines.set(key, flipLine);
        targets.set(key, {
          cx: left + rect.width / 2,
          cy: top + rect.height / 2,
          hw: rect.width / 2,
          hh: rect.height / 2,
          layer,
          text: flipLine?.textContent?.trim() || undefined,
        });
        hull = {
          left: Math.min(hull?.left ?? left, left),
          top: Math.min(hull?.top ?? top, top),
          right: Math.max(hull?.right ?? 0, left + rect.width),
          bottom: Math.max(hull?.bottom ?? 0, top + rect.height),
        };
      });
    }
    if (complete && hull) {
      targets.set(HULL, {
        cx: (hull.left + hull.right) / 2,
        cy: (hull.top + hull.bottom) / 2,
        hw: (hull.right - hull.left) / 2 + 4,
        hh: (hull.bottom - hull.top) / 2 + 4,
        layer: hullLayer,
        grow: 0.3,
      });
    }
    const { flipping, moved } = glass.update(targets);
    if (flipping.size && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const key of flipping) {
        lines.get(key)?.animate(FLIP_KEYFRAMES, { duration: FLIP * 1000 });
      }
      if (source && before.current) {
        turnAway(
          element,
          box,
          source,
          before.current,
          new Set(Array.from(flipping, nodeOf)),
          new Set(Array.from(moved, nodeOf)),
        );
      }
    }
    // Only the code itself is copied, which is cheap next to everything else a render does.
    before.current = source ? (source.cloneNode(true) as HTMLElement) : undefined;

    const selected = element.querySelector<HTMLElement>(
      `${SOURCE} .code-node.selected.resolved:not(.comptime)`,
    );
    glass.highlight(
      Array.from(selected?.getClientRects() ?? [])
        .filter((rect) => rect.width >= 1)
        .map((rect) => ({
          cx: rect.left - box.left + rect.width / 2,
          cy: rect.top - box.top + rect.height / 2,
          hw: rect.width / 2,
          hh: rect.height / 2,
        })),
    );
  };

  useLayoutEffect(() => measure.current());

  useEffect(() => {
    const element = host.current;
    const target = canvas.current;
    if (!element || !target) return;
    let disposed = false;
    const observer = new ResizeObserver(() => measure.current());
    void glassRoot().then(async (root) => {
      if (!root || disposed) return;
      const glass = await createGlass(root, target);
      if (disposed) {
        glass.destroy();
        return;
      }
      scene.current = new GlassScene(glass, target);
      element.classList.add('glass');
      observer.observe(element);
      measure.current();
    });
    return () => {
      disposed = true;
      observer.disconnect();
      element.classList.remove('glass');
      for (const ghost of element.querySelectorAll('.flip-ghost')) ghost.remove();
      before.current = undefined;
      scene.current?.dispose();
      scene.current = undefined;
    };
  }, [host]);

  return <canvas ref={canvas} className="glass-layer" aria-hidden="true" />;
}
