import { shouldYield, yieldTurn } from "./runtime.ts";
import type { Pronunciation } from "./pronunciation.ts";
import type { PhraseEnd } from "./text-normalization.ts";
import type { Segment, Syllable } from "./duration.ts";
import { contextL, contextR, isVowel, type VoiceData } from "./voice-data.ts";
import { labelTargets, targetCost, type Label } from "./target-cost.ts";
import { joinClass, joinCost, type JoinClass } from "./join-cost.ts";
import { crtOrder } from "./crt-sort.ts";

/** Words between two pauses. The last phrase of an utterance closes the sentence. */
export interface SpokenPhrase {
  words: Pronunciation[];
  spelled: string[];
  end: PhraseEnd;
  /** Requested register of every word; the recorded contours are left alone without it. */
  styles?: Style[];
}

interface Style {
  pitch: number;
  intonation: number;
}

export interface Selection {
  units: number[];
  /** Silence to keep on each side of every pause, in samples: one entry per unit that starts or ends with one. */
  pauses: number[];
  /** For every word, the index of the unit that leads into its first phone. */
  onsets: number[];
}

interface Phone extends Segment {
  /** Vowel of a stressed syllable. */
  stressed: boolean;
  /** Last stressed vowel of the phrase, the carrier of the question rise. */
  nuclear: boolean;
  style?: Style;
  preferredHz?: number;
}
interface Target {
  names: string[];
  L: Phone;
  R: Phone;
  left: Label;
  right: Label;
}

const PAUSE = "pau";
/** The beam limits predecessors by path cost, not candidates by isolated target cost. */
const BEAM = 50;

const PAIR = /^(b|v|g|d|z|k|l|m|n|p|r|s|t|f|h)j?$/;
/** Nearest sounds, used when the corpus has no such diphone. */
const SIMILAR: Record<string, string[]> = {
  a: ["ax"], ax: ["a", "y"], o: ["a"], e: ["eh", "i"], eh: ["e", "ax"], i: ["y", "e"], y: ["i", "ax"], u: ["o"],
  zh: ["sh", "zzh"], sh: ["zh", "sch"], sch: ["sh", "ch"], ch: ["tj", "sch"], ts: ["t", "s"], zzh: ["zh"], j: ["i"],
};
const VOICE_SWAP: Record<string, string> = {
  b: "p", bj: "pj", v: "f", vj: "fj", g: "k", gj: "kj", d: "t", dj: "tj", z: "s", zj: "sj",
  p: "b", pj: "bj", f: "v", fj: "vj", k: "g", kj: "gj", t: "d", tj: "dj", s: "z", sj: "zj",
};
/** Short questions that ask for confirmation always rise. */
const TAGS = new Set(["а", "верно", "да", "ладно", "лады", "нет", "ок", "окэй", "помнишь", "понимаете", "понял", "правда", "так", "хорошо",
  "ты знаешь", "что ли", "не правда ли", "не так ли"]);

const neighbours = new Map<string, string[]>();
function similar(p: string): string[] {
  const known = neighbours.get(p);
  if (known) return known;
  const out = [...(SIMILAR[p] ?? [])];
  if (PAIR.test(p)) out.push(p.endsWith("j") ? p.slice(0, -1) : p + "j");
  if (VOICE_SWAP[p]) out.push(VOICE_SWAP[p]);
  neighbours.set(p, out);
  return out;
}

/** Existing diphones for L-R: exact, else with one sound substituted, else both, else through a pause. */
function resolveDiphone(v: VoiceData, L: string, R: string): string[][] {
  const has = (a: string, b: string) => v.diphones.has(`${a}-${b}`);
  if (has(L, R)) return [[`${L}-${R}`]];
  const ls = similar(L), rs = similar(R);
  const close = [...rs.filter((r) => has(L, r)).map((r) => `${L}-${r}`), ...ls.filter((l) => has(l, R)).map((l) => `${l}-${R}`)];
  if (close.length) return [close];
  const both = ls.flatMap((l) => rs.filter((r) => has(l, r)).map((r) => `${l}-${r}`));
  if (both.length) return [both];
  const off = [L, ...ls].find((l) => has(l, PAUSE)), on = [R, ...rs].find((r) => has(PAUSE, r));
  return [off && `${off}-${PAUSE}`, on && `${PAUSE}-${on}`].filter((x): x is string => !!x).map((x) => [x]);
}

/** Final tone: a yes/no question rises, a question word or an alternative at the start of a phrase falls. */
function finalTone(v: VoiceData, phrases: SpokenPhrase[]): string {
  const last = phrases[phrases.length - 1];
  if (last.end === "pause") return "L*";
  if (last.end !== "question") return "L";
  if (TAGS.has(last.spelled.join(" "))) return "H";
  if (phrases.length > 1 && /^(?:или|либо)$/.test(last.spelled[0])) return "L";
  const asks = phrases.some(({ spelled }) => {
    const [first, second = ""] = spelled.map(word => v.frontend.wordClass(word));
    return first === "wp" || first === "cc" && second === "wp";
  });
  return asks ? "L" : "H";
}

/** Phones of the whole utterance with a pause around every phrase, and their syllables. */
function layOut(v: VoiceData, phrases: SpokenPhrase[]) {
  const pause = (): Phone => ({ name: PAUSE, stressed: false, nuclear: false, duration: 0 });
  const phones = [pause()], syllables: Syllable[] = [], starts: number[] = [];
  const tone = finalTone(v, phrases);
  for (const [index, { words, spelled, end, styles }] of phrases.entries()) {
    const last = index === phrases.length - 1, first = syllables.length;
    for (const [k, word] of words.entries()) {
      const at = phones.length, style = styles?.[k];
      starts.push(at);
      const parts = word.syllables
        ?? v.frontend.syllabify(word.phones).map((end, i, ends) => ({ end, stressed: word.stress >= (ends[i - 1] ?? 0) && word.stress < end }));
      let start = 0;
      for (const [i, { end: stop, stressed }] of parts.entries()) {
        let vowel = -1;
        for (let p = start; p < stop; p++) {
          const name = word.phones[p], isNucleus = isVowel(name);
          if (isNucleus) vowel = phones.length;
          phones.push({ name, stressed: stressed && isNucleus, nuclear: false, duration: 0,
            style: style && (style.pitch !== 1 || style.intonation !== 1) ? style : undefined });
        }
        const boundary = i + 1 < parts.length ? 0 : k + 1 < words.length ? 1 : last && end !== "pause" ? 4 : 3;
        syllables.push({ start: at + start, end: at + stop, vowel, stress: Number(stressed), boundary,
          fromWord: i + 1, wordLength: parts.length, fromPhrase: syllables.length - first + 1, toPhrase: 0, fromStress: 0, toStress: 0,
          word: k + 1, words: words.length, phrase: index + 1, phrases: phrases.length,
          gpos: v.frontend.wordClass(spelled[k]), tone: last ? tone : "L*" });
        start = stop;
      }
    }
    for (let i = first; i < syllables.length; i++) syllables[i].toPhrase = syllables.length - i;
    const nuclear = phones.findLast(p => p.stressed || p.name === PAUSE);
    if (nuclear?.stressed) nuclear.nuclear = true;
    phones.push(pause());
  }
  let before = -1, after = -1;
  for (let i = 0; i < syllables.length; i++) {
    const j = syllables.length - 1 - i;
    if (before >= 0) syllables[i].fromStress = i - before;
    if (after >= 0) syllables[j].toStress = after - j;
    if (syllables[i].stress) before = i;
    if (syllables[j].stress) after = j;
  }
  return { phones, syllables, starts, rise: tone === "H" };
}

/** An inner pause is shared by the recordings on both sides. */
function pauseLengths(phones: Phone[], rate: number): number[] {
  const f = Math.fround;
  return phones.flatMap(({ name, duration }, i) => {
    if (name !== PAUSE) return [];
    if (i === 0 || i === phones.length - 1) return [Math.trunc(f(rate * duration))];
    const half = Math.trunc(f(rate * f(duration * 0.5)));
    return [half, half];
  });
}

/** Borrow a pitch contour for the styled words; even an exact recording competes in the unit search. */
async function chooseContour(v: VoiceData, phones: Phone[], end: PhraseEnd, rise: boolean) {
  const vowels = phones.filter(p => isVowel(p.name));
  const group = v.takes.get(vowels.length);
  const targets = vowels.map((p, i) => {
    const final = i === vowels.length - 1;
    let hz = p.stressed ? 126 : 115;
    if (final && end !== "pause") hz = 100;
    if (p.nuclear && rise) hz = 180;
    else if (p.nuclear && end === "pause") hz = 135;
    return (p.style?.pitch ?? 1) * 115 * (hz / 115) ** (p.style?.intonation ?? 1);
  });
  let best = Infinity;
  let selected: { start: number; end: number; vowels: number[] } | undefined;
  for (let k = 0; group && k < group.length; k++) {
    if (!(k & 511) && shouldYield()) await yieldTurn();
    const take = group[k];
    const length = take.end - take.start + 1;
    let score = Math.abs(length - phones.length + 1) * 0.08;
    if (Boolean(v.closing[take.end]) !== (end !== "pause")) score += 0.35;
    // The recorded question peak can arrive one vowel after lexical stress.
    // Compare both alignments without moving a single sample in the take.
    let delayedPeak = false;
    for (let i = 0; i < vowels.length; i++) {
      const id = take.vowels[i], p = vowels[i];
      if (p.stressed !== Boolean(v.stressL[id])) score += 1.5;
      if (p.name !== v.phoneNames[v.records[id * 36 + 4]]) score += 0.25;
      if (rise && p.nuclear && i + 1 < vowels.length) {
        delayedPeak = v.f0[take.vowels[i + 1]] > v.f0[id];
      }
      const target = delayedPeak ? (p.nuclear ? i + 1 : i - 1) : i;
      const deviation = Math.log2(v.f0[id] / targets[target]);
      score += (vowels[target].nuclear ? 8 : 2) * deviation ** 2;
      if (!p.nuclear) delayedPeak = false;
    }
    if (score < best) {
      best = score;
      selected = take;
    }
  }
  for (const [i, vowel] of vowels.entries()) {
    if (vowel.style) vowel.preferredHz = selected ? v.f0[selected.vowels[i]] : targets[i];
  }
}

interface Candidate {
  unit: number;
  cost: number;
  /** Cheapest path that ends with this recording. */
  total: number;
  back?: Candidate;
  before: boolean;
  after: boolean;
}

async function rankCandidates(v: VoiceData, t: Target, first: boolean, last: boolean): Promise<Candidate[]> {
  const vowelL = isVowel(t.L.name), vowelR = isVowel(t.R.name);
  // Recordings with the wrong stress only compete when there are few with the right one.
  const matching: number[] = [], others: number[] = [];
  for (const name of t.names) {
    for (const unit of v.diphones.get(name)!) {
      const matches = (!vowelL || t.L.stressed === !!v.stressL[unit]) && (!vowelR || t.R.stressed === !!v.stressR[unit]);
      (matches ? matching : others).push(unit);
    }
  }
  const units = matching.length > BEAM ? matching : [...matching, ...others];
  const costs = new Float64Array(units.length);
  for (let i = 0; i < units.length; i++) {
    if (!(i & 511) && shouldYield()) await yieldTurn();
    const unit = units[i];
    costs[i] = targetCost(v, t.left, t.right, unit);
    if (t.L.preferredHz && v.f0[unit]) {
      const distance = Math.abs(Math.log2(v.f0[unit] / t.L.preferredHz));
      costs[i] += (t.L.nuclear ? 160 : 60) * Math.max(0, distance - 0.1);
    }
  }
  // Whether the neighbouring phone was also recorded, so that the recording may simply go on.
  const before = new Uint8Array(units.length).fill(1), after = new Uint8Array(units.length).fill(1);
  let kept = Array.from(units, (_, i) => i);
  if (units.length > BEAM + 1) {
    const limit = costs.slice().sort()[BEAM] + 1;
    for (const [i, unit] of units.entries()) {
      before[i] = Number(!first && v.phoneNames[contextL(v, unit)] === t.left.p);
      after[i] = Number(!last && v.phoneNames[contextR(v, unit)] === t.right.n);
    }
    kept = kept.filter(i => costs[i] <= limit
      || !t.left.pause && v.phoneNames[contextL(v, units[i])] === t.left.p
      || !t.right.pause && v.phoneNames[contextR(v, units[i])] === t.right.n);
  }
  return Array.from(crtOrder(kept.map(i => costs[i])), k => {
    const i = kept[k];
    return { unit: units[i], cost: costs[i], total: 0, before: !!before[i], after: !!after[i] };
  });
}

const UNREACHED = 1e9;

/** One Viterbi step. Cuts are tried from the best BEAM paths, uninterrupted recordings from all of them. */
function extend(v: VoiceData, column: Candidate[], candidates: Candidate[], kind: JoinClass): void {
  // Totals of the best BEAM candidates so far, ascending.
  const leaders = new Array<number>(BEAM).fill(UNREACHED);
  for (const [i, c] of candidates.entries()) {
    c.total = UNREACHED;
    const count = c.before ? column.length : Math.min(BEAM, column.length);
    for (let k = 0; k < count; k++) {
      const previous = column[k], base = c.cost + previous.total;
      if (c.total <= base || !c.after && i >= BEAM && base >= leaders[BEAM - 1]) break;
      if (previous.after && previous.unit + 1 === c.unit) {
        c.total = base;
        c.back = previous;
        previous.after = false;
      } else if (k < BEAM) {
        const total = base + joinCost(v, previous.unit, c.unit, kind, c.total - base);
        if (total < c.total) {
          c.total = total;
          c.back = previous;
        }
      }
    }
    if (c.total < leaders[BEAM - 1]) {
      let at = BEAM - 1;
      for (; at > 0 && leaders[at - 1] > c.total; at--) leaders[at] = leaders[at - 1];
      leaders[at] = c.total;
    }
  }
}

async function searchPhrase(v: VoiceData, targets: Target[]): Promise<number[]> {
  // Columns stay in the order of the total cost, including the engine's order of equal and abandoned paths.
  let column: Candidate[] = [];
  for (const [i, t] of targets.entries()) {
    const candidates = await rankCandidates(v, t, i === 0, i === targets.length - 1);
    if (i === 0) for (const c of candidates) c.total = c.cost;
    else {
      extend(v, column, candidates, joinClass(t.L.name, isVowel(t.L.name)));
      if (shouldYield()) await yieldTurn();
    }
    column = i === 0 ? candidates : Array.from(crtOrder(candidates.map(c => c.total)), k => candidates[k]);
  }

  const path: number[] = [];
  for (let c: Candidate | undefined = column[0]; c; c = c.back) path.push(c.unit);
  return path.reverse();
}

/** Picks the recordings for one utterance. */
export async function selectUnits(v: VoiceData, phrases: SpokenPhrase[]): Promise<Selection> {
  const { phones, syllables, starts, rise } = layOut(v, phrases);
  v.duration.predict(phones, syllables);
  let from = 0;
  for (const [i, { end }] of phrases.entries()) {
    const stop = phones.findIndex((p, k) => k > from && p.name === PAUSE), phrase = phones.slice(from, stop + 1);
    const last = i === phrases.length - 1;
    if (phrase.some(p => p.style)) await chooseContour(v, phrase, last ? end : "pause", last && rise);
    from = stop;
  }
  const labels = labelTargets(phones, syllables);
  // Every phrase is searched on its own; only its labels depend on the neighbours.
  const units: number[] = [], leads: number[] = [];
  let targets: Target[] = [];
  for (let i = 0; i + 1 < phones.length; i++) {
    leads.push(units.length + targets.length);
    for (const names of resolveDiphone(v, phones[i].name, phones[i + 1].name)) {
      targets.push({ names, L: phones[i], R: phones[i + 1], left: labels[i], right: labels[i + 1] });
    }
    if (phones[i + 1].name !== PAUSE) continue;
    units.push(...await searchPhrase(v, targets));
    targets = [];
  }
  return { units, pauses: pauseLengths(phones, v.rate), onsets: starts.map(at => leads[at - 1]) };
}
