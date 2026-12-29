/* oxlint-disable typescript-eslint/no-non-null-assertion -- Indices are bounded by the cascade lattice */
import { d, std, tgpu, type StorageFlag, type TgpuBuffer, type TgpuTextureView } from 'typegpu';
import { GROUP_ROWS, MAX_GROUPS, type Layout, type PerAxis } from './layout.ts';
import { getPath } from './path.ts';
import { asRgb, packLight, unpackLight, type Transport } from './transport.ts';

type Material = { emission: d.v3f; extinction: number | d.v3f };

type Resources = {
  layout: Layout;
  transport: Transport;
  medium: (pixel: d.v2u) => Material;
  extraEmission: ((pixel: d.v2u) => d.v3f) | undefined;
  intervals: readonly ((TgpuBuffer<d.WgslArray<Transport['Packed']>> & StorageFlag) | undefined)[];
  fluence: readonly (TgpuBuffer<d.WgslArray<d.Vec2u>> & StorageFlag)[];
  sectors: TgpuTextureView<d.WgslStorageTexture2dArray<'rgba16float', 'write-only'>>;
};

const angleOf = (step: number, direction: number) => {
  'use gpu';
  const width = d.f32(step);
  const slope = d.f32(direction) / width - 1;
  return std.atan(1 / (width + slope * (width * slope + 1))) / (2 * Math.PI);
};

export function createKernels(resources: Resources) {
  const { layout, transport, medium, extraEmission, sectors } = resources;
  const { size, top, traced, batch, stages, bindings, columnsAt, isStored } = layout;
  const { rgb, Interval, over, average } = transport;

  const Pair = d.struct({ a: Interval, b: Interval });
  const Joined = d.struct({ even: Interval, bent: Interval, next: Interval });
  const Job = d.struct({
    slot: d.i32,
    sector: d.i32,
    x: d.i32,
    direction: d.i32,
    row: d.i32,
    end: d.i32,
  });

  type ReadPair = (
    sector: number,
    x: number,
    y: number,
    direction: number,
  ) => d.InferGPU<typeof Pair>;
  type ReadLight = (sector: number, x: number, y: number, direction: number) => d.v3f;

  const perAxis = (values: PerAxis) => {
    const isSame = values[0] === values[1];
    const axisValue = (sector: number) => {
      'use gpu';
      if (isSame) return d.i32(values[0]);
      return std.select(d.i32(values[0]), values[1], (sector & 1) === 1);
    };
    return axisValue;
  };
  const rowsOf = perAxis(layout.rows);
  const columnsOf = perAxis(size);

  const pixelOf = (sector: number, x: number, y: number) => {
    'use gpu';
    const last = d.vec2i(size[0] - 1, size[1] - 1);
    if (sector === 0) return d.vec2i(x, y);
    if (sector === 1) return d.vec2i(last.x - y, x);
    if (sector === 2) return d.vec2i(last.x - x, last.y - y);
    return d.vec2i(y, last.y - x);
  };

  const planeStartOf = (planes: PerAxis) => {
    const planeStart = (sector: number) => {
      'use gpu';
      if (batch === 1) return d.i32(0);
      return (sector >> 1) * d.i32(planes[0] + planes[1]) + (sector & 1) * d.i32(planes[0]);
    };
    return planeStart;
  };

  const jobOf = (stage: number) => {
    const { directions, groupRows } = stages[stage]!;
    const findJob = (group: d.v3u) => {
      'use gpu';
      const id = group.x + group.y * MAX_GROUPS;
      let slot = d.i32(0);
      for (const later of tgpu.unroll(std.range(1, batch))) {
        slot += d.i32(id >= bindings.$.plan.parts[stage]![later]!.first);
      }

      const part = bindings.$.plan.parts[stage]![slot]!;
      const runs = std.intdiv(part.rect.size.y + groupRows - 1, groupRows);
      const index = d.i32(id - part.first);
      const line = std.intdiv(index, runs);
      const row = part.rect.low.y + (index - line * runs) * groupRows;
      const isUsed = line < part.rect.size.x * directions;
      return Job({
        slot,
        sector: part.sector,
        x: part.rect.low.x + std.intdiv(line, directions),
        direction: line % directions,
        row,
        end: std.select(row, part.rect.low.y + part.rect.size.y, isUsed),
      });
    };
    return findJob;
  };

  const intervalIndexOf = (level: number) => {
    const planeStart = planeStartOf(layout.intervalPlanes[level]!);
    const directions = 2 ** level + 1;
    const intervalIndex = (sector: number, x: number, y: number, direction: number) => {
      'use gpu';
      return (x * directions + direction) * rowsOf(sector) + y + planeStart(sector);
    };
    return intervalIndex;
  };

  const intervalReader = (level: number) => {
    const interval = resources.intervals[level]!.as('readonly');
    const columns = perAxis(columnsAt(level));
    const indexOf = intervalIndexOf(level);
    const readInterval = (sector: number, x: number, y: number, direction: number) => {
      'use gpu';
      if (x >= columns(sector) || y < 0 || y >= rowsOf(sector)) return transport.empty();
      return transport.unpack(interval.$[indexOf(sector, x, y, direction)]!);
    };
    return readInterval;
  };

  const joinerOf = (level: number) => {
    const readBelow = pairReader(level - 1, 1);
    const half = 2 ** (level - 1);
    const joinIntervals = (sector: number, x: number, y: number, lower: number) => {
      'use gpu';
      const end = y + 2 * lower - half;
      const near = readBelow(sector, x * 2, y, lower);
      const far = readBelow(sector, x * 2 + 1, end, lower);
      const next = readBelow(sector, x * 2 + 1, end + 2, lower);
      return Joined({
        even: over(near.a, far.a),
        bent: average(over(near.a, far.b), over(near.b, next.a)),
        next: over(near.b, next.b),
      });
    };
    return joinIntervals;
  };

  const pairReader = (level: number, stride: 1 | 2): ReadPair => {
    if (isStored(level)) {
      const readInterval = intervalReader(level);
      const readPair: ReadPair = (sector, x, y, direction) => {
        'use gpu';
        return Pair({
          a: readInterval(sector, x, y, direction),
          b: readInterval(sector, x, y, direction + stride),
        });
      };
      return readPair;
    }

    const joinIntervals = joinerOf(level);
    const rebuildPair: ReadPair = (sector, x, y, direction) => {
      'use gpu';
      const joined = joinIntervals(sector, x, y, direction >> 1);
      if (stride === 2) return Pair({ a: joined.even, b: joined.next });
      if ((direction & 1) === 0) return Pair({ a: joined.even, b: joined.bent });
      return Pair({ a: joined.bent, b: joined.next });
    };
    return rebuildPair;
  };

  const reach = 2 ** traced;
  const tileWidth = reach + 1;
  const tileSize = tileWidth * (GROUP_ROWS + reach * 2);
  const tile = tgpu.workgroupVar(d.arrayOf(d.vec4f, tileSize));
  const tileGb = tgpu.workgroupVar(d.arrayOf(d.u32, tileSize));

  const rayTracer = (level: number) => {
    const interval = resources.intervals[level]!.as('mutable');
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
      .map(({ column, direction }) => ({
        column,
        direction,
        hops: getPath(level, direction).map(({ x, y, distance }) => ({
          offset: y * tileWidth + column * 2 ** level + x,
          distance,
        })),
      }));

    const traceRays = (sector: number, x: number, y: number, at: number) => {
      'use gpu';
      for (const ray of tgpu.unroll(rays)) {
        let value = transport.empty();
        for (const hop of tgpu.unroll(ray.hops)) {
          const index = at + hop.offset;
          const cell = tile.$[index]!;
          const extinction = rgb ? d.vec3f(cell.w, std.unpack2x16float(tileGb.$[index]!)) : cell.w;
          value = over(value, transport.integrate(cell.rgb, extinction, d.f32(hop.distance)));
        }
        interval.$[indexOf(sector, x * columns + ray.column, y, ray.direction)] =
          transport.pack(value);
      }
    };
    return traceRays;
  };

  const createTrace = (stage: number) => {
    const findJob = jobOf(stage);
    const traceLong = rayTracer(traced);
    const shortTracers = Array.from({ length: traced }, (_, level) => rayTracer(level));

    const trace = tgpu.computeFn({
      workgroupSize: [GROUP_ROWS],
      in: {
        group: d.builtin.workgroupId,
        local: d.builtin.localInvocationIndex,
      },
    })(({ group, local }) => {
      'use gpu';
      const job = findJob(group);
      const sector = job.sector;
      const bounds = d.vec2i(columnsOf(sector), rowsOf(sector));

      for (let index = d.i32(local); index < tileSize; index += GROUP_ROWS) {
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

      const short = bindings.$.plan.short[job.slot]!;
      const inShort = d.vec2i(job.x, y) - short.low;
      if (std.all(std.ge(inShort, d.vec2i())) && std.all(std.lt(inShort, short.size))) {
        for (const traceShort of tgpu.unroll(shortTracers)) traceShort(sector, job.x, y, at);
      }
    });
    return trace;
  };

  const createMerge = (stage: number) => {
    const { level } = stages[stage]!;
    const interval = resources.intervals[level]!.as('mutable');
    const indexOf = intervalIndexOf(level);
    const findJob = jobOf(stage);
    const joinIntervals = joinerOf(level);
    const half = 2 ** (level - 1);

    const merge = tgpu.computeFn({
      workgroupSize: [GROUP_ROWS],
      in: {
        group: d.builtin.workgroupId,
        local: d.builtin.localInvocationIndex,
      },
    })(({ group, local }) => {
      'use gpu';
      const job = findJob(group);
      const y = job.row + d.i32(local);
      if (y >= job.end) return;

      const joined = joinIntervals(job.sector, job.x, y, job.direction);
      const index = indexOf(job.sector, job.x, y, job.direction * 2);
      interval.$[index] = transport.pack(joined.even);
      if (job.direction < half) {
        interval.$[index + rowsOf(job.sector)] = transport.pack(joined.bent);
      }
    });
    return merge;
  };

  const fluenceIndexOf = (level: number) => {
    const planeStart = planeStartOf(layout.fluencePlanes);
    const directions = 2 ** level;
    const fluenceIndex = (sector: number, x: number, y: number, direction: number) => {
      'use gpu';
      return (x * directions + direction) * rowsOf(sector) + y + planeStart(sector);
    };
    return fluenceIndex;
  };

  const lightReader = (level: number): ReadLight => {
    const columns = perAxis(columnsAt(level));
    if (level === top) {
      const readPair = pairReader(top, 1);
      const step = 2 ** top;
      const readTopLight: ReadLight = (sector, x, y, direction) => {
        'use gpu';
        if (x >= columns(sector) || y < 0 || y >= rowsOf(sector)) return d.vec3f();
        const pair = readPair(sector, x, y, direction);
        return (
          pair.a.radiance * angleOf(step, direction * 2) +
          pair.b.radiance * angleOf(step, direction * 2 + 1)
        );
      };
      return readTopLight;
    }

    const light = resources.fluence[level % 2]!.as('readonly');
    const indexOf = fluenceIndexOf(level);
    const readLight: ReadLight = (sector, x, y, direction) => {
      'use gpu';
      if (x >= columns(sector) || y < 0 || y >= rowsOf(sector)) return d.vec3f();
      return unpackLight(light.$[indexOf(sector, x, y, direction)]!);
    };
    return readLight;
  };

  const gathererOf = (level: number): ReadLight => {
    const step = 2 ** level;
    const readFar = lightReader(level + 1);
    const readOwn = pairReader(level, 1);
    const readUpper = pairReader(level + 1, 2);
    const gatherLight: ReadLight = (sector, x, y, direction) => {
      'use gpu';
      const up = x >> 1;
      const even = (x & 1) === 0;
      let pair = Pair();
      if (even) {
        pair = readUpper(sector, up, y, direction * 2);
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
          near.transmission * readFar(sector, up + 1, end, fine);
        if (even) part = (part + readFar(sector, up, y, fine)) * 0.5;
        light += part;
      }
      return light;
    };
    return gatherLight;
  };

  const createSpread = (stage: number) => {
    const { level } = stages[stage]!;
    const light = resources.fluence[level % 2]!.as('mutable');
    const indexOf = fluenceIndexOf(level);
    const findJob = jobOf(stage);
    const gatherLight = gathererOf(level);

    const spread = tgpu.computeFn({
      workgroupSize: [GROUP_ROWS],
      in: {
        group: d.builtin.workgroupId,
        local: d.builtin.localInvocationIndex,
      },
    })(({ group, local }) => {
      'use gpu';
      const job = findJob(group);
      const y = job.row + d.i32(local);
      if (y >= job.end) return;
      const index = indexOf(job.sector, job.x, y, job.direction);
      light.$[index] = packLight(gatherLight(job.sector, job.x, y, job.direction));
    });
    return spread;
  };

  const createFinish = (stage: number) => {
    const Sample = d.struct({ light: d.vec3f, transmission: rgb ? d.vec3f : d.f32 });
    const samples = tgpu.workgroupVar(d.arrayOf(Sample, GROUP_ROWS));
    const findJob = jobOf(stage);
    const gatherLight = gathererOf(0);

    const finish = tgpu.computeFn({
      workgroupSize: [GROUP_ROWS],
      in: {
        group: d.builtin.workgroupId,
        local: d.builtin.localInvocationIndex,
      },
    })(({ group, local }) => {
      'use gpu';
      const job = findJob(group);
      const sector = job.sector;
      const index = d.i32(local);
      const y = job.row + index - 1;

      let own = Sample({ light: d.vec3f(), transmission: rgb ? d.vec3f(-1) : -1 });
      if (job.row < job.end && y >= 0 && y < rowsOf(sector)) {
        const material = medium(d.vec2u(pixelOf(sector, job.x - 1, y)));
        const transmission = std.exp(asRgb(material.extinction) * -1);
        own = Sample({
          light: gatherLight(sector, job.x, y, 0),
          transmission: rgb ? transmission : transmission.r,
        });
      }
      samples.$[index] = Sample(own);
      std.workgroupBarrier();

      if (index === 0 || index === GROUP_ROWS - 1 || y >= job.end) return;

      let light = own.light * 2;
      let weight = d.f32(2);
      for (const side of tgpu.unroll([-1, 1])) {
        const other = samples.$[index + side]!;
        const difference = std.abs(asRgb(other.transmission) - asRgb(own.transmission));
        if (std.all(std.lt(difference, d.vec3f(0.1)))) {
          light += other.light;
          weight += 1;
        }
      }
      const pixel = pixelOf(sector, job.x - 1, y);
      std.textureStore(sectors.$, pixel, sector, d.vec4f(light / weight, 0));
    });
    return finish;
  };

  const create = {
    trace: createTrace,
    merge: createMerge,
    spread: createSpread,
    finish: createFinish,
  };
  return stages.map(({ kind }, stage) => create[kind](stage));
}
