import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GlassLayer } from './GlassLayer.tsx';
import { tokenize, useHighlighter } from './highlight.ts';
import { symbols } from './symbols.ts';
import type { Target, TraceDeclaration, TraceFunction, TraceNode } from './trace.ts';
import { DeclarationTiles } from './DeclarationTiles.tsx';
import type { Range } from './sourcePositions.ts';
import type { TraceStruct } from './types.ts';

type RangedNode = TraceNode & { range: Range };
const hasRange = (node: TraceNode): node is RangedNode => node.range !== undefined;

const COMPTIME_OUTPUT = /^\[(function .*|compile-time object)\]$/;
const PLACEHOLDER = /(#VAR_\d+#)/;

interface Link {
  key: string;
  path: string;
  /** The externals it belongs to; more than one for a line shared by several links. */
  externals: string[];
  live: boolean;
}

/** Horizontal space between the gutter lanes that links run down. */
const LANE_GAP = 7;
/** Space between the innermost lane and the code. */
const GUTTER_PAD = 12;
const CORNER = 5;

/** A path through `points`, with corners rounded off so turns read as deliberate. */
/** A polyline with rounded corners. `trim` ends it where its last corner's curve does. */
function roundedPath(points: [number, number][], trim = false) {
  let path = `M ${points[0][0]} ${points[0][1]}`;
  for (let index = 1; index < points.length - 1; index++) {
    const [px, py] = points[index - 1];
    const [x, y] = points[index];
    const [nx, ny] = points[index + 1];
    const into = Math.hypot(x - px, y - py);
    const out = Math.hypot(nx - x, ny - y);
    const r = Math.min(CORNER, into / 2, out / 2);
    if (!r) {
      path += ` L ${x} ${y}`;
      continue;
    }
    path += ` L ${x - ((x - px) / into) * r} ${y - ((y - py) / into) * r}`;
    path += ` Q ${x} ${y} ${x + ((nx - x) / out) * r} ${y + ((ny - y) / out) * r}`;
  }
  if (trim) return path;
  const [lx, ly] = points[points.length - 1];
  return `${path} L ${lx} ${ly}`;
}

// Ease in and out, so frames start moving gently instead of jumping into motion.
const FRAME_EASING = 'cubic-bezier(0.65, 0, 0.35, 1)';
const FRAME_DURATION = 420;
/** How long a call site pulses before its caller moves down into the stack. */
export const CALL_HOLD = 1000;
export const PULSES = 4;
/** How long going into a call takes, from the first pulse until the callee is in place. */
export const CALL_ANIMATION = CALL_HOLD + FRAME_DURATION;

export const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const isComptime = (node: TraceNode) =>
  node.kind === 'expression' && COMPTIME_OUTPUT.test(node.output);

interface Hover {
  node: TraceNode;
  /** Set when hovering a parameter or variable by name in finished code. */
  name?: string;
  x: number;
  y: number;
}

/**
 * Functions are often nested in a call, so their first line starts mid-line while the rest
 * keeps the file's indentation. Removes the closing line's indentation from every line,
 * returning the new text and a way to move offsets along with it.
 */
function dedent(source: string) {
  const indent = /^[ \t]*/.exec(source.slice(source.lastIndexOf('\n') + 1))?.[0].length ?? 0;
  const offsets = new Int32Array(source.length + 1);
  let text = '';
  let strip = 0;
  for (let index = 0; index < source.length; index++) {
    offsets[index] = text.length;
    const char = source[index];
    if (strip > 0 && (char === ' ' || char === '\t')) {
      strip--;
      continue;
    }
    strip = char === '\n' ? indent : 0;
    text += char;
  }
  offsets[source.length] = text.length;
  return { text, map: (offset: number) => offsets[offset] ?? text.length };
}

/** Generated statements end in a semicolon even where the source has none, as in `for` headers. */
function matchSemicolon(code: string, source: string) {
  return code.endsWith(';') && !source.trimEnd().endsWith(';') ? code.slice(0, -1) : code;
}

/** Indentation of the line that `offset` sits on. */
function indentAt(text: string, offset: number) {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
}

/**
 * Re-indents generated code so it sits naturally where the source it replaces used to be.
 * The generator indents by nesting depth, which rarely matches the source.
 */
function reindent(code: string, indent: string) {
  const lines = code.split('\n');
  const base = /^[ \t]*/.exec(lines.length > 1 ? (lines.at(-1) ?? '') : lines[0])?.[0] ?? '';
  return lines
    .map((line, index) => {
      const stripped = line.startsWith(base) ? line.slice(base.length) : line.trimStart();
      return index === 0 ? stripped.trimStart() : indent + stripped;
    })
    .join('\n');
}

/**
 * Generated code, a line per span, so each line can turn over along with the glass behind it.
 * Inline spans can't be transformed, while a single line of code in an inline block lays out
 * just as it would without one.
 */
function inFlipLines(code: string) {
  return code.split('\n').flatMap((line, index) => [
    index > 0 && '\n',
    <span key={index} className="flip-line">
      {withPlaceholders(line)}
    </span>,
  ]);
}

function withPlaceholders(code: string) {
  return code.split(PLACEHOLDER).map((part, index) =>
    PLACEHOLDER.test(part) ? (
      <span
        key={index}
        className="code-placeholder"
        title="let or var, chosen once the function is done"
      >
        let
      </span>
    ) : (
      part
    ),
  );
}

/**
 * Shows a function's TypeScript source, with each node swapped for the code generated from it
 * as resolution reaches it. Externals are linked to the resources they refer to.
 */
export default function CodeTrace({
  fn,
  functions,
  nodes,
  declarations = [],
  target,
  step,
  selected,
  inspected,
  onSelect,
  structs,
  openStruct,
  onOpenStruct,
  onJump,
  onDismiss,
  variant = 'focus',
  callers = [],
  callSite,
  callee,
}: {
  fn: TraceFunction;
  functions: TraceFunction[];
  nodes: TraceNode[];
  /** What the shader has declared, shown above the clouds as it grows. Only used when focused. */
  declarations?: TraceDeclaration[];
  /** The language the code is generated in, to highlight it once the function is done. */
  target: Target;
  step: number;
  selected: number | undefined;
  /** The node whose details are showing, if they are. */
  inspected?: number;
  onSelect: (node: TraceNode) => void;
  structs: TraceStruct[];
  /** The struct whose details are open, if any. */
  openStruct: number | undefined;
  onOpenStruct: (id: number) => void;
  /** Moves the timeline to where a resource's own resolution happens. */
  onJump: (fn: TraceFunction) => void;
  /** Clicking empty space in the code closes the details. */
  onDismiss: () => void;
  /**
   * The focused function is shown in full. Its callers are stacked below it, greyed out and
   * waiting on the call that led here, so it's clear how deep down the call stack we are.
   */
  variant?: 'focus' | 'caller';
  /** Functions waiting on this one, nearest first. Only used when focused. */
  callers?: TraceFunction[];
  /** In a caller: the node that's waiting on the function above it. */
  callSite?: number;
  /** In a caller: the function it's waiting on. */
  callee?: TraceFunction;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const [links, setLinks] = useState<Link[]>([]);
  const [hover, setHover] = useState<Hover>();
  const [activeExternal, setActiveExternal] = useState<string>();

  // Unrolled loops generate their body once per iteration, all from the same source. Only one
  // iteration is shown at a time, so they don't pile up on top of each other.
  const loops = useMemo(() => {
    const result = new Map<number, TraceNode[]>();
    for (const node of nodes) {
      const last = node.iterations?.at(-1);
      if (node.fn !== fn.id || node.kind !== 'block' || !last || last.loop !== node.parent) {
        continue;
      }
      const bodies = result.get(last.loop) ?? [];
      bodies[last.index] = node;
      result.set(last.loop, bodies);
    }
    for (const [loop, bodies] of result) {
      if (bodies.length < 2) result.delete(loop);
    }
    return result;
  }, [nodes, fn]);
  /** Iterations picked by hand, which hold until the timeline or the selection moves. */
  const [picked, setPicked] = useState<ReadonlyMap<number, number>>(new Map());
  useEffect(() => setPicked(new Map()), [step, selected]);
  const selectedIterations = selected === undefined ? [] : (nodes[selected]?.iterations ?? []);
  const shownIteration = (loop: number) => {
    const pick = picked.get(loop);
    if (pick !== undefined) return pick;
    const own = selectedIterations.find((entry) => entry.loop === loop);
    if (own) return own.index;
    // Otherwise follow playback: an iteration shows from the step after the previous one is done.
    const bodies = loops.get(loop) ?? [];
    let index = 0;
    while (index + 1 < bodies.length && bodies[index].step < step) index++;
    return index;
  };
  const shownKey = [...loops.keys()].map((loop) => `${loop}:${shownIteration(loop)}`).join(',');

  const { externals, externalStructs, usedStructs } = useMemo(() => {
    const own = nodes.filter((node) => node.fn === fn.id && hasRange(node));
    const names = [...new Set(own.flatMap((node) => (node.external ? [node.external] : [])))];
    // Externals that are struct schemas open the struct, as do the structs any snippet is typed
    // with. Those already shown as an external don't get a second cloud.
    const structOf = new Map<string, number>();
    for (const node of own) {
      if (node.external && node.structRef !== undefined)
        structOf.set(node.external, node.structRef);
    }
    const covered = new Set(structOf.values());
    const used = new Set<number>();
    for (const node of own) {
      for (const token of node.type ?? []) {
        if (typeof token !== 'string' && !covered.has(token.struct)) used.add(token.struct);
      }
    }
    return { externals: names, externalStructs: structOf, usedStructs: [...used] };
  }, [nodes, fn]);

  const { source, root, children, parentOf, visible } = useMemo(() => {
    const shown = new Map(
      shownKey
        .split(',')
        .filter(Boolean)
        .map((entry) => entry.split(':').map(Number) as [number, number]),
    );
    const { text, map } = dedent(fn.source);
    const own = nodes
      .filter(
        (node): node is RangedNode =>
          node.fn === fn.id &&
          hasRange(node) &&
          (node.iterations ?? []).every(
            ({ loop, index }) => !shown.has(loop) || shown.get(loop) === index,
          ),
      )
      .map((node) => ({ ...node, range: [map(node.range[0]), map(node.range[1])] as const }))
      // Outer nodes first. Nodes covering the same characters nest by resolution order.
      .toSorted((a, b) => a.range[0] - b.range[0] || b.range[1] - a.range[1] || b.step - a.step);
    const childMap = new Map<number, RangedNode[]>();
    const parents = new Map<number, number>();
    const stack: RangedNode[] = [];
    const contains = (outer: RangedNode | undefined, [start, end]: Range) =>
      outer !== undefined && start >= outer.range[0] && end <= outer.range[1];
    for (const node of own) {
      while (stack.length && !contains(stack.at(-1), node.range)) {
        stack.pop();
      }
      const parent = stack.at(-1);
      if (parent) {
        parents.set(node.id, parent.id);
        childMap.set(parent.id, [...(childMap.get(parent.id) ?? []), node]);
      }
      stack.push(node);
    }
    return {
      source: text,
      root: own.find((node) => node.id === fn.id),
      children: childMap,
      parentOf: parents,
      visible: new Set(own.map((node) => node.id)),
    };
  }, [nodes, fn, shownKey]);

  const iterationPicker = (loop: number) => {
    const count = loops.get(loop)?.length ?? 0;
    const index = shownIteration(loop);
    const pick = (next: number) => setPicked(new Map(picked).set(loop, next));
    return (
      <span key={`iterations:${loop}`} className="iteration-picker">
        <button
          type="button"
          aria-label="Previous iteration"
          disabled={index === 0}
          onClick={() => pick(index - 1)}
        >
          <ChevronLeft size={12} />
        </button>
        <span>
          iteration {index + 1}/{count}
        </span>
        <button
          type="button"
          aria-label="Next iteration"
          disabled={index + 1 >= count}
          onClick={() => pick(index + 1)}
        >
          <ChevronRight size={12} />
        </button>
      </span>
    );
  };

  /** A node's source, with its children rendered in place as far as they've resolved. */
  const renderChildren = (node: RangedNode) => {
    const [start, end] = node.range;
    const parts: ReactNode[] = [];
    let cursor = start;
    for (const child of children.get(node.id) ?? []) {
      const [childStart, childEnd] = child.range;
      // Same-range nodes nest, so a sibling can't start before the previous one ends.
      if (childStart < cursor) continue;
      parts.push(source.slice(cursor, childStart));
      if (variant === 'focus' && loops.has(node.id) && child.iterations?.at(-1)?.loop === node.id) {
        parts.push(iterationPicker(node.id), ' ');
      }
      parts.push(render(child));
      cursor = childEnd;
    }
    parts.push(source.slice(cursor, end));
    return parts;
  };

  const render = (node: RangedNode): ReactNode => {
    const [start, end] = node.range;
    const classes = ['code-node'];
    // The function itself is shown by the picker; underlining all of it would only add noise.
    if (node.id === selected && node.id !== fn.id) classes.push('selected');
    if (node.id === callSite) classes.push('calling');
    if (node.external) classes.push('external');
    if (activeExternal && node.external === activeExternal) classes.push('linked');

    if (node.step <= step) {
      classes.push('resolved');
      if (node.step === step) classes.push('fresh');
      const comptime = node.kind === 'expression' && COMPTIME_OUTPUT.test(node.output);
      if (comptime) classes.push('comptime');
      const shown = reindent(
        matchSemicolon(node.output, source.slice(start, end)),
        indentAt(source, start),
      );
      const highlighted = !comptime && node.id === fn.id && finished?.code === shown;
      if (highlighted) classes.push('finished-code');
      return (
        <span key={node.id} data-node={node.id} data-kind={node.kind} className={classes.join(' ')}>
          {comptime
            ? // Compile-time values have no code of their own, so they keep showing their source,
              // along with whatever their children resolved to, e.g. `std.range(2)`.
              renderChildren(node)
            : highlighted
              ? renderFinished(finished)
              : inFlipLines(shown)}
        </span>
      );
    }

    classes.push('pending');
    return (
      <span key={node.id} data-node={node.id} data-kind={node.kind} className={classes.join(' ')}>
        {renderChildren(node)}
      </span>
    );
  };

  // Lines are drawn between rendered elements, so they're measured after every render that
  // could move them. An external merged into a resolved snippet links to that snippet instead.
  // Each use of an external is shown either as itself, or merged into the outermost resolved
  // snippet around it. Merged into generated code, it only still points at the resource if that
  // code names something the resource declared, unlike e.g. `std.sin` becoming `sin(...)`.
  const uses = useMemo(() => {
    const result = nodes.flatMap((use) => {
      if (use.fn !== fn.id || !use.external || !visible.has(use.id)) return [];
      let shown: TraceNode = use;
      for (let id: number | undefined = use.id; id !== undefined; id = parentOf.get(id)) {
        if (nodes[id].step <= step) shown = nodes[id];
      }
      const generated = shown.step <= step && !isComptime(shown);
      const live =
        !generated ||
        (use.references ?? []).some((name) => new RegExp(`\\b${name}\\b`).test(shown.output));
      return [{ external: use.external, target: shown.id, live }];
    });
    // Live uses first, so they win when several uses share a snippet.
    return result.toSorted((a, b) => Number(b.live) - Number(a.live));
  }, [nodes, fn, step, parentOf, visible]);
  // Resources that went through the generator themselves, like other 'use gpu' functions,
  // have their own resolution in the trace to jump to. Structs and bindings don't.
  const resolvedAt = useMemo(() => {
    const result = new Map<string, TraceFunction>();
    for (const use of nodes) {
      if (use.fn !== fn.id || !use.external || result.has(use.external)) continue;
      const target = functions.find(
        (entry) => entry.id !== fn.id && use.references?.includes(entry.name),
      );
      if (target) result.set(use.external, target);
    }
    return result;
  }, [nodes, fn, functions]);
  const liveExternals = new Set(uses.filter((use) => use.live).map((use) => use.external));

  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    // Links are routed like wires: down from the cloud, left along a bus between the clouds
    // and the code, down a lane in the gutter, then right just under the line they point at.
    // Lanes follow the clouds' order, so links from different clouds never cross on the way.
    const measure = () => {
      const box = element.getBoundingClientRect();
      const code = element.querySelector('.code-trace-source')?.getBoundingClientRect();
      const resources = element.querySelector('.resources')?.getBoundingClientRect();
      if (!code || !resources) return setLinks([]);
      const gapTop = resources.bottom - box.top;
      const gapBottom = code.top - box.top;
      const step = Math.min(6, (gapBottom - gapTop) / (externals.length + 1));
      const routes: {
        key: string;
        live: boolean;
        external: string;
        start: [number, number];
        bus: number;
        laneX: number;
        x2: number;
        y2: number;
      }[] = [];
      const seen = new Set<string>();
      for (const use of uses) {
        const target = element.querySelector(`[data-node="${use.target}"]`);
        const chip = element.querySelector(`[data-external="${CSS.escape(use.external)}"]`);
        if (!target || !chip) continue;
        const key = `${use.external}:${use.target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const lane = externals.indexOf(use.external);
        const from = chip.getBoundingClientRect();
        const to = target.getClientRects()[0] ?? target.getBoundingClientRect();
        routes.push({
          key,
          live: use.live,
          external: use.external,
          start: [from.left + from.width / 2 - box.left, from.bottom - box.top],
          // Leftmost clouds take the highest bus and the outermost lane.
          bus: gapTop + step * (lane + 1),
          laneX: code.left - box.left + 2 + lane * LANE_GAP,
          x2: to.left - box.left,
          y2: to.bottom - box.top + 3,
        });
      }

      // Links that end on the same line share a single line under it, instead of each drawing
      // their own on top of one another.
      const next: Link[] = [];
      const lines: (typeof routes)[] = [];
      for (const route of routes.toSorted((a, b) => a.y2 - b.y2)) {
        const line = lines.at(-1);
        if (line && route.y2 - line[0].y2 <= 4) line.push(route);
        else lines.push([route]);
      }
      for (const line of lines) {
        const y = Math.max(...line.map((route) => route.y2));
        const shared = line.length > 1;
        for (const route of line) {
          const [x1, y1] = route.start;
          next.push({
            key: route.key,
            live: route.live,
            externals: [route.external],
            path: roundedPath(
              [
                [x1, y1],
                [x1, route.bus],
                [route.laneX, route.bus],
                [route.laneX, y],
                shared ? [route.laneX + CORNER * 2, y] : [route.x2, y],
              ],
              shared,
            ),
          });
        }
        if (shared) {
          const from = Math.min(...line.map((route) => route.laneX)) + CORNER;
          const to = Math.max(...line.map((route) => route.x2));
          next.push({
            key: `line:${line.map((route) => route.key).join(',')}`,
            live: line.some((route) => route.live),
            externals: line.map((route) => route.external),
            path: `M ${from} ${y} L ${to} ${y}`,
          });
        }
      }
      setLinks(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [uses, selected, externals]);

  // Moving between a function and the ones it calls animates the stack. On a call, the call
  // site is ringed and pulses while everything holds still, then the caller slides down into
  // the stack as the callee fades in on top. On return, the callee fades out as its caller
  // slides back up. Positions from the previous render drive the movement.
  const previous = useRef<{
    focus: number;
    callers: number[];
    tops: Map<number, number>;
    snapshot: { element: HTMLElement; top: number; width: number };
  }>(undefined);
  const holdTimer = useRef<number>(undefined);
  /** Animations started for moving along the stack, so they can be cut short. */
  const running = useRef<Animation[]>([]);
  const lastStep = useRef(step);
  const callersKey = callers.map((entry) => entry.id).join(',');
  useLayoutEffect(() => {
    const container = stack.current;
    if (!container) return;
    const frames = new Map<number, HTMLElement>();
    for (const element of container.querySelectorAll<HTMLElement>(':scope > [data-frame]')) {
      frames.set(Number(element.dataset.frame), element);
    }
    // Layout positions, unaffected by any transform an animation is applying right now.
    const topOf = (element: HTMLElement) => {
      let top = 0;
      for (
        let current: HTMLElement | null = element;
        current && current !== container;
        current = current.offsetParent as HTMLElement | null
      ) {
        top += current.offsetTop;
      }
      return top;
    };
    // Frames line up by their code rather than their edges. A focused function has its clouds
    // above the code while a caller only has a label, so matching edges would make code jump.
    const codeTopOf = (frame: HTMLElement) =>
      topOf(frame.querySelector<HTMLElement>('.code-trace-source') ?? frame);

    const ids = callersKey ? callersKey.split(',').map(Number) : [];
    const before = previous.current;
    const pushed = before !== undefined && before.focus !== fn.id && ids.includes(before.focus);
    const popped = before !== undefined && before.focus !== fn.id && before.callers.includes(fn.id);
    // Any change of step cuts a movement short, jumping to where it was headed. Scrubbing
    // would otherwise be held up by the pulse before every call.
    if (step !== lastStep.current) {
      lastStep.current = step;
      for (const animation of running.current) animation.finish();
      running.current = [];
      for (const ghost of container.querySelectorAll('.frame-ghost')) ghost.remove();
      for (const held of container.querySelectorAll('.holding')) held.classList.remove('holding');
      window.clearTimeout(holdTimer.current);
    }
    if (before && (pushed || popped)) container.parentElement?.scrollTo({ top: 0 });
    const track = (animation: Animation | undefined) => {
      if (animation) running.current.push(animation);
      return animation;
    };
    if (before && (pushed || popped) && !prefersReducedMotion()) {
      const hold = pushed ? CALL_HOLD : 0;
      const timing = {
        duration: FRAME_DURATION,
        easing: FRAME_EASING,
        delay: hold,
        fill: 'backwards',
      } as const;
      for (const [id, element] of frames) {
        const from = before.tops.get(id);
        if (from === undefined) continue;
        const offset = from - codeTopOf(element);
        if (offset) {
          track(
            element.animate(
              [{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
              timing,
            ),
          );
        }
        // What surrounds the code changes along with the frame's role, so it fades in.
        for (const extra of element.querySelectorAll(
          ':scope > .resources, :scope > .resource-links, :scope > .call-frame-label',
        )) {
          track(extra.animate([{ opacity: 0 }, { opacity: 1 }], timing));
        }
      }
      if (pushed) {
        track(
          frames.get(fn.id)?.animate(
            [
              { opacity: 0, transform: 'translateY(-16px)' },
              { opacity: 1, transform: 'none' },
            ],
            timing,
          ),
        );
        // The caller stays at full strength while its call site pulses, then dims as it moves.
        const caller = frames.get(before.focus);
        const site = caller?.querySelector<HTMLElement>('.code-node.calling');
        if (caller && site) {
          caller.classList.add('holding');
          holdTimer.current = window.setTimeout(() => caller.classList.remove('holding'), hold);
          const ink = getComputedStyle(container).getPropertyValue('--ink').trim();
          const flash = `color-mix(in srgb, ${ink} 28%, transparent)`;
          track(
            site.animate(
              [
                { backgroundColor: 'transparent' },
                { backgroundColor: flash },
                { backgroundColor: 'transparent' },
              ],
              { duration: CALL_HOLD / PULSES, iterations: PULSES, easing: 'ease-in-out' },
            ),
          );
        }
      } else {
        const { element: ghost, top, width } = before.snapshot;
        ghost.classList.add('frame-ghost');
        ghost.removeAttribute('data-frame');
        Object.assign(ghost.style, { top: `${top}px`, width: `${width}px` });
        container.append(ghost);
        const fade = ghost.animate(
          [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-16px)' }],
          { duration: FRAME_DURATION * 0.7, easing: FRAME_EASING, fill: 'forwards' },
        );
        fade.onfinish = () => ghost.remove();
        track(fade);
      }
    }
    const focused = frames.get(fn.id);
    if (focused) {
      // A copied canvas comes out blank, so the copy falls back to the flat highlight.
      const snapshot = focused.cloneNode(true) as HTMLElement;
      snapshot.classList.remove('glass');
      snapshot.querySelector('.glass-layer')?.remove();
      for (const ghost of snapshot.querySelectorAll('.flip-ghost')) ghost.remove();
      previous.current = {
        focus: fn.id,
        callers: ids,
        tops: new Map([...frames].map(([id, element]) => [id, codeTopOf(element)])),
        snapshot: {
          element: snapshot,
          top: topOf(focused),
          width: focused.offsetWidth,
        },
      };
    }
  }, [fn.id, callersKey, step, selected]);
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);

  // Once the function is done, its code is highlighted, and each piece of it tells which
  // expression it came from, so hovering shows that expression's type.
  const highlighter = useHighlighter();
  const done = nodes[fn.id].step <= step;
  const finished = useMemo(() => {
    if (!highlighter || !done) return undefined;
    const code = nodes[fn.id].output;
    return { code, names: symbols(nodes, fn.id), lines: tokenize(highlighter, code, target) };
  }, [highlighter, done, nodes, fn.id, target]);

  /**
   * The finished function's code, a token at a time. Parameters and variables tell their type
   * wherever they're named, and nothing else reacts to the pointer.
   */
  const renderFinished = ({ code, names, lines }: NonNullable<typeof finished>) => {
    const hintOf = (text: string, offset: number) =>
      // Field and swizzle names, as in `uv.x`, aren't the variables they share a name with.
      /^\w+$/.test(text) && code[offset - 1] !== '.' ? names.get(text) : undefined;
    let lineStart = 0;
    return code.split('\n').flatMap((line, index) => {
      const start = lineStart;
      lineStart += line.length + 1;
      const parts: ReactNode[] = [];
      let cursor = start;
      for (const token of lines[index] ?? []) {
        if (token.offset > cursor) parts.push(code.slice(cursor, token.offset));
        const style = {
          color: token.color,
          fontStyle: token.fontStyle && token.fontStyle & 1 ? 'italic' : undefined,
        };
        // Words are hinted on their own, in case a token holds more than one.
        let offset = token.offset;
        for (const piece of token.content.split(/(\w+)/)) {
          if (!piece) continue;
          const hint = hintOf(piece, offset);
          const active = hint && hover?.name === hint.name;
          const chosen = hint && inspected === hint.id;
          parts.push(
            <span
              key={offset}
              className={
                [active && 'hinted', chosen && 'chosen'].filter(Boolean).join(' ') || undefined
              }
              data-hint={hint?.id}
              data-name={hint?.name}
              style={style}
            >
              {piece}
            </span>,
          );
          offset += piece.length;
        }
        cursor = token.offset + token.content.length;
      }
      if (cursor < start + line.length) parts.push(code.slice(cursor, start + line.length));
      return [
        index > 0 && '\n',
        <span key={index} className="flip-line">
          {parts}
        </span>,
      ];
    });
  };

  /** The expression a piece of the finished code came from, if it's under the pointer. */
  const hintAt = (target: EventTarget) => {
    const element = (target as Element).closest?.('[data-hint]');
    return element
      ? {
          node: nodes[Number(element.getAttribute('data-hint'))],
          name: element.getAttribute('data-name') ?? undefined,
          element,
        }
      : undefined;
  };

  const nodeById = (target: EventTarget) => {
    // The iteration picker sits inside the loop, but isn't part of its code.
    if ((target as Element).closest?.('.iteration-picker')) return undefined;
    const element = (target as Element).closest?.('[data-node]');
    const id = Number(element?.getAttribute('data-node'));
    return element ? { node: nodes[id], element } : undefined;
  };

  // Arrow functions have no name in their source. When the build plugin named one after what
  // it was assigned to, that assignment is shown before it, greyed out as context. Once the
  // function is generated, its WGSL declaration names it instead.
  const binding = fn.assignedName && root && root.step > step && (
    <span className="code-binding">const {fn.assignedName} = </span>
  );
  const gutter = {
    paddingLeft: externals.length ? externals.length * LANE_GAP + GUTTER_PAD : undefined,
  };

  if (variant === 'caller') {
    if (!root) return null;
    const site = callSite === undefined ? undefined : nodes[callSite];
    const back = () => site && onSelect(site);
    return (
      <div
        className="call-frame"
        data-frame={fn.id}
        role="button"
        tabIndex={0}
        title={`Back to ${fn.name}`}
        onClick={back}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            back();
          }
        }}
      >
        <div className="call-frame-label">
          <code>{fn.name}</code>
          {callee && <span>waiting on {callee.name}</span>}
        </div>
        <pre className="code-trace-source" style={gutter}>
          <code>
            {binding}
            {render(root)}
          </code>
        </pre>
      </div>
    );
  }

  if (!root) {
    return <div className="panel-empty">The source of this function couldn’t be located.</div>;
  }

  /** The node in `caller` that led to `target` being generated. */
  const callSiteIn = (caller: TraceFunction, target: TraceFunction) => {
    for (let id = nodes[target.id]?.parent ?? null; id !== null; id = nodes[id].parent) {
      if (nodes[id].fn === caller.id && nodes[id].range) return id;
    }
    return undefined;
  };

  return (
    <div className="code-trace">
      <div className="code-trace-toolbar">
        {functions.length > 1 ? (
          <select
            className="heading-select"
            aria-label="Function"
            value={fn.id}
            onChange={(event) => {
              const next = nodes[Number(event.target.value)];
              if (next) onSelect(next);
            }}
          >
            {functions.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        ) : (
          <code>{fn.name}</code>
        )}
        <span className="code-legend">
          <span className="pending">TypeScript</span>
          <span className="resolved">generated</span>
          <span className="comptime">compile-time value</span>
        </span>
      </div>
      <div
        className="code-trace-scroll"
        onClick={(event) => {
          const target = event.target as Element;
          // Code between nodes belongs to the function itself, which reads as empty space too.
          const hit = nodeById(target);
          if (
            target.closest('button, select, .iteration-picker, .call-frame') ||
            hintAt(target) ||
            (hit && hit.node.id !== fn.id)
          ) {
            return;
          }
          onDismiss();
        }}
      >
        <div ref={stack} className="code-trace-stack">
          <div
            ref={wrapper}
            data-frame={fn.id}
            className="code-trace-content"
            onClick={(event) => {
              // In finished code, parameters and variables open their details.
              const hit = hintAt(event.target) ?? nodeById(event.target);
              if (hit && hit.node.id !== fn.id) onSelect(hit.node);
            }}
            onMouseOver={(event) => {
              // Finished code only tells about the parameters and variables in it.
              const finishedCode = (event.target as Element).closest?.('.finished-code');
              const hit: { node: TraceNode; element: Element; name?: string } | undefined =
                hintAt(event.target) ?? (finishedCode ? undefined : nodeById(event.target));
              const box = wrapper.current?.getBoundingClientRect();
              if (!hit || !box) return setHover(undefined);
              const rect = hit.element.getClientRects()[0] ?? hit.element.getBoundingClientRect();
              setHover({
                node: hit.node,
                name: hit.name,
                x: rect.left - box.left,
                y: rect.bottom - box.top + 6,
              });
            }}
            onMouseLeave={() => setHover(undefined)}
          >
            <GlassLayer host={wrapper} complete={root.step <= step} />
            {declarations.length > 0 && (
              <DeclarationTiles
                // The function being looked at is already shown in full below.
                declarations={declarations.filter((declaration) => declaration.name !== fn.name)}
                step={step}
                highlighter={highlighter}
                target={target}
              />
            )}
            {externals.length + usedStructs.length > 0 && (
              <div className="resources" aria-label="External resources">
                {externals.map((name) => {
                  const target = resolvedAt.get(name);
                  const struct = externalStructs.get(name);
                  const live = liveExternals.has(name);
                  const props = {
                    className: [
                      'resource',
                      (target || struct !== undefined) && 'jumpable',
                      (activeExternal === name ||
                        (struct !== undefined && struct === openStruct)) &&
                        'linked',
                      !live && 'gone',
                    ]
                      .filter(Boolean)
                      .join(' '),
                    'aria-hidden': !live,
                    'data-external': name,
                    onMouseEnter: () => setActiveExternal(name),
                    onMouseLeave: () => setActiveExternal(undefined),
                  };
                  return target ? (
                    <button
                      key={name}
                      type="button"
                      {...props}
                      disabled={!live}
                      title={`Jump to where ${target.name} is resolved`}
                      onClick={() => onJump(target)}
                    >
                      {name}
                      <ArrowRight size={12} aria-hidden="true" />
                    </button>
                  ) : struct !== undefined ? (
                    <button
                      key={name}
                      type="button"
                      {...props}
                      disabled={!live}
                      title={`Show the layout of ${name}`}
                      onClick={() => onOpenStruct(struct)}
                    >
                      <span className="resource-kind">struct</span>
                      {name}
                    </button>
                  ) : (
                    <span key={name} {...props}>
                      {name}
                    </span>
                  );
                })}
                {usedStructs.map((id) => (
                  <button
                    key={`struct:${id}`}
                    type="button"
                    className={`resource jumpable ${openStruct === id ? 'linked' : ''}`}
                    title={`Show the layout of ${structs[id]?.name}`}
                    onClick={() => onOpenStruct(id)}
                  >
                    <span className="resource-kind">struct</span>
                    {structs[id]?.name}
                  </button>
                ))}
              </div>
            )}
            <pre className="code-trace-source" style={gutter}>
              <code>
                {binding}
                {render(root)}
              </code>
            </pre>
            <svg className="resource-links" aria-hidden="true">
              {links.map((link) => (
                <path
                  key={link.key}
                  d={link.path}
                  className={[
                    activeExternal !== undefined &&
                      link.externals.includes(activeExternal) &&
                      'linked',
                    !link.live && 'gone',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                />
              ))}
            </svg>
            {hover && (
              <div className="code-tooltip" style={{ left: hover.x, top: hover.y }} role="tooltip">
                <strong>{hover.name ?? hover.node.label}</strong>
                {hover.name ? (
                  <span>type: {hover.node.dataType ?? 'unknown'}</span>
                ) : hover.node.step > step ? (
                  <span>not resolved yet · {hover.node.kind}</span>
                ) : hover.node.kind === 'parameter' ? (
                  <span>type: {hover.node.dataType ?? 'unknown'}</span>
                ) : hover.node.kind === 'expression' ? (
                  <>
                    <span>type: {hover.node.dataType ?? 'unknown'}</span>
                    <span>origin: {hover.node.origin ?? 'unknown'}</span>
                  </>
                ) : (
                  <span>{hover.node.kind}</span>
                )}
                {hover.node.external && <span>external: {hover.node.external}</span>}
              </div>
            )}
          </div>
          {callers.map((caller, index) => {
            const waitingOn = index === 0 ? fn : callers[index - 1];
            return (
              <CodeTrace
                key={caller.id}
                variant="caller"
                fn={caller}
                target={target}
                callee={waitingOn}
                callSite={callSiteIn(caller, waitingOn)}
                functions={functions}
                nodes={nodes}
                step={step}
                selected={selected}
                onSelect={onSelect}
                structs={structs}
                openStruct={openStruct}
                onOpenStruct={onOpenStruct}
                onJump={onJump}
                onDismiss={onDismiss}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
