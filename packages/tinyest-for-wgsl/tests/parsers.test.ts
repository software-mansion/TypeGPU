import type { ClassDeclaration, ClassProperty, Expression } from '@babel/types';
import * as acorn from 'acorn';
import { describe, expect, it } from 'vitest';
import { NodeTypeCatalog } from 'tinyest';
import { transpileBabelFn, transpileFn } from 'tinyest-for-wgsl';
import { dualTest, parseBabel, parseRollup } from './helpers.ts';

describe('transpileBabelFn and transpileAcornFn', () => {
  it(
    'handles weird identifiers',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(
        p(`() => {
          const a = undefined;
          const b = Infinity;
          const c = NaN;
        }`),
      );

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,"a","undefined"],[13,"b","Infinity"],[13,"c","NaN"]]]"`,
      );
      // These are identifiers, so they should be in externals.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "undefined" => "undefined",
          "Infinity" => "Infinity",
          "NaN" => "NaN",
        }
      `);
    }),
  );

  it(
    'parses null',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(
        p(`() => {
          const a = null;
        }`),
      );

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[[13,"a",[106]]]]"`);
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'fails when the input is not a function',
    dualTest((p, transpileFn) => {
      expect(() => transpileFn(p('1 + 2'))).toThrow();
    }),
  );

  it(
    'parses an empty arrow function',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(p('() => {}'));

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[]]"`);
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'parses an empty named function',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(p('function example() {}'));

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[]]"`);
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'gathers external names',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(p('(a, b) => a + b - c'));

      expect(params).toStrictEqual(['a', 'b']);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[10,[1,[1,"a","+","b"],"-","c"]]]]"`,
      );
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "c" => "c",
        }
      `);
    }),
  );

  it(
    'supports default parameter values',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(p('(a, b = 2, c = e) => a + b + c'));

      expect(params).toStrictEqual([
        'a',
        [NodeTypeCatalog.assignmentPattern, 'b', [5, '2']],
        [NodeTypeCatalog.assignmentPattern, 'c', 'e'],
      ]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[10,[1,[1,"a","+","b"],"+","c"]]]]"`,
      );
      // 'e' is external, even though it only appears in a default value.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "e" => "e",
        }
      `);
    }),
  );

  it(
    'does not treat params referenced in default values as external names',
    dualTest((p, transpileFn) => {
      const { params, externalNames } = transpileFn(p('(a, b = a) => a + b'));

      expect(params).toStrictEqual(['a', [NodeTypeCatalog.assignmentPattern, 'b', 'a']]);
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);

      const destructured = transpileFn(p('({ a, b: alias }, c = alias + b) => a + c'));
      expect(destructured.params).toStrictEqual([
        [
          NodeTypeCatalog.objectPattern,
          [
            ['a', 'a'],
            ['b', 'alias'],
          ],
        ],
        [NodeTypeCatalog.assignmentPattern, 'c', [1, 'alias', '+', 'b']],
      ]);
      expect(destructured.externalNames).toStrictEqual(new Map([['b', 'b']]));
    }),
  );

  it(
    'treats later params referenced in default values as external names',
    dualTest((p, transpileFn) => {
      const { params, externalNames } = transpileFn(p('(a = b, b = 1) => a + b'));

      expect(params).toStrictEqual([
        [NodeTypeCatalog.assignmentPattern, 'a', 'b'],
        [NodeTypeCatalog.assignmentPattern, 'b', [5, '1']],
      ]);
      // Just like in JS, 'b' isn't in scope yet when the default value of 'a' is evaluated.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "b" => "b",
        }
      `);
    }),
  );

  it(
    'respects local declarations when gathering external names',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(
        p(`() => {
        const a = 0;
        c = a + 2;
      }`),
      );

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,"a",[5,"0"]],[2,"c","=",[1,"a","+",[5,"2"]]]]]"`,
      );
      // Only 'c' is external, as 'a' is declared in the same scope.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "c" => "c",
        }
      `);
    }),
  );

  it(
    'respects outer scope when gathering external names',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(
        p(`() => {
        const a = 0;
        {
          c = a + 2;
        }
      }`),
      );

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,"a",[5,"0"]],[0,[[2,"c","=",[1,"a","+",[5,"2"]]]]]]]"`,
      );
      // Only 'c' is external, as 'a' is declared in the outer scope.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "c" => "c",
        }
      `);
    }),
  );

  it(
    'treats the object as a possible external value when accessing a member',
    dualTest((p, transpileFn) => {
      const { params, body, externalNames } = transpileFn(p('() => external.outside.prop'));

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[[10,"external.outside.prop"]]]"`);
      // Only 'external' is external.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "external.outside.prop" => "external.outside.prop",
        }
      `);
    }),
  );

  it(
    'handles destructured args',
    dualTest((p, transpileFn) => {
      const { params, externalNames } = transpileFn(
        p(`({ pos, a: b }) => {
          const x = pos.x;
        }`),
      );

      expect(params).toStrictEqual([
        [
          NodeTypeCatalog.objectPattern,
          [
            ['pos', 'pos'],
            ['a', 'b'],
          ],
        ],
      ]);

      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'handles mixed type parameters',
    dualTest((p, transpileFn) => {
      const { params, externalNames } = transpileFn(
        p(`(y, { pos, a: b }, {c, d}) => {
          const x = pos.x;
        }`),
      );

      expect(params).toStrictEqual([
        'y',
        [
          NodeTypeCatalog.objectPattern,
          [
            ['pos', 'pos'],
            ['a', 'b'],
          ],
        ],
        [
          NodeTypeCatalog.objectPattern,
          [
            ['c', 'c'],
            ['d', 'd'],
          ],
        ],
      ]);

      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it('handles TSNonNullExpression', () => {
    const { body } = transpileBabelFn(parseBabel('() => x!.y'));

    expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[[10,[7,"x","y"]]]]"`);
  });

  it(
    'defines a new scope for variables defined in the head of a `for` loop',
    dualTest((p, transpileFn) => {
      const { externalNames } = transpileFn(
        p(`() => {
          let value = 0;
          for (let a = 0; a < 0; a++) {
            value += a;
          }
          value += a; // refers to an external 'a'
          return value;
      }`),
      );

      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "a" => "a",
        }
      `);
    }),
  );

  it(
    'defines a new scope for the iterator in a `for ... of` loop',
    dualTest((p, transpileFn) => {
      const { externalNames } = transpileFn(
        p(`() => {
          let value = 0;
          for (const a of [1, 2, 3]) {
            value += a;
          }
          value += a; // refers to an external 'a'
          return value;
      }`),
      );

      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "a" => "a",
        }
      `);
    }),
  );

  it(
    'handles complex external trees',
    dualTest((p, transpileFn) => {
      const { externalNames, body } = transpileFn(
        p(`() => {
          const a = ext.p;

          const b = ext.q.a;
          const c = ext.q.b;

          const d = ext.r.a;
          const e = ext.r;

          const f = ext.s;
          const g = ext.s.a;

          const h = ext.t.fn().x;
          const i = ext.t.comp['computed'].x;
          const j = ext.t;

          const k = (ext).u;

          const l = ext;
        }`),
      );

      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "ext.p" => "ext.p",
          "ext.q.a" => "ext.q.a",
          "ext.q.b" => "ext.q.b",
          "ext.r.a" => "ext.r.a",
          "ext.r" => "ext.r",
          "ext.s" => "ext.s",
          "ext.s.a" => "ext.s.a",
          "ext.t.fn" => "ext.t.fn",
          "ext.t.comp" => "ext.t.comp",
          "ext.t" => "ext.t",
          "ext.u" => "ext.u",
          "ext" => "ext",
        }
      `);

      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,"a","ext.p"],[13,"b","ext.q.a"],[13,"c","ext.q.b"],[13,"d","ext.r.a"],[13,"e","ext.r"],[13,"f","ext.s"],[13,"g","ext.s.a"],[13,"h",[7,[6,"ext.t.fn",[]],"x"]],[13,"i",[7,[8,"ext.t.comp",[103,"computed"]],"x"]],[13,"j","ext.t"],[13,"k","ext.u"],[13,"l","ext"]]]"`,
      );
    }),
  );

  it(
    'does not duplicate externals',
    dualTest((p, transpileFn) => {
      const { externalNames } = transpileFn(
        p(`() => {
          const a = ext;
          const b = ext;
        }`),
      );

      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "ext" => "ext",
        }
      `);
    }),
  );

  it(
    'does not prune externals when they reappear',
    dualTest((p, transpileFn) => {
      const { externalNames, body } = transpileFn(
        p(`() => {
          const a = ext.value;
          const b = ext.config.multiplier;
          const c = ext.config.zero;
          const d = ext.config.multiplier;
        };`),
      );

      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "ext.value" => "ext.value",
          "ext.config.multiplier" => "ext.config.multiplier",
          "ext.config.zero" => "ext.config.zero",
        }
      `);

      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,"a","ext.value"],[13,"b","ext.config.multiplier"],[13,"c","ext.config.zero"],[13,"d","ext.config.multiplier"]]]"`,
      );
    }),
  );

  it(
    'handles private property access',
    dualTest((p, transpileFn) => {
      // `this.#v` is only valid inside a class body, so we parse a class and pluck out the arrow function.
      const tree = p(`
        class Foo {
          #v = 0;
          fn = () => {
            const k = this.#v;
          };
        }
      `) as ClassDeclaration | acorn.Program;
      const cls = (tree.type === 'Program' ? tree.body[0] : tree) as
        | ClassDeclaration
        | acorn.ClassDeclaration;
      const props = cls.body.body;
      const lastProp = props.at(-1) as ClassProperty | acorn.PropertyDefinition;
      const fn = lastProp.value as Expression | acorn.Expression;

      const { externalNames } = transpileFn(fn as Parameters<typeof transpileFn>[0]);

      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "this.#v" => "this.#v",
        }
      `);
    }),
  );

  it(
    'parses binary bigints',
    dualTest((p, transpileFn) => {
      const { body, externalNames } = transpileFn(p('() => 0b101n'));

      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[[10,[5,"5"]]]]"`);
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'parses identifier, string, numeric, and bigint object keys',
    dualTest((p, transpileFn) => {
      const { body, externalNames } = transpileFn(
        p(`() => ({
        identifier: 1,
        'string-key': 2,
        1: 3,
        2n: 4,
      })`),
      );

      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[10,[104,{"1":[5,"3"],"2":[5,"4"],"identifier":[5,"1"],"string-key":[5,"2"]}]]]]"`,
      );
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'rejects duplicate non-computed object keys',
    dualTest((p, transpileFn) => {
      expect(() =>
        transpileFn(
          p(`() => ({
            field: 1,
            field: 2,
          })`),
        ),
      ).toThrowErrorMatchingInlineSnapshot(`[Error: Duplicate object property key: 'field'.]`);
    }),
  );

  it(
    'parses computed object keys',
    dualTest((p, transpileFn) => {
      const { body, externalNames } = transpileFn(
        p(`() => ({
        [id]: 1,
        [getId()]: 2,
      })`),
      );

      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[10,[104,[["id",[5,"1"],true],[[6,"getId",[]],[5,"2"],true]]]]]]"`,
      );
      expect(externalNames).toMatchInlineSnapshot(`
      Map {
        "id" => "id",
        "getId" => "getId",
      }
    `);
    }),
  );

  it(
    'handles switch cases',
    dualTest((p) => {
      const { params, body, externalNames } = transpileFn(
        p(`() => {
          const a = 1;
          switch (a) {
            case 1:
              return 2;
            case "error":
            default:
              return 3;
            case 2: {
              const a = 2;
              return a;
            }
          }
        }`),
      );

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,"a",[5,"1"]],[19,"a",[[[5,"1"],[[10,[5,"2"]]]],[[103,"error"],[]],[null,[[10,[5,"3"]]]],[[5,"2"],[[0,[[13,"a",[5,"2"]],[10,"a"]]]]]]]]]"`,
      );
      expect(externalNames).toMatchInlineSnapshot(`Map {}`);
    }),
  );

  it(
    'pushes new scope for switch cases',
    dualTest((p) => {
      const { params, body, externalNames } = transpileFn(
        p(`() => {
          switch (1) {
            case 1:
              const v = 1;
              return v;
          }
          return v;
        }`),
      );

      expect(params).toStrictEqual([]);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[19,[5,"1"],[[[5,"1"],[[13,"v",[5,"1"]],[10,"v"]]]]],[10,"v"]]]"`,
      );
      // 'v' should be caught as an external.
      expect(externalNames).toMatchInlineSnapshot(`
        Map {
          "v" => "v",
        }
      `);
    }),
  );
  it(
    'parses destructured variable declarations',
    dualTest((parse, transpileFn) => {
      const { body, externalNames } = transpileFn(
        parse(`() => {
          const { x, position: pos } = source;
          return x + pos + position;
        }`),
      );

      expect(externalNames).toStrictEqual(
        new Map([
          ['source', 'source'],
          ['position', 'position'],
        ]),
      );
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[0,[[13,[108,[["x","x"],["position","pos"]]],"source"],[10,[1,[1,"x","+","pos"],"+","position"]]]]"`,
      );
    }),
  );

  it(
    'rejects unsupported destructuring patterns in parameters',
    dualTest((parse, transpileFn) => {
      expect(() => transpileFn(parse(`({ nested: { value } }) => {}`))).toThrow(
        'Only basic object destructuring is supported.',
      );
      expect(() => transpileFn(parse(`([value]) => {}`))).toThrow(
        'Unsupported function parameter type(s): ArrayPattern',
      );
    }),
  );

  it(
    'rejects unsupported object destructuring patterns',
    dualTest((parse, transpileFn) => {
      const patterns = [
        '{ nested: { value } }',
        '{ value = 1 }',
        '{ ...rest }',
        '{ [key]: value }',
        '{ "value": alias }',
      ];

      for (const pattern of patterns) {
        expect(() =>
          transpileFn(
            parse(`() => {
              const ${pattern} = source;
            }`),
          ),
        ).toThrow('Only basic object destructuring is supported.');
      }
    }),
  );

  it(
    'rejects array destructuring',
    dualTest((parse, transpileFn) => {
      expect(() =>
        transpileFn(
          parse(`() => {
            const [value] = source;
          }`),
        ),
      ).toThrow('Unsupported binding pattern: ArrayPattern');
    }),
  );

  it(
    'rejects object destructuring in loop headers',
    dualTest((parse, transpileFn) => {
      expect(() =>
        transpileFn(
          parse(`() => {
            for (const { value } = source; value < 10;) {}
          }`),
        ),
      ).toThrow('Object destructuring in for loop initializers is not supported.');

      expect(() =>
        transpileFn(
          parse(`() => {
            for (const { value } of source) {}
          }`),
        ),
      ).toThrow('Object destructuring in for...of loops is not supported.');

      expect(() =>
        transpileFn(
          parse(`() => {
            let value = 0;
            for ({ value } of source) {}
          }`),
        ),
      ).toThrow('Object destructuring in for...of loops is not supported.');
    }),
  );

  it(
    'rejects destructuring assignments',
    dualTest((parse, transpileFn) => {
      expect(() =>
        transpileFn(
          parse(`() => {
            let a = 0;
            ({ a } = source);
          }`),
        ),
      ).toThrow('Destructuring assignments are not supported.');
    }),
  );
});

describe('legacy transpileFn', () => {
  it('parsers object expression with identifier and literal keys', () => {
    const code = `() => ({
      identifier: 1,
      'string key': 2,
      3: 4,
      5n: 6,
    });`;

    const babelResult = transpileFn(parseBabel(code));
    expect(JSON.stringify(babelResult.body)).toMatchInlineSnapshot(
      `"[0,[[10,[104,{"3":[5,"4"],"5":[5,"6"],"identifier":[5,"1"],"string key":[5,"2"]}]]]]"`,
    );

    const acornResult = transpileFn(parseRollup(code));
    expect(JSON.stringify(acornResult.body)).toMatchInlineSnapshot(
      `"[0,[[10,[104,{"3":[5,"4"],"5":[5,"6"],"identifier":[5,"1"],"string key":[5,"2"]}]]]]"`,
    );
  });

  it('parses computed object properties', () => {
    const code = `() => ({
      [id]: 1,
      [getId()]: 2,
    });`;

    expect(JSON.stringify(transpileFn(parseBabel(code)).body)).toMatchInlineSnapshot(
      `"[0,[[10,[104,[["id",[5,"1"],true],[[6,"getId",[]],[5,"2"],true]]]]]]"`,
    );
    expect(JSON.stringify(transpileFn(parseRollup(code)).body)).toMatchInlineSnapshot(
      `"[0,[[10,[104,[["id",[5,"1"],true],[[6,"getId",[]],[5,"2"],true]]]]]]"`,
    );
  });

  it('rejects spread elements', () => {
    const code = `() => ({
      ...obj,
    });`;

    expect(() => transpileFn(parseBabel(code))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Spread elements are not supported in TGSL.]`,
    );
    expect(() => transpileFn(parseRollup(code))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Spread elements are not supported in TGSL.]`,
    );
  });

  it('rejects object methods', () => {
    const code = `() => ({
      foo() {
        return 1;
      },
    });`;

    expect(() => transpileFn(parseBabel(code))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Object method elements are not supported in TGSL.]`,
    );
    expect(() => transpileFn(parseRollup(code))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Object method elements are not supported in TGSL.]`,
    );
  });
});
