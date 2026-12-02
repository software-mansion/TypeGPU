import { describe } from 'vitest';
import { ruleTester } from '../utils/ruleTester.ts';
import { noUnsupportedSyntax } from '../../src/rules/noUnsupportedSyntax.ts';

describe('noUnsupportedSyntax', () => {
  ruleTester.run('noUnsupportedSyntax', noUnsupportedSyntax, {
    valid: [
      "const fn = () => { 'use gpu'; const x = 1; }",
      "const fn = () => { 'use gpu'; const x = Struct({ prop: 1}); }",
      "const fn = () => { 'use gpu'; let x = 1; }",
      "const cls = new (class { #priv = 1; fn = () => { 'use gpu'; const a = this.#priv; } } )()",
      "const fn = () => { 'use gpu'; switch (x) { case 1: break; } }",
      "const fn = () => { 'use gpu'; const obj = { [key]: 1 }; }",
      "const fn = () => { 'use gpu'; const { a, b: renamed } = obj; }",
      "const fn = () => { 'use gpu'; let { a } = obj; }",
      "const fn = () => { 'use gpu'; switch (x) { case 1: const { a, b: renamed } = obj; return a + renamed; default: let { c } = obj; return c; } }",
      "const fn = ({ a, b: renamed }) => { 'use gpu'; }",
      "const fn = function({ a, b: renamed }) { 'use gpu'; }",
      "function fn({ a, b: renamed }) { 'use gpu'; }",
      'const fn = () => { const { nested: { a = 1, ...rest } } = obj; const [b] = arr; }',
    ],
    invalid: [
      {
        code: "const fn = () => { 'use gpu'; const nested = () => {}; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '() => {}', syntax: 'arrow function' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; let a = 0; a **= 1; a ??= 1; a &&= 1; a ||= 1; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'a **= 1', syntax: "assignment expression '**='" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'a ??= 1', syntax: "assignment expression '??='" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'a &&= 1', syntax: "assignment expression '&&='" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'a ||= 1', syntax: "assignment expression '||='" },
          },
        ],
      },
      {
        code: "const fn = (arg = 1) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'arg = 1', syntax: 'assignment pattern (default parameter)' },
          },
        ],
      },
      {
        code: "function fn(arg = 1) { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'arg = 1', syntax: 'assignment pattern (default parameter)' },
          },
        ],
      },
      {
        code: "const fn = function(arg = 1) { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'arg = 1', syntax: 'assignment pattern (default parameter)' },
          },
        ],
      },
      {
        code: "const fn = async () => { 'use gpu'; await foo(); }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'await foo()', syntax: 'await expression' },
          },
        ],
      },
      {
        code: "const fn = (i) => { 'use gpu'; return i == 2; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'i == 2', syntax: "binary operator '=='" },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; c in d; e instanceof Foo; return g != 0; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'c in d', syntax: "binary operator 'in'" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'e instanceof Foo', syntax: "binary operator 'instanceof'" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'g != 0', syntax: "binary operator '!='" },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; let a = external?.prop; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'external?.prop', syntax: 'chain expression' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; class Foo {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'class Foo {}', syntax: 'class declaration' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const Foo = class {}; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'class {}', syntax: 'class expression' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; do { } while (x); }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'do { } while (x);', syntax: 'do-while loop' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; for (const k in obj) { } }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'for (const k in obj) { }', syntax: 'for-in loop' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; function nested() {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'function nested() {}', syntax: 'function declaration' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const nested = function() {}; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'function() {}', syntax: 'function expression' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const obj = { foo() {} }; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '() {}', syntax: 'function expression' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const r = /abc/; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '/abc/', syntax: 'regular expression literal' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const x = a ?? b; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'a ?? b', syntax: 'nullish coalescing' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const x = new Foo(); }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'new Foo()', syntax: "'new' expression" },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; (a, b); }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'a, b', syntax: 'sequence expression (comma operator)' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const x = [...arr]; }",
        errors: [
          { messageId: 'unexpected', data: { snippet: '...arr', syntax: 'spread element' } },
        ],
      },
      {
        code: "const func = function() { 'use gpu'; const x = `hello`; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '`hello`', syntax: 'template literal' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const x = tag`hello`; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '`hello`', syntax: 'template literal' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; throw new Error('x'); }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: "throw new Error('x');", syntax: 'throw statement' },
          },
          {
            messageId: 'unexpected',
            data: { snippet: "new Error('x')", syntax: "'new' expression" },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; try { } catch(e) { } }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'try { } catch(e) { }', syntax: 'try-catch statement' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; ++x; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '++x', syntax: 'prefix update expression' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; var x = 1; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'var x = 1;', syntax: "'var' declaration" },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; let a = 1, b = 2; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: 'let a = 1, b = 2;',
              syntax: 'multiple variable declarations in one statement',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { nested: { a } } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a }',
              syntax: 'nested object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { a: { b: { c } = {} } } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ b: { c } = {} }',
              syntax: 'nested object destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ c } = {}',
              syntax: 'default value in destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { a: { b: { c } } = {} } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ b: { c } } = {}',
              syntax: 'default value in destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ b: { c } }',
              syntax: 'nested object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { a: { [key]: b, c = 1, d: [e], ...rest } } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ [key]: b, c = 1, d: [e], ...rest }',
              syntax: 'nested object destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '[key]: b',
              syntax: 'computed property in object destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: 'c = 1',
              syntax: 'default value in destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '[e]',
              syntax: 'array destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '...rest',
              syntax: 'rest element',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { a: [{ b: { c }, d: [e] }] } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[{ b: { c }, d: [e] }]',
              syntax: 'array destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ b: { c }, d: [e] }',
              syntax: 'nested object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { nested: [a = 1] } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a = 1]',
              syntax: 'array destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: 'a = 1',
              syntax: 'default value in destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { nested: [a] = [] } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a] = []',
              syntax: 'default value in destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a]',
              syntax: 'array destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { a = 1 } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: 'a = 1',
              syntax: 'default value in destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = ({ a } = fallback) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a } = fallback',
              syntax: 'assignment pattern (default parameter)',
            },
          },
        ],
      },
      {
        code: "const fn = ({ nested: { a } } = fallback) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ nested: { a } } = fallback',
              syntax: 'assignment pattern (default parameter)',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a }',
              syntax: 'nested object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = ([a] = []) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a] = []',
              syntax: 'assignment pattern (default parameter)',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a]',
              syntax: 'array destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { ...rest } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '...rest',
              syntax: 'rest element',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { [key]: a } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[key]: a',
              syntax: 'computed property in object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const { 'a-b': a, 0: b } = obj; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: "'a-b': a",
              syntax: 'non-identifier property key in object destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '0: b',
              syntax: 'non-identifier property key in object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; for (const { value } = source; value < 10;) {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ value }',
              syntax: 'object destructuring in for loop initializer',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; for (const { value } of source) {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ value }',
              syntax: 'object destructuring in for...of loop',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; let a = 0; for ({ a } of source) {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a }',
              syntax: 'object destructuring in for...of loop',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; for (const { a } in obj) {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: 'for (const { a } in obj) {}',
              syntax: 'for-in loop',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; try {} catch ({ a }) {} }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: 'try {} catch ({ a }) {}',
              syntax: 'try-catch statement',
            },
          },
        ],
      },
      {
        code: "const fn = ([a]) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a]',
              syntax: 'array destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; let a = 0; ({ a, b: target.x } = obj); }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a, b: target.x }',
              syntax: 'destructuring assignment',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; let a = 0; return ({ nested: { a } } = obj); }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ nested: { a } }',
              syntax: 'destructuring assignment',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a }',
              syntax: 'nested object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = function(...args) { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '...args',
              syntax: 'rest parameter',
            },
          },
        ],
      },
      {
        code: "const fn = (...{ a: { b }, ...rest }) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '...{ a: { b }, ...rest }',
              syntax: 'rest parameter',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a: { b }, ...rest }',
              syntax: 'nested object destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = (...[a, { b = 1 }]) => { 'use gpu'; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '...[a, { b = 1 }]',
              syntax: 'rest parameter',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '[a, { b = 1 }]',
              syntax: 'array destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ b = 1 }',
              syntax: 'nested object destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: 'b = 1',
              syntax: 'default value in destructuring',
            },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const [a] = arr; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '[a]', syntax: 'array destructuring' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const [a = 1, [b] = [], ...rest] = arr; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '[a = 1, [b] = [], ...rest]', syntax: 'array destructuring' },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'a = 1', syntax: 'default value in destructuring' },
          },
          {
            messageId: 'unexpected',
            data: { snippet: '[b] = []', syntax: 'default value in destructuring' },
          },
          {
            messageId: 'unexpected',
            data: { snippet: '...rest', syntax: 'rest element' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; const [{ a: { b }, c = 1, [key]: d, ...rest }] = arr; }",
        errors: [
          {
            messageId: 'unexpected',
            data: {
              snippet: '[{ a: { b }, c = 1, [key]: d, ...rest }]',
              syntax: 'array destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: {
              snippet: '{ a: { b }, c = 1, [key]: d, ...rest }',
              syntax: 'nested object destructuring',
            },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'c = 1', syntax: 'default value in destructuring' },
          },
          {
            messageId: 'unexpected',
            data: { snippet: '[key]: d', syntax: 'computed property in object destructuring' },
          },
          {
            messageId: 'unexpected',
            data: { snippet: '...rest', syntax: 'rest element' },
          },
        ],
      },
      {
        code: "const fn = () => { 'use gpu'; +a; typeof b; void c; delete d; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: '+a', syntax: "unary operator '+'" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'typeof b', syntax: "unary operator 'typeof'" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'void c', syntax: "unary operator 'void'" },
          },
          {
            messageId: 'unexpected',
            data: { snippet: 'delete d', syntax: "unary operator 'delete'" },
          },
        ],
      },
      {
        code: "function* fn() { 'use gpu'; yield 1; }",
        errors: [
          {
            messageId: 'unexpected',
            data: { snippet: 'yield 1', syntax: 'yield expression' },
          },
        ],
      },
    ],
  });
});
