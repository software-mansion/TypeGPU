import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('F31 drops a destructured builtin used only on a pruned path and its enable', ({ root }) => {
  const enabled = tgpu.slot(false);
  const pipeline = root.createRenderPipeline({
    vertex: () => {
      'use gpu';
      return { $position: d.vec4f() };
    },
    fragment: ({ $position, $primitiveIndex }) => {
      'use gpu';
      if (enabled.$) return d.vec4f($primitiveIndex);
      return $position;
    },
    targets: { format: 'rgba8unorm' },
  });
  const code = tgpu.resolve([pipeline]);
  expect(code).toContain('@builtin(position)');
  expect(code).not.toContain('primitive_index');
});

it('F32 evaluates an auto-output read before a later field mutates it', ({ root }) => {
  const counter = tgpu.privateVar(d.f32);
  const bump = () => {
    'use gpu';
    counter.$ += 1;
    return counter.$;
  };
  const pipeline = root.createRenderPipeline({
    vertex: ({ $vertexIndex }) => {
      'use gpu';
      if ($vertexIndex === 0) return { $position: d.vec4f(), a: d.f32(), b: d.f32() };
      return { $position: d.vec4f(), b: counter.$, a: bump() };
    },
    fragment: ({ a, b }) => {
      'use gpu';
      return d.vec4f(a, b, 0, 1);
    },
    targets: { format: 'rgba8unorm' },
  });
  expect(tgpu.resolve([pipeline]).split('@vertex')[1]).toMatch(/\bcounter\b[\s\S]*bump\(\)/);
});

it('F33 rejects new fields that would invalidate an earlier output constructor', ({ root }) => {
  const pipeline = root.createRenderPipeline({
    vertex: ({ $vertexIndex }) => {
      'use gpu';
      if ($vertexIndex === 0) return { $position: d.vec4f() };
      return { $position: d.vec4f(), a: d.f32() };
    },
    fragment: () => {
      'use gpu';
      return d.vec4f();
    },
    targets: { format: 'rgba8unorm' },
  });
  expect(() => tgpu.resolve([pipeline])).toThrow(/return|property|member|field/i);
});

it('F34 accepts a varying whose key is inherited from Object.prototype', ({ root }) => {
  const pipeline = root.createRenderPipeline({
    vertex: () => {
      'use gpu';
      return { $position: d.vec4f(), toString: d.f32(1) };
    },
    fragment: () => {
      'use gpu';
      return d.vec4f();
    },
    targets: { format: 'rgba8unorm' },
  });
  expect(tgpu.resolve([pipeline])).toContain('toString: f32');
});

it('F35 rejects two live parameters with the same builtin', () => {
  const sink = tgpu.privateVar(d.u32);
  const compute = tgpu.computeFn({
    in: { x: d.builtin.localInvocationIndex, y: d.builtin.localInvocationIndex },
    workgroupSize: [1],
  })(({ x, y }) => {
    'use gpu';
    sink.$ = x + y;
  });
  expect(() => tgpu.resolve([compute])).toThrow(/builtin|local_invocation_index/i);
});

it('F36 requires a position builtin even for nonempty vertex output', () => {
  expect(() => {
    const vertex = tgpu.vertexFn({ out: { color: d.vec4f } })(() => {
      'use gpu';
      return { color: d.vec4f() };
    });
    tgpu.resolve([vertex]);
  }).toThrow(/position/i);
});

it('F37 rejects a zero workgroup dimension', () => {
  expect(() => {
    const fn = tgpu.computeFn({ workgroupSize: [0] })(() => {
      'use gpu';
    });
    tgpu.resolve([fn]);
  }).toThrow(/workgroup/i);
});

it('F38 rejects a fourth workgroup dimension instead of silently dropping it', () => {
  expect(() => {
    const fn = tgpu.computeFn({ workgroupSize: [1, 1, 1, 2] })(() => {
      'use gpu';
    });
    tgpu.resolve([fn]);
  }).toThrow(/workgroup/i);
});

it('F42 preserves a user varying key containing a dollar sign between stages', ({ root }) => {
  const pipeline = root.createRenderPipeline({
    vertex: () => {
      'use gpu';
      return { $position: d.vec4f(), my$key: d.f32(1) };
    },
    fragment: ({ my$key }) => {
      'use gpu';
      return d.vec4f(my$key);
    },
    targets: { format: 'rgba8unorm' },
  });
  expect(tgpu.resolve([pipeline]).match(/@location\(0\) \w+: f32/g)).toHaveLength(2);
});

it('F47 excludes a pruned vertex attribute from the pipeline buffer list', ({ root, device }) => {
  const live = tgpu.vertexLayout(d.arrayOf(d.vec2f));
  const dead = tgpu.vertexLayout(d.arrayOf(d.vec3f));
  const enabled = tgpu.slot(false);
  const pipeline = root.createRenderPipeline({
    attribs: { a: live.attrib, b: dead.attrib },
    vertex: ({ a, b }) => {
      'use gpu';
      if (enabled.$) return { $position: d.vec4f(b, 1) };
      return { $position: d.vec4f(a, 0, 1) };
    },
    fragment: () => {
      'use gpu';
      return d.vec4f();
    },
    targets: { format: 'rgba8unorm' },
  });
  root.unwrap(pipeline);
  expect(device.mock.createRenderPipeline).toHaveBeenCalledWith(
    expect.objectContaining({ vertex: expect.objectContaining({ buffers: [expect.anything()] }) }),
  );
});
