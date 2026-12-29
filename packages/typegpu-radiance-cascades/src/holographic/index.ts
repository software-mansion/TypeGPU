/* oxlint-disable typescript-eslint/no-non-null-assertion -- Indices are bounded by the cascade lattice */
import {
  d,
  std,
  tgpu,
  type SampledFlag,
  type StorageFlag,
  type TgpuRoot,
  type TgpuCommandEncoder,
  type TgpuComputePass,
  type TgpuComputePipeline,
  type TgpuBindGroup,
  type TgpuTexture,
  type TgpuUniform,
} from 'typegpu';
import { createKernels } from './kernels.ts';
import { clipRegion, getLayout, getPlan, type PerAxis, type Region } from './layout.ts';
import { createTransport, packLight, unpackLight } from './transport.ts';

export type { Region };

const Medium = d.struct({ emission: d.vec3f, extinction: d.f32 });
const MediumRgb = d.struct({ emission: d.vec3f, extinction: d.vec3f });

const allSectors = [0, 1, 2, 3] as const;
const MAX_PLANS = 16;

const withBindGroups = (pipeline: TgpuComputePipeline, groups: readonly TgpuBindGroup[]) =>
  groups.reduce((bound, group) => bound.with(group), pipeline);

type CommonOptions = {
  root: TgpuRoot;
  size: { width: number; height: number };
  /** Additional emission, evaluated once per pixel before each solve */
  source?: (pixel: d.v2u, incident: d.v3f) => d.v3f;
  /** Levels that read the medium directly instead of joining shorter intervals. Default: 3 */
  tracedLevels?: 1 | 2 | 3 | 4;
  /** Whether to allocate and fill `output`. Default: true */
  output?: boolean;
};

export type Options = CommonOptions &
  (
    | { transmission?: 'scalar'; medium: (pixel: d.v2u) => { emission: d.v3f; extinction: number } }
    | { transmission: 'rgb'; medium: (pixel: d.v2u) => { emission: d.v3f; extinction: d.v3f } }
  );

export type RunOptions = {
  /**
   * Each run starts from zero incident light, and all but its last iteration solve the whole grid.
   * Default: 1
   */
  iterations?: number;
  /**
   * Layers of `sectors` to update. The others keep their light, and `output` still sums all four.
   * Default: all four
   */
  sectors?: readonly (0 | 1 | 2 | 3)[];
  /**
   * Pixels to update, still lit by the whole grid. Pixels outside keep their light, and
   * fractional bounds round outward. Default: the whole grid
   */
  region?: Region;
  encoder?: TgpuCommandEncoder | GPUCommandEncoder;
  pass?: TgpuComputePass | GPUComputePassEncoder;
};

type OutputTexture = TgpuTexture<{ size: [number, number]; format: 'rgba16float' }> &
  StorageFlag &
  SampledFlag;
type SectorTexture = TgpuTexture<{ size: [number, number, number]; format: 'rgba16float' }> &
  StorageFlag &
  SampledFlag;

export type Executor<TOutput extends OutputTexture | undefined = OutputTexture> = {
  /**
   * Records the solve into one compute pass. A supplied encoder is not submitted and a
   * supplied pass is not ended; with neither, the work is submitted on its own.
   */
  run(options?: RunOptions): void;
  /** Returns an executor with an extra bind group attached to all internal passes */
  with(bindGroup: TgpuBindGroup): Executor<TOutput>;
  /** Angular mean radiance, the sum of the four sectors. Missing with `output: false` */
  readonly output: TOutput;
  /** Radiance from the +X, +Y, −X and −Y sectors, one layer each, normalized by 2π */
  readonly sectors: SectorTexture;
  /** Logical size of the allocations owned by the executor */
  readonly byteSize: number;
  /** Releases the output textures and intermediate buffers */
  destroy(): void;
  /**
   * Eagerly initializes every pipeline by calling `initSync` on each.
   * Calling this is optional.
   */
  initSync(): void;
  /**
   * Eagerly initializes every pipeline by calling `initAsync` on each.
   * Calling this is optional.
   */
  initAsync(): Promise<void>;
};

/** Four-sector HRC, using the interval and fluence recurrences of Freeman et al. (2025). */
export function create<TOutput extends boolean = true>(
  options: Options & { output?: TOutput },
): Executor<TOutput extends false ? undefined : OutputTexture>;
export function create(options: Options): Executor<OutputTexture | undefined> {
  const { root, source, tracedLevels = 3 } = options;
  const { width, height } = options.size;
  const layout = getLayout([width, height], tracedLevels);
  const rgb = options.transmission === 'rgb';
  const transport = createTransport(rgb);

  const intervals = layout.intervalPlanes.map((planes, level) =>
    layout.isStored(level)
      ? root.createBuffer(d.arrayOf(transport.Packed, layout.countOf(planes))).$usage('storage')
      : undefined,
  );
  const fluence = [0, 1].map(() =>
    root.createBuffer(d.arrayOf(d.vec2u, layout.countOf(layout.fluencePlanes))).$usage('storage'),
  );
  const sectors = root
    .createTexture({ size: [width, height, 4], format: 'rgba16float' })
    .$usage('storage', 'sampled');
  const sectorRead = sectors.createView(d.texture2dArray(d.f32));
  const output =
    options.output === false
      ? undefined
      : root
          .createTexture({ size: [width, height], format: 'rgba16float' })
          .$usage('storage', 'sampled');
  const outputWrite = output?.createView(d.textureStorage2d('rgba16float'));
  const feedback = source ? root.createMutable(d.arrayOf(d.vec2u, width * height)) : undefined;

  const readFeedback = (pixel: d.v2u) => {
    'use gpu';
    return unpackLight(feedback!.$[pixel.y * width + pixel.x]!);
  };

  const integrate = tgpu.computeFn({
    workgroupSize: [8, 8],
    in: { gid: d.builtin.globalInvocationId },
  })(({ gid }) => {
    'use gpu';
    const region = layout.bindings.$.plan.region;
    if (std.any(std.ge(d.vec2i(gid.xy), region.size))) return;

    const pixel = d.vec2i(gid.xy) + region.low;
    let light = d.vec3f();
    for (const sector of tgpu.unroll([0, 1, 2, 3])) {
      light += std.textureLoad(sectorRead.$, pixel, sector, 0).rgb;
    }

    if (outputWrite !== undefined) std.textureStore(outputWrite.$, pixel, d.vec4f(light, 1));
    if (feedback !== undefined) feedback.$[pixel.y * width + pixel.x] = packLight(light);
  });

  const kernels = createKernels({
    layout,
    transport,
    medium: tgpu.fn([d.vec2u], rgb ? MediumRgb : Medium)(options.medium),
    extraEmission: source && readFeedback,
    intervals,
    fluence,
    sectors: sectors.createView(d.textureStorage2dArray('rgba16float')),
  });
  const stages = kernels.map((compute) => root.createComputePipeline({ compute }));
  if (output || source) stages.push(root.createComputePipeline({ compute: integrate }));

  const sources = source
    ? [true, false].map((first) => {
        const updateSource = tgpu.computeFn({
          workgroupSize: [8, 8],
          in: { gid: d.builtin.globalInvocationId },
        })(({ gid }) => {
          'use gpu';
          if (gid.x >= width || gid.y >= height) return;
          const incident = first ? d.vec3f() : readFeedback(gid.xy);
          feedback!.$[gid.y * width + gid.x] = packLight(source(gid.xy, incident));
        });
        return root.createComputePipeline({ compute: updateSource });
      })
    : [];

  type Step = {
    table: TgpuUniform<typeof layout.Plan>;
    group: TgpuBindGroup;
    dispatches: readonly PerAxis[];
  };
  const plans = new Map<string, Step[]>();
  const wholeGrid: Region = { x: 0, y: 0, width, height };

  function planFor(solved: readonly number[], region: Region) {
    const key = [...solved, 'at', region.x, region.y, region.width, region.height].join(' ');
    let steps = plans.get(key);
    if (!steps) {
      steps = getPlan(layout, solved, region).map(({ plan, dispatches }) => {
        const table = root.createUniform(layout.Plan, plan);
        return { table, group: root.createBindGroup(layout.bindings, { plan: table }), dispatches };
      });
      if (plans.size === MAX_PLANS) plans.clear();
      plans.set(key, steps);
    }
    return steps;
  }

  const buffers = [...intervals, ...fluence, feedback?.buffer].filter((v) => v !== undefined);
  const byteSize =
    buffers.reduce((total, buffer) => total + d.sizeOf(buffer.dataType), 0) +
    width * height * (output ? 40 : 32);

  function destroy() {
    for (const buffer of buffers) buffer.destroy();
    for (const { table } of [...plans.values()].flat()) table.buffer.destroy();
    plans.clear();
    sectors.destroy();
    output?.destroy();
  }

  function createExecutor(
    bindGroups: readonly TgpuBindGroup[],
  ): Executor<OutputTexture | undefined> {
    const boundStages = stages.map((pipeline) => withBindGroups(pipeline, bindGroups));
    const boundSources = sources.map((pipeline) => withBindGroups(pipeline, bindGroups));
    const pipelines = [...boundStages, ...boundSources];

    return {
      output,
      sectors,
      byteSize,
      run({
        encoder,
        pass,
        iterations = 1,
        sectors: solved = allSectors,
        region = wholeGrid,
      } = {}) {
        const commands = encoder ?? (pass ? undefined : root.createCommandEncoder());
        const computePass = (pass ?? commands!.beginComputePass()) as TgpuComputePass;

        for (let iteration = 0; iteration < iterations; iteration++) {
          boundSources[iteration === 0 ? 0 : 1]
            ?.with(computePass)
            .dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));

          const isLast = iteration === iterations - 1;
          const steps = isLast
            ? planFor(solved, clipRegion([width, height], region))
            : planFor(allSectors, wholeGrid);
          for (const { group, dispatches } of steps) {
            for (const [stage, [x, y]] of dispatches.entries()) {
              if (x > 0) {
                boundStages[stage]?.with(group).with(computePass).dispatchWorkgroups(x, y);
              }
            }
          }
        }

        if (!pass) computePass.end();
        if (!pass && !encoder) (commands as TgpuCommandEncoder).submit();
      },
      with: (bindGroup) => createExecutor([...bindGroups, bindGroup]),
      destroy,
      initSync: () => pipelines.forEach((pipeline) => pipeline.initSync()),
      initAsync: () =>
        Promise.all(pipelines.map((pipeline) => pipeline.initAsync())).then(() => {}),
    };
  }

  return createExecutor([]);
}
