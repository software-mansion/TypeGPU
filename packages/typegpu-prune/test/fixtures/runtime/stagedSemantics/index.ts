// oxlint-disable no-constant-binary-expression, no-unsafe-finally, no-unused-expressions, no-unused-vars, unicorn/consistent-function-scoping, unicorn/no-array-sort, unicorn/no-unnecessary-await -- on purpose, that's what is tested
// @ts-nocheck -- small programs, whose types are beside the point
// Staged functions have to do what they did before: each of these mixes what is known at build time with what is not
import { d, std, tgpu, runtime } from 'typegpu';
import { init, precompile } from '@typegpu/prune';

const app = precompile((root) => {
  const out = {};
  out.snapshot = runtime.staged((x) => {
    let i = x;
    const a = i++;
    const b = i;
    const c = ++i;
    return [a, b, c, i, i++ + i++];
  });

  out.orderOfReads = runtime.staged((x) => {
    let i = x;
    const r = i + (i = 10) + i;
    return r;
  });

  out.sharedVar = runtime.staged((x) => {
    let n = x;
    const inc = () => {
      n++;
      return n;
    };
    const get = () => n;
    inc();
    return { inc, get, now: n };
  });

  out.pushFromClosure = runtime.staged((x) => {
    const list = [];
    const add = (v) => {
      list.push(v);
    };
    add(1);
    add(x);
    if (x > 2) add(3);
    return [list, list.length];
  });

  out.returnedArray = runtime.staged((x) => {
    const list = [1, 2];
    return { list, add: (v) => list.push(v), len: () => list.length, x };
  });

  out.earlyReturn = runtime.staged((x) => {
    const g = (v) => {
      if (v > 2) return 'big';
      if (v < 0) {
        return 'neg';
      }
      return 'small';
    };
    return [g(x), g(5), g(x - 2)];
  });

  out.earlyReturnOuter = runtime.staged((x) => {
    let hits = 0;
    const g = (v) => {
      hits++;
      if (v > 2) return hits;
      hits += 10;
      return -hits;
    };
    const a = g(x);
    const b = g(x + 1);
    return [a, b, hits];
  });

  out.earlyReturnTop = runtime.staged((x) => {
    if (x > 3) return 'early';
    const y = x * 2;
    if (y === 4) {
      return { y };
    }
    return [y];
  });

  out.returnInLoop = runtime.staged((x) => {
    const find = (list) => {
      for (const v of list) {
        if (v === x) return 'found ' + v;
      }
      return 'none';
    };
    return [find([1, 2, 3]), find([x]), find([])];
  });

  out.loopClosures = runtime.staged((n) => {
    const fns = [];
    for (let i = 0; i < n; i++) fns.push(() => i);
    const k = [];
    for (let i = 0; i < 3; i++) k.push(() => i + n);
    return [...fns, ...k].map((g) => g());
  });

  out.loopClosuresMut = runtime.staged((n) => {
    const fns = [];
    for (let i = 0; i < 3; i++) {
      let j = i;
      fns.push(() => (j += n));
    }
    fns[0]();
    return fns.map((g) => g());
  });

  out.nestedLoops = runtime.staged((n) => {
    const o = [];
    for (let i = 0; i < 2; i++) for (let j = 0; j < n; j++) o.push(i * 10 + j);
    return o;
  });

  out.shortCircuit = runtime.staged((x) => {
    let n = 0;
    const t = () => {
      n++;
      return true;
    };
    x > 1 && t();
    x > 1 || t();
    const q = x > 5 ? t() : (n += 10);
    x && (n += 100);
    return [n, q];
  });

  out.nullish = runtime.staged((o) => {
    let n = 0;
    const t = () => ++n;
    const a = o?.a?.b ?? t();
    const b = o?.g?.(t());
    const c = o?.['a'];
    return [a, b, c, n];
  });

  out.switchFall = runtime.staged((x) => {
    const o = [];
    switch (x) {
      case 1:
        o.push('one');
      case 2:
        o.push('two');
        break;
      default:
        o.push('def');
      case 9:
        o.push('nine');
    }
    return o;
  });

  out.switchStatic = runtime.staged((x) => {
    const o = [];
    for (const k of ['a', 'b', 'c']) {
      switch (k) {
        case 'a':
          o.push(x);
          break;
        case 'b':
          o.push(x * 2);
        default:
          o.push('d');
      }
    }
    return o;
  });

  out.tryCatch = runtime.staged((x) => {
    let n = 0;
    try {
      n = 1;
      if (x > 1) throw new Error('x' + x);
      n = 2;
    } catch (e) {
      n += 10;
      return [n, e.message];
    } finally {
      n += 100;
    }
    return [n];
  });

  out.throwStatic = runtime.staged((x) => {
    const check = (v) => {
      if (v < 0) throw new Error('neg ' + v);
      return v;
    };
    try {
      return check(x) + check(x - 2);
    } catch (e) {
      return e.message;
    }
  });

  {
    const cell = { n: 1 };
    out.outerCell = runtime.staged((x) => cell.n + x);
  }

  {
    let n = 1;
    const bump = runtime(() => {
      n++;
    });
    out.outerLet = runtime.staged((x) => {
      n += x;
      return n;
    });
  }

  {
    const list = [];
    out.outerArray = runtime.staged((x) => {
      list.push(x);
      return list.length;
    });
  }

  {
    const cache = new Map();
    out.outerMap = runtime.staged((x) => {
      let v = cache.get(x);
      if (!v) {
        v = { x };
        cache.set(x, v);
      }
      return v;
    });
  }

  out.identity = runtime.staged((x) => {
    const o = { x };
    const p = { o, q: o };
    return [p.o === p.q, p.o === o, { x } === { x }, p];
  });

  out.aliasMut = runtime.staged((x) => {
    const a = { v: 1 };
    const b = a;
    b.v = x;
    a.w = 2;
    if (x > 1) b.v = 9;
    const c = { ...a };
    a.v = 0;
    return [a, b, c];
  });

  out.maybeAlias = runtime.staged((x) => {
    const a = { v: 1 },
      b = { v: 2 };
    const t = x ? a : b;
    t.v = 50;
    return [a.v, b.v];
  });

  out.escapeMutNested = runtime.staged((cb) => {
    const inner = { v: 1 };
    const outer = { inner };
    cb(outer);
    return inner.v;
  });

  out.escapeClosureObj = runtime.staged((cb) => {
    const o = { n: 1 };
    const list = [1];
    cb(() => {
      o.n++;
      list.push(o.n);
    });
    return [o.n, list.length, list];
  });

  out.spread = runtime.staged((o) => {
    const b = { a: 1, ...o, c: 3 };
    const { a, ...rest } = b;
    return [a, rest, Object.keys(b), 'z' in b];
  });

  out.restMutLater = runtime.staged((o) => {
    const b = { ...o, k: 1 };
    b.k = 2;
    b.z = 4;
    o.k = 100;
    return [b, b.k, b.q];
  });

  out.defaults = runtime.staged(({ a = 1, b: { c = 2 } = {}, ...r }, [p, q = p] = [7]) => [
    a,
    c,
    r,
    p,
    q,
  ]);

  out.defaultsDep = runtime.staged((a, b = a * 2, c = () => a + b) => {
    a = 5;
    return [a, b, c()];
  });

  out.restArgs = runtime.staged((...xs) => {
    const g = (a, ...more) => [a, more.length, more];
    return [xs.length, g(...xs), g(1, ...xs, 2)];
  });

  out.negZeroNaN = runtime.staged((x) => {
    const o = { z: -0, n: NaN, i: -Infinity, u: undefined, b: 10n, r: /a+/g.source };
    return [
      Object.is(o.z, -0),
      Object.is(o.n * 1, NaN),
      o.i,
      'u' in o,
      String(o.b),
      o.r,
      x * o.z,
      1 / (x * -0),
    ];
  });

  out.equality = runtime.staged((x) => {
    const o = {};
    return [
      o === o,
      o === x,
      o == null,
      x === undefined,
      x == null,
      [x] == x,
      null ?? x,
      0 || x,
      '' && x,
    ];
  });

  out.sortMut = runtime.staged((x) => {
    const a = [3, 1, 2];
    const b = a.sort();
    const c = [x, 2, 1].sort((p, q) => p - q);
    a.reverse();
    return [a, b, a === b, c, c.join('-')];
  });

  out.mapMutDuring = runtime.staged((x) => {
    const a = [1, 2, 3];
    const seen = [];
    a.forEach((v, i) => {
      if (i === 0) a.push(x);
      seen.push(v);
    });
    return [a, seen];
  });

  out.arrayFrom = runtime.staged((n) => {
    const g = { n: 0 };
    const a = Array.from({ length: n }, (_, i) => {
      g.n++;
      return i * i;
    });
    const b = Array.from({ length: 3 }, () => ({ n }));
    return [a, b, g.n, b[0] === b[1]];
  });

  out.computedKeys = runtime.staged((k) => {
    const o = { a: 1, [k]: 2, b: 3 };
    o[k] += 1;
    return [o, o.a, o.b, Object.keys(o)];
  });

  out.thisMethod = runtime.staged((x) => {
    const o = {
      v: x,
      get() {
        return this?.v;
      },
      arrow: () => x,
    };
    const g = o.get;
    const un = () => {
      try {
        return g();
      } catch {
        return 'threw';
      }
    };
    return [o.get(), o.arrow(), un(), o.get.call({ v: 9 })];
  });

  out.asyncOrder = runtime.staged(async (p) => {
    const log = [];
    const w = async (k) => {
      log.push('s' + k);
      await p;
      log.push('e' + k);
    };
    const a = w(1);
    log.push('m');
    const b = w(2);
    await a;
    await b;
    return log;
  });

  out.recursion = runtime.staged((n) => {
    const fact = (v) => (v <= 1 ? 1 : v * fact(v - 1));
    return [fact(n), fact(4)];
  });

  out.shadow = runtime.staged((x) => {
    const o = [];
    {
      const x = 5;
      o.push(x);
    }
    for (const x of [1, 2]) o.push(x);
    const g = (x) => x * 2;
    o.push(g(x), x);
    return o;
  });

  out.compound = runtime.staged((x) => {
    let a = x;
    a ??= 5;
    let b = 0;
    b ||= x;
    let c = 1;
    c &&= x;
    let d = null;
    d ??= x;
    let e = 2;
    e **= x;
    const o = { n: 1 };
    o.n <<= x;
    o.m ??= x;
    return [a, b, c, d, e, o];
  });

  out.swap = runtime.staged((x) => {
    let a = x,
      b = 2;
    [a, b] = [b, a];
    const o = {};
    [o.p, o.q = 4] = [a];
    ({ z: a } = { z: 8 });
    return [a, b, o];
  });

  out.evalOrderCall = runtime.staged((o) => {
    const l = [];
    const n = (v) => {
      l.push(v);
      return v;
    };
    o.f(n(1), n(2));
    const r = { b: n(3), a: n(4) };
    [n(5), n(6)][n(0)];
    n(7) + n(8);
    return [l, r];
  });

  out.argsReadOrder = runtime.staged((cb) => {
    let k = 1;
    const poke = () => ++k;
    const g = (a, b, c) => [a, b, c];
    return [g(k, cb(poke), k), { a: k, b: cb(poke), c: k }, `${k}${cb(poke)}${k}`];
  });

  out.typedPerCall = runtime.staged((x) => {
    const a = new Uint32Array(2);
    const get = () => a;
    return { get, x };
  });

  out.mapPerCall = runtime.staged((x) => {
    const m = new Map();
    return {
      has: (k) => m.has(k),
      add: (k) => {
        m.set(k, x);
      },
      size: () => m.size,
    };
  });

  out.vectors = runtime.staged((x) => {
    const v = d.vec3f(1, 2, 3);
    const w = d.vec2f(x, 1);
    v.x = x;
    const u = v;
    u.y = 9;
    return [v.x, v.y, v.length, w.x, [...w], v === u, v.xy.y, std.add(d.vec2f(1), d.vec2f(2)).x];
  });

  out.vecPerCall = runtime.staged((x) => {
    const v = d.vec3f(1, 2, 3);
    return { v, x, get: () => v.x };
  });

  out.objInLoop = runtime.staged((n) => {
    const acc = { list: [], total: 0 };
    for (let i = 0; i < n; i++) {
      const it = { i, tag: 'x' };
      acc.list.push(it);
      acc.total += i;
      it.tag = 'y' + i;
    }
    return acc;
  });

  out.loopCallsClosureMut = runtime.staged((n) => {
    let s = 0;
    const st = { k: 1 };
    const step = () => {
      s += st.k;
      st.k *= 2;
    };
    for (let i = 0; i < n; i++) step();
    step();
    return [s, st];
  });

  out.condThrow = runtime.staged((x) => {
    let state = 0;
    const g = () => {
      state = 1;
      if (x) throw new Error('t');
      state = 2;
      return 1;
    };
    let r;
    try {
      r = g();
    } catch {
      r = 'c' + state;
    }
    return [r, state];
  });

  out.returnApi = runtime.staged((x) => {
    const s = { n: x };
    const api = {
      inc: () => {
        s.n++;
        return api;
      },
      value: () => s.n,
    };
    return api;
  });

  out.nestedFnState = runtime.staged((x) => {
    const make = (k) => {
      let n = k;
      return { inc: () => (n += x), get: () => n };
    };
    const a = make(1),
      b = make(10);
    a.inc();
    return { a, b, mk: make };
  });

  out.intKeys = runtime.staged((x) => {
    const o = { b: x, 2: 'x', 1: 'y' };
    const ks = Object.keys(o);
    const r = [];
    for (const k in o) r.push(k);
    o[0] = 1;
    return [ks, r, Object.keys(o), { ...o }];
  });

  out.bigintInc = runtime.staged((x) => {
    let b = 1n;
    b++;
    let c = x;
    const e = c++;
    ++c;
    return [b, c, e, typeof b];
  });

  out.bodyMutatesList = runtime.staged((x) => {
    const a = [1, 2, 3];
    const seen = [];
    a.forEach((v, i) => {
      if (i + 1 < a.length) a[i + 1] += v;
      seen.push(v + x);
    });
    const m = a.map((v, i) => {
      a[2] = 0;
      return v;
    });
    return [a, seen, m];
  });

  out.forOfMap = runtime.staged((x) => {
    const m = new Map([
      ['a', 1],
      ['b', 2],
    ]);
    const seen = [];
    for (const [k, v] of m) {
      if (m.size < 4) m.set(k + 'z', v);
      if (k === 'a') m.delete('b');
      seen.push(k);
    }
    return [seen, x];
  });

  {
    const off = d.vec3f(1, 2, 3);
    out.setOff = runtime((v) => {
      off.x = v;
    });
    out.outerVec = runtime.staged((x) => off.x + x);
  }

  {
    const cfg = { n: 1 };
    out.setN = runtime((v) => {
      cfg.n = v;
    });
    out.outerCellRt = runtime.staged((x) => cfg.n + x);
  }

  {
    const buf = new Float32Array([1, 2]);
    out.setB = runtime((v) => {
      buf[0] = v;
    });
    out.outerTyped = runtime.staged((x) => buf[0] + x);
  }

  {
    const mp = new Map([['k', 1]]);
    out.setM = runtime((v) => {
      mp.set('k', v);
    });
    out.outerMapRt = runtime.staged((x) => mp.get('k') + x);
  }

  {
    const pub = { n: 1 };
    out.pub = pub;
    out.outerReturned = runtime.staged((x) => pub.n + x);
  }

  {
    const deep = { a: { n: 1 } };
    out.setD = runtime((v) => {
      deep.a = { n: v };
    });
    out.outerNested = runtime.staged((x) => deep.a.n + x);
  }

  out.parentChild = runtime.staged((x) => {
    const parent = { kids: [], x };
    const kid = { parent, name: 'k' };
    parent.kids.push(kid);
    return parent;
  });

  out.texDestroyed = runtime.staged((x) => {
    const t = root.createTexture({ size: [4, 4], format: 'rgba8unorm' }).$usage('sampled');
    const a = t.destroyed;
    t.destroy();
    return [a, t.destroyed, t.props.size, x];
  });

  out.bufDestroyed = runtime.staged((x) => {
    const t = root.createBuffer(d.f32).$usage('uniform');
    const a = t.destroyed;
    t.write(x);
    t.destroy();
    return [a, t.destroyed, x];
  });

  out.loopVarBodyMut = runtime.staged((n) => {
    const o = [];
    for (let i = 0; i < n; i++) {
      if (i === 1) i += 2;
      o.push(i);
    }
    for (let i = 0; i < 6; i++) {
      if (i === n) i++;
      o.push(i);
    }
    return o;
  });

  out.nestedDyn = runtime.staged((m) => {
    let best = -1,
      at = null;
    for (const [i, row] of m.entries()) {
      for (const [j, v] of row.entries()) {
        if (v > best) {
          best = v;
          at = [i, j];
        }
      }
    }
    return { best, at };
  });

  out.condReturnObj = runtime.staged((x) => {
    const cfg = (() => {
      if (typeof x === 'number') return { w: x, h: x };
      if (Array.isArray(x)) {
        const [w, h = w] = x;
        return { w, h };
      }
      return x;
    })();
    const area = cfg.w * cfg.h;
    cfg.w = 0;
    return [area, cfg];
  });

  {
    const inner = runtime.staged((x) => {
      const u = root.createUniform(d.f32, 3);
      const s = { n: x };
      return { u, bump: () => ++s.n };
    });
    out.stagedInRuntime = runtime.staged((x) => {
      const a = inner(x),
        b = inner(x);
      a.bump();
      return [a.bump(), b.bump(), a.u === b.u];
    });
  }

  {
    const inner = runtime.staged((x) => {
      const s = [x];
      return () => s.push(x);
    });
    out.outerRt = runtime((x) => {
      const a = inner(x);
      a();
      return [a(), inner(x)()];
    });
    out.plainRuntimeCalls = runtime.staged((x) => x);
  }
  {
    let reads = 0;
    const source = {
      get next() {
        return ++reads;
      },
      scale: 2,
    };
    out.outsideGetter = runtime.staged((x) => [source.next * x, source.next, source.scale]);
  }
  out.globals = runtime.staged((x) => {
    const { max } = Math;
    const pick = x > 2 ? Math.min : max;
    return [
      pick(x, 2),
      JSON.stringify({ x }),
      [x, 1].map(String),
      typeof notThere,
      Number.isInteger(x),
    ];
  });
  out.oddKeys = runtime.staged((x) => {
    const key = `k${x}`;
    const o = { b: x, 2: 'two', 1: 'one', [key]: x, ['fixed']: 1 };
    return [Object.keys(o), o];
  });
  out.vectors = runtime.staged((x) => {
    const v = d.vec3f(1, 2, 3);
    const w = v.mul(x);
    v.x = w.y;
    const i = d.vec2i(x, 7);
    return [[...v], [...w.zyx], [...v.xy.add(w.xy)], [...i.div(2)], v.kind, [...d.vec3b(x, 0, 1)]];
  });
  out.namedSum = runtime.staged(function sum(n) {
    return n > 0 ? n + sum(n - 1) : 0;
  });
  {
    const bare = Object.assign(Object.create(null), { a: 1 });
    out.vectorIsArray = runtime.staged((x) => [
      Array.isArray(d.vec2f(x)),
      Array.isArray(d.vec2f(1)),
      'toString' in bare,
      x,
    ]);
  }
  {
    let ready = 0;
    out.initWithin = runtime.staged((x) => {
      runtime.init(() => {
        ready += x;
      });
      return ready;
    });
  }
  return out;
});

const gpu = app(await init());
const result = {};
{
  const f = gpu.snapshot;
  result.snapshot = [f(1), f(5)];
}
{
  const f = gpu.orderOfReads;
  result.orderOfReads = [f(1), f(5)];
}
{
  const f = gpu.sharedVar;
  result.sharedVar = (() => {
    const a = f(1),
      b = f(10);
    a.inc();
    a.inc();
    b.inc();
    return [a.get(), a.now, b.get(), b.now];
  })();
}
{
  const f = gpu.pushFromClosure;
  result.pushFromClosure = [f(1), f(5), f(1)];
}
{
  const f = gpu.returnedArray;
  result.returnedArray = (() => {
    const a = f(1),
      b = f(2);
    a.add(9);
    a.list.push(4);
    return [a.len(), a.list, b.len(), b.list];
  })();
}
{
  const f = gpu.earlyReturn;
  result.earlyReturn = [f(1), f(5)];
}
{
  const f = gpu.earlyReturnOuter;
  result.earlyReturnOuter = [f(1), f(2), f(5)];
}
{
  const f = gpu.earlyReturnTop;
  result.earlyReturnTop = [f(1), f(2), f(5)];
}
{
  const f = gpu.returnInLoop;
  result.returnInLoop = [f(1), f(5)];
}
{
  const f = gpu.loopClosures;
  result.loopClosures = [f(0), f(3)];
}
{
  const f = gpu.loopClosuresMut;
  result.loopClosuresMut = [f(1), f(3)];
}
{
  const f = gpu.nestedLoops;
  result.nestedLoops = [f(0), f(3)];
}
{
  const f = gpu.shortCircuit;
  result.shortCircuit = [f(0), f(3), f(9)];
}
{
  const f = gpu.nullish;
  result.nullish = [f(null), f({}), f({ a: { b: 0 } }), f({ a: { b: null }, g: (v) => v * 2 })];
}
{
  const f = gpu.switchFall;
  result.switchFall = [f(1), f(2), f(3), f(9)];
}
{
  const f = gpu.switchStatic;
  result.switchStatic = [f(1), f(2)];
}
{
  const f = gpu.tryCatch;
  result.tryCatch = [f(1), f(5)];
}
{
  const f = gpu.throwStatic;
  result.throwStatic = [f(1), f(5), f(-1)];
}
{
  const f = gpu.outerCell;
  result.outerCell = [f(1), f(2)];
}
{
  const f = gpu.outerLet;
  result.outerLet = [f(1), f(2)];
}
{
  const f = gpu.outerArray;
  result.outerArray = [f(1), f(2)];
}
{
  const f = gpu.outerMap;
  result.outerMap = (() => {
    const a = f(1),
      b = f(1),
      c = f(2);
    return [a === b, a === c, c];
  })();
}
{
  const f = gpu.identity;
  result.identity = (() => {
    const a = f(1),
      b = f(1);
    return [a, a[3] === b[3], a[3].o === a[3].q];
  })();
}
{
  const f = gpu.aliasMut;
  result.aliasMut = [f(1), f(5)];
}
{
  const f = gpu.maybeAlias;
  result.maybeAlias = [f(1), f(0)];
}
{
  const f = gpu.escapeMutNested;
  result.escapeMutNested = [
    f((a) => {
      a.inner.v = 5;
    }),
    f(() => {}),
  ];
}
{
  const f = gpu.escapeClosureObj;
  result.escapeClosureObj = [
    f((g) => {
      g();
      g();
    }),
    f(() => {}),
  ];
}
{
  const f = gpu.spread;
  result.spread = [f({}), f({ a: 5, c: 9, z: 1 }), f(undefined)];
}
{
  const f = gpu.restMutLater;
  result.restMutLater = [f({ q: 1 }), f({ k: 5, z: 3 })];
}
{
  const f = gpu.defaults;
  result.defaults = [f({}), f({ a: null, b: { c: 3 }, z: 1 }, [1]), f({ a: undefined }, [1, 2])];
}
{
  const f = gpu.defaultsDep;
  result.defaultsDep = [f(1), f(1, 1)];
}
{
  const f = gpu.restArgs;
  result.restArgs = [f(), f(1), f(1, 2, 3)];
}
{
  const f = gpu.negZeroNaN;
  result.negZeroNaN = [f(1)];
}
{
  const f = gpu.equality;
  result.equality = [f(1), f(undefined), f({})];
}
{
  const f = gpu.sortMut;
  result.sortMut = [f(0), f(5)];
}
{
  const f = gpu.mapMutDuring;
  result.mapMutDuring = [f(5)];
}
{
  const f = gpu.arrayFrom;
  result.arrayFrom = [f(0), f(3)];
}
{
  const f = gpu.computedKeys;
  result.computedKeys = [f('a'), f('b'), f('z')];
}
{
  const f = gpu.thisMethod;
  result.thisMethod = [f(1)];
}
{
  const f = gpu.asyncOrder;
  result.asyncOrder = [await f(1)];
}
{
  const f = gpu.recursion;
  result.recursion = [f(1), f(5)];
}
{
  const f = gpu.shadow;
  result.shadow = [f(100)];
}
{
  const f = gpu.compound;
  result.compound = [f(null), f(0), f(3)];
}
{
  const f = gpu.swap;
  result.swap = [f(1)];
}
{
  const f = gpu.evalOrderCall;
  result.evalOrderCall = [f({ f() {} })];
}
{
  const f = gpu.argsReadOrder;
  result.argsReadOrder = [f((g) => g())];
}
{
  const f = gpu.typedPerCall;
  result.typedPerCall = (() => {
    const p = f(1),
      q = f(1);
    p.get()[0] = 5;
    return [p.get(), q.get()];
  })();
}
{
  const f = gpu.mapPerCall;
  result.mapPerCall = (() => {
    const p = f(1),
      q = f(1);
    p.add(1);
    return [p.has(1), q.has(1), p.size(), q.size()];
  })();
}
{
  const f = gpu.vectors;
  result.vectors = [f(1), f(5)];
}
{
  const f = gpu.vecPerCall;
  result.vecPerCall = (() => {
    const p = f(1),
      q = f(1);
    p.v.x = 50;
    return [p.get(), q.get()];
  })();
}
{
  const f = gpu.objInLoop;
  result.objInLoop = [f(0), f(3)];
}
{
  const f = gpu.loopCallsClosureMut;
  result.loopCallsClosureMut = [f(0), f(3)];
}
{
  const f = gpu.condThrow;
  result.condThrow = [f(0), f(1)];
}
{
  const f = gpu.returnApi;
  result.returnApi = [f(1).inc().inc().value()];
}
{
  const f = gpu.nestedFnState;
  result.nestedFnState = (() => {
    const p = f(2);
    p.a.inc();
    p.b.inc();
    const c = p.mk(100);
    c.inc();
    return [p.a.get(), p.b.get(), c.get()];
  })();
}
{
  const f = gpu.intKeys;
  result.intKeys = [f(1)];
}
{
  const f = gpu.bigintInc;
  result.bigintInc = [f(1n), f(1), f('4')];
}
{
  const f = gpu.bodyMutatesList;
  result.bodyMutatesList = [f(1)];
}
{
  const f = gpu.forOfMap;
  result.forOfMap = [f(1)];
}
{
  const f = gpu.outerVec;
  result.outerVec = (() => {
    const a = f(1);
    gpu.setOff(10);
    return [a, f(1)];
  })();
}
{
  const f = gpu.outerCellRt;
  result.outerCellRt = (() => {
    const a = f(1);
    gpu.setN(10);
    return [a, f(1)];
  })();
}
{
  const f = gpu.outerTyped;
  result.outerTyped = (() => {
    const a = f(1);
    gpu.setB(10);
    return [a, f(1)];
  })();
}
{
  const f = gpu.outerMapRt;
  result.outerMapRt = (() => {
    const a = f(1);
    gpu.setM(10);
    return [a, f(1)];
  })();
}
{
  const f = gpu.outerReturned;
  result.outerReturned = (() => {
    const a = f(1);
    gpu.pub.n = 10;
    return [a, f(1)];
  })();
}
{
  const f = gpu.outerNested;
  result.outerNested = (() => {
    const a = f(1);
    gpu.setD(10);
    return [a, f(1)];
  })();
}
{
  const f = gpu.parentChild;
  result.parentChild = (() => {
    const s = f(1);
    return [s.kids[0].parent === s, Object.keys(s)];
  })();
}
{
  const f = gpu.texDestroyed;
  result.texDestroyed = [f(1)];
}
{
  const f = gpu.bufDestroyed;
  result.bufDestroyed = [f(1)];
}
{
  const f = gpu.loopVarBodyMut;
  result.loopVarBodyMut = [f(0), f(3), f(6)];
}
{
  const f = gpu.nestedDyn;
  result.nestedDyn = [
    f([
      [1, 2],
      [5, 0],
    ]),
    f([]),
  ];
}
{
  const f = gpu.condReturnObj;
  result.condReturnObj = [f(2), f([3]), f([3, 4]), f({ w: 5, h: 6 })];
}
{
  const f = gpu.stagedInRuntime;
  result.stagedInRuntime = [f(1)];
}
{
  const f = gpu.plainRuntimeCalls;
  result.plainRuntimeCalls = [f(1), gpu.outerRt(5)];
}
{
  const f = gpu.outsideGetter;
  result.outsideGetter = [f(1), f(5)];
}
{
  const f = gpu.globals;
  result.globals = [f(1), f(5.5)];
}
{
  const f = gpu.oddKeys;
  result.oddKeys = [f(1), f(5)];
}
{
  const f = gpu.vectors;
  result.vectors = [f(1), f(5)];
}
{
  const f = gpu.namedSum;
  result.namedSum = [f(0), f(4)];
}
{
  const f = gpu.vectorIsArray;
  result.vectorIsArray = [f(1)];
}
{
  const f = gpu.initWithin;
  result.initWithin = [f(1), f(5)];
}

globalThis.result = result;
