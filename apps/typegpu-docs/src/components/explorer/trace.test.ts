/**
 * Guards the shader explorer against changes in how the package generates code. The explorer
 * hooks into the generators' internals (`_expression`, `_statement`, `_block`,
 * `functionDefinition`) and reads their output to show each step, so these tests check that the
 * trace still tells the same story as the code that comes out the other end, for every sample
 * and for fixtures that cover more of the language.
 */

import { describe, expect, it } from 'vitest';
import { compile } from './compile.ts';
import { innermost, locate, symbols } from './locate.ts';
import { loadHighlighter, tokenize } from './highlight.ts';
import { typescriptSamples as samples } from './samples.ts';
import type { Target, TraceNode, TraceResult } from './trace.ts';

/** Snippets that exercise more of the language than the samples do. */
const fixtures: Record<string, string> = {
  'Control flow': `import tgpu, { d, std } from 'typegpu';
export const steps = tgpu.fn([d.f32], d.f32)((value) => {
  'use gpu';
  let total = d.f32(0);
  let count = d.i32(0);
  while (count < 4) {
    count += 1;
    if (total > 10) {
      break;
    } else if (total < -10) {
      continue;
    } else {
      total += value * d.f32(count);
    }
  }
  for (let i = 0; i < 3; i++) {
    total -= std.abs(value);
  }
  return std.select(total, -total, total < 0);
});`,

  'Vectors and structs': `import tgpu, { d, std } from 'typegpu';
const Light = d.struct({ direction: d.vec3f, color: d.vec3f, power: d.f32 });
export const shade = tgpu.fn([d.vec3f, Light], d.vec4f)((normal, light) => {
  'use gpu';
  const facing = std.max(std.dot(normal, light.direction), 0);
  const lit = light.color.mul(facing * light.power);
  const mixed = d.vec3f(lit.x, lit.zy);
  const copy = Light({ direction: normal, color: mixed, power: 1 });
  return d.vec4f(copy.color.xyz, 1);
});`,

  'Mutable locals': `import tgpu, { d } from 'typegpu';
export const accumulate = tgpu.fn([d.u32], d.u32)((n) => {
  'use gpu';
  let kept = n * 2;
  let changed = n;
  changed += kept;
  const fixed = changed + 1;
  return fixed;
});`,

  'Arrays and unrolling': `import tgpu, { d, std } from 'typegpu';
const weights = [0.25, 0.5, 0.25];
export const blur = tgpu.fn([d.arrayOf(d.f32, 3)], d.f32)((samples) => {
  'use gpu';
  let sum = d.f32(0);
  for (const i of tgpu.unroll(std.range(weights.length))) {
    sum += samples[i] * weights[i];
  }
  const local = [d.f32(1), d.f32(2), d.f32(3)];
  return sum + local[1];
});`,

  'Comptime branches': `import tgpu, { d } from 'typegpu';
const quality = 'high' as 'high' | 'low';
const helper = tgpu.fn([d.f32], d.f32)((x) => {
  'use gpu';
  return x * x;
});
export const pick = tgpu.fn([d.f32], d.f32)((x) => {
  'use gpu';
  if (quality === 'high') {
    return helper(x) + helper(x * 0.5);
  }
  return x;
});`,
};

const cases = Object.entries({ ...samples, ...fixtures });
// Storage bindings have no counterpart in the GLSL backend.
const wgslOnly = new Set(['Particle update', 'Draw commands']);

/**
 * Code with whitespace collapsed and every way of declaring a variable spelled the same, since
 * the trace sees `let`/`var` as a placeholder that's only settled once the function is done.
 */
const normalize = (code: string) =>
  code
    .replace(/#VAR_\d+#/g, 'VAR')
    .replace(/\b(?:let|var|const)\b/g, 'VAR')
    .replace(/\s+/g, ' ')
    .trim();

/** What the explorer shows as compile-time values rather than code (see `CodeTrace`). */
const isComptime = (output: string) => /^\[(function .*|compile-time object)\]$/.test(output);
/** JS constants, which the generator inlines, folds, or prunes along with dead branches. */
const isConstant = (output: string) =>
  output.startsWith('"') || /^(?:true|false|-?\d[\d.e+-]*[fiuh]?)$/.test(output);

function trace(name: string, source: string, target: Target): TraceResult {
  try {
    return compile(source, target);
  } catch (error) {
    throw new Error(`Couldn't trace ${name} in ${target}`, { cause: error });
  }
}

describe('shader explorer trace', () => {
  for (const target of ['wgsl', 'glsl'] as const) {
    for (const [name, source] of cases) {
      if (target === 'glsl' && wgslOnly.has(name)) continue;

      describe(`${name} in ${target}`, () => {
        const result = trace(name, source, target);
        const code = normalize(result.code);
        const parentOf = (node: TraceNode) =>
          node.parent === null ? undefined : result.nodes[node.parent];

        it('only shows code that ends up in the shader', () => {
          const missing = result.nodes.filter((node) => {
            if (node.kind === 'parameter') return false;
            if (node.kind === 'expression' && (isComptime(node.output) || isConstant(node.output)))
              return false;
            // `for` headers drop the semicolon a statement would otherwise end with.
            const output = normalize(node.output).replace(/;$/, '');
            return !code.includes(output);
          });
          expect(missing.map((node) => `${node.kind} ${node.label}: ${node.output}`)).toEqual([]);
        });

        it('shows parameters as the generated function declares them', () => {
          const params = result.nodes.filter((node) => node.kind === 'parameter');
          for (const param of params) expect(code).toContain(normalize(param.output));
        });

        it('only uses placeholders the explorer knows how to show', () => {
          expect(result.code).not.toMatch(/#VAR_/);
          for (const node of result.nodes) {
            for (const [token] of node.output.matchAll(/#[^#\s]*#/g)) {
              expect(token).toMatch(/^#VAR_\d+#$/);
            }
          }
        });

        it('traces every user function, statement, and expression', () => {
          const kinds = new Set(result.nodes.map((node) => node.kind));
          expect(kinds).toEqual(
            new Set(['function', 'parameter', 'block', 'statement', 'expression']),
          );
          for (const fn of result.functions) {
            const within = result.nodes.filter((node) => node.fn === fn.id && node.id !== fn.id);
            expect(
              within.some((node) => node.kind === 'statement'),
              fn.name,
            ).toBe(true);
            expect(
              within.some((node) => node.kind === 'expression'),
              fn.name,
            ).toBe(true);
          }
        });

        it('nests nodes inside the source of their parents', () => {
          for (const node of result.nodes) {
            const parent = parentOf(node);
            if (!parent?.range || !node.range || parent.fn !== node.fn) continue;
            expect(node.range[0]).toBeGreaterThanOrEqual(parent.range[0]);
            expect(node.range[1]).toBeLessThanOrEqual(parent.range[1]);
          }
        });

        it('gives every node a single, non-empty piece of source', () => {
          for (const node of result.nodes) {
            const fn = result.functions.find((entry) => entry.id === node.fn);
            expect(fn, `${node.kind} ${node.label}`).toBeDefined();
            const text = fn?.source.slice(...(node.range ?? [0, 0])) ?? '';
            expect(text.trim().length, `${node.kind} ${node.label}`).toBeGreaterThan(0);
          }
        });

        it('describes the type of everything that became code', () => {
          for (const node of result.nodes) {
            if (node.kind !== 'expression' || isComptime(node.output)) continue;
            if (isConstant(node.output)) continue;
            expect(node.dataType, `${node.label}: ${node.output}`).toBeTruthy();
          }
        });
      });
    }
  }

  it('settles variable declarations into let or var', () => {
    const result = compile(fixtures['Mutable locals'], 'wgsl');
    const declarations = result.nodes.filter(
      (node) => node.kind === 'statement' && /#VAR_\d+#/.test(node.output),
    );
    // Only known once the function is done: `kept` is never written to, `changed` is.
    expect(declarations.length).toBeGreaterThan(0);
    expect(result.code).toMatch(/let kept/);
    expect(result.code).toMatch(/var changed/);
  });

  it('unrolls loops over compile-time ranges, one body per iteration', () => {
    const result = compile(fixtures['Arrays and unrolling'], 'wgsl');
    const loop = result.nodes.find((node) => node.label === 'forOf');
    const bodies = result.nodes.filter((node) => node.parent === loop?.id && node.kind === 'block');
    expect(bodies.map((body) => body.iterations?.at(-1)?.index)).toEqual([0, 1, 2]);
  });

  it('gives every step something to show', () => {
    // E.g. the generator wraps an `else if` in a block of its own, with no source to point at.
    for (const [name, source] of cases) {
      const result = compile(source, 'wgsl');
      const unlocated = result.nodes.filter((node) => !node.range);
      expect(unlocated.map((node) => `${name}: ${node.kind} ${node.label}`)).toEqual([]);
    }
  });

  it('spells parameters the way each language does', () => {
    const params = (target: Target) =>
      compile(samples['Function calls'], target)
        .nodes.filter((node) => node.kind === 'parameter')
        .map((node) => node.output);
    expect(params('wgsl')).toEqual(['p: vec2f', 'x: f32']);
    expect(params('glsl')).toEqual(['vec2 p', 'float x']);
  });

  it('prunes compile-time branches, keeping their conditions as constants', () => {
    const result = compile(fixtures['Comptime branches'], 'wgsl');
    const condition = result.nodes.find(
      (node) => node.kind === 'expression' && node.label === 'binaryExpr' && node.output === 'true',
    );
    expect(condition).toBeDefined();
    expect(result.functions.map((fn) => fn.name).toSorted()).toEqual(['helper', 'pick']);
  });

  describe('finished code', () => {
    for (const target of ['wgsl', 'glsl'] as const) {
      for (const [name, source] of cases) {
        if (target === 'glsl' && wgslOnly.has(name)) continue;

        it(`lays the trace of ${name} over its ${target} code`, () => {
          const result = trace(name, source, target);
          for (const fn of result.functions) {
            const code = result.nodes[fn.id].output;
            const spans = locate(result.nodes, fn.id);
            const placed = new Map(spans.map((span) => [span.id, span]));
            for (const span of spans) {
              const node = result.nodes[span.id];
              const text = code.slice(span.start, span.end);
              const bare = (code: string) => normalize(code).replace(/;$/, '');
              expect(bare(text), node.label).toBe(bare(node.output));
              const parent = node.parent === null ? undefined : placed.get(node.parent);
              if (parent) {
                expect(span.start).toBeGreaterThanOrEqual(parent.start);
                expect(span.end).toBeLessThanOrEqual(parent.end);
              }
            }
            // Parameters are always declared as they were traced.
            for (const node of result.nodes) {
              if (node.kind === 'parameter' && node.parent === fn.id) {
                expect(placed.has(node.id), node.output).toBe(true);
              }
            }
          }
        });
      }
    }

    /** The type shown when hovering `text`, the `nth` time it appears in the function's code. */
    const typeAt = (name: string, fnName: string, text: string, nth = 0) => {
      const result = compile(cases.find(([key]) => key === name)?.[1] ?? '', 'wgsl');
      const fn = result.functions.find((entry) => entry.name === fnName);
      if (!fn) throw new Error(`No function ${fnName}`);
      const code = result.nodes[fn.id].output;
      let index = -1;
      for (let count = 0; count <= nth; count++) index = code.indexOf(text, index + 1);
      const owner = innermost(locate(result.nodes, fn.id), code.length)[index];
      return result.nodes[owner]?.dataType;
    };

    it('tells the types of what was generated', () => {
      expect(typeAt('Function calls', 'distanceSquared', 'p.x')).toBe('vec2f');
      expect(typeAt('Function calls', 'distanceSquared', 'square(')).toBe('f32');
      expect(typeAt('Vector math', 'shade', 'uv.x')).toBe('vec2f');
      expect(typeAt('Vector math', 'shade', '(wave * 0.5f)')).toBe('f32');
      expect(typeAt('Vectors and structs', 'shade', 'light.direction')).toBe('Light');
    });

    /** The types hovering each parameter and variable shows, by name. */
    const typesIn = (name: string, fnName: string, target: Target = 'wgsl') => {
      const result = compile(cases.find(([key]) => key === name)?.[1] ?? '', target);
      const fn = result.functions.find((entry) => entry.name === fnName);
      if (!fn) throw new Error(`No function ${fnName}`);
      return Object.fromEntries(
        [...symbols(result.nodes, fn.id).values()].map(({ name: symbol, id }) => [
          symbol,
          result.nodes[id].dataType,
        ]),
      );
    };

    it('knows the types of parameters and variables', () => {
      expect(typesIn('Vector math', 'shade')).toEqual({
        uv: 'vec2f',
        wave: 'f32',
        intensity: 'f32',
      });
      expect(typesIn('Loop', 'accumulate')).toMatchObject({ value: 'f32', total: 'f32', i: 'i32' });
      expect(typesIn('Particle update', 'updateParticle')).toMatchObject({
        particle: 'Particle',
        newVelocity: 'vec3f',
      });
      expect(typesIn('Control flow', 'steps')).toMatchObject({
        value: 'f32',
        total: 'f32',
        count: 'i32',
      });
      expect(typesIn('Mutable locals', 'accumulate')).toMatchObject({
        n: 'u32',
        kept: 'u32',
        changed: 'u32',
        fixed: 'u32',
      });
      expect(typesIn('Vector math', 'shade', 'glsl')).toMatchObject({ uv: 'vec2f', wave: 'f32' });
    });

    it('finds every parameter and variable it names in the code', () => {
      for (const target of ['wgsl', 'glsl'] as const) {
        for (const [name, source] of cases) {
          if (target === 'glsl' && wgslOnly.has(name)) continue;
          const result = trace(name, source, target);
          for (const fn of result.functions) {
            const code = result.nodes[fn.id].output;
            const known = symbols(result.nodes, fn.id);
            for (const param of result.nodes) {
              if (param.kind === 'parameter' && param.parent === fn.id) {
                expect(known.get(param.label)?.id, `${name} ${param.label}`).toBe(param.id);
              }
            }
            for (const { name: symbol, id } of known.values()) {
              expect(code, `${name} ${symbol}`).toMatch(new RegExp(`(?<![\\w.])${symbol}\\b`));
              expect(result.nodes[id].dataType, `${name} ${symbol}`).toBeTruthy();
            }
          }
        }
      }
    });

    it('highlights both languages, keeping every character', async () => {
      const highlighter = await loadHighlighter();
      for (const target of ['wgsl', 'glsl'] as const) {
        const result = compile(samples['Function calls'], target);
        const code = result.nodes[result.functions[0].id].output;
        const lines = tokenize(highlighter, code, target);
        expect(lines.map((line) => line.map((token) => token.content).join(''))).toEqual(
          code.split('\n'),
        );
        expect(lines.flat().some((token) => token.color?.includes('keyword'))).toBe(true);
      }
    });
  });
});
