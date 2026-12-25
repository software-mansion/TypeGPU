/**
 * Tells what `precompile()` arrows read that only the runtime knows. Without it, they would get
 * what the machine that builds has to say, and keep it for everyone.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** What browsers have and builds don't. Asking whether they are there is a mistake just the same */
const BROWSER_ONLY = [
  'window',
  'document',
  'screen',
  'location',
  'localStorage',
  'sessionStorage',
  'matchMedia',
  'devicePixelRatio',
  'innerWidth',
  'innerHeight',
];

/** Read by TypeGPU itself to warn about pipelines, and set to what every device has */
const LIMIT_CHECK = 'warnIfOverflow';

/**
 * Runs a function with what it, and whatever it calls, reads of its environment watched. Code of
 * the build that runs at the same time isn't affected. Gives back what to warn about.
 */
export async function watchEnvironment<T>(
  run: (watched: <R>(fn: () => R) => R) => Promise<T>,
): Promise<{ result: T; warnings: string[] }> {
  const inside = new AsyncLocalStorage<true>();
  const warnings = new Set<string>();
  const restores: (() => void)[] = [];
  const isInside = () => inside.getStore() === true;

  const replace = (target: object, name: string, descriptor: PropertyDescriptor) => {
    const original = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, ...descriptor });
    restores.push(() => {
      if (original) {
        Object.defineProperty(target, name, original);
      } else {
        delete (target as Record<string, unknown>)[name];
      }
    });
  };
  const changes = (what: string) => {
    if (isInside()) {
      warnings.add(
        `${what} was called at build time, so everyone gets the value from then. Call it in a runtime() function to get one each time.`,
      );
    }
  };
  const warnOnCall = (target: object, name: string, what: string) => {
    const original = (target as Record<string, (...args: unknown[]) => unknown>)[name];
    if (original) {
      replace(target, name, {
        writable: true,
        value(this: unknown, ...args: unknown[]) {
          changes(what);
          return original.apply(this, args);
        },
      });
    }
  };

  warnOnCall(Math, 'random', 'Math.random()');
  warnOnCall(performance, 'now', 'performance.now()');
  warnOnCall(crypto, 'getRandomValues', 'crypto.getRandomValues()');
  warnOnCall(crypto, 'randomUUID', 'crypto.randomUUID()');
  warnOnCall(Date, 'now', 'Date.now()');
  replace(globalThis, 'Date', {
    writable: true,
    value: new Proxy(Date, {
      apply(target, self, args) {
        changes('Date()');
        return Reflect.apply(target, self, args);
      },
      construct(target, args, newTarget) {
        if (args.length === 0) {
          changes('new Date()');
        }
        return Reflect.construct(target, args, newTarget) as object;
      },
    }),
  });
  for (const name of BROWSER_ONLY) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    if (original && !original.configurable) {
      continue;
    }
    replace(globalThis, name, {
      get() {
        if (isInside()) {
          throw new Error(
            `[@typegpu/prune] '${name}' was read at build time, when there is no browser to know it. Read it in a runtime() function.`,
          );
        }
        return original?.get ? (original.get.call(globalThis) as unknown) : original?.value;
      },
      set(value: unknown) {
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
      },
    });
  }

  try {
    const result = await run((fn) => inside.run(true, fn));
    return { result, warnings: [...warnings] };
  } finally {
    restores.toReversed().forEach((restore) => restore());
  }
}

/** Warns when an arrow reads limits, which are the ones of the least capable device at build time */
export function watchLimits(limits: object, warn: (message: string) => void): void {
  for (const [name, value] of Object.entries(limits)) {
    Object.defineProperty(limits, name, {
      enumerable: true,
      configurable: true,
      get() {
        if (!new Error().stack?.includes(LIMIT_CHECK)) {
          warn(
            `root.device.limits.${name} was read at build time, as the ${value} every device has. Read it in a runtime() function to get the limit of the device.`,
          );
        }
        return value as unknown;
      },
    });
  }
}
