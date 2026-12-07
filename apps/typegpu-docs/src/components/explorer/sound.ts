/**
 * A tiny foley synth that accentuates the resolution trace: clicks for nodes, thumps for
 * statements, slides for moving along the call stack, and dings on a D major pentatonic scale
 * for finished functions. Everything is synthesized on the fly, kept quiet and short.
 */

const STORAGE_KEY = 'shader-explorer:sound';
/** D major pentatonic, as semitones above D4. Any of its notes sound fine together. */
const SCALE = [0, 2, 4, 7, 9];
const ROOT_MIDI = 62;
/** Clicks closer together than this are dropped, so scrubbing patters instead of buzzing. */
const MIN_CLICK_GAP = 0.028;

const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** The `degree`th note of the scale, continuing into higher octaves. */
export const scaleNote = (degree: number) => {
  const octave = Math.floor(degree / SCALE.length);
  const step = SCALE[((degree % SCALE.length) + SCALE.length) % SCALE.length];
  return midiToHz(ROOT_MIDI + octave * 12 + step);
};

const jitter = (amount: number) => 1 + (Math.random() * 2 - 1) * amount;

class TraceSynth {
  #ctx: AudioContext | undefined;
  #master: GainNode | undefined;
  #room: GainNode | undefined;
  #noise: AudioBuffer | undefined;
  #lastClick = 0;
  /** Sources scheduled to start later, which an interruption should silence. */
  #scheduled: { source: AudioScheduledSourceNode; start: number }[] = [];
  muted: boolean;

  constructor() {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage can be unavailable, e.g. in private windows. Sound then starts muted.
    }
    this.muted = stored !== 'on';
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    try {
      window.localStorage.setItem(STORAGE_KEY, muted ? 'off' : 'on');
    } catch {
      // Only the preference is lost.
    }
    if (!muted) {
      this.#context();
      this.ding(4, { gain: 0.5 });
    }
  }

  /** The audio graph, created on first use. Browsers only let it start after a user gesture. */
  #context() {
    if (!this.#ctx) {
      const ctx = new AudioContext();
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.ratio.value = 4;
      compressor.connect(ctx.destination);
      const master = ctx.createGain();
      master.gain.value = 0.32;
      master.connect(compressor);

      // A short, dark room for the tonal sounds to sit in.
      const reverb = ctx.createConvolver();
      const length = Math.floor(ctx.sampleRate * 0.9);
      const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
      for (let channel = 0; channel < 2; channel++) {
        const data = impulse.getChannelData(channel);
        for (let index = 0; index < length; index++) {
          data[index] = (Math.random() * 2 - 1) * (1 - index / length) ** 3;
        }
      }
      reverb.buffer = impulse;
      const room = ctx.createGain();
      room.gain.value = 0.22;
      room.connect(reverb).connect(master);

      const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const samples = noise.getChannelData(0);
      for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1;

      this.#ctx = ctx;
      this.#master = master;
      this.#room = room;
      this.#noise = noise;
    }
    if (this.#ctx.state === 'suspended') void this.#ctx.resume();
    return this.#ctx;
  }

  #ready() {
    if (this.muted) return undefined;
    const ctx = this.#context();
    // oxlint-disable-next-line typescript/no-non-null-assertion -- Created along with the context.
    return { ctx, master: this.#master!, room: this.#room!, noise: this.#noise! };
  }

  #schedule(source: AudioScheduledSourceNode, start: number, stop: number, offset?: number) {
    if (offset !== undefined && source instanceof AudioBufferSourceNode) {
      source.start(start, offset);
    } else {
      source.start(start);
    }
    source.stop(stop);
    const ctx = this.#ctx;
    if (ctx && start > ctx.currentTime + 0.01) {
      this.#scheduled.push({ source, start });
      source.addEventListener('ended', () => {
        this.#scheduled = this.#scheduled.filter((entry) => entry.source !== source);
      });
    }
  }

  /** Silences sounds queued for later, such as the rest of a call's pulse. */
  interrupt() {
    const now = this.#ctx?.currentTime ?? 0;
    for (const { source, start } of this.#scheduled) {
      if (start > now) source.stop();
    }
    this.#scheduled = [];
  }

  /** A short burst of filtered noise, the basic unit of everything tactile. */
  click({
    pitch = 2600,
    gain = 0.5,
    decay = 0.018,
    delay = 0,
    force = false,
  }: { pitch?: number; gain?: number; decay?: number; delay?: number; force?: boolean } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, master, noise } = audio;
    const time = ctx.currentTime + delay;
    if (!force && delay === 0) {
      if (time - this.#lastClick < MIN_CLICK_GAP) return;
      this.#lastClick = time;
    }
    const source = ctx.createBufferSource();
    source.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = pitch * jitter(0.08);
    filter.Q.value = 2.2;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(gain * jitter(0.15), time + 0.002);
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + decay);
    source.connect(filter).connect(envelope).connect(master);
    // Read from a different part of the noise each time, so clicks don't sound identical.
    this.#schedule(source, time, time + decay + 0.02, Math.random() * 0.9);
  }

  /** A small, soft knock: a sine that drops in pitch, with a little noise on top. */
  thump({
    pitch = 120,
    gain = 0.6,
    delay = 0,
  }: { pitch?: number; gain?: number; delay?: number } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, master } = audio;
    const time = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch * 1.9, time);
    osc.frequency.exponentialRampToValueAtTime(pitch, time + 0.05);
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(gain, time + 0.004);
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + 0.14);
    osc.connect(envelope).connect(master);
    this.#schedule(osc, time, time + 0.16);
    this.click({ pitch: 700, gain: gain * 0.35, decay: 0.03, delay, force: true });
  }

  /** A soft glide with a breath of air, for frames moving along the call stack. */
  slide({
    direction,
    delay = 0,
    duration = 0.42,
  }: {
    direction: 'down' | 'up';
    delay?: number;
    duration?: number;
  }) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, master, noise } = audio;
    const time = ctx.currentTime + delay;
    const [from, to] =
      direction === 'down' ? [scaleNote(7), scaleNote(2)] : [scaleNote(2), scaleNote(7)];

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(from, time);
    osc.frequency.exponentialRampToValueAtTime(to, time + duration);
    const tone = ctx.createGain();
    tone.gain.setValueAtTime(0, time);
    tone.gain.linearRampToValueAtTime(0.07, time + duration * 0.4);
    tone.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 1400;
    osc.connect(soften).connect(tone).connect(master);
    this.#schedule(osc, time, time + duration + 0.05);

    const air = ctx.createBufferSource();
    air.buffer = noise;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 1.4;
    band.frequency.setValueAtTime(direction === 'down' ? 2400 : 900, time);
    band.frequency.exponentialRampToValueAtTime(direction === 'down' ? 900 : 2400, time + duration);
    const breath = ctx.createGain();
    breath.gain.setValueAtTime(0, time);
    breath.gain.linearRampToValueAtTime(0.09, time + duration * 0.5);
    breath.gain.linearRampToValueAtTime(0, time + duration);
    air.connect(band).connect(breath).connect(master);
    this.#schedule(air, time, time + duration + 0.05);
  }

  /** A small bell on the `degree`th note of the scale. */
  ding(degree: number, { delay = 0, gain = 1 }: { delay?: number; gain?: number } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, master, room } = audio;
    const time = ctx.currentTime + delay;
    const base = scaleNote(degree);
    // Inharmonic partials, each fading faster than the last, give it a struck-metal sound.
    for (const [ratio, level, decay] of [
      [1, 0.16, 1.3],
      [2.76, 0.05, 0.45],
      [5.4, 0.025, 0.2],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.frequency.value = base * ratio;
      const envelope = ctx.createGain();
      envelope.gain.setValueAtTime(0, time);
      envelope.gain.linearRampToValueAtTime(level * gain, time + 0.004);
      envelope.gain.exponentialRampToValueAtTime(0.0001, time + decay);
      osc.connect(envelope);
      envelope.connect(master);
      envelope.connect(room);
      this.#schedule(osc, time, time + decay + 0.05);
    }
  }

  /** A quick run along the scale, like a pluck dragged across strings. */
  run(degrees: number[], { gap = 0.055, delay = 0 }: { gap?: number; delay?: number } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, master, room } = audio;
    degrees.forEach((degree, index) => {
      const time = ctx.currentTime + delay + index * gap;
      const last = index === degrees.length - 1;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = scaleNote(degree);
      const envelope = ctx.createGain();
      const decay = last ? 0.9 : 0.22;
      envelope.gain.setValueAtTime(0, time);
      envelope.gain.linearRampToValueAtTime(last ? 0.12 : 0.08, time + 0.003);
      envelope.gain.exponentialRampToValueAtTime(0.0001, time + decay);
      osc.connect(envelope);
      envelope.connect(master);
      envelope.connect(room);
      this.#schedule(osc, time, time + decay + 0.05);
    });
  }
}

let instance: TraceSynth | undefined;
/** The page's one synth, created on first use so nothing touches audio during rendering. */
export function synth() {
  instance ??= new TraceSynth();
  return instance;
}
