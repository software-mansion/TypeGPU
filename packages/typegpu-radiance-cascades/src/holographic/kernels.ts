/* oxlint-disable typescript-eslint/no-non-null-assertion -- Indices are bounded by the cascade lattice */
import { d, std, tgpu, type StorageFlag, type TgpuBuffer, type TgpuTextureView } from 'typegpu';
import { FILTERED_RUN, MAX_GROUPS, Part, RUN, type Layout } from './layout.ts';
import { getPath } from './path.ts';
import { asRgb, packLight, unpackLight, type Transport } from './transport.ts';

type PerAxis = readonly [number, number];
type Material = { emission: d.v3f; extinction: number | d.v3f };

type Resources = {
  layout: Layout;
  transport: Transport;
  medium: (pixel: d.v2u) => Material;
  /** Emission on top of the medium's own */
  extraEmission: ((pixel: d.v2u) => d.v3f) | undefined;
  /** One buffer per level, missing for levels that are rebuilt when read */
  intervals: readonly ((TgpuBuffer<d.WgslArray<Transport['Packed']>> & StorageFlag) | undefined)[];
  fluence: readonly (TgpuBuffer<d.WgslArray<d.Vec2u>> & StorageFlag)[];
  sectors: TgpuTextureView<d.WgslStorageTexture2dArray<'rgba16float', 'write-only'>>;
};

export function getPartsLayout({ passes, batch }: Layout) {
  return tgpu.bindGroupLayout({ parts: { uniform: d.arrayOf(Part, passes.count * batch) } });
}

const angleOf = (step: number, direction: number) => {
  'use gpu';
  const width = d.f32(step);
  const slope = d.f32(direction) / width - 1;
  return std.atan(1 / (width + slope * (width * slope + 1))) / (2 * Math.PI);
};

export function createKernels(
  partsLayout: ReturnType<typeof getPartsLayout>,
  { layout, transport, medium, extraEmission, intervals, fluence, sectors }: Resources,
) {
  const { size, across, top, traced, batch, passes, columnsAt, isStored } = layout;
  const { Interval, over, average } = transport;
  const Pair = d.struct({ a: Interval, b: Interval });
  type PairValue = d.InferGPU<typeof Pair>;

  const square = size[0] === size[1];
  const perAxis = (values: PerAxis) => (sector: number) => {
    'use gpu';
    return square ? d.i32(values[0]) : std.select(d.i32(values[0]), values[1], (sector & 1) === 1);
  };
  const rowsOf = perAxis(across);
  const columnsOf = perAxis(size);

  /** Where a sector's plane starts in a buffer shared by the batch */
  const startOf = (planes: PerAxis) => (sector: number) => {
    'use gpu';
    if (batch === 1) return d.i32(0);
    return (sector >> 1) * d.i32(planes[0] + planes[1]) + (sector & 1) * d.i32(planes[0]);
  };

  const pixelOf = (sector: number, x: number, y: number) => {
    'use gpu';
    const last = d.vec2i(size[0] - 1, size[1] - 1);
    if (sector === 0) return d.vec2i(x, y);
    if (sector === 1) return d.vec2i(last.x - y, x);
    if (sector === 2) return d.vec2i(last.x - x, last.y - y);
    return d.vec2i(y, last.y - x);
  };

  const Job = d.struct({
    slot: d.i32,
    sector: d.i32,
    x: d.i32,
    direction: d.i32,
    row: d.i32,
    end: d.i32,
  });
  const laterSlots = Array.from({ length: batch - 1 }, (_, i) => i + 1);

  /** The run of rows a workgroup covers, in one column and direction of one sector */
  const jobOf = (pass: number, directions: number, run: number) => (group: d.v3u) => {
    'use gpu';
    const id = group.x + group.y * MAX_GROUPS;
    let slot = d.i32(0);
    for (const later of tgpu.unroll(laterSlots)) {
      slot += std.select(0, 1, id >= partsLayout.$.parts[pass * batch + later]!.first);
    }

    const part = Part(partsLayout.$.parts[pass * batch + slot]);
    const runs = std.intdiv(part.size.y + run - 1, run);
    const index = d.i32(id - part.first);
    const line = std.intdiv(index, runs);
    const row = part.low.y + (index - line * runs) * run;
    return Job({
      slot,
      sector: part.sector,
      x: part.low.x + std.intdiv(line, directions),
      direction: line % directions,
      row,
      end: std.select(part.low.y + part.size.y, row, line >= part.size.x * directions),
    });
  };
  const input = { group: d.builtin.workgroupId, local: d.builtin.localInvocationIndex };

  const intervalIndexOf = (level: number) => {
    const start = startOf(layout.intervalPlanes[level]!);
    const directions = 2 ** level + 1;
    return (sector: number, x: number, y: number, direction: number) => {
      'use gpu';
      return (x * directions + direction) * rowsOf(sector) + y + start(sector);
    };
  };

  type ReadPair = (sector: number, x: number, y: number, direction: number) => PairValue;

  const readInterval = (level: number) => {
    const buffer = intervals[level]!.as('readonly');
    const columns = perAxis(columnsAt(level));
    const indexOf = intervalIndexOf(level);
    return (sector: number, x: number, y: number, direction: number) => {
      'use gpu';
      if (x >= columns(sector) || y < 0 || y >= rowsOf(sector)) return transport.empty();
      return transport.unpack(buffer.$[indexOf(sector, x, y, direction)]!);
    };
  };

  const Halves = d.struct({ near: Pair, far: Pair, next: Pair });

  /** The shorter intervals that two neighboring even directions pass through, and those between */
  const readHalves = (level: number) => {
    const below = readPair(level - 1);
    const half = 2 ** (level - 1);
    return (sector: number, x: number, y: number, lower: number) => {
      'use gpu';
      const end = y + 2 * lower - half;
      return Halves({
        near: below(sector, x * 2, y, lower),
        far: below(sector, x * 2 + 1, end, lower),
        next: below(sector, x * 2 + 1, end + 2, lower),
      });
    };
  };

  /** Odd directions have no straight path through shorter intervals, so two bent ones stand in */
  const joinPair = (level: number): ReadPair => {
    const halves = readHalves(level);
    return (sector, x, y, direction) => {
      'use gpu';
      const half = halves(sector, x, y, direction >> 1);
      const bent = average(over(half.near.a, half.far.b), over(half.near.b, half.next.a));
      if ((direction & 1) === 0) return Pair({ a: over(half.near.a, half.far.a), b: bent });
      return Pair({ a: bent, b: over(half.near.b, half.next.b) });
    };
  };

  const readPair = (level: number): ReadPair => {
    if (!isStored(level)) return joinPair(level);
    const read = readInterval(level);
    return (sector, x, y, direction) => {
      'use gpu';
      return Pair({ a: read(sector, x, y, direction), b: read(sector, x, y, direction + 1) });
    };
  };

  const readEvenPair = (level: number): ReadPair => {
    if (!isStored(level)) {
      const halves = readHalves(level);
      return (sector, x, y, lower) => {
        'use gpu';
        const half = halves(sector, x, y, lower);
        return Pair({ a: over(half.near.a, half.far.a), b: over(half.near.b, half.next.b) });
      };
    }
    const read = readInterval(level);
    return (sector, x, y, lower) => {
      'use gpu';
      return Pair({ a: read(sector, x, y, lower * 2), b: read(sector, x, y, lower * 2 + 2) });
    };
  };

  // The tracing workgroup shares the pixels around its rows
  const reach = 2 ** traced;
  const tileWidth = reach + 1;
  const tileSize = tileWidth * (RUN + reach * 2);
  const rgb = transport.rgb;
  const tile = tgpu.workgroupVar(d.arrayOf(d.vec4f, tileSize));
  const tileGb = tgpu.workgroupVar(d.arrayOf(d.u32, rgb ? tileSize : 1));

  /** Traces every ray of a level that a later pass reads, starting in one tile */
  const traceLevel = (level: number) => {
    const target = intervals[level]!.as('mutable');
    const indexOf = intervalIndexOf(level);
    const columns = 2 ** (traced - level);
    const rays = Array.from({ length: columns * (2 ** level + 1) }, (_, i) => ({
      column: i % columns,
      direction: Math.floor(i / columns),
    }))
      .filter(
        ({ column, direction }) =>
          level === traced || column % 2 === 1 || (level > 0 && direction % 2 === 0),
      )
      .map(({ column, direction }) => {
        const path = getPath(level, direction);
        return {
          column,
          direction,
          hops: path.map((_, i) => i),
          cells: path.map(({ x, y }) => y * tileWidth + column * 2 ** level + x),
          distances: path.map(({ distance }) => distance),
        };
      });

    const follow = rays.map(
      ({ column, direction, hops, cells, distances }) =>
        (sector: number, x: number, y: number, at: number) => {
          'use gpu';
          let value = transport.empty();
          for (const hop of tgpu.unroll(hops)) {
            const index = at + cells[hop]!;
            const cell = d.vec4f(tile.$[index]!);
            const extinction = rgb
              ? d.vec3f(cell.w, std.unpack2x16float(tileGb.$[index]!))
              : cell.w;
            value = over(value, transport.integrate(cell.rgb, extinction, distances[hop]!));
          }
          target.$[indexOf(sector, x * columns + column, y, direction)] = transport.pack(value);
        },
    );
    const indices = rays.map((_, i) => i);
    return (sector: number, x: number, y: number, at: number) => {
      'use gpu';
      for (const i of tgpu.unroll(indices)) follow[i]!(sector, x, y, at);
    };
  };

  const traceJob = jobOf(passes.up(traced), 1, RUN);
  const traceLong = traceLevel(traced);
  const shortLevels = Array.from({ length: traced }, (_, level) => level);
  const traceShort = shortLevels.map(traceLevel);

  const trace = tgpu.computeFn({ workgroupSize: [RUN], in: input })(({ group, local }) => {
    'use gpu';
    const job = traceJob(group);
    const sector = job.sector;
    const bounds = d.vec2i(columnsOf(sector), rowsOf(sector));

    for (let index = d.i32(local); index < tileSize; index += RUN) {
      const x = job.x * reach + (index % tileWidth);
      const y = job.row - reach + std.intdiv(index, tileWidth);
      let cell = d.vec4f();
      let gb = d.u32(0);
      if (x < bounds.x && y >= 0 && y < bounds.y) {
        const pixel = d.vec2u(pixelOf(sector, x, y));
        const material = medium(pixel);
        const extinction = asRgb(material.extinction);
        cell = d.vec4f(material.emission, extinction.r);
        if (extraEmission !== undefined) cell += d.vec4f(extraEmission(pixel), 0);
        if (rgb) gb = std.pack2x16float(extinction.gb);
      }
      tile.$[index] = d.vec4f(cell);
      if (rgb) tileGb.$[index] = gb;
    }
    std.workgroupBarrier();

    const row = d.i32(local);
    const y = job.row + row;
    if (y >= job.end) return;
    const at = (row + reach) * tileWidth;
    traceLong(sector, job.x, y, at);

    const short = Part(partsLayout.$.parts[passes.short * batch + job.slot]);
    const inShort = d.vec2i(job.x, y) - short.low;
    if (std.all(std.ge(inShort, d.vec2i())) && std.all(std.lt(inShort, short.size))) {
      for (const level of tgpu.unroll(shortLevels)) traceShort[level]!(sector, job.x, y, at);
    }
  });

  const merge = (level: number) => {
    const half = 2 ** (level - 1);
    const jobAt = jobOf(passes.up(level), half + 1, RUN);
    const join = joinPair(level);
    const indexOf = intervalIndexOf(level);
    const target = intervals[level]!.as('mutable');
    return tgpu.computeFn({ workgroupSize: [RUN], in: input })(({ group, local }) => {
      'use gpu';
      const job = jobAt(group);
      const y = job.row + d.i32(local);
      if (y >= job.end) return;
      const direction = job.direction * 2;
      const pair = join(job.sector, job.x, y, direction);
      const index = indexOf(job.sector, job.x, y, direction);
      target.$[index] = transport.pack(pair.a);
      if (job.direction < half) target.$[index + rowsOf(job.sector)] = transport.pack(pair.b);
    });
  };

  const fluenceStart = startOf(layout.fluencePlanes);

  type ReadLight = (sector: number, x: number, y: number, direction: number) => d.v3f;

  const readLight = (level: number): ReadLight => {
    const step = 2 ** level;
    if (level === top) {
      const read = readPair(top);
      return (sector, x, y, direction) => {
        'use gpu';
        const pair = read(sector, x, y, direction);
        return (
          pair.a.radiance * angleOf(step, direction * 2) +
          pair.b.radiance * angleOf(step, direction * 2 + 1)
        );
      };
    }
    const columns = perAxis(columnsAt(level));
    const buffer = fluence[level % 2]!.as('readonly');
    return (sector, x, y, direction) => {
      'use gpu';
      const rows = rowsOf(sector);
      if (x >= columns(sector) || y < 0 || y >= rows) return d.vec3f();
      return unpackLight(buffer.$[(x * step + direction) * rows + y + fluenceStart(sector)]!);
    };
  };

  const gather = (level: number): ReadLight => {
    const step = 2 ** level;
    const upper = readLight(level + 1);
    const readOwn = readPair(level);
    const readUpper = readEvenPair(level + 1);
    return (sector, x, y, direction) => {
      'use gpu';
      const up = x >> 1;
      const even = (x & 1) === 0;
      let pair = Pair();
      if (even) {
        pair = readUpper(sector, up, y, direction);
      } else {
        pair = readOwn(sector, x, y, direction);
      }

      let light = d.vec3f();
      for (const side of tgpu.unroll([0, 1])) {
        const near = side === 0 ? pair.a : pair.b;
        const fine = direction * 2 + side;
        const end = y + (2 * (direction + side) - step) * std.select(1, 2, even);
        let part =
          near.radiance * angleOf(step, fine) +
          near.transmission * upper(sector, up + 1, end, fine);
        if (even) part = (part + upper(sector, up, y, fine)) * 0.5;
        light += part;
      }
      return light;
    };
  };

  const spread = (level: number) => {
    const step = 2 ** level;
    const jobAt = jobOf(passes.down(level), step, RUN);
    const gatherAt = gather(level);
    const target = fluence[level % 2]!.as('mutable');
    return tgpu.computeFn({ workgroupSize: [RUN], in: input })(({ group, local }) => {
      'use gpu';
      const job = jobAt(group);
      const y = job.row + d.i32(local);
      if (y >= job.end) return;
      const line = job.x * step + job.direction;
      target.$[line * rowsOf(job.sector) + y + fluenceStart(job.sector)] = packLight(
        gatherAt(job.sector, job.x, y, job.direction),
      );
    });
  };

  const Sample = d.struct({ light: d.vec3f, transmission: rgb ? d.vec3f : d.f32 });
  const samples = tgpu.workgroupVar(d.arrayOf(Sample, RUN));
  const finishJob = jobOf(passes.down(0), 1, FILTERED_RUN);
  const gatherPixel = gather(0);

  // Even and odd rows never exchange light, so each pixel blends in the rows beside it
  const finish = tgpu.computeFn({ workgroupSize: [RUN], in: input })(({ group, local }) => {
    'use gpu';
    const job = finishJob(group);
    const sector = job.sector;
    const index = d.i32(local);
    const y = job.row + index - 1;
    let own = Sample({ light: d.vec3f(), transmission: rgb ? d.vec3f(-1) : -1 });
    if (job.row < job.end && y >= 0 && y < rowsOf(sector)) {
      const material = medium(d.vec2u(pixelOf(sector, job.x - 1, y)));
      const passes = std.exp(asRgb(material.extinction) * -1);
      own = Sample({
        light: gatherPixel(sector, job.x, y, 0),
        transmission: rgb ? passes : passes.r,
      });
    }
    samples.$[index] = Sample(own);
    std.workgroupBarrier();

    if (index === 0 || index === RUN - 1 || y >= job.end) return;
    let light = own.light * 2;
    let weight = d.f32(2);
    for (const side of tgpu.unroll([-1, 1])) {
      const other = Sample(samples.$[index + side]);
      const difference = std.abs(asRgb(other.transmission) - asRgb(own.transmission));
      if (std.all(std.lt(difference, d.vec3f(0.1)))) {
        light += other.light;
        weight += 1;
      }
    }
    std.textureStore(sectors.$, pixelOf(sector, job.x - 1, y), sector, d.vec4f(light / weight, 0));
  });

  return { trace, merge, spread, finish };
}
