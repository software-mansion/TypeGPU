// The same work as `module/index.ts`, as one function instead of a definition and an instance
import {
  common,
  d,
  std,
  tgpu,
  type TgpuCommandEncoder,
  type TgpuComputePass,
  type TgpuRenderCommands,
  type TgpuRoot,
  runtime,
} from 'typegpu';
import { init, precompile } from '@typegpu/prune';

// What a module's recording methods are handed, in dev and on the pruned root
type Encoder = GPUCommandEncoder | TgpuCommandEncoder;
type ComputeTarget = GPUComputePassEncoder | TgpuComputePass | Encoder;
type RenderTarget = GPURenderPassEncoder | GPURenderBundleEncoder | TgpuRenderCommands | Encoder;

const createParticles = precompile((root: TgpuRoot) => {
  const Particle = d.struct({ position: d.vec2f, velocity: d.vec2f, mass: d.f32 });
  const Particles = d.arrayOf(Particle);
  const Weights = d.arrayOf(d.f32);
  const Output = d.textureStorage2d('rgba8unorm', 'write-only');

  const layout = tgpu.bindGroupLayout({
    particles: { storage: Particles, access: 'mutable' },
    weights: { storage: Weights },
    output: { storageTexture: Output },
  });
  const drawLayout = tgpu.bindGroupLayout({ image: { texture: d.texture2d() } });

  const step = tgpu.computeFn({ workgroupSize: [64], in: { id: d.builtin.globalInvocationId } })((
    input,
  ) => {
    'use gpu';
    const particle = layout.$.particles[input.id.x] as d.Infer<typeof Particle>;
    particle.position = particle.position.add(
      particle.velocity.mul(layout.$.weights[input.id.x] as number),
    );
    std.textureStore(layout.$.output, d.vec2u(input.id.x, 0), d.vec4f(particle.position, 0, 1));
  });
  const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })((input) => {
    'use gpu';
    return std.textureLoad(drawLayout.$.image, d.vec2i(input.uv.mul(8)), 0);
  });

  const step_ = root.createComputePipeline({ compute: step });
  const draw_ = root.createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment,
    targets: { format: 'rgba8unorm' },
  });
  const Positions = d.disarrayOf(d.vec2f);

  return runtime((count: number) => {
    const particles = root.createBuffer(Particles(count)).$usage('storage');
    particles.write(
      Array.from({ length: count }, (_, i) => ({
        position: d.vec2f(i, -i),
        velocity: d.vec2f(0.5, i / 4),
        mass: i + 1,
      })),
    );
    const weights = root.createReadonly(
      Weights(count),
      Array.from({ length: count }, (_, i) => i * 1.5),
    );
    // Never bound, but written: a disarray codec of a runtime length
    root.unwrap(
      root
        .createBuffer(Positions(3), [d.vec2f(1, 2), d.vec2f(3, 4), d.vec2f(5, 6)])
        .$usage('vertex'),
    );
    const image = root
      .createTexture({ size: [8, 8], format: 'rgba8unorm' })
      .$usage('storage', 'sampled');
    const target = root.createTexture({ size: [8, 8], format: 'rgba8unorm' }).$usage('render');

    const group = root.createBindGroup(layout, {
      particles,
      weights,
      output: image.createView(Output),
    });
    const imageGroup = root.createBindGroup(drawLayout, { image });
    const rawViewGroup = root.createBindGroup(drawLayout, {
      image: root.unwrap(image).createView(),
    });

    return {
      target,
      imageGroup,
      rawViewGroup,
      drawToTarget(encoder: TgpuCommandEncoder) {
        draw_.with(imageGroup).withColorAttachment({ view: target }).with(encoder).draw(3);
      },
      step(pass: ComputeTarget) {
        step_
          .with(group)
          .with(pass as GPUComputePassEncoder)
          .dispatchWorkgroups(1);
      },
      draw(pass: RenderTarget, bindGroup = imageGroup) {
        draw_
          .with(bindGroup)
          .with(pass as GPURenderPassEncoder)
          .draw(3);
      },
      destroy() {
        image.destroy();
        target.destroy();
      },
    };
  });
});

const root = await init();
const instance = createParticles(root)(5);
const { target, rawViewGroup } = instance;
// root.createCommandEncoder(), and the passes begun on it
const encoder = root.createCommandEncoder();
const computePass = encoder.beginComputePass();
instance.step(computePass);
computePass.end();
instance.step(encoder);
const renderPass = encoder.beginRenderPass({
  colorAttachments: [{ view: target.createView('render') }],
});
instance.draw(renderPass, rawViewGroup);
renderPass.end();
// Attached to a texture, the pass begun by the pipeline on the encoder
instance.drawToTarget(encoder);
encoder.submit();

// A raw command encoder, its passes and a render bundle
const rawEncoder = root.device.createCommandEncoder();
const rawComputePass = rawEncoder.beginComputePass();
instance.step(rawComputePass);
rawComputePass.end();
instance.step(rawEncoder);
const bundleEncoder = root.device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'] });
instance.draw(bundleEncoder);
const bundle = bundleEncoder.finish();
const rawRenderPass = rawEncoder.beginRenderPass({
  colorAttachments: [
    {
      view: root.unwrap(target.createView('render')),
      loadOp: 'clear',
      storeOp: 'store',
    },
  ],
});
instance.draw(rawRenderPass);
rawRenderPass.executeBundles([bundle]);
rawRenderPass.end();
root.device.queue.submit([rawEncoder.finish()]);

instance.destroy();
