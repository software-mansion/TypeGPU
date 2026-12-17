import { $repr } from '../../shared/symbols.ts';

export class Probe<TPayload> {
  declare readonly [$repr]: TPayload;
}

export interface ProbeSets {
  get<T>(probe: Probe<T>): ReadonlySet<T>;
  entries(): Iterable<[Probe<unknown>, ReadonlySet<unknown>]>;
  readonly isEmpty: boolean;
}

interface Transform {
  probe: Probe<unknown>;
  apply: (payload: unknown) => unknown;
  outer: Transform | undefined;
}

const noPayloads: ReadonlySet<never> = new Set();

export class ProbeFrame implements ProbeSets {
  readonly #payloads = new Map<Probe<unknown>, Set<unknown>>();
  #transform: Transform | undefined;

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
    let value: unknown = payload;
    for (let t = this.#transform; t; t = t.outer) {
      if (t.probe === probe) {
        const { apply } = t;
        value = apply(value);
      }
    }
    let payloads = this.#payloads.get(probe);
    if (!payloads) this.#payloads.set(probe, (payloads = new Set()));
    payloads.add(value);
  }

  withTransform<T, R>(probe: Probe<T>, transform: (payload: T) => T, callback: () => R): R {
    const outer = this.#transform;
    this.#transform = { probe, apply: transform as Transform['apply'], outer };
    try {
      return callback();
    } finally {
      this.#transform = outer;
    }
  }
}
