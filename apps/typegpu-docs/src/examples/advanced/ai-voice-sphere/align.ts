/**
 * Rough text-to-audio alignment, for cutting a synthesized clip right before
 * a given word. Reverb doesn't report where each word lands, so the clip's
 * speech (its loud span) is spread over the text by character weights, where
 * punctuation counts as a pause and spaces as short gaps. A cut then snaps to
 * the quietest moment nearby, which is usually the gap between two words.
 *
 * Adapted from Mumbletoy (https://github.com/iwoplaza/mumbletoy).
 */

const FRAME_SECONDS = 0.01;
/** Frames this far below the loudest one count as silence. */
const SPEECH_DB = -35;

function weightOf(char: string): number {
  if (/[\p{L}\p{N}]/u.test(char)) {
    return 1;
  }
  if (/\s/.test(char)) {
    return 0.6;
  }
  if (',;:'.includes(char)) {
    return 2.5;
  }
  if ('.!?…'.includes(char)) {
    return 3;
  }
  return 0.3;
}

export class Alignment {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly text: string;
  /** Seconds into the clip where speech starts and ends. */
  readonly speechStart: number;
  readonly speechEnd: number;
  readonly #energy: Float32Array;
  readonly #cumulativeWeight: Float32Array;

  constructor(samples: Float32Array, sampleRate: number, text: string) {
    this.samples = samples;
    this.sampleRate = sampleRate;
    this.text = text;
    const hop = Math.round(FRAME_SECONDS * sampleRate);
    const frames = Math.max(1, Math.floor(samples.length / hop));
    this.#energy = new Float32Array(frames);
    let peak = 1e-12;
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      for (let i = f * hop; i < (f + 1) * hop && i < samples.length; i++) {
        sum += samples[i] * samples[i];
      }
      this.#energy[f] = sum / hop;
      peak = Math.max(peak, sum / hop);
    }

    const loud = peak * 10 ** (SPEECH_DB / 10);
    let first = 0;
    let last = frames - 1;
    while (first < last && this.#energy[first] < loud) {
      first++;
    }
    while (last > first && this.#energy[last] < loud) {
      last--;
    }
    this.speechStart = first * FRAME_SECONDS;
    this.speechEnd = (last + 1) * FRAME_SECONDS;

    this.#cumulativeWeight = new Float32Array(text.length + 1);
    for (let i = 0; i < text.length; i++) {
      this.#cumulativeWeight[i + 1] = this.#cumulativeWeight[i] + weightOf(text[i]);
    }
  }

  get duration(): number {
    return this.samples.length / this.sampleRate;
  }

  /** Estimated seconds into the clip where character `index` of the text is spoken. */
  timeOf(index: number): number {
    const total = this.#cumulativeWeight[this.text.length] || 1;
    const clamped = Math.max(0, Math.min(this.text.length, index));
    const fraction = this.#cumulativeWeight[clamped] / total;
    return this.speechStart + (this.speechEnd - this.speechStart) * fraction;
  }

  /** The quietest moment within ±`radius` seconds of `t`, slightly favoring ones close to `t`. */
  quietNear(t: number, radius: number): number {
    const from = Math.max(0, t - radius);
    const to = Math.min(this.duration, t + radius);
    if (to <= from) {
      return Math.min(Math.max(t, 0), this.duration);
    }
    let best = t;
    let bestEnergy = Number.POSITIVE_INFINITY;
    const lastFrame = Math.min(Math.floor(to / FRAME_SECONDS), this.#energy.length - 1);
    for (let f = Math.floor(from / FRAME_SECONDS); f <= lastFrame; f++) {
      const energy = this.#energy[f] * (1 + Math.abs(f * FRAME_SECONDS - t) / radius);
      if (energy < bestEnergy) {
        bestEnergy = energy;
        best = f * FRAME_SECONDS;
      }
    }
    return Math.min(Math.max(best, from), to);
  }
}
