/** What a placeholder throws when code needs to know what it stands for */
export class UnknownValue extends Error {}

/**
 * Stands for a value known only at runtime, for code to run without knowing it (tracing). This is
 * as far as a `Proxy` can go: it sees what's read from it and what it's called with, and is asked
 * for a primitive by operators that need one. The others go on with the placeholder itself.
 */
export function placeholder(path: string): never {
  return new Proxy(() => {}, {
    get(_, key) {
      if (key === Symbol.toPrimitive) {
        return (hint: string) => {
          throw new UnknownValue(`${path} used as a ${hint}`);
        };
      }
      return typeof key === 'symbol' ? undefined : placeholder(`${path}.${key}`);
    },
    apply: () => placeholder(`${path}()`),
  }) as never;
}
