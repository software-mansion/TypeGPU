/**
 * Interface sounds, synthesized with the Web Audio API: a mechanical keyboard
 * for typing, and a heavier key with a soft whoosh for sending a message.
 *
 * A key press is a few short, dry layers, each excited by noise:
 * - a tick: a few milliseconds of high-passed noise, the switch's contact,
 * - a body: a short impulse ringing through two narrow resonances, the keycap and case,
 * - a thud: a tiny low sine dropping in pitch, the key bottoming out.
 * The release, on key up, is a quieter and higher tick.
 */

const NOISE_SECONDS = 1;
const SILENT = 0.0001;

export type KeyKind = 'key' | 'space' | 'wide';

/** The QWERTY rows, used to pan each key to where it sits on the keyboard. */
const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function panOf(key: string): number {
  const lower = key.toLowerCase();
  for (const row of ROWS) {
    const col = row.indexOf(lower);
    if (col >= 0) {
      return ((col / (row.length - 1)) * 2 - 1) * 0.45;
    }
  }
  return 0;
}

/** A stable 0..1 value per key, so each key keeps its own slightly different sound. */
function characterOf(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

const jitter = (amount: number) => 1 + (Math.random() * 2 - 1) * amount;

/**
 * A pitch multiplier for one press of `key`: each key is tuned a little
 * differently, and every press varies a bit more. Letter keys vary the least,
 * so typing sounds even.
 */
function tuneOf(key: string, kind: KeyKind): number {
  const [spread, perPress] = kind === 'key' ? [0.05, 0.01] : [0.16, 0.03];
  return (1 - spread / 2 + characterOf(key) * spread) * jitter(perPress);
}

interface KeyVoice {
  /** The two resonances of the body, in Hz. */
  body: readonly [number, number];
  bodyGain: number;
  thud: number;
  tickGain: number;
  /** Seconds between the clicks of a stabilized key's rattle, or 0 for none. */
  rattle: number;
}

const VOICES: Record<KeyKind, KeyVoice> = {
  key: { body: [2100, 820], bodyGain: 1, thud: 380, tickGain: 0.5, rattle: 0 },
  wide: { body: [1500, 600], bodyGain: 1.1, thud: 300, tickGain: 0.45, rattle: 0.006 },
  space: { body: [1100, 430], bodyGain: 1.2, thud: 300, tickGain: 0.4, rattle: 0.009 },
};

export class Sfx {
  readonly #ctx: AudioContext;
  readonly #noise: AudioBuffer;
  readonly #output: GainNode;
  enabled = true;

  /** Sounds go straight to `destination`, so the orb doesn't react to them. */
  constructor(ctx: AudioContext, destination: AudioNode = ctx.destination) {
    this.#ctx = ctx;
    this.#output = ctx.createGain();
    this.#output.gain.value = 0.6;
    this.#output.connect(destination);

    const length = Math.round(NOISE_SECONDS * ctx.sampleRate);
    this.#noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.#noise.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }

  get #ready(): boolean {
    return this.enabled && this.#ctx.state === 'running';
  }

  /** A gain envelope: near-instant attack, then an exponential decay to silence. */
  #envelope(at: number, peak: number, decay: number, attack = 0.0008): GainNode {
    const env = this.#ctx.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(peak, at + attack);
    env.gain.exponentialRampToValueAtTime(SILENT, at + attack + decay);
    return env;
  }

  /** Plays a slice of the noise, from a random spot, through `chain`, then cleans up. */
  #noiseInto(at: number, duration: number, chain: AudioNode) {
    const source = this.#ctx.createBufferSource();
    source.buffer = this.#noise;
    source.connect(chain);
    source.start(at, Math.random() * (NOISE_SECONDS - duration));
    source.stop(at + duration);
    source.onended = () => source.disconnect();
  }

  #filter(type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode {
    const filter = this.#ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    return filter;
  }

  #panner(pan: number): StereoPannerNode {
    const panner = this.#ctx.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(this.#output);
    return panner;
  }

  /** The switch's contact: a few milliseconds of bright noise. */
  #tick(at: number, out: AudioNode, gain: number, cutoff: number, decay: number) {
    const highpass = this.#filter('highpass', cutoff, 0.7);
    highpass.connect(this.#envelope(at, gain, decay)).connect(out);
    this.#noiseInto(at, decay + 0.005, highpass);
  }

  /** The keycap and case: a short impulse ringing through two narrow resonances. */
  #body(at: number, out: AudioNode, frequencies: readonly [number, number], gain: number) {
    const impulse = this.#envelope(at, gain, 0.004);
    for (const [i, frequency] of frequencies.entries()) {
      const resonance = this.#filter('bandpass', frequency, i === 0 ? 14 : 9);
      const level = this.#ctx.createGain();
      level.gain.value = i === 0 ? 1.6 : 2.2;
      impulse.connect(resonance).connect(level).connect(out);
    }
    this.#noiseInto(at, 0.008, impulse);
  }

  /** The key bottoming out: a tiny sine, dropping in pitch. */
  #thud(at: number, out: AudioNode, frequency: number, gain: number, decay: number) {
    const osc = this.#ctx.createOscillator();
    osc.frequency.setValueAtTime(frequency, at);
    osc.frequency.exponentialRampToValueAtTime(frequency * 0.6, at + decay);
    const env = this.#envelope(at, gain, decay, 0.002);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + decay + 0.01);
    osc.onended = () => osc.disconnect();
  }

  /** A key going down. */
  press(key: string, kind: KeyKind = 'key') {
    if (!this.#ready) {
      return;
    }
    const at = this.#ctx.currentTime + 0.001;
    const voice = VOICES[kind];
    const out = this.#panner(kind === 'key' ? panOf(key) : 0);
    const tune = tuneOf(key, kind);
    const force = jitter(0.15);

    this.#tick(at, out, voice.tickGain * force, 1900 * tune, 0.003);
    // The bottom-out lands a few milliseconds after the contact.
    const bottom = at + 0.006 + Math.random() * 0.004;
    this.#body(bottom, out, [voice.body[0] * tune, voice.body[1] * tune], voice.bodyGain * force);
    this.#thud(bottom, out, voice.thud * tune, 0.3 * force, 0.04);
    if (voice.rattle > 0) {
      // The stabilizer bar of a wide key rattles right after.
      this.#tick(bottom + voice.rattle, out, voice.tickGain * 0.5 * force, 1500 * tune, 0.004);
      this.#body(bottom + voice.rattle * 1.7, out, voice.body, voice.bodyGain * 0.35 * force);
    }
  }

  /** A key coming back up: a quieter, higher click. */
  release(key: string, kind: KeyKind = 'key') {
    if (!this.#ready) {
      return;
    }
    const at = this.#ctx.currentTime + 0.001;
    const voice = VOICES[kind];
    const out = this.#panner(kind === 'key' ? panOf(key) : 0);
    const tune = tuneOf(key, kind) * 1.05;
    const force = jitter(0.2) * 0.6;

    this.#tick(at, out, voice.tickGain * force, 2800 * tune, 0.003);
    this.#body(
      at + 0.002,
      out,
      [voice.body[0] * tune, voice.body[1] * tune],
      voice.bodyGain * force,
    );
  }

  /** Sending a message: a heavy key going down, and a soft, low whoosh trailing off. */
  send() {
    if (!this.#ready) {
      return;
    }
    this.press('Enter', 'space');

    const at = this.#ctx.currentTime + 0.015;
    const duration = 0.32;
    const sweep = this.#filter('bandpass', 700, 2.5);
    sweep.frequency.setValueAtTime(700, at);
    sweep.frequency.exponentialRampToValueAtTime(160, at + duration);
    // Eases in, unlike a key, so it reads as air rather than a hit.
    const env = this.#ctx.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.5, at + 0.06);
    env.gain.exponentialRampToValueAtTime(SILENT, at + duration);
    sweep.connect(env).connect(this.#output);
    this.#noiseInto(at, duration + 0.01, sweep);
  }

  destroy() {
    this.#output.disconnect();
  }
}
