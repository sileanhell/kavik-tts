import { durationCost, type Segment, type Syllable } from "./duration.ts";
import { isVowel, recordedDuration, type VoiceData } from "./voice-data.ts";
import { joinClass } from "./join-cost.ts";

/** What the voice wants to hear at one phone. Pauses have no syllable of their own. */
export interface Label {
  phone: Segment;
  vowel: boolean;
  pause: boolean;
  unvoiced: boolean;
  pp: string;
  p: string;
  n: string;
  nn: string;
  left: number;
  right: number;
  nucleus: string;
  syllable?: Syllable;
  /** Stress of the adjacent syllables: inside the word, or on either side of a pause. */
  prevStress: number;
  nextStress: number;
  prevWord?: Syllable;
  nextWord?: Syllable;
}

export function labelTargets(phones: Segment[], syllables: Syllable[]): Label[] {
  let k = 0;
  return phones.map((phone, i) => {
    while (k < syllables.length && syllables[k].end <= i) k++;
    const pause = phone.name === "pau", vowel = isVowel(phone.name);
    const s = pause ? undefined : syllables[k];
    const first = s ? k - s.fromWord + 1 : k;
    return {
      phone, vowel, pause, unvoiced: joinClass(phone.name, vowel) === "unvoiced",
      pp: phones[i - 2]?.name ?? "", p: phones[i - 1]?.name ?? "",
      n: phones[i + 1]?.name ?? "", nn: phones[i + 2]?.name ?? "",
      left: s ? i - s.start + 1 : 0, right: s ? s.end - i : 0,
      nucleus: s && s.vowel >= 0 ? phones[s.vowel].name : "",
      syllable: s,
      prevStress: s && s.fromWord === 1 ? 0 : syllables[k - 1]?.stress ?? 0,
      nextStress: s && s.fromWord === s.wordLength ? 0 : syllables[s ? k + 1 : k]?.stress ?? 0,
      prevWord: syllables[first - 1], nextWord: syllables[s ? first + s.wordLength : k],
    };
  });
}

/** Every counter is zero at a pause, as in the recorded labels. */
const NONE: Syllable = { start: 0, end: 0, vowel: -1, stress: 0, boundary: 0, fromWord: 0, wordLength: 0, fromPhrase: 0, toPhrase: 0,
  fromStress: 0, toStress: 0, word: 0, words: 0, phrase: 0, phrases: 0, gpos: "", tone: "" };

const edge = (actual: number, wanted: number) => actual === 1 && wanted > 1 ? 2 : wanted === 1 && actual > 1 ? 1 : 0;
const differs = (actual: number, wanted: number) => Number(actual === 1 && wanted > 1 || actual > 1 && wanted === 1);

function phoneCost(v: VoiceData, t: Label, unit: number): number {
  const r = v.records, offset = unit * 36, names = v.phoneNames, want = t.syllable ?? NONE;
  let context = 3 * (Number(names[r[offset + 2]] !== t.pp) + Number(names[r[offset + 6]] !== t.nn))
    + 7 * (Number(names[r[offset + 3]] !== t.p) + Number(names[r[offset + 5]] !== t.n));
  if (t.phone.name === "r") context *= 3;
  if (t.p === "r" || t.n === "r") context *= t.vowel ? 6 : 3;
  const b = v.context.labels, s = r[offset + 32] | r[offset + 33] << 8 | r[offset + 34] << 16 | r[offset + 35] << 24;
  const w = s + b.readUInt16LE(s + 15), phrase = w + b.readUInt16LE(w + 8);
  const wordOut = want.words && want.words - want.word + 1;
  const left = r[offset + 7] & 15, right = r[offset + 7] >> 4;
  const stress = b[s + 2] & 15, from = b[s + 6], to = b[s + 7], out = b[w + 5];
  let cost = context + 3 * (Math.abs(left - t.left) + Math.abs(right - t.right) + Math.abs((b[s] & 15) - t.prevStress));
  if (stress !== want.stress) cost += t.vowel ? 1005 : 5;
  cost += 2 * (Math.abs(b[s + 4] - want.fromWord) + Math.abs(b[s + 5] - (want.wordLength && want.wordLength - want.fromWord + 1)));
  if (from === 1 && want.fromPhrase > 1 || from > 1 && want.fromPhrase === 1) cost += 2;
  if (to === 1 && want.toPhrase > 1) cost += 10;
  if (to > 1 && want.toPhrase === 1) cost += 3;
  cost += Number(b[s + 10] !== want.fromStress) + Number(b[s + 11] !== want.toStress);
  cost += 3 * (Number(names[b[s + 12]] !== t.nucleus) + Math.abs((b[s + 13] & 15) - t.nextStress));
  cost += Number(b[w + 3] !== want.wordLength) + edge(b[w + 4], want.word) + edge(out, wordOut);
  cost += Number(b[w + 7] !== (t.nextWord?.wordLength ?? 0));
  const gpos = names[b[w + 2]];
  if ((gpos === "content") !== (want.gpos === "content")) cost += gpos === "content" ? 50 : 75;
  if ((names[b[w]] === "content") !== (t.prevWord?.gpos === "content")) cost += 3;
  if ((names[b[w + 6]] === "content") !== (t.nextWord?.gpos === "content")) cost += 3;
  if (want.gpos !== "content" && gpos !== want.gpos) cost += 10;
  cost += Number(b[phrase + 3] !== want.words) + differs(b[phrase + 4], want.phrase) + differs(b[phrase + 5], want.phrases && want.phrases - want.phrase + 1);
  const tone = names[b[phrase + 6]];
  if (wordOut === 1) {
    const mismatch = tone === want.tone || tone === "L" && want.tone === "L*" ? 0 : tone === "L*" && want.tone === "L" ? 8 : 10;
    if (want.toPhrase === 1) {
      const misplaced = to === 1 ? 0 : 10;
      cost += t.unvoiced ? 10 * (misplaced + 2 * mismatch) : 250 * mismatch + 150 * misplaced;
    } else if (want.stress) {
      cost += (t.vowel ? 25 : t.unvoiced ? 10 : 15) * (mismatch + (out > 1 || stress !== want.stress ? 10 : 0));
    }
    if (t.right === 1) cost += (t.unvoiced ? 20 : 40) * mismatch;
    cost += mismatch + (out === 1 ? 0 : 4);
  }
  if ((out === 1 || b[w + 4] === 1) && want.fromPhrase > 1 && want.toPhrase > 1 && tone === "H") cost += 1000;
  if (!t.pause) cost += durationCost(recordedDuration(v, unit), t.phone.duration);
  return Math.trunc(Math.fround(cost * Math.fround(0.4)));
}

const startsWord = (t: Label) => t.left === 1 && t.syllable!.fromWord === 1;
const endsWord = (t: Label) => t.right === 1 && t.syllable!.fromWord === t.syllable!.wordLength;

/** Cost of one recorded diphone: both phones, then the word boundaries at its three edges. */
export function targetCost(v: VoiceData, left: Label, right: Label, unit: number): number {
  let cost = phoneCost(v, left, unit) + phoneCost(v, right, unit + 1);
  const r = v.records, b = v.context.labels, at = unit * 36;
  const s = r.readUInt32LE(at + 32), next = r.readUInt32LE(at + 68);
  const starts = (at: number, s: number) => (r[at + 7] & 15) === 1 && b[s + 4] === 1;
  const ends = (at: number, s: number) => r[at + 7] >> 4 === 1 && b[s + 5] === 1;
  const boundary = ends(at, s) && starts(at + 36, next), wanted = endsWord(left) && startsWord(right);
  if (boundary !== wanted) cost += boundary ? (right.vowel ? 500 : 350) : 5;
  if (starts(at, s) !== startsWord(left)) cost += left.vowel ? 10 : 5;
  if (ends(at + 36, next) !== endsWord(right)) cost += 5;
  return cost;
}
