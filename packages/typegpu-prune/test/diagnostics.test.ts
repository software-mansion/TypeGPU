import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { transformPrecompile } from '../src/compiler/transform.ts';

// Doesn't need to exist, only its directory is used to resolve imports
const filename = fileURLToPath(new URL('./fixtures/inline.ts', import.meta.url));

const transform = (code: string) => transformPrecompile(code, filename);

describe('precompile() diagnostics', () => {
  it('rejects module-level values that are not constant literals', async () => {
    await expect(
      transform(`
        import { d } from 'typegpu';
        import { precompile } from '@typegpu/prune';
        const Params = d.struct({ a: d.f32 });
        export const gpu = precompile(() => ({ Params }));
      `),
    ).rejects.toThrow(
      /inline\.ts:5:48: .*'Params', a module-level value that isn't a constant literal/,
    );
  });

  it('copies module-level constant literals', async () => {
    const result = await transform(`
      import { d } from 'typegpu';
      import { precompile } from '@typegpu/prune';
      const COUNT = 16;
      export const gpu = precompile(() => ({ Data: d.arrayOf(d.f32, COUNT) }));
    `);
    expect(result?.code).toContain('__d.arrayOf(__d.f32, 16)');
  });

  it('rejects functions that are not inline', async () => {
    await expect(
      transform(`
        import { precompile } from '@typegpu/prune';
        const fn = () => ({});
        export const gpu = precompile(fn);
      `),
    ).rejects.toThrow(/takes an inline arrow function/);
  });

  it('rejects returning functions', async () => {
    await expect(
      transform(`
        import { precompile } from '@typegpu/prune';
        export const gpu = precompile(() => ({ fn: () => 1 }));
      `),
    ).rejects.toThrow(/result\.fn: functions can't be returned/);
  });

  it('rejects functions of one parameter that are not runtime-sized array schemas', async () => {
    await expect(
      transform(`
        import { d } from 'typegpu';
        import { precompile } from '@typegpu/prune';
        export const gpu = precompile(() => ({ fn: (n: number) => d.arrayOf(d.f32, 4) }));
      `),
    ).rejects.toThrow(/result\.fn: functions can't be returned/);
  });

  it('accepts runtime-sized array schemas', async () => {
    const result = await transform(`
      import { d } from 'typegpu';
      import { precompile } from '@typegpu/prune';
      export const gpu = precompile(() => ({ Data: d.arrayOf(d.f32), Packed: d.disarrayOf(d.vec3f) }));
    `);
    expect(result?.code).toContain('"Data": __d.arrayOf(__d.f32)');
    expect(result?.code).toContain('"Packed": __d.disarrayOf(__d.vec3f)');
  });

  it('rejects textures, which are created at runtime', async () => {
    await expect(
      transform(`
        import { precompile } from '@typegpu/prune';
        export const gpu = precompile((root) => ({
          texture: root.createTexture({ size: [4, 4], format: 'rgba8unorm' }),
        }));
      `),
    ).rejects.toThrow(/result\.texture: 'texture' can't be precompiled/);
  });

  it('rejects runtime values passed into the arrow', async () => {
    await expect(
      transform(`
        import { precompile } from '@typegpu/prune';
        export const gpu = precompile((root, rt: { format: GPUTextureFormat }) => ({ count: 1 }));
      `),
    ).rejects.toThrow(/inline\.ts:3:46: a precompile\(\) arrow only receives the root/);
  });

  it('stores the WGSL of variants that differ only in their descriptor once', async () => {
    const result = await transform(`
      import { tgpu, d } from 'typegpu';
      import { precompile } from '@typegpu/prune';
      export const gpu = precompile((root) => {
        const vertex = tgpu.vertexFn({ in: { idx: d.builtin.vertexIndex }, out: { pos: d.builtin.position } })(() => {
          'use gpu';
          return { pos: d.vec4f() };
        });
        const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
          'use gpu';
          return d.vec4f(1);
        });
        const render = (format: GPUTextureFormat) =>
          root.createRenderPipeline({ vertex, fragment, targets: { format } });
        return { bgra: render('bgra8unorm'), rgba: render('rgba8unorm') };
      });
    `);
    const code = result?.code ?? '';
    expect(code.match(/const shader\d+ =/g)).toHaveLength(1);
    expect(code).toContain('{"format":"bgra8unorm"}');
    expect(code).toContain('{"format":"rgba8unorm"}');
    expect(code).toContain('"bgra": renderPipeline0, "rgba": renderPipeline1');
  });

  it('leaves the preferred canvas format of targets without one to the runtime', async () => {
    const result = await transform(`
      import { tgpu, d } from 'typegpu';
      import { precompile } from '@typegpu/prune';
      export const gpu = precompile((root) => {
        const vertex = tgpu.vertexFn({ in: { idx: d.builtin.vertexIndex }, out: { pos: d.builtin.position } })(() => {
          'use gpu';
          return { pos: d.vec4f() };
        });
        const fragment = tgpu.fragmentFn({ out: { a: d.vec4f, b: d.vec4f } })(() => {
          'use gpu';
          return { a: d.vec4f(1), b: d.vec4f(1) };
        });
        return {
          render: root.createRenderPipeline({ vertex, fragment, targets: { b: { format: 'r8unorm' } } }),
        };
      });
    `);
    const code = result?.code ?? '';
    expect(code).toContain(
      '"targets": [{"key":"a","target":{}},{"key":"b","target":{"format":"r8unorm"}}]',
    );
    expect(code).not.toContain('__typegpu_prune_preferred_canvas_format__');
  });

  it('rejects reading the preferred canvas format in the arrow', async () => {
    await expect(
      transform(`
        import { precompile } from '@typegpu/prune';
        export const gpu = precompile(() => ({ format: navigator.gpu.getPreferredCanvasFormat() }));
      `),
    ).rejects.toThrow(/canvas format is only known at runtime/);
  });

  it('compiles console.log out of precompiled shaders', async () => {
    const result = await transform(`
      import { tgpu, d } from 'typegpu';
      import { precompile } from '@typegpu/prune';
      export const gpu = precompile((root) => {
        const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          console.log('hello', d.u32(1));
        });
        return { pipeline: root.createComputePipeline({ compute: main }) };
      });
    `);
    expect(result?.code).toContain('"@compute@workgroup_size(1)fn main(){;}"');
  });

  it('replaces the arrow, and drops imports only it used', async () => {
    const result = await transform(`
      import { tgpu, d } from 'typegpu';
      import { precompile } from '@typegpu/prune';
      export const gpu = precompile(() => ({ Data: d.struct({ a: d.f32 }) }), { features: ['shader-f16'] });
      export const root = await tgpu.init();
    `);
    expect(result?.code).toContain('import { tgpu } from "typegpu";');
    expect(result?.code).toMatch(
      /precompile\(\(root\) => \{[^]*\}, \{ features: \['shader-f16'\] \}\)/,
    );
  });

  it('leaves modules without precompile() calls alone', async () => {
    expect(await transform(`export { precompile } from '@typegpu/prune';`)).toBeUndefined();
  });
});
