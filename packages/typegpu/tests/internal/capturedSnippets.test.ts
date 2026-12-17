import { describe, expect } from 'vitest';
import { tgpu, d } from 'typegpu';
import { CAPTURE, captureSnippets, it } from 'typegpu-testing-utility';
import * as ir from '../../src/wgsir/index.ts';
import { describeValue } from '../../src/tgsl/gen/describe.ts';
import { typeName } from '../../src/tgsl/gen/typeName.ts';
import { originOf } from '../../src/tgsl/gen/facts.ts';
import { mayHaveSideEffects } from '../../src/tgsl/gen/sideEffects.ts';

/** The captured expressions are IR nodes: the type at index 1, a literal's value at index 2 */
const captured = (fn: Parameters<typeof captureSnippets>[0]) =>
  captureSnippets(fn) as readonly ir.ExprNode[];

/** What a v1 snippet carried, read from the node */
const facts = (node: ir.ExprNode) => ({
  dataType: typeName(node[1]),
  origin: originOf(undefined, node),
  possibleSideEffects: mayHaveSideEffects(node),
  value: describeValue(node),
});

describe('CAPTURE', () => {
  it('is a no-op in regular resolves', () => {
    const fn = tgpu.fn([d.u32])((x) => {
      'use gpu';
      const a = CAPTURE(1 + 2);
      const b = CAPTURE(a + 1);
      const c = CAPTURE(x);
      const d = CAPTURE(CAPTURE(1));
    });

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1(x: u32) {
        const a = 3;
        let b = i32(a) + 1i;
        let c = x;
        const d = 1;
      }"
    `);
  });

  it('allows snippet extraction', () => {
    const fn = tgpu.fn([d.u32])((x) => {
      'use gpu';
      const a = CAPTURE(1 + 2);
      const b = CAPTURE(a + 1);
      const c = CAPTURE(x);
      const d = CAPTURE(CAPTURE(1) + (c + x));
    });

    expect(captured(fn).map(facts)).toMatchInlineSnapshot(`
      [
        {
          "dataType": "abstractInt",
          "origin": "constant",
          "possibleSideEffects": false,
          "value": "3",
        },
        {
          "dataType": "i32",
          "origin": "runtime",
          "possibleSideEffects": false,
          "value": "i32(a) + 1i",
        },
        {
          "dataType": "u32",
          "origin": "argument",
          "possibleSideEffects": false,
          "value": "x",
        },
        {
          "dataType": "abstractInt",
          "origin": "constant",
          "possibleSideEffects": false,
          "value": "1",
        },
        {
          "dataType": "u32",
          "origin": "runtime",
          "possibleSideEffects": false,
          "value": "1u + (c + x)",
        },
      ]
    `);
  });

  it('recaptures when called a second time', () => {
    let count = 0;
    const lazy = tgpu.lazy(() => count++);
    const fn = () => {
      'use gpu';
      return CAPTURE(lazy.$);
    };

    expect(captured(fn)[0]?.[2]).toBe(0);
    expect(captured(fn)[0]?.[2]).toBe(1);
    expect(captured(fn)[0]?.[2]).toBe(2);
  });

  it('captures inner to outer', () => {
    const fn = () => {
      'use gpu';
      return CAPTURE(CAPTURE(1) + 2);
    };

    const nodes = captured(fn);
    expect(nodes[0]?.[2]).toBe(1);
    expect(nodes[1]?.[2]).toBe(3);
  });

  it('captures structs after casting', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const fn = tgpu.fn(
      [],
      Boid,
    )(() => {
      'use gpu';
      return CAPTURE({ pos: d.vec3f() });
    });

    expect(captured(fn)[0]?.[1]).toBe(ir.nodeOf(Boid));
  });

  it('captures before type casting', () => {
    const fn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      'use gpu';
      return CAPTURE(1.5);
    });

    expect(captured(fn)[0]?.[2]).toBe(1.5);
  });
});
