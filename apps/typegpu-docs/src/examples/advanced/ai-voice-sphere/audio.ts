/**
 * Plays the synthesized clips back to back, and measures how loud they are
 * as they play, so the orb can react to them.
 */

export interface AudioLevels {
  /** Overall loudness, 0..1. */
  level: number;
  /** Loudness of the low (~80-400 Hz), mid (~400-2000 Hz) and high (~2-8 kHz) bands, 0..1. */
  low: number;
  mid: number;
  high: number;
}

const BAND_EDGES_HZ = [80, 400, 2000, 8000] as const;
const FADE_SECONDS = 0.006;
/** Gap between consecutive sentences. */
const SENTENCE_GAP_SECONDS = 0.12;
/** How far ahead a clip is scheduled when nothing is playing, so it starts cleanly. */
const START_DELAY_SECONDS = 0.03;

export class AudioPlayer {
  readonly #ctx = new AudioContext();
  readonly #analyser: AnalyserNode;
  readonly #output: GainNode;
  readonly #timeData: Float32Array<ArrayBuffer>;
  readonly #freqData: Float32Array<ArrayBuffer>;
  readonly #sources = new Set<AudioBufferSourceNode>();
  #queuedUntil = 0;
  readonly #smoothed: AudioLevels = { level: 0, low: 0, mid: 0, high: 0 };

  constructor() {
    this.#analyser = this.#ctx.createAnalyser();
    this.#analyser.fftSize = 1024;
    this.#analyser.smoothingTimeConstant = 0.6;
    this.#output = this.#ctx.createGain();
    this.#output.connect(this.#analyser);
    this.#analyser.connect(this.#ctx.destination);
    this.#timeData = new Float32Array(this.#analyser.fftSize);
    this.#freqData = new Float32Array(this.#analyser.frequencyBinCount);
  }

  /** The audio context everything plays through, shared with the interface sounds. */
  get context(): AudioContext {
    return this.#ctx;
  }

  /** Has to be called from a user gesture, at least once, for audio to play. */
  resume() {
    if (this.#ctx.state === 'suspended') {
      void this.#ctx.resume();
    }
  }

  /** True while there is still audio queued to play. */
  get playing(): boolean {
    return this.#queuedUntil > this.#ctx.currentTime;
  }

  /** Seconds of audio queued but not yet played. */
  get secondsQueued(): number {
    return Math.max(0, this.#queuedUntil - this.#ctx.currentTime);
  }

  /**
   * Queues a mono clip right after whatever is playing, `gap` seconds after it.
   * Resolves when the clip ends.
   */
  enqueue(samples: Float32Array, sampleRate: number, gap = SENTENCE_GAP_SECONDS): Promise<void> {
    const fade = Math.min(Math.floor(FADE_SECONDS * sampleRate), samples.length >> 1);
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      samples[i] *= g;
      samples[samples.length - 1 - i] *= g;
    }

    const buffer = this.#ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);

    const source = this.#ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#output);

    const now = this.#ctx.currentTime;
    const start = Math.max(this.#queuedUntil + gap, now + START_DELAY_SECONDS);
    source.start(start);
    this.#queuedUntil = start + buffer.duration;
    this.#sources.add(source);

    return new Promise((resolve) => {
      source.onended = () => {
        this.#sources.delete(source);
        resolve();
      };
    });
  }

  /** Stops everything that is playing or queued. */
  stop() {
    for (const source of this.#sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.#sources.clear();
    this.#queuedUntil = 0;
  }

  /** Smoothed loudness of what is playing right now: rises fast, falls slower. */
  measure(dt: number): AudioLevels {
    this.#analyser.getFloatTimeDomainData(this.#timeData);
    let sum = 0;
    for (const s of this.#timeData) {
      sum += s * s;
    }
    const rms = Math.sqrt(sum / this.#timeData.length);

    this.#analyser.getFloatFrequencyData(this.#freqData);
    const binHz = this.#ctx.sampleRate / this.#analyser.fftSize;
    const bands = [0, 0, 0];
    for (let b = 0; b < 3; b++) {
      const from = Math.max(1, Math.floor(BAND_EDGES_HZ[b] / binHz));
      const to = Math.min(this.#freqData.length, Math.ceil(BAND_EDGES_HZ[b + 1] / binHz));
      let energy = 0;
      for (let i = from; i < to; i++) {
        energy += 10 ** ((this.#freqData[i] ?? -Infinity) / 10);
      }
      const db = 10 * Math.log10(energy / Math.max(1, to - from) + 1e-12);
      // Maps -70 dB..-20 dB to 0..1.
      bands[b] = Math.min(1, Math.max(0, (db + 70) / 50));
    }

    const target: AudioLevels = {
      level: Math.min(1, rms * 5),
      low: bands[0],
      mid: bands[1],
      high: bands[2],
    };
    for (const key of ['level', 'low', 'mid', 'high'] as const) {
      const rate = target[key] > this.#smoothed[key] ? 30 : 6;
      this.#smoothed[key] += (target[key] - this.#smoothed[key]) * (1 - Math.exp(-rate * dt));
    }
    return this.#smoothed;
  }

  destroy() {
    this.stop();
    void this.#ctx.close();
  }
}
