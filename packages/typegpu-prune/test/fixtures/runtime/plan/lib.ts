// A runtime function that is called at build time when everything it takes is known already,
// and left to be called at runtime otherwise
import { d, tgpu, type StorageFlag, type TgpuBuffer, type TgpuRoot } from 'typegpu';
import { runtime } from '@typegpu/prune';

type Floats = TgpuBuffer<d.WgslArray<d.F32>> & StorageFlag;

export function planFor(root: TgpuRoot) {
  const layout = tgpu.bindGroupLayout({ data: { storage: d.arrayOf(d.f32), access: 'mutable' } });
  const pipeline = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [1], in: { id: d.builtin.globalInvocationId } })(
      ({ id }) => {
        'use gpu';
        layout.$.data[id.x] = (layout.$.data[id.x] as number) * 2;
      },
    ),
  });

  return runtime((buffer: Floats) => {
    const { device } = root;
    const count = buffer.dataType.elementCount;
    const bound = [1, 2].map((x) => ({
      x,
      pipeline: pipeline.with(root.createBindGroup(layout, { data: buffer })),
    }));
    let runs = 0;
    let scale = 1;
    const warm: string[] = [];

    runtime.init(() => {
      warm.push('warm');
    });

    return {
      count,
      warm,
      run() {
        for (const step of bound) {
          step.pipeline.dispatchWorkgroups(step.x * scale);
        }
        runs++;
      },
      submitEmpty: () => device.queue.submit([]),
      get runs() {
        return runs;
      },
      get scale() {
        return scale;
      },
      set scale(value: number) {
        scale = value;
      },
    };
  });
}
