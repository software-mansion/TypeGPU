/**
 * Text to speech with Reverb, running locally on the GPU through ruNNtime.
 */
import {
  createOpfsCache,
  createTextToSpeech,
  initRunntime,
  models,
  type ReverbLanguage,
  type TextToSpeech,
  type Voice,
} from 'runntime/zoo';
import type { TgpuRoot } from 'typegpu';

const VOICES_URL = 'https://huggingface.co/software-mansion/Reverb-TTS/resolve/main/voices';

/** Reverb's ready-made voices. Each speaks the language its name starts with. */
export const VOICE_PRESETS = [
  'en_female_narrator',
  'en_female_whisper',
  'en_male_narrator_1',
  'en_male_narrator_2',
  'en_male_angry',
  'de_female_standard',
  'de_male_standard',
  'es_male_standard_1',
  'es_male_standard_2',
  'fr_female_standard',
  'fr_male_standard',
  'it_male_expressive',
  'it_male_standard',
  'pl_male_standard',
  'pt_female_standard',
  'pt_male_standard',
] as const;

export type VoicePreset = (typeof VOICE_PRESETS)[number];

interface VoiceFile {
  readonly language: ReverbLanguage;
  readonly transcript: string;
  readonly frames: number;
  readonly speech_frames?: number;
  readonly codes: readonly number[];
}

const voiceCache = new Map<VoicePreset, Promise<Voice>>();

/** A preset voice: the codec codes of a short reference clip, a few kB of JSON. */
export function loadVoice(preset: VoicePreset): Promise<Voice> {
  let voice = voiceCache.get(preset);
  if (!voice) {
    voice = fetch(`${VOICES_URL}/${preset}.json`)
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Could not download the "${preset}" voice (HTTP ${res.status})`);
        }
        return res.json() as Promise<VoiceFile>;
      })
      .then((file) => ({
        // Stored [codebooks, frames] row-major, as `Voice` expects.
        codes: Int32Array.from(file.codes),
        frames: file.frames,
        transcript: file.transcript,
        language: file.language,
        speechFrames: file.speech_frames,
      }));
    voice.catch(() => voiceCache.delete(preset));
    voiceCache.set(preset, voice);
  }
  return voice;
}

export interface LoadProgress {
  /** 0..1, or undefined while the total is not known yet. */
  fraction: number | undefined;
  note: string;
}

/**
 * Loads Reverb (int4 weights, the smallest download) onto the root's device.
 * The weights are cached in OPFS, so only the first visit downloads them.
 */
export async function loadTextToSpeech(
  root: TgpuRoot,
  onProgress: (progress: LoadProgress) => void,
  signal: AbortSignal,
): Promise<TextToSpeech> {
  initRunntime(root);
  const cache = await createOpfsCache('typegpu-ai-voice-sphere').catch(() => undefined);

  onProgress({ fraction: undefined, note: 'Loading the voice model' });
  return createTextToSpeech(models.textToSpeech.REVERB.INT4, {
    cache,
    signal,
    onProgress(_name, done, total) {
      onProgress({
        fraction: total > 0 ? done / total : undefined,
        note: done >= total ? 'Warming up the GPU' : 'Loading the voice model',
      });
    },
  });
}

/**
 * Seeds Reverb's sampling. Fixed, so the same words always come out the same, which
 * is what lets "speak as you type" re-take a sentence and only play the new part.
 */
export const SPEECH_SEED = 42;

const MAX_CHUNK_LENGTH = 180;

/**
 * Splits a message into sentence-sized chunks, so long messages fit into one
 * model pass each, and the first one can start playing sooner.
 */
export function splitIntoChunks(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?…;])\s+/);

  const chunks: string[] = [];
  for (const sentence of sentences) {
    if (sentence.length <= MAX_CHUNK_LENGTH) {
      chunks.push(sentence);
      continue;
    }
    // Long sentences are split on commas, then on words.
    let current = '';
    for (const word of sentence.split(/(?<=,)\s+|\s+/)) {
      if (current && current.length + word.length + 1 > MAX_CHUNK_LENGTH) {
        chunks.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) {
      chunks.push(current);
    }
  }
  return chunks.filter((chunk) => /[\p{L}\p{N}]/u.test(chunk));
}
