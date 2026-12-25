// An ecosystem module as a single function: no definition, no instantiation. Pipelines are made
// where it's called, and what's marked with runtime() runs with them later
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { runtime } from '@typegpu/prune';
import { workgroups } from './math.ts';

const MaxRadius = 8;

export function createBlur({ root, radius }: { root: TgpuRoot; radius: number }) {
  const Settings = d.struct({ direction: d.vec2f, strength: d.f32 });
  const layout = tgpu.bindGroupLayout({
    settings: { uniform: Settings },
    input: { storage: d.arrayOf(d.f32) },
    output: { storage: d.arrayOf(d.f32), access: 'mutable' },
  });
  const settings = root
    .createBuffer(Settings, { direction: d.vec2f(1, 0), strength: 1 })
    .$usage('uniform');
  const reach = Math.min(radius, MaxRadius);

  const pipeline = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [64], in: { id: d.builtin.globalInvocationId } })(
      ({ id }) => {
        'use gpu';
        let sum = d.f32();
        for (let i = 0; i <= reach; i++) {
          sum += layout.$.input[std.min(id.x + i, layout.$.input.length - 1)] as number;
        }
        layout.$.output[id.x] = sum * layout.$.settings.strength;
      },
    ),
  });

  // State of the module, changed by one runtime function and read by others
  let strength = 1;
  let runs = 0;
  const stats = { warm: false, sizes: [] as number[] };

  const upload = () => settings.write({ direction: d.vec2f(0, 1), strength });

  runtime.init(() => {
    stats.warm = true;
  });

  return {
    radius: reach,
    stats,
    setStrength: runtime((value: number) => {
      strength = value;
      upload();
    }),
    // Only the runtime knows the size, so everything that depends on it goes in here
    forSize: runtime((count: number) => {
      const scratch = root.createBuffer(d.arrayOf(d.f32, 4)).$usage('storage');
      stats.sizes.push(count);
      const [x = 1] = workgroups(count, 64);
      return {
        scratch,
        run(input: GPUBuffer, output: GPUBuffer) {
          const group = root.createBindGroup(layout, { settings, input, output });
          pipeline.with(group).dispatchWorkgroups(x);
          return ++runs;
        },
        destroy: () => scratch.destroy(),
      };
    }),
  };
}
