import { pronouncePhrase } from "./pronunciation.ts";
import { selectUnits } from "./unit-selection.ts";
import { normalizeText, type PhraseEnd } from "./text-normalization.ts";
import { loadVoice, type VoiceData } from "./voice-data.ts";
import { nativeStream, shouldYield, yieldTurn } from "./runtime.ts";
import { stretch } from "./time-stretch.ts";
import { SpeechReader, type SpeechOptions, type Section } from "./ssml.ts";

/** Signed 16-bit mono PCM with the sample rate in Hz. */
export interface Pcm {
  rate: number;
  samples: Int16Array;
}

export interface SynthesizeOptions extends SpeechOptions {
  /** Directory containing the voice index and Opus files (default: <package>/data). */
  dataDir?: string;
  /** Output peak (default 28000). */
  peak?: number;
}

/** Silence after a phrase, in seconds, on top of the recorded edges. */
const PAUSES: Record<PhraseEnd, number> = { pause: 0.16, period: 0.42, question: 0.42, exclamation: 0.42 };
/** Level that separates speech from the recorded background, 16-bit RMS. */
const SILENCE = 70;
const FRAME = 110;
const MAX_LAG = 40;
const MAX_GAIN = 1.5;

/** A stretch of the corpus played without cuts: samples [start, end). */
interface Run {
  start: number;
  end: number;
  /** Pitch periods available for the crossfade on each side. */
  head: number;
  tail: number;
}

function toRuns(v: VoiceData, units: number[]): Run[] {
  const runs: Run[] = [];
  let previous = -2;
  for (const u of units) {
    const end = v.start[u] + v.length[u];
    if (u === previous + 1) {
      const run = runs[runs.length - 1];
      run.end = end;
      run.tail = v.tail[u];
    } else runs.push({ start: v.start[u], end, head: v.period[u] || 147, tail: v.tail[u] });
    previous = u;
  }
  return runs;
}

function rms(x: Int16Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

/** Drops the recorded pause beside speech: scans from the speech side until 60 ms of silence. */
async function trimPauses(v: VoiceData, units: number[], runs: Run[]): Promise<void> {
  const quiet = Math.ceil((0.06 * v.rate) / FRAME);
  const first = units[0], last = units[units.length - 1];
  const scan = (audio: Int16Array, backwards: boolean): number => {
    const frames = Math.floor(audio.length / FRAME);
    let silent = 0;
    for (let f = 0; f < frames; f++) {
      const at = backwards ? audio.length - (f + 1) * FRAME : f * FRAME;
      silent = rms(audio, at, at + FRAME) < SILENCE ? silent + 1 : 0;
      if (silent === quiet) return (f + 1) * FRAME;
    }
    return audio.length;
  };
  runs[0].start += v.length[first] - scan(await v.corpus(v.start[first], v.length[first]), true);
  const run = runs[runs.length - 1];
  run.end += scan(await v.corpus(v.start[last], v.length[last]), false) - v.length[last];
}

/** Shift of `b` that best lines its waveform up with `a`; both are centred on the join. */
function bestLag(a: Int16Array, b: Int16Array, half: number): number {
  let best = 0, bestScore = -Infinity;
  const width = 2 * half;
  let bb = 1;
  for (let i = 0; i < width; i++) bb += b[i] * b[i];
  for (let lag = -MAX_LAG; lag <= MAX_LAG; lag++) {
    const start = MAX_LAG + lag;
    if (start) bb += b[start + width - 1] ** 2 - b[start - 1] ** 2;
    let ab = 0;
    for (let i = 0; i < width; i++) {
      ab += a[i] * b[start + i];
    }
    const score = ab / Math.sqrt(bb);
    if (score > bestScore) [best, bestScore] = [lag, score];
  }
  return best;
}

async function renderPhrase(v: VoiceData, units: number[], runs: Run[]): Promise<Float32Array> {
  await trimPauses(v, units, runs);
  // halves[k]: half the crossfade between runs k-1 and k, one pitch period where the runs are long enough.
  const halves = [0], levels: number[] = [];
  for (let k = 1; k < runs.length; k++) {
    if (shouldYield()) await yieldTurn();
    const a = runs[k - 1], b = runs[k];
    const half = Math.max(1, Math.min(a.tail, b.head, (a.end - a.start) >> 1, ((b.end - b.start) >> 1) - MAX_LAG));
    const left = await v.corpus(a.end - half, 2 * half);
    const right = await v.corpus(b.start - half - MAX_LAG, 2 * (half + MAX_LAG));
    const lag = bestLag(left, right, half);
    b.start += lag;
    halves.push(half);
    const ratio = (rms(left, 0, left.length) + 1) / (rms(right, MAX_LAG + lag, MAX_LAG + lag + 2 * half) + 1);
    levels.push(Math.min(MAX_GAIN, Math.max(1 / MAX_GAIN, Math.sqrt(ratio))));
  }
  halves.push(0);

  const out = new Float32Array(runs.reduce((n, r) => n + r.end - r.start, 0));
  let at = 0;
  for (const [k, run] of runs.entries()) {
    if (shouldYield()) await yieldTurn();
    const length = run.end - run.start, fadeIn = halves[k], fadeOut = halves[k + 1];
    const audio = await v.corpus(run.start - fadeIn, fadeIn + length + fadeOut);
    // Neighbours meet halfway in level; the correction glides across the run.
    const gainIn = Math.log(k ? levels[k - 1] : 1), gainOut = Math.log(k < runs.length - 1 ? 1 / levels[k] : 1);
    for (let i = 0; i < audio.length; i++) {
      const t = i - fadeIn;
      let w = 1;
      if (t < fadeIn) w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / (2 * fadeIn));
      const left = length + fadeOut - t;
      if (left <= 2 * fadeOut) w *= 0.5 - 0.5 * Math.cos((Math.PI * (left - 0.5)) / (2 * fadeOut));
      const pos = Math.min(1, Math.max(0, t / length));
      out[at + t] += audio[i] * w * Math.exp(gainIn + (gainOut - gainIn) * pos);
    }
    at += length;
  }
  const edge = Math.min(FRAME * 2, out.length >> 1);
  for (let i = 0; i < edge; i++) {
    out[i] *= i / edge;
    out[out.length - 1 - i] *= i / edge;
  }
  return out;
}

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

/** Explicit breaks replace pending punctuation gaps and also work at either edge. */
async function* renderSections(voice: VoiceData, sections: Iterable<Section>, state: { gap: number }, stream: boolean): AsyncGenerator<Part> {
  let cache = rendered.get(voice);
  if (!cache) rendered.set(voice, cache = new Map());
  for (const section of sections) {
    if ("silence" in section) {
      state.gap = 0;
      yield { audio: new Float32Array(0), gap: Math.round(section.silence * voice.rate / 1000), volume: 1, peak: 0 };
      continue;
    }
    const { text, settings, cut } = section;
    const phrases = await normalizeText(text, voice.lexicon);
    for (const [index, phrase] of phrases.entries()) {
      const last = index === phrases.length - 1;
      const size = stream ? 14 : phrase.words.length;
      for (let i = 0; i < phrase.words.length; i += size) {
        const split = i + size < phrase.words.length;
        const end = split || (last && (cut || /[,;:]\s*$/.test(text))) ? "pause" : phrase.end;
        const words = i === 0 && !split ? phrase.words : phrase.words.slice(i, i + size);
        const key = JSON.stringify([end, settings.pitch, settings.intonation, settings.speed, words]);
        let sound = cache.get(key);
        if (sound) {
          cache.delete(key);
          cache.set(key, sound);
        } else {
          const units = await selectUnits(voice, await pronouncePhrase(words, voice.vocabulary), words, end, settings);
          const raw = await renderPhrase(voice, units, toRuns(voice, units));
          const audio = await stretch(raw, settings.speed, voice.rate);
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
        yield { ...sound, volume: settings.volume, gap: state.gap };
        state.gap = split || (last && !/[.!?…,;:\n]\s*$/.test(text)) ? 0 : Math.round(PAUSES[end] * voice.rate);
      }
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
  const target = Math.max(0, Math.min(32767, options.peak ?? 28000));
  async function* feed(piece: string, final: boolean) {
    const sections = reader.feed(piece, final, true);
    for await (const { audio, peak, volume, gap } of renderSections(voice, sections, state, true)) {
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
    if (!("text" in section)) continue;
    for (const phrase of await normalizeText(section.text, v.lexicon)) {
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
  for await (const part of renderSections(voice, sections, { gap: 0 }, false)) {
    parts.push(part);
    total += part.gap + part.audio.length;
    peak = Math.max(peak, part.peak);
    weightedPeak = Math.max(weightedPeak, part.peak * part.volume);
  }
  const target = Math.max(0, Math.min(32767, options.peak ?? 28000));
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
