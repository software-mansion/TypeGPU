import { $repr } from '../../shared/symbols.ts';

export class Probe<TPayload> {
  declare readonly [$repr]: TPayload;
}

export interface ProbeSets {
  get<T>(probe: Probe<T>): ReadonlySet<T>;
  entries(): Iterable<[Probe<unknown>, ReadonlySet<unknown>]>;
  readonly isEmpty: boolean;
}

type Transform = (payload: unknown) => unknown;

const noPayloads: ReadonlySet<never> = new Set();

export class ProbeFrame implements ProbeSets {
  readonly #payloads = new Map<Probe<unknown>, Set<unknown>>();
  readonly #transforms = new Map<Probe<unknown>, Transform[]>();

  get<T>(probe: Probe<T>): ReadonlySet<T> {
    return (this.#payloads.get(probe) ?? noPayloads) as ReadonlySet<T>;
  }

  entries(): Iterable<[Probe<unknown>, ReadonlySet<unknown>]> {
    return this.#payloads.entries();
  }

  get isEmpty() {
    return this.#payloads.size === 0;
  }

  report<T>(probe: Probe<T>, payload: T): void {
    // Called for every payload of a cached item that's reused, so no allocations unless needed
    let transformed: unknown = payload;
    const transforms = this.#transforms.get(probe);
    if (transforms !== undefined) {
      for (let i = transforms.length - 1; i >= 0; i--) {
        transformed = (transforms[i] as Transform)(transformed);
      }
    }

    const payloads = this.#payloads.get(probe);
    if (payloads === undefined) {
      this.#payloads.set(probe, new Set([transformed]));
    } else {
      payloads.add(transformed);
    }
  }

  withTransform<T, R>(probe: Probe<T>, transform: (payload: T) => T, callback: () => R): R {
    const outer = this.#transforms.get(probe) ?? [];
    this.#transforms.set(probe, [...outer, transform as Transform]);
    try {
      return callback();
    } finally {
      this.#transforms.set(probe, outer);
    }
  }
}
