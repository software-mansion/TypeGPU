import { describe, expect, it } from 'vitest';
import { generate } from '../gen.mjs';

describe('functions generator', () => {
  it('generates function definitions from wgsl', () => {
    const wgsl = `\
fn rotate(v: vec2f, angle: f32) -> vec2f {
    let pos = vec2(
        (v.x * cos(angle)) - (v.y * sin(angle)),
        (v.x * sin(angle)) + (v.y * cos(angle)),
    );
    return pos;
}`;

    expect(generate(wgsl)).toContain(`\
export const rotate = tgpu.fn([d.vec2f, d.f32], d.vec2f)(/* wgsl */ \`(v: vec2f, angle: f32) -> vec2f {
    let pos = vec2(
        (v.x * cos(angle)) - (v.y * sin(angle)),
        (v.x * sin(angle)) + (v.y * cos(angle)),
    );
    return pos;
}\`);`);
  });

  it('generates function with no arguments and return type', () => {
    const wgsl = `\
fn foo() {
    let x = vec3f();
}`;

    expect(generate(wgsl)).toContain(`\
export const foo = tgpu.fn([])(/* wgsl */ \`() {
    let x = vec3f();
}\`);`);
  });

  it('escapes characters that are special in template literals', () => {
    const wgsl = `\
fn half(x: f32) -> f32 {
  // uses the \`x\` argument, not \${x} or \\n
  return x * 0.5;
}`;

    expect(generate(wgsl)).toContain(`\
export const half = tgpu.fn([d.f32], d.f32)(/* wgsl */ \`(x: f32) -> f32 {
  // uses the \\\`x\\\` argument, not \\\${x} or \\\\n
  return x * 0.5;
}\`);`);
  });

  it('generated function body evaluates back to the original wgsl', () => {
    const body = String.raw`(x: f32) -> f32 {
  // \`x\` ${'$'}{x} \n \\ \`
  return x * 0.5;
}`;
    const output = generate(`fn half${body}`);
    const literal = output.match(/\/\* wgsl \*\/ (`[\s\S]*`)\);/)?.[1];

    expect(literal).toBeDefined();
    // oxlint-disable-next-line typescript-eslint/no-implied-eval -- evaluating the generated code is the point of this test
    expect(new Function(`return ${literal};`)()).toBe(body);
  });

  it('normalizes CRLF line endings to LF in the generated body', () => {
    const body = '(x: f32) -> f32 {\r\n  // `x` ${x} \\\r\n  return x * 0.5;\r\n}';
    const output = generate(`fn half${body}`);
    const literal = output.match(/\/\* wgsl \*\/ (`[\s\S]*`)\);/)?.[1];

    expect(literal).toBeDefined();
    // oxlint-disable-next-line typescript-eslint/no-implied-eval -- evaluating the generated code is the point of this test
    expect(new Function(`return ${literal};`)()).toBe(body.replaceAll('\r\n', '\n'));
  });

  it('adds tgpu import', () => {
    const wgsl = 'fn f() {}';
    expect(generate(wgsl)).toContain("import { tgpu } from 'typegpu';");
  });
});
