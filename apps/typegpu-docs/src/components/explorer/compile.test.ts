import { describe, expect, it } from 'vitest';
import { compile, evaluateSource } from './compile.ts';
import { typescriptSamples as samples } from './samples.ts';
import { tgpu } from 'typegpu';
import { WgslGenerator } from 'typegpu/~internal';
import { glOptions } from '@typegpu/gl';

// Storage bindings have no counterpart in the GLSL backend.
const wgslOnlySamples = new Set(['Particle update', 'Draw commands']);

describe('shader explorer', () => {
  for (const target of ['wgsl', 'glsl'] as const) {
    for (const [name, source] of Object.entries(samples)) {
      if (target === 'glsl' && wgslOnlySamples.has(name)) continue;
      it(`traces ${name} in ${target}`, () => {
        const result = compile(source, target);
        const plain =
          target === 'wgsl' ? new WgslGenerator() : glOptions().unstable_shaderGenerator;
        expect(result.code).toBe(
          tgpu.resolve(Object.values(evaluateSource(source)), { unstable_shaderGenerator: plain }),
        );
        expect(result.code.length).toBeGreaterThan(0);
        expect(result.nodes.some((node) => node.kind === 'expression')).toBe(true);
        expect(result.nodes.map((node) => node.step).toSorted((a, b) => a - b)).toEqual(
          result.nodes.map((_, index) => index + 1),
        );
        for (const node of result.nodes) {
          if (node.parent !== null) {
            expect(result.nodes[node.parent].step).toBeGreaterThan(node.step);
          }
        }
      });
    }
  }
  it('keeps nested function invocations and repeated identifiers distinct', () => {
    const result = compile(samples['Function calls'], 'wgsl');
    expect(result.nodes.filter((node) => node.kind === 'function').length).toBeGreaterThan(1);
    const repeated = result.nodes.filter(
      (node) => node.kind === 'expression' && node.label === 'p',
    );
    expect(repeated.length).toBeGreaterThan(1);
    expect(new Set(repeated.map((node) => node.id)).size).toBe(repeated.length);
  });
  it('resolves default exports and export aliases', () => {
    const result = compile(
      `import { d } from 'typegpu'; const A = d.struct({ x: d.f32 }); export { A as B }; export default d.struct({ y: d.u32 });`,
      'wgsl',
    );
    expect(result.exports).toEqual(['B', 'default']);
    expect(result.code).toContain('struct');
  });
  it('resolves imported companion functions', () => {
    const result = compile(
      `import { tgpu, d } from 'typegpu';
      import { sdDisk } from '@typegpu/sdf';
      export const disk = tgpu.fn([d.vec2f], d.f32)((p) => { 'use gpu'; return sdDisk(p, 1); });`,
      'wgsl',
    );
    expect(result.code).toContain('length');
    expect(result.nodes.filter((node) => node.kind === 'function').length).toBeGreaterThan(1);
  });

  for (const target of ['wgsl', 'glsl'] as const) {
    for (const [name, source] of Object.entries(samples)) {
      if (target === 'glsl' && wgslOnlySamples.has(name)) continue;
      it(`maps every node of ${name} back to its source in ${target}`, () => {
        const result = compile(source, target);
        const functions = result.nodes.filter((node) => node.kind === 'function');
        expect(result.functions.map((fn) => fn.id)).toEqual(functions.map((fn) => fn.id));
        for (const node of result.nodes) {
          expect(node.range, `${node.kind} ${node.label}`).toBeDefined();
        }
      });
    }
  }

  it('slices source ranges and finds externals', () => {
    const result = compile(samples['Vector math'], 'wgsl');
    const [fn] = result.functions;
    const text = (label: string) => {
      const node = result.nodes.find((entry) => entry.label === label && entry.range);
      return node?.range && fn.source.slice(...node.range);
    };
    expect(fn.source.startsWith('(uv) => {')).toBe(true);
    expect(text('std.sin')).toBe('std.sin');
    expect(text('call')).toBe('std.sin(uv.x * 6.28)');
    expect(new Set(result.nodes.flatMap((node) => node.external ?? []))).toEqual(
      new Set(['std.sin', 'd.vec3f']),
    );
  });

  it('records which externals still refer to a declaration', () => {
    const references = (name: keyof typeof samples) =>
      Object.fromEntries(
        compile(samples[name], 'wgsl')
          .nodes.filter((node) => node.external)
          .map((node) => [node.external, node.references ?? []]),
      );
    // Builtins and inlined constants leave nothing behind in the generated code.
    expect(references('Vector math')).toEqual({ 'std.sin': [], 'd.vec3f': [] });
    expect(references('Branch pruning')).toEqual({ inverted: [] });
    expect(references('Function calls')).toEqual({ square: ['square'] });
    expect(references('Particle update')).toEqual({
      layout: ['systemData'],
      updateParticle: ['updateParticle'],
      Particle: ['Particle'],
    });
  });

  it('keeps library functions out of the code trace', () => {
    const result = compile(
      `import { tgpu, d } from 'typegpu';
      import { sdDisk } from '@typegpu/sdf';
      export const disk = tgpu.fn([d.vec2f], d.f32)((p) => { 'use gpu'; return sdDisk(p, 1); });`,
      'wgsl',
    );
    expect(result.functions.map((fn) => fn.name)).toEqual(['disk']);
    expect(result.nodes.find((node) => node.external === 'sdDisk')).toBeDefined();
  });

  it('rejects mutable storage when targeting GLSL', () => {
    expect(() => compile(samples['Particle update'], 'glsl')).toThrow('mutable');
  });

  it('reports invalid source, missing exports, and unsupported imports', () => {
    expect(() => compile('export const =', 'wgsl')).toThrow();
    expect(() => compile('const x = 1;', 'wgsl')).toThrow('Export a TypeGPU');
    expect(() => compile(`import x from 'missing'; export default x;`, 'wgsl')).toThrow(
      'Unsupported import',
    );
  });
  it('describes structs used by snippets, with their memory layout', () => {
    const result = compile(samples['Particle update'], 'wgsl');
    const particle = result.structs.find((struct) => struct.name === 'Particle');
    const system = result.structs.find((struct) => struct.name === 'SystemData');
    expect(particle).toMatchObject({ size: 32, align: 16 });
    expect(
      particle?.fields.map(({ name, offset, size, padding }) => [name, offset, size, padding]),
    ).toEqual([
      ['position', 0, 12, 4],
      ['velocity', 16, 12, 4],
    ]);
    expect(system?.fields[0].type).toEqual(['array<', { struct: particle?.id }, ', 100>']);
    const data = result.nodes.find((node) => node.label === 'data' && node.type?.length);
    expect(data?.dataType).toMatch(/SystemData/);
    expect(result.nodes.some((node) => node.structRef === particle?.id)).toBe(true);
    expect(result.nodes.some((node) => node.possibleSideEffects === true)).toBe(true);
  });
  it('tells the iterations of unrolled loops apart', () => {
    const result = compile(samples['Draw commands'], 'wgsl');
    const loops = result.nodes.filter((node) => node.label === 'forOf');
    const bodies = (loop: (typeof loops)[number]) =>
      result.nodes.filter((node) => node.parent === loop.id && node.kind === 'block');
    const unrolled = loops.filter((loop) => bodies(loop).length > 1);
    // `shapeDistance` unrolls over both shapes; the draw loop stays a loop.
    expect(unrolled).toHaveLength(1);
    expect(loops.some((loop) => bodies(loop).length === 1)).toBe(true);
    for (const loop of unrolled) {
      expect(bodies(loop).map((body) => body.iterations?.at(-1))).toEqual([
        { loop: loop.id, index: 0 },
        { loop: loop.id, index: 1 },
      ]);
    }
    // Functions called from an iteration are traced on their own, outside the loop.
    for (const node of result.nodes) {
      if (node.kind === 'function') expect(node.iterations).toBeUndefined();
      const parent = node.parent === null ? undefined : result.nodes[node.parent];
      if (parent?.kind === 'function') expect(node.iterations).toBeUndefined();
    }
  });
  it('turns parameters into WGSL ones before generating the body', () => {
    const result = compile(samples['Draw commands'], 'wgsl');
    const fnSource = (node: (typeof result.nodes)[number]) =>
      result.functions.find((fn) => fn.id === node.fn)?.source.slice(...(node.range ?? [0, 0]));
    const params = result.nodes.filter((node) => node.kind === 'parameter');
    expect(params.map((node) => [fnSource(node), node.output]).slice(0, 3)).toEqual([
      ['{ uv }', '_arg_0: fragment_Input'],
      ['p: d.v2f', 'p: vec2f'],
      ['shape: Shape', 'shape: Shape'],
    ]);
    // Parameters settle before anything in the function's body.
    for (const param of params) {
      const body = result.nodes.filter(
        (node) => node.fn === param.fn && node.kind !== 'parameter' && node.id !== param.fn,
      );
      expect(body.every((node) => node.step > param.step)).toBe(true);
    }
  });
  it('quotes string constants, unlike generated code', () => {
    const result = compile(
      `import tgpu, { d } from 'typegpu';
      const target: string = 'wgsl';
      export const pick = tgpu.fn([d.f32], d.f32)((value) => {
        'use gpu';
        if (target === 'glsl') {
          return 1 - value;
        }
        return value;
      });`,
      'wgsl',
    );
    expect(result.nodes.find((node) => node.label === 'target')?.output).toBe('"wgsl"');
    const value = result.nodes.find((node) => node.kind === 'expression' && node.label === 'value');
    expect(value?.output).toBe('value');
  });
});
