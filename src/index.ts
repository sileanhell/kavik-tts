import { cardinal as formatCardinal, ordinal as formatOrdinal, type Gender } from "./numerals.ts";
import { pronouncePhrase as pronounce, type Vocabulary } from "./pronunciation.ts";
import { loadVoice } from "./voice-data.ts";

export { synthesize, synthesizeStream, textToDiphones, type Pcm, type SynthesizeOptions } from "./speech-synthesis.ts";
export { loadVoice, type VoiceData } from "./voice-data.ts";
export { DEFAULT_DATA_DIR } from "./runtime.ts";
export { normalizeText, type TextPhrase } from "./text-normalization.ts";
export { applyLexiconRules, loadLexicon, type LexiconRule } from "./lexicon.ts";
export type { Pronunciation } from "./pronunciation.ts";

export async function pronouncePhrase(words: string[], vocabulary?: Vocabulary) {
  return pronounce(words, vocabulary ?? (await loadVoice()).vocabulary);
}

export const cardinal = async (n: number, gender?: Gender) => formatCardinal(n, gender);
export const ordinal = async (n: number, ending: string) => formatOrdinal(n, ending);
