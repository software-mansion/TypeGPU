/**
 * A tiny foley synth that accentuates the resolution trace: clicks for nodes, thumps for
 * statements, slides for moving along the call stack, and soft bowl tones on a D major
 * pentatonic scale for finished functions. Everything is synthesized on the fly, kept quiet and
 * short.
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

/**
 * The impulse response of a small, softly furnished room: a handful of early reflections and
 * a quick, darkening tail, slightly different per ear.
 */
function smallRoom(ctx: BaseAudioContext) {
  const length = Math.floor(ctx.sampleRate * 0.3);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    let smoothed = 0;
    for (let index = 0; index < length; index++) {
      const t = index / ctx.sampleRate;
      // Higher frequencies die out first, so the tail is low-passed more as it goes.
      const damping = 0.35 + 0.6 * (t / 0.3);
      smoothed += (Math.random() * 2 - 1 - smoothed) * (1 - damping);
      data[index] = smoothed * Math.exp(-t / 0.055);
    }
    for (const [ms, level] of [
      [6, 0.5],
      [11, 0.35],
      [17, 0.28],
      [26, 0.18],
    ]) {
      const index = Math.floor(((ms + channel * 1.3) / 1000) * ctx.sampleRate);
      data[index] += channel ? -level : level;
    }
  }
  return impulse;
}

class TraceSynth {
  #ctx: AudioContext | undefined;
  #master: GainNode | undefined;
  #dry: GainNode | undefined;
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

      // A very small room that everything passes through, so the sounds share a space.
      const space = ctx.createConvolver();
      space.buffer = smallRoom(ctx);
      const spaceLevel = ctx.createGain();
      spaceLevel.gain.value = 0.14;
      master.connect(space).connect(spaceLevel).connect(compressor);

      // Clicks sit right up close, outside the room, so they stay crisp against the knocks.
      const dry = ctx.createGain();
      dry.gain.value = master.gain.value;
      dry.connect(compressor);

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
      this.#dry = dry;
      this.#room = room;
      this.#noise = noise;
    }
    if (this.#ctx.state === 'suspended') void this.#ctx.resume();
    return this.#ctx;
  }

  #ready() {
    if (this.muted) return undefined;
    const ctx = this.#context();
    /* oxlint-disable typescript/no-non-null-assertion -- Created along with the context. */
    return {
      ctx,
      master: this.#master!,
      dry: this.#dry!,
      room: this.#room!,
      noise: this.#noise!,
    };
    /* oxlint-enable typescript/no-non-null-assertion */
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

  /**
   * A dry, tactile tick, like a small switch or a ratchet catching: a couple of micro-bursts of
   * noise in quick succession (the contact bouncing), each through a tight resonance that gives
   * it a pitch, with a bright edge on the very first one. Kept out of the room on purpose.
   */
  click({
    pitch = 2600,
    gain = 0.5,
    decay = 0.018,
    delay = 0,
    force = false,
  }: { pitch?: number; gain?: number; decay?: number; delay?: number; force?: boolean } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, dry, noise } = audio;
    const time = ctx.currentTime + delay;
    if (!force && delay === 0) {
      if (time - this.#lastClick < MIN_CLICK_GAP) return;
      this.#lastClick = time;
    }
    const level = gain * jitter(0.15);
    const center = pitch * jitter(0.06);

    // The contact, then one or two smaller bounces a few milliseconds apart.
    const grains: [at: number, level: number][] = [[0, 1]];
    let at = 0;
    for (let bounce = 0; bounce < (Math.random() < 0.4 ? 2 : 1); bounce++) {
      at += 0.0018 + Math.random() * 0.0035;
      grains.push([at, 0.45 / (bounce + 1) + Math.random() * 0.15]);
    }
    const length = at + decay;

    const source = ctx.createBufferSource();
    source.buffer = noise;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, time);
    for (const [offset, strength] of grains) {
      envelope.gain.setValueAtTime(level * strength, time + offset);
      envelope.gain.setTargetAtTime(0, time + offset, decay / (offset ? 9 : 5));
    }
    source.connect(envelope);

    const pan = ctx.createStereoPanner();
    pan.pan.value = (Math.random() * 2 - 1) * 0.25;
    pan.connect(dry);

    // The body: a tight resonance that rings for a moment and gives the tick its pitch.
    const body = ctx.createBiquadFilter();
    body.type = 'bandpass';
    body.frequency.value = center;
    body.Q.value = 7 + Math.random() * 3;
    const bodyLevel = ctx.createGain();
    bodyLevel.gain.value = 2.2;
    envelope.connect(body).connect(bodyLevel).connect(pan);

    // A second, inharmonic resonance, so it reads as an object rather than a filter sweep.
    const overtone = ctx.createBiquadFilter();
    overtone.type = 'bandpass';
    overtone.frequency.value = center * (1.71 + Math.random() * 0.08);
    overtone.Q.value = 9;
    const overtoneLevel = ctx.createGain();
    overtoneLevel.gain.value = 0.9;
    envelope.connect(overtone).connect(overtoneLevel).connect(pan);

    // The edge: a sliver of unfiltered high end on the first contact only.
    const edgeSource = ctx.createBufferSource();
    edgeSource.buffer = noise;
    const edge = ctx.createBiquadFilter();
    edge.type = 'highpass';
    edge.frequency.value = Math.max(5000, center * 2);
    const edgeEnvelope = ctx.createGain();
    edgeEnvelope.gain.setValueAtTime(level * 0.35, time);
    edgeEnvelope.gain.setTargetAtTime(0, time, 0.0004);
    edgeSource.connect(edge).connect(edgeEnvelope).connect(pan);

    // Read from a different part of the noise each time, so clicks don't sound identical.
    this.#schedule(source, time, time + length + 0.02, Math.random() * 0.9);
    this.#schedule(edgeSource, time, time + 0.006, Math.random() * 0.9);
  }

  /**
   * A small knock on something wooden, built the way struck objects actually sound: a handful
   * of inharmonic modes, each ringing out at its own rate, set off by a short burst of noise.
   * Every hit varies a little in pitch, decay, brightness and placement, so none repeat.
   */
  thump({
    pitch = 200,
    gain = 0.5,
    delay = 0,
  }: { pitch?: number; gain?: number; delay?: number } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, noise } = audio;
    const time = ctx.currentTime + delay;
    const velocity = gain * jitter(0.12);
    const base = pitch * jitter(0.03);

    // Each hit gets its own spot in the stereo field and a touch of saturation on the way out.
    const out = ctx.createGain();
    out.gain.value = 0.38;
    const pan = ctx.createStereoPanner();
    pan.pan.value = (Math.random() * 2 - 1) * 0.18;
    out.connect(pan).connect(this.#warmth(ctx));

    // Modes of a small wooden block: ratios, relative levels and how long each one rings.
    // Harder hits bring out the upper modes more.
    const modes = [
      [1, 1, 0.13],
      [2.57, 0.5 + velocity * 0.3, 0.07],
      [4.21, 0.22 + velocity * 0.25, 0.04],
      [6.83, 0.08 + velocity * 0.2, 0.022],
    ] as const;
    for (const [ratio, level, decay] of modes) {
      const frequency = base * ratio * jitter(0.012);
      const ring = decay * jitter(0.15);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      // Struck wood settles down onto its pitch over the first few milliseconds.
      osc.frequency.setValueAtTime(frequency * 1.025, time);
      osc.frequency.exponentialRampToValueAtTime(frequency, time + 0.018);
      const envelope = ctx.createGain();
      envelope.gain.setValueAtTime(0, time);
      envelope.gain.linearRampToValueAtTime(level * velocity, time + 0.0015);
      envelope.gain.exponentialRampToValueAtTime(0.0001, time + ring);
      osc.connect(envelope).connect(out);
      this.#schedule(osc, time, time + ring + 0.02);
    }

    // The strike: a few milliseconds of noise, brighter for harder hits, with a resonant body.
    const strike = ctx.createBufferSource();
    strike.buffer = noise;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 1400 + velocity * 4000;
    const body = ctx.createBiquadFilter();
    body.type = 'peaking';
    body.frequency.value = base * 2.57;
    body.Q.value = 4;
    body.gain.value = 9;
    const strikeLevel = ctx.createGain();
    strikeLevel.gain.setValueAtTime(0, time);
    strikeLevel.gain.linearRampToValueAtTime(velocity * 0.9, time + 0.0008);
    strikeLevel.gain.exponentialRampToValueAtTime(0.0001, time + 0.012 * jitter(0.2));
    strike.connect(tone).connect(body).connect(strikeLevel).connect(out);
    this.#schedule(strike, time, time + 0.03, Math.random() * 0.9);
  }

  #shaper: WaveShaperNode | undefined;
  /** Soft saturation shared by the knocks, rounding off their peaks like a real surface does. */
  #warmth(ctx: AudioContext) {
    if (!this.#shaper) {
      const curve = new Float32Array(1024);
      for (let index = 0; index < curve.length; index++) {
        const x = (index / (curve.length - 1)) * 2 - 1;
        curve[index] = Math.tanh(x * 1.8) / Math.tanh(1.8);
      }
      this.#shaper = ctx.createWaveShaper();
      this.#shaper.curve = curve;
      this.#shaper.oversample = '2x';
      this.#shaper.connect(this.#master as GainNode);
    }
    return this.#shaper;
  }

  /**
   * Frames moving along the call stack: a gust of air that sweeps across the stereo field,
   * fluttering as it goes, with a few small glass chimes brushed along the scale in the
   * direction of travel, and a faint, wavering glide underneath holding it together. Down the
   * stack it falls in pitch, back up it rises. No two are quite the same.
   */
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
    const { ctx, master, room, noise } = audio;
    const time = ctx.currentTime + delay;
    const end = time + duration;
    const down = direction === 'down';
    const [fromDegree, toDegree] = down ? [7, 2] : [2, 7];

    // Everything travels across the stereo field together, the way something passing by does.
    const out = ctx.createGain();
    out.gain.value = 0.8;
    const pan = ctx.createStereoPanner();
    const sweep = (down ? 1 : -1) * (0.2 + Math.random() * 0.15);
    pan.pan.setValueAtTime(-sweep, time);
    pan.pan.linearRampToValueAtTime(sweep, end);
    out.connect(pan);
    pan.connect(master);
    pan.connect(room);

    // The gust: noise through two bands moving together, like air through a narrow gap, with a
    // flutter that wavers their pitch.
    const air = ctx.createBufferSource();
    air.buffer = noise;
    const [low, high] = down ? [2600, 700] : [700, 2600];
    const flutter = ctx.createOscillator();
    flutter.frequency.value = 5 + Math.random() * 5;
    const flutterDepth = ctx.createGain();
    flutterDepth.gain.value = 0.08;
    flutter.connect(flutterDepth);
    const breath = ctx.createGain();
    breath.gain.setValueAtTime(0, time);
    breath.gain.linearRampToValueAtTime(
      0.06 * jitter(0.15),
      time + duration * (0.3 + Math.random() * 0.2),
    );
    breath.gain.linearRampToValueAtTime(0, end);
    for (const [ratio, q, level] of [
      [1, 1.6, 1],
      [1.9 * jitter(0.05), 7, 0.6],
    ] as const) {
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = q;
      band.frequency.setValueAtTime(low * ratio, time);
      band.frequency.exponentialRampToValueAtTime(high * ratio, end);
      // Detune is in cents, so the flutter scales along with the sweep.
      const cents = ctx.createGain();
      cents.gain.value = 1200;
      flutterDepth.connect(cents).connect(band.detune);
      const bandLevel = ctx.createGain();
      bandLevel.gain.value = level;
      air.connect(band).connect(bandLevel).connect(breath);
    }
    breath.connect(out);
    this.#schedule(air, time, end + 0.05, Math.random() * 0.5);
    this.#schedule(flutter, time, end + 0.05);

    // The glide: a soft sine between the two notes, with a slow, uneven waver.
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(scaleNote(fromDegree), time);
    osc.frequency.exponentialRampToValueAtTime(scaleNote(toDegree), end);
    const waver = ctx.createOscillator();
    waver.frequency.value = 3 + Math.random() * 2;
    const waverDepth = ctx.createGain();
    waverDepth.gain.value = 12;
    waver.connect(waverDepth).connect(osc.detune);
    const tone = ctx.createGain();
    tone.gain.setValueAtTime(0, time);
    tone.gain.linearRampToValueAtTime(0.03, time + duration * 0.4);
    tone.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(tone).connect(out);
    this.#schedule(osc, time, end + 0.05);
    this.#schedule(waver, time, end + 0.05);

    // The chimes: a few notes brushed along the scale, unevenly spaced, loudest mid-way.
    const step = Math.sign(toDegree - fromDegree);
    const notes: number[] = [];
    for (let degree = fromDegree; degree !== toDegree + step; degree += step) {
      if (Math.random() < 0.75) notes.push(degree);
    }
    notes.forEach((degree, index) => {
      const progress = (index + 0.5 * Math.random()) / notes.length;
      const at = time + duration * (0.08 + 0.8 * progress);
      const level = 0.022 * Math.sin(Math.PI * (0.15 + 0.7 * progress)) * jitter(0.3);
      const ring = 0.1 + Math.random() * 0.08;
      const frequency = scaleNote(degree + 5) * jitter(0.003);
      for (const [ratio, share] of [
        [1, 1],
        [2.76, 0.25],
      ] as const) {
        const chime = ctx.createOscillator();
        chime.frequency.value = frequency * ratio;
        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(0, at);
        envelope.gain.linearRampToValueAtTime(level * share, at + 0.003);
        envelope.gain.setTargetAtTime(0, at + 0.003, ring / ratio / 4);
        chime.connect(envelope).connect(out);
        this.#schedule(chime, at, at + ring + 0.05);
      }
    });
  }

  /**
   * A soft mallet on a small glass bowl, on the `degree`th note of the scale. Each of the bowl's
   * modes is a pair of slightly mistuned tones that slowly beat against each other, the way a
   * real bowl's imperfections make it shimmer. A felt thud starts it off, a thread of resonant
   * noise gives the tone some grain, and now and then the mallet bounces once. Kept low and dark,
   * so it rounds a function off rather than announcing it.
   */
  ding(degree: number, { delay = 0, gain = 1 }: { delay?: number; gain?: number } = {}) {
    const audio = this.#ready();
    if (!audio) return;
    const { ctx, master, room, noise } = audio;
    const time = ctx.currentTime + delay;
    const base = scaleNote(degree) * jitter(0.004);
    const velocity = gain * jitter(0.12);

    // Softer hits are darker, like felt barely touching the glass.
    const out = ctx.createGain();
    out.gain.value = 0.7;
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 2200 + velocity * 1800;
    soften.Q.value = 0.5;
    const pan = ctx.createStereoPanner();
    pan.pan.value = (Math.random() * 2 - 1) * 0.2;
    out.connect(soften).connect(pan);
    pan.connect(master);
    pan.connect(room);

    // Modes of a small bowl: ratios, levels, and how long each rings, in seconds.
    const modes = [
      [1, 0.09, 0.75],
      [2.32, 0.03 + velocity * 0.01, 0.4],
      [4.25, 0.01 + velocity * 0.008, 0.18],
      [6.63, 0.004, 0.09],
    ] as const;
    const strike = (at: number, force: number) => {
      for (const [ratio, level, decay] of modes) {
        const frequency = base * ratio * jitter(0.002);
        const ring = decay * jitter(0.15) * (0.6 + 0.4 * force);
        // The pair beats a few times a second, at its own rate.
        for (const [detune, share] of [
          [1, 1],
          [1 + (0.0012 + Math.random() * 0.003) * (Math.random() < 0.5 ? -1 : 1), 0.55],
        ] as const) {
          const osc = ctx.createOscillator();
          osc.frequency.value = frequency * detune;
          const envelope = ctx.createGain();
          envelope.gain.setValueAtTime(0, at);
          // Felt takes a few milliseconds to give, so the onset is rounded rather than sharp.
          envelope.gain.linearRampToValueAtTime(level * share * force, at + 0.007);
          envelope.gain.setTargetAtTime(0, at + 0.007, ring / 4.5);
          osc.connect(envelope).connect(out);
          this.#schedule(osc, at, at + ring + 0.1);
        }
      }

      // The felt itself: a short, low, muffled thud.
      const thud = ctx.createBufferSource();
      thud.buffer = noise;
      const felt = ctx.createBiquadFilter();
      felt.type = 'lowpass';
      felt.frequency.value = 500 + force * 500;
      const thudLevel = ctx.createGain();
      thudLevel.gain.setValueAtTime(0, at);
      thudLevel.gain.linearRampToValueAtTime(0.05 * force, at + 0.003);
      thudLevel.gain.setTargetAtTime(0, at + 0.003, 0.008);
      thud.connect(felt).connect(thudLevel).connect(out);
      this.#schedule(thud, at, at + 0.06, Math.random() * 0.9);
    };
    strike(time, velocity);
    // Sometimes the mallet comes back down once, lightly, a moment later.
    if (Math.random() < 0.45) strike(time + 0.05 + Math.random() * 0.035, velocity * 0.18);

    // Grain: noise through a very narrow band around the fundamental, swelling in just after
    // the strike and thinning out, like the hush of glass still moving.
    const grain = ctx.createBufferSource();
    grain.buffer = noise;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = base;
    band.Q.value = 30;
    const grainLevel = ctx.createGain();
    grainLevel.gain.setValueAtTime(0, time);
    // So narrow a band lets only a sliver of the noise through, hence the large gain.
    grainLevel.gain.linearRampToValueAtTime(1.5 * velocity, time + 0.04);
    grainLevel.gain.setTargetAtTime(0, time + 0.04, 0.1);
    grain.connect(band).connect(grainLevel).connect(out);
    this.#schedule(grain, time, time + 0.6, Math.random() * 0.2);
  }
}

let instance: TraceSynth | undefined;
/** The page's one synth, created on first use so nothing touches audio during rendering. */
export function synth() {
  instance ??= new TraceSynth();
  return instance;
}
