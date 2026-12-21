import { describe, expect, test } from 'vitest';
import { babelTransform, rollupTransform } from './transform.ts';

describe('"use gpu" is preserved after transform', () => {
  const code = `\
    const fn1 = () => {
      'use gpu';
    };

    const fn2 = () => {
      'use gpu';
      'worklet';
    };

    const fn3 = () => {
      'worklet';
      'use gpu';
    };

    console.log(fn1, fn2, fn3);
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const fn1 = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = () => {
        'use gpu';
      }, {
        v: 2,
        name: "fn1",
        ast: {
          params: [],
          body: [0, []]
        },
        externals: {}
      }) && $.f)({});
      const fn2 = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = () => {
        'use gpu';
        'worklet';
      }, {
        v: 2,
        name: "fn2",
        ast: {
          params: [],
          body: [0, []]
        },
        externals: {}
      }) && $.f)({});
      const fn3 = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = () => {
        'worklet';
        'use gpu';
      }, {
        v: 2,
        name: "fn3",
        ast: {
          params: [],
          body: [0, []]
        },
        externals: {}
      }) && $.f)({});
      console.log(fn1, fn2, fn3);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const fn1 = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (() => {
            'use gpu';
          }), {
          v: 2,
          name: "fn1",
          ast: {"params":[],"body":[0,[]]},
          externals: {}
        }) && $.f)({}));

          const fn2 = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (() => {
            'use gpu';
            'worklet';
          }), {
          v: 2,
          name: "fn2",
          ast: {"params":[],"body":[0,[]]},
          externals: {}
        }) && $.f)({}));

          const fn3 = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (() => {
            'worklet';
            'use gpu';
          }), {
          v: 2,
          name: "fn3",
          ast: {"params":[],"body":[0,[]]},
          externals: {}
        }) && $.f)({}));

          console.log(fn1, fn2, fn3);
      "
    `);
  });
});

describe('double transformation', () => {
  const code = `\
    const fn = () => {
      'use gpu';
    };

    console.log(fn);
  `;

  test('babel', () => {
    const once = babelTransform(code) ?? '';
    const twice = babelTransform(once) ?? '';

    expect(twice).toMatchInlineSnapshot(`
      "const fn = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = () => {
        'use gpu';
      }, {
        v: 2,
        name: "fn",
        ast: {
          params: [],
          body: [0, []]
        },
        externals: {}
      }) && $.f)({});
      console.log(fn);"
    `);
  });

  test('rollup', async () => {
    const once = await rollupTransform(code);
    const twice = await rollupTransform(once);

    expect(twice).toMatchInlineSnapshot(`
      "const fn = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (() => {
            'use gpu';
          }), {
          v: 2,
          name: "fn",
          ast: {"params":[],"body":[0,[]]},
          externals: {}
        }) && $.f)({}));

          console.log(fn);
      "
    `);
  });
});

describe('"use gpu" marked arrow function, assigned to a const', () => {
  const code = `\
    /** ADD */
    // another comment
    const addGPU = (a, b) => {
      'use gpu';
      return a + b;
    };

    const addCPU = (a, b) => {
      return a + b;
    };

    console.log(addGPU, addCPU);
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
      // another comment
      const addGPU = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "addGPU",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      const addCPU = (a, b) => {
        return a + b;
      };
      console.log(addGPU, addCPU);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
          // another comment
          const addGPU = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "addGPU",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

          const addCPU = (a, b) => {
            return a + b;
          };

          console.log(addGPU, addCPU);
      "
    `);
  });
});

describe('marked arrow functions passed to shells', () => {
  const code = `\
    import { tgpu } from 'typegpu';

    const shell = tgpu.fn([]);

    shell((a, b) => {
      'use gpu';
      return a + b;
    })

    shell((a, b) => {
      return a + b;
    })
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';
      const shell = tgpu.fn([]);
      shell(/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: undefined,
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({}));
      shell((a, b) => {
        return a + b;
      });"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';

      const shell = tgpu.fn([]);

          shell((/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({})));

          shell((a, b) => {
            return a + b;
          });
      "
    `);
  });
});

describe('marked anonymous function expressions passed to shells', () => {
  const code = `\
    import { tgpu } from 'typegpu';

    const shell = tgpu.fn([]);

    shell(function(a, b){
      'use gpu';
      return a + b;
    })

    shell(function(a, b) {
      return a + b;
    })
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';
      const shell = tgpu.fn([]);
      shell(/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function (a, b) {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: undefined,
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({}));
      shell(function (a, b) {
        return a + b;
      });"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';

      const shell = tgpu.fn([]);

          shell((/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function(a, b){
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({})));

          shell(function(a, b) {
            return a + b;
          });
      "
    `);
  });
});

describe('marked named function expressions passed to shells', () => {
  const code = `\
    import { tgpu } from 'typegpu';

    const shell = tgpu.fn([]);

    shell(function addGPU(a, b){
      'use gpu';
      return a + b;
    })

    shell(function addCPU(a, b) {
      return a + b;
    })
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';
      const shell = tgpu.fn([]);
      shell(/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function addGPU(a, b) {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "addGPU",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({}));
      shell(function addCPU(a, b) {
        return a + b;
      });"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';

      const shell = tgpu.fn([]);

          shell((/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function addGPU(a, b){
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "addGPU",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({})));

          shell(function addCPU(a, b) {
            return a + b;
          });
      "
    `);
  });
});

describe('reassigned marked function statements', () => {
  const code = `\
    function shader() {
      'use gpu';
      return 1;
    }

    shader = () => 2;

    console.log(shader());
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "let shader = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function shader() {
        'use gpu';

        return 1;
      }, {
        v: 2,
        name: "shader",
        ast: {
          params: [],
          body: [0, [[10, [5, "1"]]]]
        },
        externals: {}
      }) && $.f)({});
      shader = () => 2;
      console.log(shader());"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "let shader = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function shader() {
            'use gpu';
            return 1;
          }), {
          v: 2,
          name: "shader",
          ast: {"params":[],"body":[0,[[10,[5,"1"]]]]},
          externals: {}
        }) && $.f)({}));



          shader = () => 2;

          console.log(shader());
      "
    `);
  });
});

describe('marked function statements', () => {
  const code = `
    /** ADD */
    function addGPU(a, b) {
      'use gpu';
      // hello there
      return a + b;
    }


    function addCPU(a, b) {
      return a + b;
    }

    console.log(addGPU(1, 2), addCPU(2, 4));
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
      let addGPU = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function addGPU(a, b) {
        'use gpu';

        // hello there
        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "addGPU",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      function addCPU(a, b) {
        return a + b;
      }
      console.log(addGPU(1, 2), addCPU(2, 4));"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
          let addGPU = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function addGPU(a, b) {
            'use gpu';
            // hello there
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "addGPU",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));




          function addCPU(a, b) {
            return a + b;
          }

          console.log(addGPU(1, 2), addCPU(2, 4));
      "
    `);
  });
});

describe('marked object methods', () => {
  const code = `\
    const obj = {
      /** MOD */
      mod: (a, b) => {
        'use gpu';
        return a % b;
      }
    }

    /** PRIME */
    const isPrime = (n) => {
      'use gpu';
      if (n <= 1) {
        return false;
      }

      for (let i = 2; i < n; i++) {
        if (obj.mod(n, i) === 0) {
          return false;
        }
      }
      return true;
    }

    console.log(obj, isPrime);
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const obj = {
        /** MOD */
        mod: /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
          'use gpu';

          return __tsover_mod(a, b);
        }, {
          v: 2,
          name: "mod",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, "a", "%", "b"]]]]
          },
          externals: {}
        }) && $.f)({})
      };

      /** PRIME */
      const isPrime = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = n => {
        'use gpu';

        if (n <= 1) {
          return false;
        }
        for (let i = 2; i < n; i++) {
          if (obj.mod(n, i) === 0) {
            return false;
          }
        }
        return true;
      }, {
        v: 2,
        name: "isPrime",
        ast: {
          params: [{
            type: "i",
            name: "n"
          }],
          body: [0, [[11, [1, "n", "<=", [5, "1"]], [0, [[10, false]]]], [14, [12, "i", [5, "2"]], [1, "i", "<", "n"], [102, "++", "i"], [0, [[11, [1, [6, "obj.mod", ["n", "i"]], "===", [5, "0"]], [0, [[10, false]]]]]]], [10, true]]]
        },
        externals: {
          "obj.mod": () => obj.mod
        }
      }) && $.f)({});
      console.log(obj, isPrime);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const obj = {
            /** MOD */
            mod: (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
              'use gpu';
              return __tsover_mod(a, b);
            }), {
          v: 2,
          name: "mod",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","%","b"]]]]},
          externals: {}
        }) && $.f)({}))
          };

          /** PRIME */
          const isPrime = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((n) => {
            'use gpu';
            if (n <= 1) {
              return false;
            }

            for (let i = 2; i < n; i++) {
              if (obj.mod(n, i) === 0) {
                return false;
              }
            }
            return true;
          }), {
          v: 2,
          name: "isPrime",
          ast: {"params":[{"type":"i","name":"n"}],"body":[0,[[11,[1,"n","<=",[5,"1"]],[0,[[10,false]]]],[14,[12,"i",[5,"2"]],[1,"i","<","n"],[102,"++","i"],[0,[[11,[1,[6,"obj.mod",["n","i"]],"===",[5,"0"]],[0,[[10,false]]]]]]],[10,true]]]},
          externals: {"obj.mod":() => obj.mod}
        }) && $.f)({}));

          console.log(obj, isPrime);
      "
    `);
  });
});

describe('marked object shorthand methods', () => {
  const code = `\
    const alive = (i) => {
      'use gpu';
      return i > 0;
    };

    const key = 'mod';

    const obj = {
      /** ALIVE */
      alive(i) {
        'use gpu';
        return alive(i);
      },

      [key](a, b) {
        'use gpu';
        return a % b;
      },
    };

    console.log(obj);
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const alive = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = i => {
        'use gpu';

        return i > 0;
      }, {
        v: 2,
        name: "alive",
        ast: {
          params: [{
            type: "i",
            name: "i"
          }],
          body: [0, [[10, [1, "i", ">", [5, "0"]]]]]
        },
        externals: {}
      }) && $.f)({});
      const key = 'mod';
      const obj = {
        /** ALIVE */
        alive: /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function (i) {
          'use gpu';

          return alive(i);
        }, {
          v: 2,
          name: "alive",
          ast: {
            params: [{
              type: "i",
              name: "i"
            }],
            body: [0, [[10, [6, "alive", ["i"]]]]]
          },
          externals: {
            "alive": () => alive
          }
        }) && $.f)({}),
        [key]: /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function (a, b) {
          'use gpu';

          return __tsover_mod(a, b);
        }, {
          v: 2,
          name: undefined,
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, "a", "%", "b"]]]]
          },
          externals: {}
        }) && $.f)({})
      };
      console.log(obj);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const alive = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((i) => {
            'use gpu';
            return i > 0;
          }), {
          v: 2,
          name: "alive",
          ast: {"params":[{"type":"i","name":"i"}],"body":[0,[[10,[1,"i",">",[5,"0"]]]]]},
          externals: {}
        }) && $.f)({}));

          const key = 'mod';

          const obj = {
            /** ALIVE */
            alive: (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function(i) {
              'use gpu';
              return alive(i);
            }), {
          v: 2,
          name: "alive",
          ast: {"params":[{"type":"i","name":"i"}],"body":[0,[[10,[6,"alive",["i"]]]]]},
          externals: {"alive":() => alive}
        }) && $.f)({})),

            [key]: (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function(a, b) {
              'use gpu';
              return __tsover_mod(a, b);
            }), {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","%","b"]]]]},
          externals: {}
        }) && $.f)({})),
          };

          console.log(obj);
      "
    `);
  });
});

describe('marked computed shorthand methods with a comment in the key', () => {
  const code = `\
    const key = 'key';
    const obj = {
      [key /* RIP to a real one [^] */](i) {
        'use gpu';
        return i;
      }
    }
    console.log(obj);
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const key = 'key';
      const obj = {
        [key /* RIP to a real one [^] */]: /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function (i) {
          'use gpu';

          return i;
        }, {
          v: 2,
          name: undefined,
          ast: {
            params: [{
              type: "i",
              name: "i"
            }],
            body: [0, [[10, "i"]]]
          },
          externals: {}
        }) && $.f)({})
      };
      console.log(obj);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const key = 'key';
          const obj = {
            [key]: (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function(i) {
              'use gpu';
              return i;
            }), {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"i"}],"body":[0,[[10,"i"]]]},
          externals: {}
        }) && $.f)({}))
          };
          console.log(obj);
      "
    `);
  });
});

describe('rejects', () => {
  test('marked class methods', () => {
    expect(() =>
      babelTransform(`class A { m() { 'use gpu'; return 1; } }`),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: unknown file: 'use gpu' class methods are not supported, assign a function to a class field instead]`,
    );
  });

  test('marked object getters', () => {
    expect(() =>
      babelTransform(`const obj = { get v() { 'use gpu'; return 1; } }`),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: unknown file: 'use gpu' getters and setters are not supported, use a method instead]`,
    );
  });

  test("'this' in marked object methods", () => {
    expect(() =>
      babelTransform(`const obj = { m() { 'use gpu'; return this.n; } }`),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: unknown file: 'this' is not supported in 'use gpu' object methods, reference the object by name instead]`,
    );
  });
});

describe('transforms numeric operations', () => {
  const code = `\
    import { tgpu, d } from 'typegpu';

    const root = await tgpu.init();
    const countMutable = root.createMutable(d.i32, 0);

    /** the main function */
    // another comment
    const main = (a, b) => {
      'use gpu';
      let c = a + b + 2;
      c += 2 * b;
      countMutable.$ += 3;
    };

    console.log(main);
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu, d } from 'typegpu';
      const root = await tgpu.init();
      const countMutable = root.createMutable(d.i32, 0);

      /** the main function */
      // another comment
      const main = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
        'use gpu';

        let c = __tsover_add(__tsover_add(a, b), 2);
        c = __tsover_add(c, __tsover_mul(2, b));
        countMutable.$ = __tsover_add(countMutable.$, 3);
      }, {
        v: 2,
        name: "main",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[12, "c", [1, [1, "a", "+", "b"], "+", [5, "2"]]], [2, "c", "+=", [1, [5, "2"], "*", "b"]], [2, [7, "countMutable", "$"], "+=", [5, "3"]]]]
        },
        externals: {
          "countMutable": () => countMutable
        }
      }) && $.f)({});
      console.log(main);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "import { tgpu, d } from 'typegpu';

      const root = await tgpu.init();
          const countMutable = root.createMutable(d.i32, 0);

          /** the main function */
          // another comment
          const main = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
            'use gpu';
            let c = __tsover_add(__tsover_add(a, b), 2);
            c = __tsover_add(c, __tsover_mul(2, b));
            countMutable.$ = __tsover_add(countMutable.$, 3);
          }), {
          v: 2,
          name: "main",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[12,"c",[1,[1,"a","+","b"],"+",[5,"2"]]],[2,"c","+=",[1,[5,"2"],"*","b"]],[2,[7,"countMutable","$"],"+=",[5,"3"]]]]},
          externals: {"countMutable":() => countMutable}
        }) && $.f)({}));

          console.log(main);
      "
    `);
  });
});

describe('hoists global function statements marked with "use gpu"', () => {
  const code = `\
    console.log(add, mul);

    /** ADD */
    // another comment
    function add(a, b) {
      'use gpu';
      return a + b;
    }

    /** MUL */
    // another comment
    function mul(a, b) {
      'use gpu';
      return a * b;
    }

  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** MUL */
      // another comment
      let mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function mul(a, b) {
        'use gpu';

        return __tsover_mul(a, b);
      }, {
        v: 2,
        name: "mul",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "*", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      /** ADD */
      // another comment
      let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "add",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      console.log(add, mul);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** MUL */
      // another comment
      let mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function mul(a, b) {
            'use gpu';
            return __tsover_mul(a, b);
          }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }) && $.f)({}));

      /** ADD */
      // another comment
      let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

      console.log(add, mul);
      "
    `);
  });
});

describe('hoists function statements marked with "use gpu" that shadow their own name', () => {
  const code = `\
    console.log(miter);

    function miter(a) {
      'use gpu';
      const miter = a * 2;
      return miter;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "let miter = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function miter(a) {
        'use gpu';

        const miter = __tsover_mul(a, 2);
        return miter;
      }, {
        v: 2,
        name: "miter",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }],
          body: [0, [[13, "miter", [1, "a", "*", [5, "2"]]], [10, "miter"]]]
        },
        externals: {}
      }) && $.f)({});
      console.log(miter);"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "let miter = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function miter(a) {
            'use gpu';
            const miter = __tsover_mul(a, 2);
            return miter;
          }), {
          v: 2,
          name: "miter",
          ast: {"params":[{"type":"i","name":"a"}],"body":[0,[[13,"miter",[1,"a","*",[5,"2"]]],[10,"miter"]]]},
          externals: {}
        }) && $.f)({}));

      console.log(miter);
      "
    `);
  });
});

describe('hoists function statements marked with "use gpu", scoped inside another function statement', () => {
  const code = `\
    export function scope() {
      console.log(add, mul);

      /** ADD */
      // another comment
      function add(a, b) {
        'use gpu';
        return a + b;
      }

      /** MUL */
      // another comment
      function mul(a, b) {
        'use gpu';
        return a * b;
      }
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "export function scope() {
        /** MUL */
        // another comment
        let mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function mul(a, b) {
          'use gpu';

          return __tsover_mul(a, b);
        }, {
          v: 2,
          name: "mul",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, "a", "*", "b"]]]]
          },
          externals: {}
        }) && $.f)({});
        /** ADD */
        // another comment
        let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
          'use gpu';

          return __tsover_add(a, b);
        }, {
          v: 2,
          name: "add",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, "a", "+", "b"]]]]
          },
          externals: {}
        }) && $.f)({});
        console.log(add, mul);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "function scope() {
            /** MUL */
      // another comment
      let mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function mul(a, b) {
              'use gpu';
              return __tsover_mul(a, b);
            }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }) && $.f)({}));

      /** ADD */
      // another comment
      let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
              'use gpu';
              return __tsover_add(a, b);
            }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

      console.log(add, mul);

            
            
            

            
            
            
          }

      export { scope };
      "
    `);
  });
});

describe('hoists function statements marked with "use gpu", scoped inside an arrow function', () => {
  const code = `\
    export const scope = () => {
      console.log(add, mul);

      /** ADD */
      // another comment
      function add(a, b) {
        'use gpu';
        return a + b;
      }

      /** MUL */
      // another comment
      function mul(a, b) {
        'use gpu';
        return a * b;
      }
    };
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "export const scope = () => {
        /** MUL */
        // another comment
        let mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function mul(a, b) {
          'use gpu';

          return __tsover_mul(a, b);
        }, {
          v: 2,
          name: "mul",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, "a", "*", "b"]]]]
          },
          externals: {}
        }) && $.f)({});
        /** ADD */
        // another comment
        let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
          'use gpu';

          return __tsover_add(a, b);
        }, {
          v: 2,
          name: "add",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, "a", "+", "b"]]]]
          },
          externals: {}
        }) && $.f)({});
        console.log(add, mul);
      };"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const scope = () => {
            /** MUL */
      // another comment
      let mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function mul(a, b) {
              'use gpu';
              return __tsover_mul(a, b);
            }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }) && $.f)({}));

      /** ADD */
      // another comment
      let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
              'use gpu';
              return __tsover_add(a, b);
            }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

      console.log(add, mul);

            
            
            

            
            
            
          };

      export { scope };
      "
    `);
  });
});

describe('hoists function statements marked with "use gpu", scoped inside an if statement', () => {
  const code = `\
    const c = 1 + 2;
    if (globalThis.YUP) {
      console.log(add, mul);

      /** ADD */
      // another comment
      function add(a, b) {
        'use gpu';
        return a + b + c;
      }

      /** MUL */
      // another comment
      function mul(a, b) {
        'use gpu';
        return a * b * c;
      }
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const c = 1 + 2;
      if (globalThis.YUP) {
        /** MUL */
        // another comment
        let mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function mul(a, b) {
          'use gpu';

          return __tsover_mul(__tsover_mul(a, b), c);
        }, {
          v: 2,
          name: "mul",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, [1, "a", "*", "b"], "*", "c"]]]]
          },
          externals: {
            "c": () => c
          }
        }) && $.f)({});
        /** ADD */
        // another comment
        let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
          'use gpu';

          return __tsover_add(__tsover_add(a, b), c);
        }, {
          v: 2,
          name: "add",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }, {
              type: "i",
              name: "b"
            }],
            body: [0, [[10, [1, [1, "a", "+", "b"], "+", "c"]]]]
          },
          externals: {
            "c": () => c
          }
        }) && $.f)({});
        console.log(add, mul);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const c = 1 + 2;
          if (globalThis.YUP) {
            /** MUL */
      // another comment
      let mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function mul(a, b) {
              'use gpu';
              return __tsover_mul(__tsover_mul(a, b), c);
            }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,[1,"a","*","b"],"*","c"]]]]},
          externals: {"c":() => c}
        }) && $.f)({}));

      /** ADD */
      // another comment
      let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
              'use gpu';
              return __tsover_add(__tsover_add(a, b), c);
            }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,[1,"a","+","b"],"+","c"]]]]},
          externals: {"c":() => c}
        }) && $.f)({}));

      console.log(add, mul);

            
            
            

            
            
            
          }
      "
    `);
  });
});

describe('replaces function statements marked with "use gpu" in place when conditions aren\'t ideal (like within switch statements)', () => {
  const code = `\
    const c = 1 + 2;
    switch (globalThis.YUP) {
      case 0:
        console.log(add, mul);

        /** ADD */
        // another comment
        function add(a, b) {
          'use gpu';
          return a + b + c;
        }
        break;
      default:
        /** MUL */
        // another comment
        function mul(a, b) {
          'use gpu';
          return a * b * c;
        }
        break;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const c = 1 + 2;
      switch (globalThis.YUP) {
        case 0:
          console.log(add, mul);

          /** ADD */
          // another comment
          let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
            'use gpu';

            return __tsover_add(__tsover_add(a, b), c);
          }, {
            v: 2,
            name: "add",
            ast: {
              params: [{
                type: "i",
                name: "a"
              }, {
                type: "i",
                name: "b"
              }],
              body: [0, [[10, [1, [1, "a", "+", "b"], "+", "c"]]]]
            },
            externals: {
              "c": () => c
            }
          }) && $.f)({});
          break;
        default:
          /** MUL */
          // another comment
          let mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function mul(a, b) {
            'use gpu';

            return __tsover_mul(__tsover_mul(a, b), c);
          }, {
            v: 2,
            name: "mul",
            ast: {
              params: [{
                type: "i",
                name: "a"
              }, {
                type: "i",
                name: "b"
              }],
              body: [0, [[10, [1, [1, "a", "*", "b"], "*", "c"]]]]
            },
            externals: {
              "c": () => c
            }
          }) && $.f)({});
          break;
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const c = 1 + 2;
          switch (globalThis.YUP) {
            case 0:
              console.log(add, mul);

              /** ADD */
              // another comment
              let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
                'use gpu';
                return __tsover_add(__tsover_add(a, b), c);
              }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,[1,"a","+","b"],"+","c"]]]]},
          externals: {"c":() => c}
        }) && $.f)({}));


              break;
            default:
              /** MUL */
              // another comment
              let mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function mul(a, b) {
                'use gpu';
                return __tsover_mul(__tsover_mul(a, b), c);
              }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,[1,"a","*","b"],"*","c"]]]]},
          externals: {"c":() => c}
        }) && $.f)({}));


              break;
          }
      "
    `);
  });
});

describe('hoists exported marked function statements', () => {
  const code = `\
    console.log(add);
    console.log(mul);

    /** ADD */
    export function add(a, b) {
      'use gpu';
      return a + b;
    }

    /** MUL */
    export function mul(a, b) {
      'use gpu';
      return a * b;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** MUL */
      let mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function mul(a, b) {
        'use gpu';

        return __tsover_mul(a, b);
      }, {
        v: 2,
        name: "mul",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "*", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      /** ADD */
      let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "add",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      console.log(add);
      console.log(mul);
      export { add };
      export { mul };"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** MUL */
      let mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function mul(a, b) {
            'use gpu';
            return __tsover_mul(a, b);
          }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }) && $.f)({}));

      /** ADD */
      let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

      console.log(add);
          console.log(mul);

      export { add, mul };
      "
    `);
  });
});

describe('hoists default exported marked function statement', () => {
  const code = `\
    console.log(add);

    /** ADD */
    export default function add(a, b) {
      'use gpu';
      return a + b;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
      let add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function add(a, b) {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "add",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      console.log(add);
      export { add as default };"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
      let add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function add(a, b) {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));
      console.log(add);

      export { add as default };
      "
    `);
  });
});

describe('reassigned default exported marked function statement', () => {
  const code = `\
    export default function shader() {
      'use gpu';
      return 1;
    }

    shader = () => 2;
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "let shader = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function shader() {
        'use gpu';

        return 1;
      }, {
        v: 2,
        name: "shader",
        ast: {
          params: [],
          body: [0, [[10, [5, "1"]]]]
        },
        externals: {}
      }) && $.f)({});
      export { shader as default };
      shader = () => 2;"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "let shader = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function shader() {
            'use gpu';
            return 1;
          }), {
          v: 2,
          name: "shader",
          ast: {"params":[],"body":[0,[[10,[5,"1"]]]]},
          externals: {}
        }) && $.f)({}));

          shader = () => 2;

      export { shader as default };
      "
    `);
  });
});

describe('export marked arrow function', () => {
  const code = `\
    export const add = (a, b) => {
      'use gpu';
      return a + b;
    };

    const increment = (n) => {
      'use gpu';
      return n + 1;
    };

    export { increment };
    
    const mul = (a, b) => {
      'use gpu';
      return a * b;
    };

    export default mul;
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "export const add = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: "add",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      const increment = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = n => {
        'use gpu';

        return __tsover_add(n, 1);
      }, {
        v: 2,
        name: "increment",
        ast: {
          params: [{
            type: "i",
            name: "n"
          }],
          body: [0, [[10, [1, "n", "+", [5, "1"]]]]]
        },
        externals: {}
      }) && $.f)({});
      export { increment };
      const mul = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
        'use gpu';

        return __tsover_mul(a, b);
      }, {
        v: 2,
        name: "mul",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "*", "b"]]]]
        },
        externals: {}
      }) && $.f)({});
      export default mul;"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const add = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

          const increment = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((n) => {
            'use gpu';
            return __tsover_add(n, 1);
          }), {
          v: 2,
          name: "increment",
          ast: {"params":[{"type":"i","name":"n"}],"body":[0,[[10,[1,"n","+",[5,"1"]]]]]},
          externals: {}
        }) && $.f)({}));
          
          const mul = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
            'use gpu';
            return __tsover_mul(a, b);
          }), {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }) && $.f)({}));

      export { add, mul as default, increment };
      "
    `);
  });
});

describe('anonymous default export marked function statement', () => {
  const code = `\
    export default function (a, b) {
      'use gpu';
      return a + b;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "export default /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function (a, b) {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: undefined,
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _virtual_code = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function (a, b) {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

      export { _virtual_code as default };
      "
    `);
  });
});

describe('anonymous default export marked arrow function', () => {
  const code = `\
    export default (a, b) => {
      'use gpu';
      return a + b;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "export default /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a, b) => {
        'use gpu';

        return __tsover_add(a, b);
      }, {
        v: 2,
        name: undefined,
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _virtual_code = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((a, b) => {
            'use gpu';
            return __tsover_add(a, b);
          }), {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }) && $.f)({}));

      export { _virtual_code as default };
      "
    `);
  });
});
