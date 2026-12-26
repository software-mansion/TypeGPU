/**
 * Modules of `@typegpu/kit`, each made in `runtime.staged()` as the kit's docs do. What they are given
 * from the app comes in as parameters: the size of the canvas, a capacity, or nothing.
 */

export interface Case {
  name: string;
  /** Entries of the kit to import, by the name they get */
  kit: string[];
  /** Outside of the arrow, next to it */
  module?: string;
  /** Parameters of the staged function */
  params?: string;
  /** Body of the staged function */
  make: string;
  /** What the app passes to it */
  args?: string;
  /** What the app does. Has `root`, `surface`, `gpu` (what was made), and `record((encoder) => ...)` */
  use: string;
}

const ENTRY: Record<string, string> = {};
export const entryOf = (name: string) => ENTRY[name] ?? name;

/** Targets that follow a canvas, and a camera on it, which most of the kit's docs start with */
const screen = `const screen = targets.create(root, surface, {
    hdr: { format: 'rgba16float', sampled: true },
    motion: { format: 'rg16float', sampled: true },
    depth: { format: 'depth32float', sampled: true },
  });`;
const view = `const view = cameras.orbit(root, { size: surface, target: [0, 1, 0], distance: 12 });`;
const params = 'surface: any';
const args = 'surface';
const twice = (body: string) =>
  `for (let i = 0; i < 2; i++) {
    record((encoder) => { ${body} });
    surface.width = 1023; surface.height = 77;
  }`;
/** A drawing for \`passes\`, and what a triangle needs */
const triangle = `
const Corner = d.struct({ position: d.vec4f, world: d.vec3f });
const Seen = d.struct({ color: d.vec4f });
const at = (vertexIndex: number, instanceIndex: number) => {
  'use gpu';
  const corners = [d.vec3f(-1, 0, 0), d.vec3f(1, 0, 0), d.vec3f(0, 2, 0)];
  const world = std.add(corners[vertexIndex] as d.v3f, d.vec3f(d.f32(instanceIndex) * 3, 0, 0));
  return Corner({ position: cameras.toClip(world), world });
};
const pixelOf = (corner: any) => {
  'use gpu';
  return Seen({ color: d.vec4f(corner.world, 1) });
};`;

export const cases: Case[] = [
  // No GPU, or only resources
  {
    name: 'targets',
    kit: ['targets'],
    params,
    args,
    make: `${screen} return screen;`,
    use: `const out: unknown[] = [];
      for (const [w, h] of [[800, 600], [33, 7]]) { surface.width = w; surface.height = h; out.push(gpu.fit(), gpu.width, gpu.textures.hdr.props.size, gpu.fitted); }
      return out;`,
  },
  {
    name: 'camera',
    kit: ['cameras'],
    params,
    args,
    make: `${view} return view;`,
    use: `gpu.goal.yaw += 1; gpu.update(0.1); return [gpu.pose.yaw, gpu.pose.distance];`,
  },
  {
    name: 'clock',
    kit: ['clock'],
    params: 'step: number',
    args: '0.1',
    make: `return clock.fixedStep({ step });`,
    use: `return [gpu.update(0.25), gpu.ahead, gpu.update(0.1)];`,
  },
  // Post-processing
  {
    name: 'bloom',
    kit: ['targets', 'bloom'],
    params,
    args,
    make: `${screen} return { screen, glow: bloom.create(root, { source: () => screen.textures.hdr, levels: 4 }) };`,
    use: `${twice('gpu.screen.fit(); gpu.glow.record(encoder);')} return gpu.glow.output.props.size;`,
  },
  {
    name: 'bloom, custom bright',
    kit: ['targets', 'bloom'],
    module: `const warm = (color: d.v3f) => { 'use gpu'; return std.mul(bloom.threshold(color), d.vec3f(1, 0.7, 0.4)); };`,
    params,
    args,
    make: `${screen} return { screen, glow: bloom.create(root, { source: () => screen.textures.hdr, bright: warm, settings: { knee: 0.2 } }) };`,
    use: twice('gpu.screen.fit(); gpu.glow.record(encoder);'),
  },
  {
    name: 'fxaa',
    kit: ['targets', 'fxaa'],
    params,
    args,
    make: `${screen} return { screen, smooth: fxaa.create(root, { format: 'bgra8unorm', source: () => screen.textures.hdr }) };`,
    use: twice('gpu.screen.fit(); gpu.smooth.record(encoder, surface.view());'),
  },
  {
    name: 'exposure',
    kit: ['targets', 'exposure', 'frames'],
    params,
    args,
    make: `${screen} return { screen, loop: ((eye: any) => frames.create(root, (frame: any) => { screen.fit(); eye.record(frame); }))(exposure.create(root, { source: () => screen.textures.hdr, settings: { highest: 8 } })) };`,
    use: `gpu.loop.run(0); gpu.loop.run(0.016);`,
  },
  {
    name: 'bloom + finish',
    kit: ['targets', 'bloom', 'finish'],
    params,
    args,
    make: `${screen}
      const source = () => screen.textures.hdr;
      const glow = bloom.create(root, { source });
      return { screen, glow, final: finish.create(root, { format: 'bgra8unorm', source, glow }) };`,
    use: twice(
      'gpu.screen.fit(); gpu.glow.record(encoder); gpu.final.record(encoder, surface.view());',
    ),
  },
  {
    name: 'taa',
    kit: ['targets', 'cameras', 'taa'],
    params,
    args,
    make: `${screen} ${view}
      return { screen, view, aa: taa.create(root, {
        source: () => screen.textures.hdr, motion: () => screen.textures.motion, depth: () => screen.textures.depth, camera: view,
      }) };`,
    use: twice('gpu.screen.fit(); gpu.view.update(0.016); gpu.aa.record(encoder);'),
  },
  {
    name: 'dof',
    kit: ['targets', 'cameras', 'dof'],
    params,
    args,
    make: `${screen} ${view}
      return { screen, view, blur: dof.create(root, view, {
        source: () => screen.textures.hdr, depth: () => screen.textures.depth, settings: { focus: 4, aperture: 0.03 },
      }) };`,
    use: twice('gpu.screen.fit(); gpu.blur.record(encoder);'),
  },
  {
    name: 'ao',
    kit: ['targets', 'cameras', 'ao'],
    params,
    args,
    make: `${screen} ${view}
      return { screen, view, occlusion: ao.create(root, view, { depth: () => screen.textures.depth }) };`,
    use: twice('gpu.screen.fit(); gpu.occlusion.record(encoder);'),
  },
  // Compute
  {
    name: 'sorter, count from runtime',
    kit: ['sorter'],
    params: 'count: number',
    args: '1000',
    make: `const keys = root.createBuffer(d.arrayOf(d.u32, count)).$usage('storage');
      return sorter.create(root, keys);`,
    use: `record((encoder) => { const pass = encoder.beginComputePass(); gpu.sort(pass); pass.end(); });`,
  },
  {
    name: 'sorter, count known',
    kit: ['sorter'],
    make: `const keys = root.createBuffer(d.arrayOf(d.f32, 65_536)).$usage('storage');
      const values = root.createBuffer(d.arrayOf(d.u32, 65_536)).$usage('storage');
      return sorter.create(root, keys, { values, range: [0, 1], keyBits: 16, direction: 'descending' });`,
    use: `record((encoder) => { const pass = encoder.beginComputePass(); gpu.sort(pass); pass.end(); });`,
  },
  {
    name: 'mipmaps',
    kit: ['mipmaps'],
    make: `const texture = root.createTexture({ size: [1024, 512], format: 'r32float', mipLevelCount: 11 }).$usage('storage', 'sampled');
      return mipmaps.create(root, texture, { combine: mipmaps.largest });`,
    use: `record((encoder) => { const pass = encoder.beginComputePass(); gpu.record(pass); pass.end(); });`,
  },
  {
    name: 'baker',
    kit: ['baker'],
    make: `const rings = root.createTexture({ size: [256, 256], format: 'rgba16float' }).$usage('storage', 'sampled');
      const sun = root.createUniform(d.vec2f, d.vec2f(0.5));
      return { sun, baking: baker.create(root, rings, { texel: (uv: d.v2f) => { 'use gpu'; return d.vec4f(std.distance(uv, sun.$)); } }) };`,
    use: `gpu.sun.write(d.vec2f(0.1)); record((encoder) => gpu.baking.record(encoder));`,
  },
  {
    name: 'counters',
    kit: ['counters', 'frames'],
    make: `const contacts = counters.create(root, ['stomps', 'hurts'], { hz: 60 });
      const touch = tgpu.computeFn({ workgroupSize: [64], in: { gid: d.builtin.globalInvocationId } })(({ gid }) => { 'use gpu'; if (gid.x < 3) { contacts.add.stomps(1); } });
      const touching = root.createComputePipeline({ compute: touch });
      const loop = frames.create(root, (frame: any) => {
        const compute = frame.encoder.beginComputePass(); compute.setPipeline(touching); compute.dispatchWorkgroups(1); compute.end();
        contacts.capture(frame);
      });
      return { contacts, loop };`,
    use: `gpu.loop.run(0); gpu.loop.run(0.1); return gpu.contacts.take();`,
  },
  {
    name: 'readback',
    kit: ['readback', 'frames'],
    make: `const hits = root.createBuffer(d.arrayOf(d.u32, 4)).$usage('storage');
      const probe = readback.create(root, hits, { hz: 30 });
      return { probe, loop: frames.create(root, (frame: any) => probe.capture(frame)) };`,
    use: `gpu.loop.run(0); gpu.loop.run(0.1); return gpu.probe.take();`,
  },
  {
    name: 'history',
    kit: ['history'],
    make: `const offsets = tgpu.accessor(d.arrayOf(d.vec3f, 64));
      const placed = history.create(root, d.arrayOf(d.vec3f, 64));
      const offsetOf = (i: number) => { 'use gpu'; return d.vec3f(offsets.$[i] as d.v3f); };
      const before = history.previously(offsetOf);
      const moved = root.createMutable(d.arrayOf(d.f32, 64));
      const measure = tgpu.computeFn({ workgroupSize: [64], in: { gid: d.builtin.globalInvocationId } })(({ gid }) => { 'use gpu'; if (gid.x < 64) { moved.$[gid.x] = std.distance(offsetOf(gid.x), before(gid.x)); } });
      return { placed, measuring: root.with(offsets, placed.reading).createComputePipeline({ compute: measure }) };`,
    use: `gpu.placed.write(Array.from({ length: 64 }, () => d.vec3f(1)));
      record((encoder) => { gpu.placed.record({ encoder, afterSubmit: (fn: () => void) => fn() }); const pass = encoder.beginComputePass(); pass.setPipeline(gpu.measuring); pass.dispatchWorkgroups(1); pass.end(); });`,
  },
  {
    name: 'table',
    kit: ['table'],
    module: `const Enemy = table.define('Enemy', { host: { species: d.u32, tint: d.vec4f, radius: d.f32 }, device: { position: d.vec3f, health: d.f32 } });`,
    make: `return table.create(root, Enemy, { capacity: 64, defaults: { tint: [1, 1, 1, 1], radius: 0.5, health: 10 } });`,
    use: `const id = gpu.add({ species: 2, position: [4, 0, 1] }); gpu.fields.tint.set(id, 1, 0, 0, 1); gpu.flush(); gpu.remove(id); gpu.flush(); return [gpu.span, id];`,
  },
  {
    name: 'table, capacity from runtime',
    kit: ['table'],
    module: `const Enemy = table.define('Enemy', { host: { species: d.u32, radius: d.f32 } });`,
    params: 'capacity: number',
    args: '64',
    make: `return table.create(root, Enemy, { capacity });`,
    use: `const id = gpu.add({ species: 2 }); gpu.flush(); return [gpu.span, id];`,
  },
  {
    name: 'live lists',
    kit: ['liveLists'],
    make: `const heat = root.createMutable(d.arrayOf(d.f32, 256));
      return liveLists.create(root, { capacity: 256, draws: [{ vertexCount: 36 }], alive: (i: number) => { 'use gpu'; return (heat.$[i] as number) > 0.5; } });`,
    use: `record((encoder) => { const pass = encoder.beginComputePass(); gpu.compact(pass); pass.end(); });`,
  },
  {
    name: 'grid',
    kit: ['grid'],
    make: `const places = root.createMutable(d.arrayOf(d.vec4f, 512));
      const cells = grid.create(root, { capacity: 512, low: d.vec3f(-20, 0, -20), size: d.vec3f(40, 10, 40), sight: 1.5, item: d.vec3f,
        position: (i: number) => { 'use gpu'; return (places.$[i] as d.v4f).xyz; },
        itemOf: (i: number) => { 'use gpu'; return (places.$[i] as d.v4f).xyz; } });
      return cells;`,
    use: `record((encoder) => { const pass = encoder.beginComputePass(); gpu.sort(pass); pass.end(); });`,
  },
  {
    name: 'machines',
    kit: ['machines'],
    module: `const Gait = machines.define('Gait', { events: ['startle'], states: {
        walking: { next: [{ to: 'bolting', on: 'startle' }] },
        bolting: { next: [{ to: 'walking', after: 2 }] },
      } });`,
    make: `return machines.create(root, Gait, { capacity: 128, step: 1 / 60 });`,
    use: `record((encoder) => { const pass = encoder.beginComputePass(); gpu.step(pass); pass.end(); });`,
  },
  {
    name: 'picker',
    kit: ['cameras', 'picker', 'frames'],
    params,
    args,
    make: `${view}
      const wisps = root.createMutable(d.arrayOf(d.vec4f, 512));
      const hits = picker.create(root, view, { capacity: 512, size: surface, position: (i: number) => { 'use gpu'; return (wisps.$[i] as d.v4f).xyz; } });
      return { hits, loop: frames.create(root, (frame: any) => { const pass = frame.encoder.beginComputePass(); hits.pick(pass, 0.5, 0.5); pass.end(); hits.result.capture(frame); }) };`,
    use: `gpu.loop.run(0); gpu.loop.run(0.1);`,
  },
  // Rendering
  {
    name: 'passes, a triangle',
    kit: ['targets', 'cameras', 'passes'],
    module: triangle,
    params,
    args,
    make: `${screen} ${view}
      const scene = passes.create(root, screen, { hdr: passes.color, depth: passes.depth }).pipe(view.inject());
      const drawn = scene.add({ Vertex: Corner, at, pixelOf, color: passes.shaded, draw: (pass: any) => pass.draw(3, 4) });
      return { screen, view, scene, drawn };`,
    use: twice('gpu.screen.fit(); gpu.view.update(0.016); gpu.scene.record(encoder, gpu.drawn);'),
  },
  {
    name: 'particles',
    kit: ['targets', 'cameras', 'passes', 'particles'],
    params,
    args,
    make: `${screen} ${view}
      const sparks = particles.create(root, view, { capacity: 4096, step: 1 / 60, blend: 'add', settings: { gravity: [0, -9, 0], drag: 0.8 } });
      const canvas = passes.create(root, screen, { hdr: passes.color }).pipe(view.inject());
      return { screen, view, sparks, canvas, drawn: canvas.add(sparks.drawing) };`,
    use: `gpu.sparks.burst({ count: 40, position: [0, 1, 0], scatter: 4, color: [4, 2, 0.5, 1], life: 0.8 });
      ${twice('gpu.screen.fit(); const pass = encoder.beginComputePass(); gpu.sparks.spawn(pass); gpu.sparks.step(pass); gpu.sparks.compact(pass, 0); pass.end(); gpu.canvas.record(encoder, gpu.drawn);')}`,
  },
  {
    name: 'trails',
    kit: ['targets', 'cameras', 'passes', 'trails'],
    params,
    args,
    make: `${screen} ${view}
      const wakes = trails.create(root, { capacity: 64, length: 48, settings: { width: 0.2 } });
      const canvas = passes.create(root, screen, { hdr: passes.color }).pipe(view.inject());
      return { screen, wakes, canvas, drawn: canvas.add(wakes.drawing) };`,
    use: twice('gpu.screen.fit(); gpu.canvas.record(encoder, gpu.drawn);'),
  },
  {
    name: 'lines',
    kit: ['targets', 'cameras', 'passes', 'lines'],
    params,
    args,
    make: `${screen} ${view}
      const paths = lines.create(root, { capacity: 2, length: 64 });
      const canvas = passes.create(root, screen, { hdr: passes.color }).pipe(view.inject());
      return { screen, paths, canvas, drawn: canvas.add(paths.drawing) };`,
    use: `gpu.paths.write(1, [-2, 0, 0, 2, 0, 0], { width: 0.05 }); ${twice('gpu.screen.fit(); gpu.canvas.record(encoder, gpu.drawn);')}`,
  },
  {
    name: 'lighting',
    kit: ['lighting', 'targets', 'cameras', 'passes', 'shading', 'materials'],
    module: `${triangle}
const lit = (corner: any) => { 'use gpu'; const brick = materials.glossy(d.vec3f(0.6, 0.2, 0.1), 0.4); return Seen({ color: d.vec4f(shading.shade(brick, shading.pointAt(corner.world, d.vec3f(0, 1, 0))), 1) }); };`,
    params,
    args,
    make: `${screen} ${view}
      const light = lighting.create(root, { settings: { sunDirection: [0.4, 1, 0.3], sunIntensity: 2 } });
      const scene = passes.create(root, screen, { hdr: passes.color, depth: passes.depth }).pipe(view.inject()).pipe(light.inject());
      return { screen, light, scene, drawn: scene.add({ Vertex: Corner, at, pixelOf: lit, color: passes.shaded, draw: (pass: any) => pass.draw(3) }) };`,
    use: twice('gpu.screen.fit(); gpu.scene.record(encoder, gpu.drawn);'),
  },
  {
    name: 'mesh pool + instances',
    kit: ['meshPool', 'instances', 'geometry', 'targets', 'cameras', 'passes', 'lighting'],
    params,
    args,
    make: `${screen} ${view}
      const pool = meshPool.create(root, { capacity: 16 });
      const light = lighting.create(root, {});
      const box = pool.add(geometry.meshes.roundedBox());
      const scene = passes.create(root, screen, { hdr: passes.color, depth: passes.depth }).pipe(view.inject()).beneath(light.inject());
      const things = instances.create(root, pool, { capacity: 256 });
      return { screen, things, box, scene, drawn: scene.add(things.renderer()) };`,
    use: `gpu.things.add(gpu.box, { position: [0, 0.5, 0] }); ${twice('gpu.screen.fit(); gpu.things.flush(); gpu.scene.record(encoder, gpu.drawn);')}`,
  },
  {
    name: 'environment',
    kit: ['environment', 'lighting', 'frames'],
    make: `const sky = environment.create(root, { settings: { blur: 0.1 } });
      const light = lighting.create(root, { shading: { ambient: sky.ambient } });
      const daylight = sky.add(tgpu.fn(environment.daylight).pipe(light.inject()));
      return { sky, daylight, loop: frames.create(root, (frame: any) => sky.bake(frame, daylight)) };`,
    use: `gpu.loop.run(0);`,
  },
  {
    name: 'profiler',
    kit: ['profiler', 'frames'],
    make: `const gpu = profiler.create(root); const shadow = gpu.timer('shadow');
      return { shadow, loop: frames.create(root, (frame: any) => { const pass = frame.encoder.beginComputePass({ timestampWrites: shadow.writes() }); pass.end(); gpu.capture(frame); }) };`,
    use: `gpu.loop.run(0); return gpu.shadow.ms;`,
  },
];
