import { common, d, tgpu } from 'typegpu';
import type { TextToSpeech } from 'runntime/zoo';
import { defineControls } from '../../common/defineControls.ts';
import { Alignment } from './align.ts';
import { AudioPlayer } from './audio.ts';
import { createOrb, MAX_RIPPLES } from './orb.ts';
import {
  loadTextToSpeech,
  loadVoice,
  splitIntoChunks,
  SPEECH_SEED,
  VOICE_PRESETS,
  type LoadProgress,
  type VoicePreset,
} from './tts.ts';

// #region Setup

const root = await tgpu.init({
  // Both are optional, but make Reverb a lot faster where available.
  device: { optionalFeatures: ['shader-f16', 'subgroups'] },
});

const canvas = document.querySelector('.voice-sphere canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });

const form = document.querySelector('.prompt') as HTMLFormElement;
const input = form.querySelector('.prompt-input') as HTMLTextAreaElement;
const sendButton = form.querySelector('.prompt-send') as HTMLButtonElement;
const statusEl = form.querySelector('.prompt-status') as HTMLDivElement;
const statusText = form.querySelector('.prompt-status-text') as HTMLSpanElement;

const orb = createOrb(root);
const audio = new AudioPlayer();

// #endregion

// #region Interaction state

/** Where the orb rests, in orb space. Slightly up, to make room for the text box. */
const REST = { x: 0, y: -0.15 };

const pointer = {
  /** Where the pointer is, in uv space (smoothed / target). */
  uv: { x: 0.5, y: 0.5 },
  target: { x: 0.5, y: 0.5 },
  hover: 0,
  hoverTarget: 0,
  press: 0,
  pressTarget: 0,
};

/** Springy state, integrated on the CPU every frame. */
const spring = {
  offset: { x: REST.x, y: REST.y, vx: 0, vy: 0 },
  pulse: { x: 0, v: 0 },
};

let viewScale = d.vec2f(2.2, 2.2);
let rippleIndex = 0;
let time = 0;
let flow = 0;
let prevLevel = 0;
let talk = 0;

function updateViewScale() {
  const aspect = canvas.width / canvas.height;
  const zoom = 2.2;
  viewScale = aspect >= 1 ? d.vec2f(aspect * zoom, zoom) : d.vec2f(zoom, zoom / aspect);
}

function uvToOrbSpace(uv: { x: number; y: number }) {
  return { x: (uv.x * 2 - 1) * viewScale.x, y: (uv.y * 2 - 1) * viewScale.y };
}

function setPointerTarget(event: PointerEvent) {
  const rect = canvas.getBoundingClientRect();
  pointer.target.x = (event.clientX - rect.left) / rect.width;
  pointer.target.y = (event.clientY - rect.top) / rect.height;
}

function onPointerMove(event: PointerEvent) {
  setPointerTarget(event);
  if (event.pointerType === 'mouse' || event.buttons) {
    pointer.hoverTarget = 1;
  }
}

function onPointerDown(event: PointerEvent) {
  setPointerTarget(event);
  canvas.setPointerCapture(event.pointerId);
  // Jump straight to the pointer, so the ripple starts where it was pressed.
  pointer.uv.x = pointer.target.x;
  pointer.uv.y = pointer.target.y;
  pointer.hoverTarget = 1;
  pointer.pressTarget = 1;

  // A ripple runs out from the pressed spot...
  const at = uvToOrbSpace(pointer.target);
  orb.ripples.patch({
    [rippleIndex]: d.vec4f(at.x - spring.offset.x, at.y - spring.offset.y, time, 1),
  });
  rippleIndex = (rippleIndex + 1) % MAX_RIPPLES;
  // ...and the whole orb gets a squish.
  spring.pulse.v -= 0.9;
  audio.resume();
}

function onPointerUp(event: PointerEvent) {
  pointer.pressTarget = 0;
  spring.pulse.v += 0.5;
  if (event.pointerType !== 'mouse') {
    pointer.hoverTarget = 0;
  }
}

function onPointerLeave() {
  pointer.hoverTarget = 0;
  pointer.pressTarget = 0;
}

canvas.addEventListener('pointermove', onPointerMove);
canvas.addEventListener('pointerdown', onPointerDown);
canvas.addEventListener('pointerup', onPointerUp);
canvas.addEventListener('pointercancel', onPointerUp);
canvas.addEventListener('pointerleave', onPointerLeave);

// #endregion

// #region Rendering

const ease = (current: number, target: number, rate: number, dt: number) =>
  current + (target - current) * (1 - Math.exp(-rate * dt));

function stepSprings(dt: number) {
  // The orb leans towards the pointer, and wobbles a bit when it gets there.
  const at = uvToOrbSpace(pointer.uv);
  const dx = at.x - REST.x;
  const dy = at.y - REST.y;
  const len = Math.hypot(dx, dy);
  const lean = (0.1 * pointer.hover * Math.min(len, 2)) / Math.max(len, 1e-4);
  const target = { x: REST.x + dx * lean, y: REST.y + dy * lean };

  const offset = spring.offset;
  const pulse = spring.pulse;
  // Sub-stepping keeps the stiff springs stable on slow frames.
  const steps = Math.ceil(dt / (1 / 240));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    offset.vx += ((target.x - offset.x) * 70 - offset.vx * 9) * h;
    offset.vy += ((target.y - offset.y) * 70 - offset.vy * 9) * h;
    offset.x += offset.vx * h;
    offset.y += offset.vy * h;

    pulse.v += (-pulse.x * 160 - pulse.v * 7) * h;
    pulse.x += pulse.v * h;
  }
}

let lastFrame = performance.now();
let animationFrame = requestAnimationFrame(frame);

function frame(now: number) {
  const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  time += dt;

  pointer.uv.x = ease(pointer.uv.x, pointer.target.x, 18, dt);
  pointer.uv.y = ease(pointer.uv.y, pointer.target.y, 18, dt);
  pointer.hover = ease(pointer.hover, pointer.hoverTarget, 4, dt);
  pointer.press = ease(pointer.press, pointer.pressTarget, 14, dt);

  const levels = audio.measure(dt);
  // Syllable onsets give the orb a little kick.
  const onset = levels.level - prevLevel;
  if (onset > 0.02) {
    spring.pulse.v += onset * 1.2;
  }
  prevLevel = levels.level;
  // The surface flows faster while the orb speaks.
  flow += dt * (1 + levels.level * 3.5);
  // Follows the speech slowly, so the colors drift between words instead of flickering.
  talk = ease(talk, Math.min(1, levels.level * 4), talk < levels.level * 4 ? 2.5 : 0.8, dt);

  stepSprings(dt);

  orb.params.write({
    time,
    flow,
    viewScale,
    pointer: d.vec2f(pointer.uv.x, pointer.uv.y),
    hover: pointer.hover,
    press: pointer.press,
    offset: d.vec2f(spring.offset.x, spring.offset.y),
    pulse: spring.pulse.x * 0.08,
    level: levels.level,
    talk,
    bands: d.vec3f(levels.low, levels.mid, levels.high),
  });
  orb.draw(context);

  animationFrame = requestAnimationFrame(frame);
}

const autoResizer = common.attachAutoResizer({ root, canvas, onResize: updateViewScale });
updateViewScale();

// #endregion

// #region Text to speech

type PromptState = 'idle' | 'busy' | 'speaking';

let voicePreset: VoicePreset = 'en_female_narrator';
/** Whether each word is spoken as soon as it's typed, instead of the whole message on Enter. */
let wordByWord = false;
let promptState: PromptState = 'idle';
/** Bumped to cancel whatever is being spoken. */
let runId = 0;
let disposed = false;

const loadAbort = new AbortController();
let ttsPromise: Promise<TextToSpeech> | undefined;
let tts: TextToSpeech | undefined;

function setPromptState(state: PromptState) {
  promptState = state;
  form.dataset.state = state;
  sendButton.setAttribute('aria-label', state === 'idle' ? 'Speak' : 'Stop');
  sendButton.disabled = state === 'idle' && input.value.trim() === '';
}

function setStatus(text: string, opts: { progress?: LoadProgress; error?: boolean } = {}) {
  statusText.textContent = text;
  statusEl.classList.toggle('visible', text !== '');
  statusEl.classList.toggle('error', opts.error === true);
  statusEl.classList.toggle('loading', opts.progress !== undefined);
  statusEl.classList.toggle('indeterminate', opts.progress?.fraction === undefined);
  statusEl.style.setProperty('--progress', String(opts.progress?.fraction ?? 0));
}

function ensureTextToSpeech(): Promise<TextToSpeech> {
  if (!ttsPromise) {
    if (!navigator.storage) {
      console.warn('OPFS is not available, the model will be downloaded on every visit.');
    }
    ttsPromise = loadTextToSpeech(
      root,
      (progress) => {
        const percent =
          progress.fraction === undefined ? '' : ` · ${Math.round(progress.fraction * 100)}%`;
        setStatus(`${progress.note}${percent}`, { progress });
      },
      loadAbort.signal,
    ).then(
      (loaded) => {
        if (disposed) {
          loaded.dispose();
          throw new Error('The example was closed');
        }
        tts = loaded;
        if (promptState === 'idle') {
          setStatus('');
        }
        return loaded;
      },
      (error: unknown) => {
        // Allow a retry.
        ttsPromise = undefined;
        throw error;
      },
    );
    // Shows the progress right away, even while nothing is being spoken.
    setStatus('Loading the voice model', { progress: { fraction: undefined, note: '' } });
  }
  return ttsPromise;
}

function reportError(prefix: string, error: unknown) {
  console.error(error);
  const message = error instanceof Error ? error.message : String(error);
  setStatus(`${prefix}: ${message}`, { error: true });
}

// #region Word by word

/** Gap between words spoken one at a time, shorter than between sentences. */
const WORD_GAP_SECONDS = 0.02;
/** How far a cut may move from its estimate, to land in the gap between two words. */
const CUT_SNAP_SECONDS = 0.1;
/** The sentence that is re-taken for each new word is capped at about this many characters. */
const MAX_CONTEXT_LENGTH = 160;

interface PendingWords {
  readonly words: string;
  /** Whether the words finish what was being said, so the next ones start afresh. */
  readonly endsSentence: boolean;
}

/** The part of the text box that was already handed off to be spoken. */
let wordsConsumed = '';
/** Words typed, but not yet spoken. */
const pendingWords: PendingWords[] = [];
let wordWorker: Promise<void> | undefined;

/**
 * The sentence spoken so far, and the take it was last spoken in. Each new word
 * re-takes the whole sentence (with a fixed seed, so it comes out much the same),
 * which lets the model read it in context, and only the new part is played.
 */
let spoken: { text: string; take: Alignment } | undefined;

function resetWords() {
  pendingWords.length = 0;
  spoken = undefined;
}

function queueWords(words: string, endsSentence = false) {
  const trimmed = words.trim();
  if (/[\p{L}\p{N}]/u.test(trimmed) || endsSentence) {
    // A sentence end goes through the queue too, so it applies after the words before it.
    pendingWords.push({ words: /[\p{L}\p{N}]/u.test(trimmed) ? trimmed : '', endsSentence });
  }

  if (!wordWorker && pendingWords.length > 0) {
    wordWorker = speakPendingWords().finally(() => {
      wordWorker = undefined;
      // Words queued while a cancelled run was winding down still get spoken.
      if (pendingWords.length > 0 && !disposed) {
        queueWords('');
      }
    });
  }
}

/** Drops words from the start of the sentence, so re-taking it stays quick. */
function trimContext(text: string): string {
  if (text.length <= MAX_CONTEXT_LENGTH) {
    return text;
  }
  const cut = text.indexOf(' ', text.length - MAX_CONTEXT_LENGTH);
  return cut < 0 ? '' : text.slice(cut + 1);
}

/** Where in `take` the words starting at character `index` begin, in seconds. */
function findCut(take: Alignment, index: number, previous: Alignment | undefined): number {
  let estimate = take.timeOf(index);
  if (previous) {
    // The previous take spoke the same words up to here, with the same seed, so how
    // long they took there is a second opinion on where the new words start.
    const measured = take.speechStart + (previous.speechEnd - previous.speechStart);
    estimate = (estimate + measured) / 2;
  }
  return take.quietNear(estimate, CUT_SNAP_SECONDS);
}

async function speakPendingWords() {
  const run = runId;
  const cancelled = () => disposed || run !== runId;
  audio.resume();

  try {
    const [model, voice] = await Promise.all([ensureTextToSpeech(), loadVoice(voicePreset)]);
    while (pendingWords.length > 0 && !cancelled()) {
      // Everything typed while the previous take was being made goes in at once,
      // so fast typing doesn't pile up a backlog. A sentence ends the batch.
      const sentenceEnd = pendingWords.findIndex((p) => p.endsSentence);
      const batch = pendingWords.splice(0, sentenceEnd < 0 ? pendingWords.length : sentenceEnd + 1);
      const newWords = batch
        .map((p) => p.words)
        .filter((w) => w !== '')
        .join(' ');
      const endsSentence = batch.some((p) => p.endsSentence);

      if (newWords !== '') {
        const previous = spoken && trimContext(spoken.text) === spoken.text ? spoken : undefined;
        const before = spoken ? trimContext(spoken.text) : '';
        const text = before === '' ? newWords : `${before} ${newWords}`;
        const newWordsAt = text.length - newWords.length;

        const samples = await model.synthesize(text, voice, { seed: SPEECH_SEED });
        if (cancelled()) {
          return;
        }
        const take = new Alignment(samples, model.sampleRate, text);
        const cut = newWordsAt === 0 ? 0 : findCut(take, newWordsAt, previous?.take);
        const fresh = samples.slice(Math.round(cut * model.sampleRate));
        void audio.enqueue(fresh, model.sampleRate, WORD_GAP_SECONDS);
        spoken = { text, take };
      }

      if (endsSentence || (spoken && /[.!?…]$/.test(spoken.text))) {
        spoken = undefined;
      }
    }
  } catch (error) {
    if (!cancelled()) {
      resetWords();
      reportError('Could not speak', error);
    }
  }
}

/** Hands off every word that was finished with a space (or newline). */
function consumeFinishedWords() {
  const text = input.value;
  if (!text.startsWith(wordsConsumed)) {
    // Something already spoken was edited: pick up from the start of the edited
    // word, as a new sentence.
    let common = 0;
    while (common < text.length && text[common] === wordsConsumed[common]) {
      common++;
    }
    wordsConsumed = text.slice(0, text.slice(0, common).search(/\S*$/));
    queueWords('', true);
  }

  const pending = text.slice(wordsConsumed.length);
  // Everything up to the word still being typed (the trailing run of non-whitespace).
  const finished = pending.slice(0, pending.search(/\S*$/));
  if (/\S/.test(finished)) {
    wordsConsumed += finished;
    queueWords(finished, /\n/.test(finished));
  }
}

/** Speaks whatever is left in the text box, and clears it. */
function flushWords() {
  queueWords(input.value.slice(wordsConsumed.length), true);
  input.value = '';
  wordsConsumed = '';
  resizeInput();
  sendButton.disabled = true;
}

// #endregion

function stopSpeaking() {
  runId++;
  resetWords();
  audio.stop();
  setPromptState('idle');
  setStatus('');
}

async function speak(text: string) {
  const run = ++runId;
  const cancelled = () => disposed || run !== runId;
  audio.stop();
  audio.resume();
  setPromptState('busy');

  try {
    const [model, voice] = await Promise.all([ensureTextToSpeech(), loadVoice(voicePreset)]);
    if (cancelled()) {
      return;
    }
    setStatus('Thinking…');

    let lastClip: Promise<void> = Promise.resolve();
    for (const chunk of splitIntoChunks(text)) {
      const samples = await model.synthesize(chunk, voice, { seed: SPEECH_SEED });
      if (cancelled()) {
        return;
      }
      lastClip = audio.enqueue(samples, model.sampleRate);
      if (promptState !== 'speaking') {
        setPromptState('speaking');
        setStatus('');
      }
    }

    await lastClip;
    if (!cancelled()) {
      setPromptState('idle');
    }
  } catch (error) {
    if (cancelled()) {
      return;
    }
    setPromptState('idle');
    reportError('Could not speak', error);
  }
}

function resizeInput() {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function onSubmit(event: SubmitEvent) {
  event.preventDefault();
  if (promptState !== 'idle') {
    stopSpeaking();
    return;
  }
  if (wordByWord) {
    flushWords();
    return;
  }
  const text = input.value.trim();
  if (text === '') {
    return;
  }
  input.value = '';
  resizeInput();
  void speak(text);
}

function onInput() {
  resizeInput();
  if (wordByWord) {
    consumeFinishedWords();
  }
  if (promptState === 'idle') {
    sendButton.disabled = input.value.trim() === '';
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    stopSpeaking();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (promptState === 'idle') {
      form.requestSubmit();
    }
  }
}

// The model is a sizable download, so it only starts loading once someone
// shows the intent to type something.
function onFocus() {
  ensureTextToSpeech().catch((error: unknown) => {
    if (!disposed) {
      reportError('Could not load the voice model', error);
    }
  });
}

form.addEventListener('submit', onSubmit);
input.addEventListener('input', onInput);
input.addEventListener('keydown', onKeyDown);
input.addEventListener('focus', onFocus, { once: true });
setPromptState('idle');

// #endregion

// #region Example controls & Cleanup

export const controls = defineControls({
  Voice: {
    initial: voicePreset,
    options: VOICE_PRESETS,
    onSelectChange: (value) => {
      voicePreset = value;
      // Fetches the voice ahead of time, it's only a few kB.
      loadVoice(value).catch((error: unknown) => console.error(error));
    },
  },
  'Speak as you type': {
    initial: wordByWord,
    onToggleChange: (value) => {
      wordByWord = value;
      // What's already in the text box isn't spoken retroactively.
      wordsConsumed = input.value;
      input.placeholder = value ? 'Type, each word is spoken…' : 'Say something…';
    },
  },
  'Say hello': {
    onButtonClick: () => {
      void speak('Hi there! I am a sphere, rendered with TypeGPU, and my voice runs on your GPU.');
    },
  },
});

export function onCleanup() {
  disposed = true;
  runId++;
  cancelAnimationFrame(animationFrame);
  autoResizer.detach();
  loadAbort.abort();
  canvas.removeEventListener('pointermove', onPointerMove);
  canvas.removeEventListener('pointerdown', onPointerDown);
  canvas.removeEventListener('pointerup', onPointerUp);
  canvas.removeEventListener('pointercancel', onPointerUp);
  canvas.removeEventListener('pointerleave', onPointerLeave);
  audio.destroy();
  tts?.dispose();
  root.destroy();
}

// #endregion
