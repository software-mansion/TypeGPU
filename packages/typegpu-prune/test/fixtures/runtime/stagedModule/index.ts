// @ts-nocheck -- small programs, whose types are beside the point
// How modules of `@typegpu/kit` are written: getters, caches, passes that hold several pipelines
import { d, readFromArrayBuffer, runtime, std, tgpu, writeToArrayBuffer } from 'typegpu';
import { init, precompile } from '@typegpu/prune';

const app = precompile((root) => {
  const out = {};
  // Named by hand below, as unplugin-typegpu names just what it can tell is of TypeGPU
  const shell = tgpu.computeFn;

  out.getters = runtime.staged((x) => {
    let n = 0;
    const own = {
      get n() {
        return n;
      },
      set n(value) {
        n = value * x;
      },
      add: () => ++n,
      [Symbol.for('kept')]: () => 'kept',
    };
    Object.defineProperty(own, 'twice', { enumerable: true, get: () => n * 2 });
    return own;
  });

  out.regexps = runtime.staged((text) => {
    const word = /\w+/g;
    return [
      /^a/.test('abc') ? 1 : 2,
      [...text.matchAll(word)].map(([it]) => it),
      /b+/i.exec(text)?.index,
    ];
  });

  out.cache = runtime.staged((key) => {
    const cache = new WeakMap();
    const of = (it) => {
      let kept = cache.get(it);
      if (!kept) {
        kept = { it };
        cache.set(it, kept);
      }
      return kept;
    };
    return { of, first: of(key) };
  });

  out.functionsInMaps = runtime.staged((x) => {
    const byName = new Map([['add', (n) => n + 1]]);
    byName.set('double', (n) => n * 2);
    const held = new Set();
    const free = () => held.delete(free);
    held.add(free);
    return [byName.get('double')(x), byName.get('add')(x), free(), held.size, byName.has('none')];
  });

  out.queries = runtime.staged((x) => {
    const list = [1, 2, 3, 4];
    const byKey = Object.fromEntries(['a', 'b'].map((key) => [key, () => key + x]));
    return [
      list.filter((n) => n % 2 === 0),
      list.find((n) => n > 2),
      list.findIndex((n) => n > 9),
      list.some((n) => n === x),
      byKey.b(),
      Object.hasOwn(byKey, 'c'),
      { ...(x > 100 && { big: true }), ...(false && { never: true }) },
    ];
  });

  out.sharedMemory = runtime.staged((x) => {
    const bytes = new ArrayBuffer(4);
    const floats = new Float32Array(bytes);
    const uints = new Uint32Array(bytes);
    const before = uints[0];
    floats[0] = x;
    return [before, uints[0]];
  });

  {
    const floats = new Float32Array(2);
    const uints = new Uint32Array(floats.buffer);
    out.sharedMemoryOutside = runtime.staged(() => uints[0]);
    out.isolated = runtime.staged(() => floats.length);
  }

  out.host = runtime.staged((x) => {
    const Row = d.struct({ a: d.f32, b: d.vec3f });
    const bytes = new ArrayBuffer(d.sizeOf(Row) * 2);
    writeToArrayBuffer(bytes, Row, { a: x, b: d.vec3f(x) });
    const list = new ArrayBuffer(16);
    writeToArrayBuffer(list, d.arrayOf(d.u32, 4), [x, x + 1], { startOffset: 4 });
    const { a, b } = readFromArrayBuffer(bytes, Row);
    return [a, [...b], [...new Uint32Array(list)]];
  });

  out.closures = runtime.staged((k) => {
    const factor = tgpu.accessor(d.f32, 1);
    const total = root.createMutable(d.f32);
    const inject = () => (cfg) => cfg.with(factor, () => 3);
    const pipeline = root.pipe(inject()).createComputePipeline({
      compute: shell({ workgroupSize: [1] })(() => {
        'use gpu';
        total.$ += factor.$;
      }).$name('main'),
    });
    pipeline.dispatchWorkgroups(k);
    return k;
  });

  out.buffers = runtime.staged((k) => {
    const Settings = d.struct({
      a: d.f32,
      b: d.vec3f,
      c: d.struct({ e: d.u32, f: d.u32 }),
      g: d.f32,
    });
    const settings = root.createUniform(Settings, { a: 1, b: d.vec3f(2), c: { e: 3, f: 4 }, g: 5 });
    settings.patch({ a: k });
    settings.patch({ b: d.vec3f(k), c: { e: k } });
    settings.patch({ a: 1, g: k });
    const from = root.createBuffer(d.arrayOf(d.u32, 4), [1, 2, 3, k]).$usage('storage');
    const to = root.createBuffer(d.arrayOf(d.u32, 4)).$usage('storage');
    to.copyFrom(from);
    const encoder = root.createCommandEncoder();
    from.clear(encoder);
    to.copyFrom(from, encoder);
    encoder.submit();
    return k;
  });

  out.computePass = runtime.staged((k) => {
    const layout = tgpu.bindGroupLayout({ v: { storage: d.u32, access: 'mutable' } });
    const groupOf = (n) => {
      const buffer = root.createBuffer(d.u32, n).$usage('storage');
      // Now, as otherwise each is made when it's first used
      root.unwrap(buffer);
      return root.createBindGroup(layout, { v: buffer });
    };
    const [first, second] = [groupOf(1), groupOf(2)];
    const add = root.createComputePipeline({
      compute: shell({ workgroupSize: [1] })(() => {
        'use gpu';
        layout.$.v += 1;
      }).$name('main'),
    });
    const args = root.createBuffer(d.arrayOf(d.u32, 6), [1, 1, 1, 2, 1, 1]).$usage('indirect');
    const encoder = root.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(add);
    pass.setBindGroup(first);
    pass.dispatchWorkgroups(k);
    pass.dispatchWorkgroups(k, 2);
    pass.setBindGroup(layout, second);
    pass.dispatchWorkgroupsIndirect(args, 12);
    // What was set on the pass goes before what the pipeline holds
    add.with(first).with(pass).dispatchWorkgroups(k, 1, 1);
    pass.end();
    encoder.submit();
    return k;
  });

  out.renderPass = runtime.staged((k) => {
    const corners = tgpu.vertexLayout(d.arrayOf(d.vec2f));
    const positions = root.createBuffer(d.arrayOf(d.vec2f, 3)).$usage('vertex');
    const indices = root.createBuffer(d.arrayOf(d.u16, 4), [0, 1, 2, 0]).$usage('index');
    const args = root.createBuffer(d.arrayOf(d.u32, 5), [3, 1, 0, 0, 0]).$usage('indirect');
    const target = root.createTexture({ size: [4, 4], format: 'rgba8unorm' }).$usage('render');
    const pipelineOf = (shade) =>
      root.createRenderPipeline({
        attribs: { pos: corners.attrib },
        vertex: ({ pos }) => {
          'use gpu';
          return { $position: d.vec4f(pos, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f(shade);
        },
        targets: { format: 'rgba8unorm' },
      });
    const [one, two] = [pipelineOf(0.25), pipelineOf(0.5)];
    const encoder = root.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: { view: target } });
    pass.setViewport(0, 0, 4, 4, 0, 1);
    pass.setVertexBuffer(corners, positions);
    pass.setPipeline(one);
    pass.draw(3, k);
    pass.setPipeline(two);
    pass.setStencilReference(k);
    pass.draw(3, k);
    pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndexed(3, k);
    pass.drawIndirect(args);
    pass.drawIndexedIndirect(args, 0);
    one.with(corners, positions).with(pass).draw(3, 1, 0, 0);
    pass.end();
    encoder.submit();
    return k;
  });

  out.stages = runtime.staged((k) => {
    const buffer = root.createBuffer(d.u32, 4).$usage('storage');
    const readonly = buffer.as('readonly');
    const mutable = buffer.as('mutable');
    const value = tgpu.accessor(d.u32, () =>
      std.getShaderStage() === 'compute' ? mutable : readonly,
    );
    const total = root.createMutable(d.u32);
    root
      .createComputePipeline({
        compute: shell({ workgroupSize: [1] })(() => {
          'use gpu';
          total.$ += value.$;
        }).$name('main'),
      })
      .dispatchWorkgroups(k);
    return k;
  });

  return out;
});

const gpu = app(await init());
const result = {};
{
  const own = gpu.getters(3);
  own.add();
  const before = [own.n, own.twice];
  own.n = 5;
  result.getters = [before, own.n, own.twice, own[Symbol.for('kept')](), Object.keys(own)];
}
result.regexps = [gpu.regexps('a bb'), gpu.regexps('Bee')];
{
  const [key, other] = [{}, {}];
  const { of, first } = gpu.cache(key);
  result.cache = [first === of(key), of(other) === of(other), of(other).it === other];
}
result.functionsInMaps = [gpu.functionsInMaps(1), gpu.functionsInMaps(5)];
result.queries = [gpu.queries(1), gpu.queries(200)];
result.sharedMemory = [gpu.sharedMemory(1), gpu.sharedMemory(2)];
result.sharedMemoryOutside = [gpu.sharedMemoryOutside()];
result.host = [gpu.host(1), gpu.host(7)];
for (const name of ['closures', 'buffers', 'computePass', 'renderPass', 'stages']) {
  result[name] = [gpu[name](1), gpu[name](2)];
}

globalThis.result = result;
