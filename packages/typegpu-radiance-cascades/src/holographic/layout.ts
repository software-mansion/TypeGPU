/* oxlint-disable typescript-eslint/no-non-null-assertion -- Indices are bounded by the cascade lattice */

import { d } from 'typegpu';

/** Rows covered by one workgroup */
export const RUN = 64;
/** The pass that writes the sectors also gathers a row on each side for its filter */
export const FILTERED_RUN = RUN - 2;

export const MAX_GROUPS = 32768;

type Pair = readonly [number, number];

/** The columns and rows one sector adds to a dispatch, padded to the stride of a uniform array */
export const Part = d.struct({
  low: d.vec2i,
  size: d.vec2i,
  first: d.u32,
  sector: d.size(12, d.i32),
});
type PartInput = { low: Pair; size: Pair; first: number; sector: number };

export type Region = { x: number; y: number; width: number; height: number };

/** Inclusive bounds in the frame of a sector: columns along its axis, rows across it */
type Bounds = { x0: number; x1: number; y0: number; y1: number };

const nothing: Bounds = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };

const join = (a: Bounds, b: Bounds): Bounds => ({
  x0: Math.min(a.x0, b.x0),
  x1: Math.max(a.x1, b.x1),
  y0: Math.min(a.y0, b.y0),
  y1: Math.max(a.y1, b.y1),
});

const clip = (bounds: Bounds, columns: number, rows: number): Bounds => ({
  x0: Math.max(bounds.x0, 0),
  x1: Math.min(bounds.x1, columns - 1),
  y0: Math.max(bounds.y0, 0),
  y1: Math.min(bounds.y1, rows - 1),
});

export type Layout = ReturnType<typeof getLayout>;

export function getLayout(size: Pair, tracedLevels: number) {
  const across: Pair = [size[1], size[0]];
  const top = Math.max(Math.ceil(Math.log2(Math.max(...size))) - 1, 1);
  const traced = Math.min(tracedLevels - 1, top);
  // Few large dispatches suit small grids, larger ones run faster when a sector fits the cache
  const batch = size[0] * size[1] <= 256 * 256 ? 4 : 1;

  const columnsAt = (level: number): Pair => [
    Math.ceil(size[0] / 2 ** level),
    Math.ceil(size[1] / 2 ** level),
  ];
  const planesAt = (level: number, directions: number): Pair => {
    const columns = columnsAt(level);
    return [columns[0] * directions * across[0], columns[1] * directions * across[1]];
  };
  const intervalPlanes = Array.from({ length: top + 1 }, (_, level) =>
    planesAt(level, 2 ** level + 1),
  );
  const fluencePlanes = intervalPlanes
    .map((_, level) => planesAt(level, 2 ** level))
    .reduce<Pair>((a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])], [0, 0]);

  return {
    size,
    across,
    top,
    traced,
    batch,
    columnsAt,
    intervalPlanes,
    fluencePlanes,
    /** Elements needed for the planes of every sector in a batch */
    countOf: (planes: Pair) =>
      batch === 1 ? Math.max(...planes) : (batch / 2) * (planes[0] + planes[1]),
    /** Above the traced levels, every other level is rebuilt from the one below when read */
    isStored: (level: number) => level <= traced || (top - level) % 2 === 0,
    /** Index of a pass in the table of parts */
    passes: {
      up: (level: number) => level - traced,
      down: (level: number) => top - traced + 1 + level,
      short: 2 * top - traced + 1,
      output: 2 * top - traced + 2,
      count: 2 * top - traced + 3,
    },
  };
}

/** The bounds each pass has to cover for `region` to be right in one sector */
function getBounds(layout: Layout, sector: number, region: Region) {
  const { size, across, top, traced, columnsAt } = layout;
  const axis = sector % 2;
  const rows = across[axis]!;
  const [x, y, width, height] =
    axis === 0
      ? [region.x, region.y, region.width, region.height]
      : [region.y, region.x, region.height, region.width];
  const x0 = sector < 2 ? x : size[axis]! - x - width;
  const y0 = sector === 0 || sector === 3 ? y : rows - y - height;
  const clipAt = (level: number, bounds: Bounds) => clip(bounds, columnsAt(level)[axis]!, rows);

  // The light of a pixel is gathered one column ahead of it
  const target = clipAt(0, { x0: x0 + 1, x1: x0 + width, y0, y1: y0 + height - 1 });
  const down = [clipAt(0, { ...target, y0: target.y0 - 1, y1: target.y1 + 1 })];
  for (let level = 1; level <= top; level++) {
    const below = down[level - 1]!;
    down.push(
      clipAt(level, {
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
      const { x0, x1, y0, y1 } = down[level - 1]!;
      const halved = { x0: Math.ceil(x0 / 2), x1: Math.floor(x1 / 2), y0, y1 };
      if (halved.x0 <= halved.x1) up[level] = join(up[level]!, halved);
    }
    if (level >= traced && level < top) {
      const { x0, x1, y0, y1 } = up[level + 1]!;
      const reach = 2 ** level;
      const halves = { x0: x0 * 2, x1: x1 * 2 + 1, y0: y0 - reach, y1: y1 + reach };
      up[level] = clipAt(level, join(up[level]!, halves));
    }
  }

  // The traced levels share one pass, laid out by the columns of the highest one
  let short = nothing;
  for (let level = 0; level < traced; level++) {
    const { x0, x1, y0, y1 } = up[level]!;
    const scale = 2 ** (traced - level);
    if (x0 <= x1) {
      short = join(short, { x0: Math.floor(x0 / scale), x1: Math.floor(x1 / scale), y0, y1 });
    }
  }
  up[traced] = join(up[traced]!, short);

  return { target, down, up, short };
}

/** Everything a solve of `sectors` within `region` dispatches, batch after batch */
export function getPlan(layout: Layout, sectors: readonly number[], requested: Region) {
  const { size, top, traced, batch, passes, isStored } = layout;
  const x = Math.max(requested.x, 0);
  const y = Math.max(requested.y, 0);
  const region = {
    x,
    y,
    width: Math.min(requested.x + requested.width, size[0]) - x,
    height: Math.min(requested.y + requested.height, size[1]) - y,
  };
  if (region.width <= 0 || region.height <= 0) return [];

  const batches: { parts: PartInput[]; dispatches: Pair[] }[] = [];

  for (let start = 0; start < 4; start += batch) {
    const members = Array.from({ length: batch }, (_, slot) => start + slot);
    if (!members.some((sector) => sectors.includes(sector))) continue;

    const parts = Array.from(
      { length: passes.count * batch },
      (_, i): PartInput => ({
        low: [0, 0],
        size: [0, 0],
        first: 0,
        sector: start + (i % batch),
      }),
    );
    const groups = Array.from({ length: passes.count }, () => 0);
    const put = (pass: number, sector: number, bounds: Bounds, lines = 1, run = RUN) => {
      const part = parts[pass * batch + sector - start]!;
      const empty = bounds.x0 > bounds.x1 || bounds.y0 > bounds.y1;
      part.low = empty ? [0, 0] : [bounds.x0, bounds.y0];
      part.size = empty ? [0, 0] : [bounds.x1 - bounds.x0 + 1, bounds.y1 - bounds.y0 + 1];
      part.first = groups[pass]!;
      groups[pass] = part.first + part.size[0] * lines * Math.ceil(part.size[1] / run);
    };

    for (const sector of members) {
      const bounds = sectors.includes(sector) ? getBounds(layout, sector, region) : undefined;
      const at = (levels: Bounds[] | undefined, level: number) => levels?.[level] ?? nothing;
      put(passes.up(traced), sector, at(bounds?.up, traced));
      put(passes.short, sector, bounds?.short ?? nothing);
      for (let level = traced + 1; level <= top; level++) {
        if (isStored(level))
          put(passes.up(level), sector, at(bounds?.up, level), 2 ** level / 2 + 1);
      }
      for (let level = top - 1; level > 0; level--) {
        put(passes.down(level), sector, at(bounds?.down, level), 2 ** level);
      }
      put(passes.down(0), sector, bounds?.target ?? nothing, 1, FILTERED_RUN);
    }

    const dispatches = groups.map(
      (count): Pair => [Math.min(count, MAX_GROUPS), Math.ceil(count / MAX_GROUPS)],
    );
    dispatches[passes.short] = [0, 0];
    batches.push({ parts, dispatches });
  }

  const last = batches.at(-1);
  if (last) {
    const part = last.parts[passes.output * batch]!;
    part.low = [region.x, region.y];
    part.size = [region.width, region.height];
    last.dispatches[passes.output] = [Math.ceil(region.width / 8), Math.ceil(region.height / 8)];
  }
  return batches;
}
