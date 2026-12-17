import { expect } from 'vitest';
import { d, tgpu, unstable_link, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';

it('discards the entire request when a target throws after flattening', () => {
  let fail = true;
  const linker = unstable_linker({
    unstable_target: {
      languageKey: 'wgsl',
      flatten(module, state) {
        const result = wgslTarget.flatten(module, state);
        if (fail) throw new Error('after printing');
        return result;
      },
    },
  });
  const a = tgpu.bindGroupLayout({ value: { uniform: d.f16 } });
  const b = tgpu.bindGroupLayout({ value: { uniform: d.f32 } });
  expect(() => linker.describe([a])).toThrow('after printing');
  expect(linker.records).toEqual([]);
  expect(linker.usedBindGroupLayouts).toEqual([]);
  expect(linker.header).toBe('');
  fail = false;
  expect(linker.describe([b]).entry?.name).toBe('value');
  expect(linker.describe([a]).entry?.name).toBe('value_1');
  expect(linker.usedBindGroupLayouts).toEqual([b, a]);
  expect(linker.header).toBe('enable f16;\n');
});

it('retains the identity of referenced records when the target emits only new declarations', () => {
  const linker = unstable_linker({ reservedNames: ['Point'] });
  const Point = d.struct({ x: d.f32 }).$name('Point');
  const fn = tgpu.fn([Point], d.f32)((p) => p.x);
  const first = linker.describe([d.arrayOf(Point, 4)]);
  expect(first.entry?.name).toBe('Point_1');
  const second = linker.describe([fn]);
  expect(second.fresh).toEqual([second.entry]);
  expect(second.entry?.deps[0]).toBe(first.entry);
  expect(linker.describe([fn]).fresh).toEqual([]);
  expect(linker.output([fn]).declarations).toEqual([first.entry, second.entry]);
});

it('projects template diagnostics separately even when the dependencies are identical', () => {
  const linker = unstable_linker();
  const helper = tgpu.fn([], d.f32)(() => 1);
  function describe(severity: string) {
    return linker.describe([], {
      template: `diagnostic(${severity}, derivative_uniformity); helper`,
      externals: { helper },
    });
  }
  const a = describe('off');
  const b = describe('error');
  expect(a.roots).toEqual(b.roots);
  expect(linker.output(a.roots).code).toMatch(/^diagnostic\(off, derivative_uniformity\);\n\nfn/);
  expect(linker.output(b.roots).code).toMatch(/^diagnostic\(error, derivative_uniformity\);\n\nfn/);
  expect(linker.output([...a.roots]).code).not.toContain('diagnostic');
});

it('keeps auto-enables with the declarations that need them', () => {
  const linker = unstable_linker();
  const a = d.struct({ half: d.f16 });
  const b = d.struct({ full: d.f32 });
  linker.describe([a, b]);
  expect(linker.output([a]).code).toContain('enable f16;');
  expect(linker.output([b]).code).not.toContain('enable f16;');
});

it('checks diagnostic conflicts when separately requested declarations meet in one output', () => {
  const linker = unstable_linker();
  const a = tgpu['~unstable'].declare('diagnostic(off, derivative_uniformity);');
  const b = tgpu['~unstable'].declare('diagnostic(error, derivative_uniformity);');
  linker.describe([a]);
  linker.describe([b]);
  expect(() => linker.output([a, b])).toThrow(/derivative_uniformity/);
});

it('keeps the target preamble when projecting an already printed record', () => {
  const linker = unstable_linker({
    unstable_target: {
      languageKey: 'example',
      flatten(module, state) {
        const result = wgslTarget.flatten(module, state);
        return { ...result, directives: ['#version 1'] };
      },
    },
  });
  const point = d.struct({ x: d.f32 });
  const first = linker.describe([point]);
  expect(linker.describe([point]).fresh).toEqual([]);
  expect(linker.output(first.roots).code).toMatch(/^#version 1\n\nstruct/);
});

it('keeps the vertex stage first even when the fragment sorts before it', ({ root }) => {
  const vertex = tgpu.vertexFn({ out: { position: d.builtin.position } })(() => ({
    position: d.vec4f(),
  }));
  const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => d.vec4f());
  const pipeline = root.createRenderPipeline({
    vertex,
    fragment,
    targets: { format: 'rgba8unorm' },
  });
  const linked = unstable_link([pipeline]);
  expect(linked.entryPoints.map(({ stage }) => stage)).toEqual(['vertex', 'fragment']);
  expect(linked.entryPoints.map(({ record }) => record)).toEqual(linked.rootsOf(pipeline));
});
