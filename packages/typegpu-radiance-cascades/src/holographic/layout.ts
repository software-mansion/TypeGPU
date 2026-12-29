/* oxlint-disable typescript-eslint/no-non-null-assertion -- Indices are bounded by the cascade lattice */
import { d, tgpu } from 'typegpu';

export const GROUP_ROWS = 64;
export const MAX_GROUPS = 65535;

export type PerAxis = readonly [number, number];
export type Region = { x: number; y: number; width: number; height: number };

const Rect = d.struct({ low: d.align(16, d.vec2i), size: d.vec2i });
const Part = d.struct({ rect: Rect, first: d.u32, sector: d.i32 });

type Stage = {
  kind: 'trace' | 'merge' | 'spread' | 'finish';
  level: number;
  directions: number;
  groupRows: number;
};

export type Layout = ReturnType<typeof getLayout>;

export function getLayout(size: PerAxis, tracedLevels: number) {
  const rows: PerAxis = [size[1], size[0]];
  const top = Math.max(Math.ceil(Math.log2(Math.max(...size))) - 1, 1);
  const traced = Math.min(tracedLevels - 1, top);
  const batch = size[0] * size[1] <= 256 * 256 ? 4 : 1;

  const isStored = (level: number) => level <= traced || (top - level) % 2 === 0;
  const columnsAt = (level: number): PerAxis => [
    Math.ceil(size[0] / 2 ** level),
    Math.ceil(size[1] / 2 ** level),
  ];

  const planesOf = (columns: PerAxis, directions: number): PerAxis => [
    columns[0] * directions * rows[0],
    columns[1] * directions * rows[1],
  ];
  const intervalPlanes = Array.from({ length: top + 1 }, (_, level) => {
    const tracedColumns = 2 ** Math.max(traced - level, 0);
    const [x, y] = columnsAt(Math.max(level, traced));
    return planesOf([x * tracedColumns, y * tracedColumns], 2 ** level + 1);
  });
  const fluencePlanes = intervalPlanes
    .slice(0, top)
    .map((_, level) => planesOf(columnsAt(level), 2 ** level))
    .reduce<PerAxis>((a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])], [0, 0]);
  const countOf = (planes: PerAxis) =>
    batch === 1 ? Math.max(...planes) : (batch / 2) * (planes[0] + planes[1]);

  const stages: Stage[] = [{ kind: 'trace', level: traced, directions: 1, groupRows: GROUP_ROWS }];
  for (let level = traced + 1; level <= top; level++) {
    if (isStored(level)) {
      const directions = 2 ** (level - 1) + 1;
      stages.push({ kind: 'merge', level, directions, groupRows: GROUP_ROWS });
    }
  }
  for (let level = top - 1; level > 0; level--) {
    stages.push({ kind: 'spread', level, directions: 2 ** level, groupRows: GROUP_ROWS });
  }
  stages.push({ kind: 'finish', level: 0, directions: 1, groupRows: GROUP_ROWS - 2 });

  const Plan = d.struct({
    parts: d.arrayOf(d.arrayOf(Part, batch), stages.length),
    short: d.arrayOf(Rect, batch),
    region: Rect,
  });

  return {
    size,
    rows,
    top,
    traced,
    batch,
    stages,
    Plan,
    bindings: tgpu.bindGroupLayout({ plan: { uniform: Plan } }),
    intervalPlanes,
    fluencePlanes,
    isStored,
    columnsAt,
    countOf,
  };
}

type Bounds = { x0: number; x1: number; y0: number; y1: number };

const nothing: Bounds = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };

const unite = (a: Bounds, b: Bounds): Bounds => ({
  x0: Math.min(a.x0, b.x0),
  x1: Math.max(a.x1, b.x1),
  y0: Math.min(a.y0, b.y0),
  y1: Math.max(a.y1, b.y1),
});

const rectOf = ({ x0, x1, y0, y1 }: Bounds) =>
  x0 > x1 || y0 > y1
    ? { low: d.vec2i(), size: d.vec2i() }
    : { low: d.vec2i(x0, y0), size: d.vec2i(x1 - x0 + 1, y1 - y0 + 1) };

function getBounds(layout: Layout, sector: number, region: Region) {
  const { size, top, traced, stages, columnsAt } = layout;
  const axis = sector % 2;
  const rows = layout.rows[axis]!;
  const [x, y, width, height] =
    axis === 0
      ? [region.x, region.y, region.width, region.height]
      : [region.y, region.x, region.height, region.width];
  const x0 = sector < 2 ? x : size[axis]! - x - width;
  const y0 = sector === 0 || sector === 3 ? y : rows - y - height;

  const clip = (level: number, bounds: Bounds): Bounds => ({
    x0: Math.max(bounds.x0, 0),
    x1: Math.min(bounds.x1, columnsAt(level)[axis]! - 1),
    y0: Math.max(bounds.y0, 0),
    y1: Math.min(bounds.y1, rows - 1),
  });

  const target = clip(0, { x0: x0 + 1, x1: x0 + width, y0, y1: y0 + height - 1 });
  const down = [clip(0, { ...target, y0: target.y0 - 1, y1: target.y1 + 1 })];
  for (let level = 1; level <= top; level++) {
    const below = down[level - 1]!;
    down.push(
      clip(level, {
        x0: Math.ceil(below.x0 / 2),
        x1: Math.floor(below.x1 / 2) + 1,
        y0: below.y0 - 2 ** level,
        y1: below.y1 + 2 ** level,
      }),
    );
  }

  const up = [...down];
  for (let level = top; level >= 0; level--) {
    if (level > 0) {
      const below = down[level - 1]!;
      const halved = { ...below, x0: Math.ceil(below.x0 / 2), x1: Math.floor(below.x1 / 2) };
      if (halved.x0 <= halved.x1) up[level] = unite(up[level]!, halved);
    }
    if (level >= traced && level < top) {
      const above = up[level + 1]!;
      const halves = {
        x0: above.x0 * 2,
        x1: above.x1 * 2 + 1,
        y0: above.y0 - 2 ** level,
        y1: above.y1 + 2 ** level,
      };
      up[level] = clip(level, unite(up[level]!, halves));
    }
  }

  let short = nothing;
  for (let level = 0; level < traced; level++) {
    const bounds = up[level]!;
    const columns = 2 ** (traced - level);
    if (bounds.x0 <= bounds.x1) {
      short = unite(short, {
        ...bounds,
        x0: Math.floor(bounds.x0 / columns),
        x1: Math.floor(bounds.x1 / columns),
      });
    }
  }
  up[traced] = unite(up[traced]!, short);

  const levels = { trace: up, merge: up, spread: down, finish: [target] };
  return { stages: stages.map(({ kind, level }) => levels[kind][level]!), short };
}

export function clipRegion([width, height]: PerAxis, region: Region): Region {
  const x = Math.max(Math.floor(region.x), 0);
  const y = Math.max(Math.floor(region.y), 0);
  return {
    x,
    y,
    width: Math.min(Math.ceil(region.x + region.width), width) - x,
    height: Math.min(Math.ceil(region.y + region.height), height) - y,
  };
}

export function getPlan(layout: Layout, solved: readonly number[], region: Region) {
  const { batch, stages } = layout;
  const steps: { plan: d.InferInput<Layout['Plan']>; dispatches: PerAxis[] }[] = [];
  if (region.width <= 0 || region.height <= 0) return steps;

  for (let start = 0; start < 4; start += batch) {
    const sectors = Array.from({ length: batch }, (_, slot) => start + slot);
    if (!sectors.some((sector) => solved.includes(sector))) continue;

    const bounds = sectors.map((sector) =>
      solved.includes(sector) ? getBounds(layout, sector, region) : undefined,
    );
    const dispatches: PerAxis[] = [];
    const parts = stages.map(({ directions, groupRows }, stage) => {
      let groups = 0;
      const row = sectors.map((sector, slot) => {
        const rect = rectOf(bounds[slot]?.stages[stage] ?? nothing);
        const first = groups;
        groups += rect.size.x * directions * Math.ceil(rect.size.y / groupRows);
        return { rect, first, sector };
      });
      dispatches.push([Math.min(groups, MAX_GROUPS), Math.ceil(groups / MAX_GROUPS)]);
      return row;
    });

    const plan = {
      parts,
      short: bounds.map((sector) => rectOf(sector?.short ?? nothing)),
      region: { low: d.vec2i(region.x, region.y), size: d.vec2i(region.width, region.height) },
    };
    steps.push({ plan, dispatches });
  }

  steps.at(-1)?.dispatches.push([Math.ceil(region.width / 8), Math.ceil(region.height / 8)]);
  return steps;
}
