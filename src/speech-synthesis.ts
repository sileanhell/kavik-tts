import { pronouncePhrase } from "./pronunciation.ts";
import { selectUnits, type SpokenPhrase } from "./unit-selection.ts";
import { normalizeText, type TextPhrase } from "./text-normalization.ts";
import { loadVoice, type VoiceData } from "./voice-data.ts";
import { nativeStream, shouldYield, yieldTurn } from "./runtime.ts";
import { stretch } from "./time-stretch.ts";
import { SpeechReader, type Prosody, type SpeechOptions, type Section, type Span } from "./ssml.ts";
import { renderUtterance } from "./pitch-marks.ts";

/** Signed 16-bit mono PCM with the sample rate in Hz. */
export interface Pcm {
  rate: number;
  samples: Int16Array;
}

export interface SynthesizeOptions extends SpeechOptions {
  /** Directory containing the voice index and Opus files (default: <package>/data). */
  dataDir?: string;
  /** Normalize to this peak when specified. Otherwise preserve the recording level. */
  peak?: number;
}

/** Silence after a sentence and after a comma that ends a section, in seconds, on top of the recorded edges. */
const SENTENCE_GAP = 0.29996;
const CLAUSE_GAP = 0.1;

interface Part {
  audio: Float32Array;
  gap: number;
  volume: number;
  peak: number;
}

// Cache before volume and peak scaling; never expose cached audio to callers.
const rendered = new WeakMap<VoiceData, Map<string, { audio: Float32Array; peak: number }>>();
const MAX_CACHED_SAMPLES = 22050 * 5;
const MAX_PHRASES = 32;

const sameProsody = (a: Prosody, b: Prosody) =>
  a.pitch === b.pitch && a.speed === b.speed && a.intonation === b.intonation && a.volume === b.volume;

/** Prosody of every word. The sentence is normalized as a whole, so a word is found by how many words the text before a tag has. */
async function wordProsody(voice: VoiceData, spans: Span[], count: number): Promise<Prosody[]> {
  const base = spans[0].settings, words = new Array<Prosody>(count).fill(base);
  if (spans.every(({ settings }) => sameProsody(settings, base))) return words;
  let before = "", current = base;
  for (const { text, settings } of spans) {
    if (settings !== current && text.trim()) {
      let at = 0;
      for (const phrase of await normalizeText(before, voice.lexicon)) at += phrase.words.length;
      // A word marked in part is marked as a whole.
      if (settings !== base && /\p{L}$/u.test(before) && /^\p{Ll}/u.test(text)) at--;
      words.fill(settings, at);
      current = settings;
    }
    before += text;
  }
  return words;
}

/** Scale every word, sliding from one level to the next. */
function applyVolume(audio: Float32Array, starts: number[], gains: number[], rate: number): void {
  if (gains.every(gain => gain === 1)) return;
  const ramp = Math.round(rate * 0.01);
  let gain = gains[0], word = 0;
  for (let i = 0; i < audio.length; i++) {
    while (word + 1 < starts.length && starts[word + 1] <= i) word++;
    const step = gains[word] - gain;
    gain = Math.abs(step) < 1 / ramp ? gains[word] : gain + Math.sign(step) / ramp;
    audio[i] *= gain;
  }
}

/** Explicit breaks replace pending punctuation gaps and also work at either edge. */
async function* renderSections(voice: VoiceData, sections: Iterable<Section>, state: { gap: number }): AsyncGenerator<Part> {
  let cache = rendered.get(voice);
  if (!cache) rendered.set(voice, cache = new Map());
  for (const section of sections) {
    if ("silence" in section) {
      state.gap = 0;
      yield { audio: new Float32Array(0), gap: Math.round(section.silence * voice.rate / 1000), volume: 1, peak: 0 };
      continue;
    }
    const { spans, cut } = section;
    const text = spans.map(span => span.text).join("");
    const utterances: TextPhrase[][] = [[]];
    const normalized = await normalizeText(text, voice.lexicon);
    const prosody = await wordProsody(voice, spans, normalized.reduce((sum, { words }) => sum + words.length, 0));
    let first = 0;
    for (const phrase of normalized) {
      utterances[utterances.length - 1].push(phrase);
      if (phrase.end !== "pause") utterances.push([]);
    }
    if (!utterances[utterances.length - 1].length) utterances.pop();
    for (const [index, phrases] of utterances.entries()) {
      const open = index === utterances.length - 1 && (cut || /[,;:]\s*$/.test(text));
      const final = phrases[phrases.length - 1];
      if (open) final.end = "pause";
      else if (final.end === "exclamation") final.end = "period";
      const styles = prosody.slice(first, first += phrases.reduce((sum, { words }) => sum + words.length, 0));
      const volume = Math.max(...styles.map(style => style.volume));
      const gains = styles.map(style => volume ? style.volume / volume : 1);
      const uniform = styles.every(style => sameProsody(style, styles[0]));
      const key = JSON.stringify([phrases, (uniform ? styles.slice(0, 1) : styles).map((style, i) => [style.pitch, style.intonation, style.speed, gains[i]])]);
      let sound = cache.get(key);
      if (sound) {
        cache.delete(key);
        cache.set(key, sound);
      } else {
        const spoken: SpokenPhrase[] = [];
        let word = 0;
        for (const { words, end } of phrases) {
          spoken.push({ words: await pronouncePhrase(words, voice.vocabulary), spelled: words, end, styles: styles.slice(word, word += words.length) });
        }
        const raw = await renderUtterance(voice, await selectUnits(voice, spoken));
        applyVolume(raw.audio, raw.words, gains, voice.rate);
        const tempo = uniform ? [{ end: raw.audio.length, speed: styles[0].speed }]
          : styles.map(({ speed }, i) => ({ end: raw.words[i + 1] ?? raw.audio.length, speed }));
        const audio = await stretch(raw.audio, tempo, voice.rate);
        let peak = 0;
        for (let j = 0; j < audio.length; j++) {
          if (!(j & 65535) && shouldYield()) await yieldTurn();
          peak = Math.max(peak, Math.abs(audio[j]));
        }
        sound = { audio, peak };
        if (audio.length <= MAX_CACHED_SAMPLES && key.length <= 1024) {
          cache.set(key, sound);
          if (cache.size > MAX_PHRASES) cache.delete(cache.keys().next().value!);
        }
      }
      yield { ...sound, volume, gap: state.gap };
      const more = index < utterances.length - 1 || /[.!?…,;:\n]\s*$/.test(text);
      state.gap = more ? Math.trunc((open ? CLAUSE_GAP : SENTENCE_GAP) * voice.rate) : 0;
    }
  }
}

/** Pull-based mono PCM in blocks of at most 20 ms. */
export function synthesizeStream(input: string | AsyncIterable<string>, options: SynthesizeOptions = {}) {
  return nativeStream(pcmBlocks(input, options));
}

async function* pcmBlocks(input: string | AsyncIterable<string>, options: SynthesizeOptions): AsyncGenerator<Pcm, void> {
  const voice = await loadVoice(options.dataDir);
  const { rate } = voice;
  const block = Math.round(rate * 0.02);
  const reader = new SpeechReader(options);
  const state = { gap: 0 };
  async function* feed(piece: string, final: boolean) {
    const sections = reader.feed(piece, final, true);
    for await (const { audio, peak, volume, gap } of renderSections(voice, sections, state)) {
      const target = Math.max(0, Math.min(32767, options.peak ?? peak));
      const gain = peak ? Math.min(32767, target * volume) / peak : 0;
      for (let offset = -gap; offset < audio.length; offset += block) {
        if (shouldYield()) await yieldTurn();
        const samples = new Int16Array(Math.min(block, audio.length - offset));
        for (let j = Math.max(0, -offset); j < samples.length; j++) {
          samples[j] = Math.round(audio[offset + j] * gain);
        }
        yield { rate, samples };
      }
    }
  }
  if (typeof input === "string") yield* feed(input, true);
  else {
    for await (const piece of input) {
      if (shouldYield()) await yieldTurn();
      yield* feed(piece, false);
    }
    yield* feed("", true);
  }
}

/** Diphone names the text is built from, in order. */
export async function textToDiphones(text: string, voice?: VoiceData): Promise<string[]> {
  const v = voice ?? await loadVoice();
  const result: string[] = [];
  for (const section of new SpeechReader({}).feed(text, true)) {
    if ("silence" in section) continue;
    for (const phrase of await normalizeText(section.spans.map(span => span.text).join(""), v.lexicon)) {
      let last = "pau";
      for (const word of await pronouncePhrase(phrase.words, v.vocabulary)) {
        for (const phone of word.phones) {
          result.push(`${last}-${phone}`);
          last = phone;
        }
      }
      result.push(`${last}-pau`);
    }
  }
  return result;
}

export async function synthesize(text: string, options: SynthesizeOptions = {}): Promise<Pcm> {
  const voice = await loadVoice(options.dataDir);
  const sections = new SpeechReader(options).feed(text, true);
  const parts: Part[] = [];
  let total = 0, peak = 0, weightedPeak = 0;
  for await (const part of renderSections(voice, sections, { gap: 0 })) {
    parts.push(part);
    total += part.gap + part.audio.length;
    peak = Math.max(peak, part.peak);
    weightedPeak = Math.max(weightedPeak, part.peak * part.volume);
  }
  const target = Math.max(0, Math.min(32767, options.peak ?? peak));
  const gain = weightedPeak ? Math.min(target / peak, 32767 / weightedPeak) : 0;
  const samples = new Int16Array(total);
  let at = 0;
  for (const { audio, gap, volume } of parts) {
    at += gap;
    const scale = gain * volume;
    for (let i = 0; i < audio.length; i++) {
      if (!(i & 65535) && shouldYield()) await yieldTurn();
      samples[at++] = Math.round(audio[i] * scale);
    }
  }
  return { rate: voice.rate, samples };
}
