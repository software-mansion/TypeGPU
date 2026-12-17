import { expect, it } from 'vitest';
import { d } from 'typegpu';
import { diagnosticKind, enableKind } from '../../src/wgsir/index.ts';
import { rawSource } from '../../src/core/resolve/rawSource.ts';

it('keeps shell type references and attribute expressions independent of generated names', () => {
  // A header binds the shell's struct only where it spells the struct's own name
  const T = d.struct({ x: d.u32 }).$name('Alias');
  const source = rawSource(
    '(@location(N) p: Alias)->@location(1)Alias{return Alias(p.x);}',
    { N: 0 },
    { argTypes: [T], returnType: T },
  );
  const ref = expect.objectContaining({ path: ['Alias'], externals: { Alias: T } });
  expect(source.language).toBe('wgsl');
  expect(source.header?.args[0]).toMatchObject({
    identifier: 'p',
    attributes: [['@', 'location', '(', expect.objectContaining({ path: ['N'] }), ')']],
    type: [ref],
  });
  expect(source.header?.ret).toMatchObject({
    attributes: [['@', 'location', '(', '1', ')']],
    type: [ref],
  });
  expect(source.parts).toEqual(['{return ', ref, '(p.x);}']);
});

it('collects module names, including forward references, without evaluating getters', () => {
  const text =
    'alias A=S; struct S { x:u32, } var<private> v:A; override n=1u; const k=n; fn f(p:A){let b=S(k);v=b;}';
  const raw = rawSource(text, {
    get S(): never {
      throw Error('shadowed');
    },
    x: 3,
    p: 2,
    b: 5,
  });
  expect([...raw.declared]).toEqual(['A', 'S', 'v', 'n', 'k', 'f']);
  expect(raw.parts.filter((part) => typeof part === 'string').join('')).toBe(text);
});

it('only recognizes complete leading directives in WGSL', () => {
  const code = '// enable f16;\nenable /* ; */ f16,; diagnostic(warning, vendor.rule,); fn f(){}';
  expect(rawSource(code, {}).directives).toEqual([
    [enableKind, 'f16'],
    [diagnosticKind, 'warning', 'vendor.rule'],
  ]);
  expect(rawSource(code, {}, undefined, 'glsl')).toMatchObject({
    language: 'glsl',
    directives: [],
    parts: [code],
  });
  for (const input of [
    'enable = 1;',
    'enable foo bar;',
    'requires ;',
    'diagnostic(unknown, rule);',
    'const x=1; enable f16;',
  ]) {
    expect(rawSource(input, {}).directives).toEqual([]);
  }
});
