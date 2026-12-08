/**
 * Interface sounds, synthesized from filtered noise: a soft click for every key
 * typed, and a lower "whoosh" when a message is sent.
 */

const NOISE_SECONDS = 1;

export class Sfx {
  readonly #ctx: AudioContext;
  readonly #noise: AudioBuffer;
  readonly #output: GainNode;
  enabled = true;

  /** Sounds go straight to `destination`, so the orb doesn't react to them. */
  constructor(ctx: AudioContext, destination: AudioNode = ctx.destination) {
    this.#ctx = ctx;
    this.#output = ctx.createGain();
    this.#output.connect(destination);

    const length = Math.round(NOISE_SECONDS * ctx.sampleRate);
    this.#noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.#noise.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }

  /** Noise through a band-pass filter, with a fast attack and an exponential decay. */
  #burst(opts: {
    frequency: number;
    frequencyEnd?: number;
    q: number;
    gain: number;
    duration: number;
  }) {
    if (!this.enabled || this.#ctx.state !== 'running') {
      return;
    }
    const now = this.#ctx.currentTime;
    const end = now + opts.duration;

    const source = this.#ctx.createBufferSource();
    source.buffer = this.#noise;

    const filter = this.#ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = opts.q;
    filter.frequency.setValueAtTime(opts.frequency, now);
    if (opts.frequencyEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(opts.frequencyEnd, end);
    }

    const envelope = this.#ctx.createGain();
    envelope.gain.setValueAtTime(0, now);
    envelope.gain.linearRampToValueAtTime(opts.gain, now + 0.002);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);

    source.connect(filter).connect(envelope).connect(this.#output);
    // A random spot in the noise, so no two clicks sound exactly alike.
    source.start(now, Math.random() * (NOISE_SECONDS - opts.duration));
    source.stop(end + 0.01);
    source.onended = () => source.disconnect();
  }

  /** A short, bright tick for a typed key. Whitespace and deletions are a bit duller. */
  click(kind: 'key' | 'space' | 'delete' = 'key') {
    const base = kind === 'key' ? 4200 : kind === 'space' ? 2600 : 3200;
    this.#burst({
      frequency: base * (0.85 + Math.random() * 0.3),
      q: 3,
      gain: 0.35 + Math.random() * 0.1,
      duration: 0.03,
    });
  }

  /** A lower, longer sweep, for sending a message. */
  send() {
    this.#burst({ frequency: 900, frequencyEnd: 180, q: 5, gain: 1.4, duration: 0.28 });
    // A soft, low thump underneath.
    this.#burst({ frequency: 140, frequencyEnd: 70, q: 2, gain: 1.2, duration: 0.12 });
  }

  destroy() {
    this.#output.disconnect();
  }
}
