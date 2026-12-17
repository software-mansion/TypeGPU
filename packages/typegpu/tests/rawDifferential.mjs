// From the repo root: timeout 300 node packages/typegpu/tests/rawDifferential.mjs [count] [seed]
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const count = Number(process.argv[2] ?? 12000);
const seed = Number(process.argv[3] ?? 0x705ca1e);
const root = resolve(import.meta.dirname, '../../..');
const esbuild = createRequire(join(root, 'apps/treeshake-test/package.json'))('esbuild');
const dir = mkdtempSync(join(tmpdir(), 'typegpu-raw-'));

// Swap the original scanner and its callers as a unit. Nothing on the
// production path imports a second scanner or branches on a test flag.
async function generator(legacy) {
  const outfile = join(dir, legacy ? 'old.mjs' : 'new.mjs');
  if (legacy) {
    const archive = execFileSync(
      'git',
      [
        'archive',
        '5e8bcafb6a89067080a59ce24d4581aafb4269a5',
        'packages/typegpu/src',
        'packages/typegpu/package.json',
      ],
      { cwd: root, maxBuffer: 16 * 1024 * 1024 },
    );
    execFileSync('tar', ['-xf', '-'], { cwd: dir, input: archive });
  }
  await esbuild.build({
    entryPoints: [join(legacy ? dir : root, 'packages/typegpu/src/index.js')],
    nodePaths: [join(root, 'packages/typegpu/node_modules')],
    outfile,
    format: 'esm',
    bundle: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return import(pathToFileURL(outfile).href);
}

let state = seed;
function pick(...values) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return values[Math.floor((state / 2 ** 32) * values.length)];
}

// Build both the input and the intended text, independently of the lexer.
// Each production isolates one difference, with random trivia and identifiers.
function sample(i) {
  const key = pick('N', 'gain', 'ค่า', 'δ', '増', 'k_2');
  const param = pick('arg', 'z', 'π', '引数');
  const alias = pick('Pair', 'T', '型', '$T', 'Obj$1');
  const n = pick(1, 2, 7, 13, 21, 89);
  const gap = pick('', ' ', '\n ', '/* ) */', '// {\n', '/* /* ( */ ) */');
  const attr = pick('', '@location(0) ', '@interpolate(flat,first) ');
  const suffix = pick('', ' ', '\n', ' /* . */');
  const fn = 'test' + i;
  const struct = 'struct Real {\n  x: u32,\n}\n\n';
  const base = { [key]: n, ns: { inner: { [key]: n } } };
  const chain = 'ns.inner.' + key;
  const arg = param + ': u32';
  const header = '(' + attr + param + gap + ':u32,)->u32';
  function scalar(category, body, expected, input = header, name = param) {
    return {
      category,
      source: input + body,
      expected: `fn ${fn}(${name}: u32) -> u32 ${expected}`,
      run({ tgpu, d }) {
        return tgpu.resolve([tgpu.fn([d.u32], d.u32)(this.source).$name(fn).$uses(base)]);
      },
    };
  }
  switch (
    pick(
      'control',
      'typed',
      'compact',
      'comment',
      'member',
      'namespace',
      'parameter',
      'local',
      'struct local',
      'struct parameter',
      'mixed',
      'compound',
      'template',
      'directives',
      'reserve',
      'snippet',
      'loop',
      'partial',
      'minified',
      'nested constructor',
    )
  ) {
    case 'minified':
      return {
        category: 'minified',
        source: `fn ${fn}(${param}:i32) -> i32 { return ${param} - /* ${n} */ -${n}; }`,
        expected: `fn ${fn}(${param}:i32)->i32{return ${param}- -${n};}`,
        run({ tgpu }) {
          return tgpu.resolve({ template: this.source, externals: {}, unstable_minify: true });
        },
      };
    case 'control':
      return scalar(
        'control',
        `{return ${param}+${chain};${suffix}}`,
        `{return ${param}+${n};${suffix}}`,
      );
    case 'comment':
      return {
        ...scalar(
          'comment',
          `{ /* ${key} /* ${chain} */ */ return ${key}; // ${key}\n}`,
          `{ /* ${key} /* ${chain} */ */ return ${n}; // ${key}\n}`,
        ),
        legacy: `fn ${fn}(${arg}) -> u32 { /* ${n} /* ${n} */ */ return ${n}; // ${n}\n}`,
      };
    case 'parameter':
      return scalar(
        'parameter',
        `{return ${key}+${chain};}`,
        `{return ${key}+${n};}`,
        `(${attr}${key}${gap}:u32)`,
        key,
      );
    case 'local':
      return scalar(
        'local',
        `{{let ${key}=${key} + 0u; _=${key};} return ${key};}`,
        `{{let ${key}=${n} + 0u; _=${key};} return ${n};}`,
      );
    case 'loop':
      return scalar(
        'loop',
        `{for(var ${key}=0u;${key}<2u;${key}++){_=${key};}return ${key};}`,
        `{for(var ${key}=0u;${key}<2u;${key}++){_=${key};}return ${n};}`,
      );
    case 'namespace':
      return scalar('namespace', `{ return ns . inner${gap}. ${key}; }`, `{ return ${n}; }`);
    case 'nested constructor':
      return {
        category: 'nested constructor',
        source: `(${param}:u32) -> Pair {return outer;}`,
        expected: struct + `fn ${fn}(${arg}) -> Real {return Real${gap}(${param}+${n});}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          const snippet = tgpu['~unstable'].rawCodeSnippet;
          const inner = snippet(`Pair${gap}(${param}+${chain})`, T).$uses(base);
          const outer = snippet('inner', T).$uses({ inner });
          return tgpu.resolve([tgpu.fn([d.u32], T)(this.source).$name(fn).$uses({ outer })]);
        },
      };
    case 'snippet':
      return {
        category: 'control',
        source: `(P)->u32 D {return ${param}+${chain};}`,
        expected: `const helper=1u;\n\nfn ${fn}(${arg}) -> u32 {return ${param}+${n};}`,
        run({ tgpu, d }) {
          const u = tgpu['~unstable'];
          const P = u.rawCodeSnippet(attr + param + gap + ': u32', d.u32);
          return tgpu.resolve([
            tgpu
              .fn(
                [d.u32],
                d.u32,
              )(this.source)
              .$name(fn)
              .$uses({ ...base, P, D: u.declare('const helper=1u;') }),
          ]);
        },
      };
    case 'partial':
      return {
        category: 'partial',
        source: `(p,${param}${gap}:u32){return p.x+${chain};}`,
        expected: struct + `fn ${fn}(p: Real, ${arg}) -> u32 {return p.x+${n};}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          return tgpu.resolve([tgpu.fn([T, d.u32], d.u32)(this.source).$name(fn).$uses(base)]);
        },
      };
    case 'member': {
      const field = pick('Pair', 'x', 'δ');
      const body = `{return p. ${gap}${field}+${chain};}`;
      return {
        category: 'member',
        source: '(p:Point)' + body,
        expected: `struct Real {\n  ${field}: u32,\n}\n\nfn ${fn}(p: Real) -> u32 ${body.replace(chain, String(n))}`,
        run({ tgpu, d }) {
          const T = d.struct({ [field]: d.u32 }).$name('Real');
          return tgpu.resolve([
            tgpu
              .fn(
                [T],
                d.u32,
              )(this.source)
              .$name(fn)
              .$uses({ ...base, [field]: 4 }),
          ]);
        },
      };
    }
    case 'typed':
      return {
        category: 'control',
        source: `(p:${alias}) -> ${alias} {return ${alias}${gap}(p.x+${chain});}`,
        expected: struct + `fn ${fn}(p: Real) -> Real {return Real${gap}(p.x+${n});}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          return tgpu.resolve([tgpu.fn([T], T)(this.source).$name(fn).$uses(base)]);
        },
      };
    case 'compact':
      return {
        category: 'compact',
        source: `(${param})->${gap}${alias}{return ${alias}(${param}+${chain});}`,
        expected: struct + `fn ${fn}(${arg}) -> Real {return Real(${param}+${n});}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          return tgpu.resolve([tgpu.fn([d.u32], T)(this.source).$name(fn).$uses(base)]);
        },
      };
    case 'compound':
      return {
        category: 'compound',
        source: `(p:array<${gap}${alias},2>){return ${alias}(p[0].x+${chain});}`,
        expected: struct + `fn ${fn}(p: array<Real,2>) -> Real {return Real(p[0].x+${n});}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          return tgpu.resolve([
            tgpu
              .fn(
                [d.arrayOf(T, 2)],
                T,
              )(this.source)
              .$name(fn)
              .$uses(base),
          ]);
        },
      };
    case 'mixed': {
      const field = pick('x', 'Pair', 'δ');
      const body = `{ /* ${key} */ { let ${key}=p. ${field}; _=${key}; } return ${alias}${gap}(p.${field}+${chain}); }`;
      return {
        category: 'mixed',
        source: `(${attr}p:/* , */${alias})->${alias}${body}`,
        expected: `struct Real {\n  ${field}: u32,\n}\n\nfn ${fn}(p: Real) -> Real ${body.replace('return ' + alias, 'return Real').replace(chain, String(n))}`,
        run({ tgpu, d }) {
          const T = d.struct({ [field]: d.u32 }).$name('Real');
          return tgpu.resolve([tgpu.fn([T], T)(this.source).$name(fn).$uses(base)]);
        },
      };
    }
    case 'struct parameter': {
      const name = pick('Pair', '型', 'Thing');
      return {
        category: 'struct parameter',
        source: `(p:${name},${attr}${name}${gap}:u32){return ${name}+p.x+${chain};}`,
        expected: struct + `fn ${fn}(p: Real, ${name}: u32) -> u32 {return ${name}+p.x+${n};}`,
        legacy: struct + `fn ${fn}(p: Real, Real: u32) -> u32 {return Real+p.x+${n};}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          return tgpu.resolve([tgpu.fn([T, d.u32], d.u32)(this.source).$name(fn).$uses(base)]);
        },
      };
    }
    case 'struct local': {
      const shadow = pick('Pair', '型', 'Thing');
      const body = `{let ${shadow}=p.x;return ${shadow}+${chain};}`;
      return {
        category: 'struct local',
        legacy: struct + `fn ${fn}(p: Real) -> u32 {let Real=p.x;return Real+${n};}`,
        source: `(p:${shadow})${body}`,
        expected: struct + `fn ${fn}(p: Real) -> u32 ${body.replace(chain, String(n))}`,
        run({ tgpu, d }) {
          const T = d.struct({ x: d.u32 }).$name('Real');
          return tgpu.resolve([tgpu.fn([T], d.u32)(this.source).$name(fn).$uses(base)]);
        },
      };
    }
    case 'template':
      return {
        category: 'template',
        source: `fn ${fn}(${key}:u32)->u32{return ${key}+${chain};}\nconst zed=${key};`,
        expected: `fn ${fn}(${key}:u32)->u32{return ${key}+${n};}\nconst zed=${n};`,
        run({ tgpu }) {
          return tgpu.resolve({ externals: base, template: this.source });
        },
      };
    case 'reserve':
      return {
        category: 'reserve',
        source: `\nconst item=${n}u;\nfn ${fn}()->u32{return V+item;}`,
        expected: `const item_1: u32 = ${n}u;\nconst item=${n}u;\nfn ${fn}()->u32{return item_1+item;}`,
        run({ tgpu, d }) {
          return tgpu.resolve({
            externals: { V: tgpu.const(d.u32, n).$name('item') },
            template: this.source,
          });
        },
      };
    case 'directives': {
      const prefix =
        gap +
        pick(
          'enable f16;',
          'requires readonly_and_readwrite_storage_textures;',
          'diagnostic(off, derivative_uniformity);',
        );
      const declare = pick(true, false);
      return {
        category: 'directives',
        source: prefix + `fn ${fn}()->u32{return V;}`,
        expected:
          prefix +
          `\n\nconst real: u32 = ${n}u;` +
          (declare ? '\n\n' : '\n') +
          `fn ${fn}()->u32{return real;}`,
        run({ tgpu, d }) {
          const externals = { V: tgpu.const(d.u32, n).$name('real') };
          return declare
            ? tgpu.resolve([tgpu['~unstable'].declare(this.source).$uses(externals)])
            : tgpu.resolve({ externals, template: this.source });
        },
      };
    }
  }
}

function run(test, api) {
  try {
    return { code: test.run(api) };
  } catch (error) {
    return { error: String(error) };
  }
}

function validate(inputs) {
  const files = [];
  for (const [file, code] of inputs) {
    writeFileSync(join(dir, file), code);
    files.push(file);
  }
  const rejected = new Set();
  for (let i = 0; i < files.length; i += 256) {
    const result = spawnSync(
      'timeout',
      ['60', 'naga', '--bulk-validate', ...files.slice(i, i + 256)],
      { cwd: dir, encoding: 'utf8' },
    );
    if (result.status === 0) continue;
    const log = result.stdout + result.stderr;
    const failed = log.split('Validation failed for the following inputs:')[1]?.trim().split(/\s+/);
    if (!failed?.length || failed.some((f) => !inputs.has(f))) throw Error(log);
    for (const f of failed) rejected.add(f);
  }
  return rejected;
}

try {
  const before = await generator(true);
  before.warn.disable('external-omitted');
  const after = await generator(false);
  const cases = [];
  const files = new Map();
  for (let i = 0; i < count; i++) {
    const test = sample(i);
    const old = run(test, before);
    const current = run(test, after);
    for (const [label, output] of Object.entries({ old, current })) {
      if (output.code !== undefined) files.set(label + i + '.wgsl', output.code);
    }
    cases.push({ test, old, current });
  }
  const rejected = validate(files);
  const totals = {};
  let failures = 0;
  for (const [i, { test, old, current }] of cases.entries()) {
    let verdict;
    if (
      current.code !== test.expected ||
      rejected.has('current' + i + '.wgsl') ||
      (test.category === 'control' && old.code !== current.code) ||
      (old.code !== current.code &&
        old.code !== undefined &&
        !rejected.has('old' + i + '.wgsl') &&
        old.code !== test.legacy)
    ) {
      verdict = 'investigate';
      if (++failures <= 8) console.error({ i, test, old, current });
    } else if (old.code === current.code) verdict = 'same';
    else if (old.error) verdict = 'old threw';
    else if (rejected.has('old' + i + '.wgsl')) verdict = 'old invalid';
    else verdict = 'intended';
    const group = (totals[test.category] ??= {});
    group[verdict] = (group[verdict] ?? 0) + 1;
  }
  console.log(
    JSON.stringify(
      { seed, count, totals, failures, modules: files.size, rejected: rejected.size },
      null,
      2,
    ),
  );
  if (failures) process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
