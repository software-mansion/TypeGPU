import { it } from 'typegpu-testing-utility';
import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';

describe('entry input aliases', () => {
  it('aliases an entry function input parameter with const', () => {
    const main = tgpu.vertexFn({
      in: { vi: d.builtin.vertexIndex, ii: d.builtin.instanceIndex },
      out: { pos: d.builtin.position },
    })((input) => {
      'use gpu';
      const alias = input;
      return { pos: d.vec4f(d.f32(alias.vi)) };
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct main_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn main(@builtin(vertex_index) vi: u32) -> main_Output {
        return main_Output(vec4f(f32(vi)));
      }"
    `);
  });

  it('supports chained const aliases of an entry function input', () => {
    const main = tgpu.vertexFn({
      in: { vi: d.builtin.vertexIndex, uv: d.vec2f },
      out: { pos: d.builtin.position },
    })((input) => {
      'use gpu';
      const alias1 = input;
      const alias2 = alias1;
      return { pos: d.vec4f(alias2.uv, d.f32(alias2.vi), 1) };
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct main_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn main(@builtin(vertex_index) vi: u32, @location(0) uv: vec2f) -> main_Output {
        return main_Output(vec4f(uv, f32(vi), 1f));
      }"
    `);
  });

  it('rejects assigning an entry function input to a let variable', () => {
    const main = tgpu.vertexFn({
      in: { vi: d.builtin.vertexIndex },
      out: { pos: d.builtin.position },
    })((input) => {
      'use gpu';
      let alias = input;
      return { pos: d.vec4f(d.f32(alias.vi)) };
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - vertexFn:main: 'let alias = input' is invalid, because entry function inputs cannot be assigned to 'let' variable declarations.
      -----
      - Try 'const alias = input' instead.
      -----]
    `);
  });
});
