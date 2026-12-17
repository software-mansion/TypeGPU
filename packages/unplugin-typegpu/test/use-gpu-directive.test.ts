import Babel from '@babel/standalone';
import { describe, expect, test } from 'vitest';
import babelPlugin from '../src/babel.ts';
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

describe('double transformation of function statements', () => {
  const code = `\
    console.log(double(2));

    export function double(a) {
      'use gpu';
      return a * 2;
    }
  `;

  test('babel', () => {
    const once = babelTransform(code) ?? '';
    const twice = babelTransform(once) ?? '';

    expect(twice).toBe(once);
    expect(twice).toMatchInlineSnapshot(`
      "var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
        v: 2,
        name: "double",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }],
          body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
        },
        externals: {}
      }))();
      console.log(double(2));
      export function double(a) {
        'use gpu';

        if (_double_meta === null) throw 0;
        return __tsover_mul(a, 2);
      }"
    `);
  });

  test('rollup', async () => {
    const once = await rollupTransform(code);
    const twice = await rollupTransform(once);

    expect(twice).toBe(once);
    expect(twice).toMatchInlineSnapshot(`
      "var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
          v: 2,
          name: "double",
          ast: {"params":[{"type":"i","name":"a"}],"body":[0,[[10,[1,"a","*",[5,"2"]]]]]},
          externals: {}
        }))();
          console.log(double(2));

          function double(a) {
            'use gpu';
            if (_double_meta === null) throw 0;
            return __tsover_mul(a, 2);
          }

      export { double };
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
      "var _shader_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(shader, {
        v: 2,
        name: "shader",
        ast: {
          params: [],
          body: [0, [[10, [5, "1"]]]]
        },
        externals: {}
      }))();
      function shader() {
        'use gpu';

        if (_shader_meta === null) throw 0;
        return 1;
      }
      shader = () => 2;
      console.log(shader());"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _shader_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(shader, {
          v: 2,
          name: "shader",
          ast: {"params":[],"body":[0,[[10,[5,"1"]]]]},
          externals: {}
        }))();
          function shader() {
            'use gpu';
            if (_shader_meta === null) throw 0;
            return 1;
          }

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
      var _addGPU_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(addGPU, {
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
      }))();
      function addGPU(a, b) {
        'use gpu';

        // hello there
        if (_addGPU_meta === null) throw 0;
        return __tsover_add(a, b);
      }
      function addCPU(a, b) {
        return a + b;
      }
      console.log(addGPU(1, 2), addCPU(2, 4));"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** ADD */
          var _addGPU_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(addGPU, {
          v: 2,
          name: "addGPU",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
          function addGPU(a, b) {
            'use gpu';
            if (_addGPU_meta === null) throw 0;
            // hello there
            return __tsover_add(a, b);
          }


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
      "var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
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
      }))();
      var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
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
      }))();
      console.log(add, mul);

      /** ADD */
      // another comment
      function add(a, b) {
        'use gpu';

        if (_add_meta === null) throw 0;
        return __tsover_add(a, b);
      }

      /** MUL */
      // another comment
      function mul(a, b) {
        'use gpu';

        if (_mul_meta === null) throw 0;
        return __tsover_mul(a, b);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
          var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }))();
          console.log(add, mul);

          /** ADD */
          // another comment
          function add(a, b) {
            'use gpu';
            if (_add_meta === null) throw 0;
            return __tsover_add(a, b);
          }

          /** MUL */
          // another comment
          function mul(a, b) {
            'use gpu';
            if (_mul_meta === null) throw 0;
            return __tsover_mul(a, b);
          }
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
      "var _miter_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(miter, {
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
      }))();
      console.log(miter);
      function miter(a) {
        'use gpu';

        if (_miter_meta === null) throw 0;
        const miter = __tsover_mul(a, 2);
        return miter;
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _miter_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(miter, {
          v: 2,
          name: "miter",
          ast: {"params":[{"type":"i","name":"a"}],"body":[0,[[13,"miter",[1,"a","*",[5,"2"]]],[10,"miter"]]]},
          externals: {}
        }))();
          console.log(miter);

          function miter(a) {
            'use gpu';
            if (_miter_meta === null) throw 0;
            const miter = __tsover_mul(a, 2);
            return miter;
          }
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
        var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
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
        }))();
        var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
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
        }))();
        console.log(add, mul);

        /** ADD */
        // another comment
        function add(a, b) {
          'use gpu';

          if (_add_meta === null) throw 0;
          return __tsover_add(a, b);
        }

        /** MUL */
        // another comment
        function mul(a, b) {
          'use gpu';

          if (_mul_meta === null) throw 0;
          return __tsover_mul(a, b);
        }
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "function scope() {
            var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
            var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }))();
            console.log(add, mul);

            /** ADD */
            // another comment
            function add(a, b) {
              'use gpu';
              if (_add_meta === null) throw 0;
              return __tsover_add(a, b);
            }

            /** MUL */
            // another comment
            function mul(a, b) {
              'use gpu';
              if (_mul_meta === null) throw 0;
              return __tsover_mul(a, b);
            }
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
        var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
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
        }))();
        var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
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
        }))();
        console.log(add, mul);

        /** ADD */
        // another comment
        function add(a, b) {
          'use gpu';

          if (_add_meta === null) throw 0;
          return __tsover_add(a, b);
        }

        /** MUL */
        // another comment
        function mul(a, b) {
          'use gpu';

          if (_mul_meta === null) throw 0;
          return __tsover_mul(a, b);
        }
      };"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const scope = () => {
            var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
            var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }))();
            console.log(add, mul);

            /** ADD */
            // another comment
            function add(a, b) {
              'use gpu';
              if (_add_meta === null) throw 0;
              return __tsover_add(a, b);
            }

            /** MUL */
            // another comment
            function mul(a, b) {
              'use gpu';
              if (_mul_meta === null) throw 0;
              return __tsover_mul(a, b);
            }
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
        var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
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
        }))();
        var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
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
        }))();
        console.log(add, mul);

        /** ADD */
        // another comment
        function add(a, b) {
          'use gpu';

          if (_add_meta === null) throw 0;
          return __tsover_add(__tsover_add(a, b), c);
        }

        /** MUL */
        // another comment
        function mul(a, b) {
          'use gpu';

          if (_mul_meta === null) throw 0;
          return __tsover_mul(__tsover_mul(a, b), c);
        }
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "const c = 1 + 2;
          if (globalThis.YUP) {
            var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,[1,"a","+","b"],"+","c"]]]]},
          externals: {"c":() => c}
        }))();
            var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,[1,"a","*","b"],"*","c"]]]]},
          externals: {"c":() => c}
        }))();
            console.log(add, mul);

            /** ADD */
            // another comment
            function add(a, b) {
              'use gpu';
              if (_add_meta === null) throw 0;
              return __tsover_add(__tsover_add(a, b), c);
            }

            /** MUL */
            // another comment
            function mul(a, b) {
              'use gpu';
              if (_mul_meta === null) throw 0;
              return __tsover_mul(__tsover_mul(a, b), c);
            }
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
      "var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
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
      }))();
      var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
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
      }))();
      console.log(add);
      console.log(mul);

      /** ADD */
      export function add(a, b) {
        'use gpu';

        if (_add_meta === null) throw 0;
        return __tsover_add(a, b);
      }

      /** MUL */
      export function mul(a, b) {
        'use gpu';

        if (_mul_meta === null) throw 0;
        return __tsover_mul(a, b);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
          var _mul_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mul, {
          v: 2,
          name: "mul",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","*","b"]]]]},
          externals: {}
        }))();
          console.log(add);
          console.log(mul);

          /** ADD */
          function add(a, b) {
            'use gpu';
            if (_add_meta === null) throw 0;
            return __tsover_add(a, b);
          }

          /** MUL */
          function mul(a, b) {
            'use gpu';
            if (_mul_meta === null) throw 0;
            return __tsover_mul(a, b);
          }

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
      "var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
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
      }))();
      console.log(add);

      /** ADD */
      export default function add(a, b) {
        'use gpu';

        if (_add_meta === null) throw 0;
        return __tsover_add(a, b);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _add_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(add, {
          v: 2,
          name: "add",
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
          console.log(add);

          /** ADD */
          function add(a, b) {
            'use gpu';
            if (_add_meta === null) throw 0;
            return __tsover_add(a, b);
          }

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
      "var _shader_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(shader, {
        v: 2,
        name: "shader",
        ast: {
          params: [],
          body: [0, [[10, [5, "1"]]]]
        },
        externals: {}
      }))();
      export default function shader() {
        'use gpu';

        if (_shader_meta === null) throw 0;
        return 1;
      }
      shader = () => 2;"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _shader_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(shader, {
          v: 2,
          name: "shader",
          ast: {"params":[],"body":[0,[[10,[5,"1"]]]]},
          externals: {}
        }))();
          function shader() {
            'use gpu';
            if (_shader_meta === null) throw 0;
            return 1;
          }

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
      "var _default_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(_default, {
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
      }))();
      export default function _default(a, b) {
        'use gpu';

        if (_default_meta === null) throw 0;
        return __tsover_add(a, b);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "var _default_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(_default, {
          v: 2,
          name: undefined,
          ast: {"params":[{"type":"i","name":"a"},{"type":"i","name":"b"}],"body":[0,[[10,[1,"a","+","b"]]]]},
          externals: {}
        }))();
          function _default (a, b) {
            'use gpu';
            if (_default_meta === null) throw 0;
            return __tsover_add(a, b);
          }

      export { _default as default };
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

describe('hoists metadata of function statements below a directive without a semicolon', () => {
  const code = `\
    function scope() {
      'use strict' // Not followed by a semicolon
      return double(2);

      function double(a) {
        'use gpu';
        return a * 2;
      }
    }

    console.log(scope());
  `;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "function scope() {
        'use strict';

        // Not followed by a semicolon
        var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
          v: 2,
          name: "double",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }],
            body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
          },
          externals: {}
        }))();
        return double(2);
        function double(a) {
          'use gpu';

          if (_double_meta === null) throw 0;
          return __tsover_mul(a, 2);
        }
      }
      console.log(scope());"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "function scope() {
            var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
          v: 2,
          name: "double",
          ast: {"params":[{"type":"i","name":"a"}],"body":[0,[[10,[1,"a","*",[5,"2"]]]]]},
          externals: {}
        }))();
            return double(2);

            function double(a) {
              'use gpu';
              if (_double_meta === null) throw 0;
              return __tsover_mul(a, 2);
            }
          }

          console.log(scope());
      "
    `);
  });
});

describe('replaces function statements in single-statement positions with var declarations', () => {
  // Only valid in sloppy mode
  const code = `\
    if (globalThis.YUP) function double(a) {
      'use gpu';
      return a * 2;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code, undefined, [], [], { sourceType: 'script' }))
      .toMatchInlineSnapshot(`
      "if (globalThis.YUP) var double = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function double(a) {
        'use gpu';

        return __tsover_mul(a, 2);
      }, {
        v: 2,
        name: "double",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }],
          body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
        },
        externals: {}
      }) && $.f)({});"
    `);
  });
});

describe('hoists metadata of labelled function statements', () => {
  // Only valid in sloppy mode, where labelled function statements are hoisted like regular ones
  const code = `\
    console.log(double(2));

    label: function double(a) {
      'use gpu';
      return a * 2;
    }
  `;

  test('babel', () => {
    expect(babelTransform(code, undefined, [], [], { sourceType: 'script' }))
      .toMatchInlineSnapshot(`
        "var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
          v: 2,
          name: "double",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }],
            body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
          },
          externals: {}
        }))();
        console.log(double(2));
        label: function double(a) {
          'use gpu';

          if (_double_meta === null) throw 0;
          return __tsover_mul(a, 2);
        }"
      `);
  });
});

describe('hoists metadata of function statements below the comments at the top of the file', () => {
  // TypeScript only respects pragmas that come before the first statement
  const code = `\
/** @jsxImportSource preact */
export const one = 1;

export function double(a) {
  'use gpu';
  return a * 2;
}
`;

  test('babel', () => {
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** @jsxImportSource preact */
      var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
        v: 2,
        name: "double",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }],
          body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
        },
        externals: {}
      }))();
      export const one = 1;
      export function double(a) {
        'use gpu';

        if (_double_meta === null) throw 0;
        return __tsover_mul(a, 2);
      }"
    `);
  });

  test('rollup', async () => {
    expect(await rollupTransform(code)).toMatchInlineSnapshot(`
      "/** @jsxImportSource preact */
      var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
          v: 2,
          name: "double",
          ast: {"params":[{"type":"i","name":"a"}],"body":[0,[[10,[1,"a","*",[5,"2"]]]]]},
          externals: {}
        }))();
      const one = 1;

      function double(a) {
        'use gpu';
        if (_double_meta === null) throw 0;
        return __tsover_mul(a, 2);
      }

      export { double, one };
      "
    `);
  });
});

describe('anonymous default export marked function statement, transformed twice in one pass', () => {
  test('babel', () => {
    const code = `\
      export default function (a) {
        'use gpu';
        return a * 2;
      }
    `;
    const plugin = [babelPlugin, { autoNamingEnabled: false }];

    const once = Babel.transform(code, { plugins: [plugin] }).code;
    const twice = Babel.transform(code, { plugins: [plugin, [...plugin, 'second']] }).code;

    expect(twice).toBe(once);
  });
});
