import { shouldYield, yieldTurn } from "./runtime.ts";
import type { Pronunciation } from "./pronunciation.ts";
import type { PhraseEnd } from "./text-normalization.ts";
import { contextL, contextR, isVowel, spectralDistance, type VoiceData } from "./voice-data.ts";

interface Phone {
  name: string;
  stressed: boolean;
  wordStart: boolean;
  fromStart: number;
  toEnd: number;
  /** Last stressed vowel of the phrase, the carrier of the question rise. */
  nuclear: boolean;
  preferredHz?: number;
}
interface Target {
  names: string[];
  L: Phone;
  R: Phone;
  before: string;
  after: string;
}

const PAUSE = "pau";
/** Units kept per position after ranking by target cost. */
const BEAM = 90;
/** Upper bound including units that continue a kept neighbour. */
const BEAM_MAX = 220;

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
const WH_WORDS = /^(?:что|чего|чему|чем|кто|кого|кому|кем|как|какой|какая|какое|какие|каких|каким|какую|где|куда|откуда|когда|почему|зачем|отчего|сколько|который|которая|чей|чья|чьё|чьи)$/;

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

function layOut(words: Pronunciation[]): Phone[] {
  const phones: Phone[] = [];
  let syllable = 0;
  for (const w of words) {
    // Consonants belong to the following vowel, or to the last one at the end of a word.
    let count = 0;
    for (const name of w.phones) if (isVowel(name)) count++;
    let index = 1;
    for (let i = 0; i < w.phones.length; i++) {
      const name = w.phones[i];
      phones.push({ name, stressed: i === w.stress, wordStart: i === 0, fromStart: syllable + index, toEnd: 0, nuclear: false });
      if (index < count && isVowel(name)) index++;
    }
    syllable += count;
  }
  const total = Math.max(1, syllable);
  for (const p of phones) {
    p.fromStart = Math.min(p.fromStart, total);
    p.toEnd = total + 1 - p.fromStart;
  }
  const nuclear = phones.findLast((p) => p.stressed);
  if (nuclear) nuclear.nuclear = true;
  const pause = (fromStart: number, toEnd: number): Phone => ({ name: PAUSE, stressed: false, wordStart: true, fromStart, toEnd, nuclear: false });
  return [pause(1, total), ...phones, pause(total, 1)];
}

function contextCost(wanted: string, actual: string): number {
  if (wanted === actual) return 0;
  if (similar(wanted).includes(actual)) return 0.35;
  return wanted === PAUSE || actual === PAUSE || isVowel(wanted) !== isVowel(actual) ? 1 : 0.7;
}

// Context penalties depend only on the phone pair, not on the recording.
const contexts = new WeakMap<VoiceData, Map<string, number[]>>();
function contextCosts(v: VoiceData, wanted: string): number[] {
  let table = contexts.get(v);
  if (!table) contexts.set(v, table = new Map());
  let row = table.get(wanted);
  if (!row) {
    row = v.phoneNames.map(actual => contextCost(wanted, actual));
    table.set(wanted, row);
  }
  return row;
}

const medians = new WeakMap<Uint32Array, number>();
function medianLength(v: VoiceData, units: Uint32Array): number {
  let m = medians.get(units);
  if (m === undefined) {
    const sorted = Uint16Array.from(units, (u) => v.length[u]).sort();
    medians.set(units, (m = Math.max(1, sorted[sorted.length >> 1])));
  }
  return m;
}

const position = (n: number) => Math.min(n, 4);

/** Rank whole takes first. A different phrase may supply a contour, never its audio. */
async function chooseTake(v: VoiceData, phones: Phone[], end: PhraseEnd, rise: boolean, pitch: number, range: number) {
  const vowels = phones.filter(p => isVowel(p.name));
  const group = v.takes.get(vowels.length);
  const targets = vowels.map((p, i) => {
    const final = i === vowels.length - 1;
    let hz = p.stressed ? 126 : 115;
    if (final && end !== "pause") hz = 100;
    if (p.nuclear && rise) hz = 180;
    else if (p.nuclear && end === "exclamation") hz = 155;
    else if (p.nuclear && end === "pause") hz = 135;
    return pitch * 115 * (hz / 115) ** range;
  });
  let best = Infinity, exact = false;
  let selected: { start: number; end: number; vowels: number[] } | undefined;
  for (let k = 0; group && k < group.length; k++) {
    if (!(k & 511) && shouldYield()) await yieldTurn();
    const take = group[k];
    const length = take.end - take.start + 1;
    const same = length === phones.length - 1 && phones.every((p, i) => {
      if (!i) return true;
      const id = take.start + i - 1;
      return v.phoneNames[v.records[id * 36 + 5]] === p.name &&
        Boolean(v.boundary[id]) === p.wordStart && (!isVowel(p.name) || Boolean(v.stressR[id]) === p.stressed);
    });
    if (exact && !same) continue;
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
    if ((same && !exact) || score < best) {
      best = score;
      selected = take;
      exact = same;
    }
  }
  if (selected && exact) {
    const { start, end } = selected;
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  }
  for (const [i, vowel] of vowels.entries()) {
    vowel.preferredHz = selected ? v.f0[selected.vowels[i]] : targets[i];
  }
}

function targetCost(v: VoiceData, t: Target, unit: number, median: number, end: PhraseEnd,
  before: number[], after: number[], vowelL: boolean, vowelR: boolean): number {
  const { L, R } = t;
  let cost = 0.6 * before[contextL(v, unit)] + 0.8 * after[contextR(v, unit)];
  if (vowelL && L.stressed !== (v.stressL[unit] === 1)) cost += 3;
  if (vowelR && R.stressed !== (v.stressR[unit] === 1)) cost += 3;
  // A recorded word break inside the target word can split its ending.
  if (R.wordStart !== (v.boundary[unit] === 1)) cost += R.wordStart ? 0.7 : 3;
  const own = L.name === PAUSE ? R : L;
  cost += 0.7 * Math.abs(position(own.toEnd) - position(v.toEnd[unit]));
  cost += 0.25 * Math.abs(position(own.fromStart) - position(v.fromStart[unit]));
  if (own.toEnd <= 3 && (end !== "pause") !== (v.closing[unit] === 1)) cost += 1.2;
  if (L.name !== PAUSE && R.name !== PAUSE) cost += 0.8 * Math.max(0, Math.abs(Math.log2(v.length[unit] / median)) - 0.3);
  // Very short vowel-to-glide transitions can swallow the vowel in -ий/-ый.
  if (vowelL && R.name === "j") {
    cost += 3 * Math.max(0, 1 - v.length[unit] / (0.045 * v.rate));
  }
  if (L.preferredHz && v.f0[unit]) {
    const distance = Math.abs(Math.log2(v.f0[unit] / L.preferredHz));
    cost += (L.nuclear ? 4 : 1.5) * Math.max(0, distance - 0.1);
  }
  return cost;
}

/** Keep the best targets plus candidates that continue a previous recording. */
async function rankCandidates(v: VoiceData, t: Target, end: PhraseEnd, units: number[],
  ranked: Uint32Array, scores: Float64Array) {
  const before = contextCosts(v, t.before), after = contextCosts(v, t.after);
  const vowelL = isVowel(t.L.name), vowelR = isVowel(t.R.name);
  const continuations = new Map<number, number | undefined>();
  for (const u of units) continuations.set(u + 1, undefined);
  let size = 0;
  for (const name of t.names) {
    const list = v.diphones.get(name)!;
    const median = medianLength(v, list);
    for (let i = 0; i < list.length; i++) {
      if (!(i & 1023) && shouldYield()) await yieldTurn();
      const u = list[i];
      if (!v.valid[u]) continue;
      const cost = targetCost(v, t, u, median, end, before, after, vowelL, vowelR);
      if (continuations.has(u)) continuations.set(u, cost);
      if (size === BEAM && cost >= scores[BEAM - 1]) continue;
      // Insert after ties to preserve corpus order, dropping only the worst unit.
      let lo = 0, hi = size;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (scores[mid] <= cost) lo = mid + 1;
        else hi = mid;
      }
      ranked.copyWithin(lo + 1, lo, size);
      scores.copyWithin(lo + 1, lo, size);
      ranked[lo] = u;
      scores[lo] = cost;
      if (size < BEAM) size++;
    }
  }
  const kept = new Map<number, number>();
  for (let i = 0; i < size; i++) kept.set(ranked[i], scores[i]);
  for (const [u, cost] of continuations) {
    if (kept.size === BEAM_MAX) break;
    if (cost !== undefined) kept.set(u, cost);
  }
  return kept;
}

/** Cost of leaving the recording after unit `a` and entering it at unit `b`. */
function joinCost(v: VoiceData, a: number, b: number, weight: number): number {
  const next = a + 1;
  let cost = 0.8 + 2 * spectralDistance(v, next, b);
  if (v.period[next] && v.period[b]) cost += 5 * Math.abs(Math.log2(v.period[next] / v.period[b]));
  else if (v.period[next] || v.period[b]) cost += 0.8;
  return cost * weight;
}

/** Picks the cheapest unit sequence for one phrase. */
export async function selectUnits(
  v: VoiceData, words: Pronunciation[], spelled: string[], end: PhraseEnd,
  { pitch = 1, intonation = 1 }: { pitch?: number; intonation?: number } = {},
): Promise<number[]> {
  const phones = layOut(words);
  const rise = end === "question" && !spelled.some((w) => WH_WORDS.test(w));
  const take = await chooseTake(v, phones, end, rise, pitch, intonation);
  if (take) return take;
  const targets: Target[] = [];
  for (let i = 0; i + 1 < phones.length; i++) {
    if (!(i & 511) && shouldYield()) await yieldTurn();
    const before = phones[i - 1]?.name ?? PAUSE, after = phones[i + 2]?.name ?? PAUSE;
    for (const names of resolveDiphone(v, phones[i].name, phones[i + 1].name)) targets.push({ names, L: phones[i], R: phones[i + 1], before, after });
  }

  let units: number[] = [], totals: number[] = [];
  const ranked = new Uint32Array(BEAM), scores = new Float64Array(BEAM);
  const order: number[] = [];
  const trace: { units: number[]; from: number[] }[] = [];
  for (const t of targets) {
    const kept = await rankCandidates(v, t, end, units, ranked, scores);

    // Only a contiguous recording can beat the minimum cost of a cut.
    const pause = t.L.name === PAUSE;
    const weight = isVowel(t.L.name) || t.L.name === "j" ? 1.4 : 1;
    const minCut = pause ? 0.1 : 0.8 * weight;
    const nextUnits: number[] = [], nextTotals: number[] = [], from: number[] = [];
    // Join costs are nonnegative. Visit cheap predecessors first, keeping
    // original indices for the traceback and for exact ties.
    order.length = units.length;
    for (let k = 0; k < units.length; k++) order[k] = k;
    order.sort((a, b) => totals[a] - totals[b]);
    for (const [u, cost] of kept) {
      if (!(from.length & 31) && shouldYield()) await yieldTurn();
      let best = units.length ? Infinity : 0, back = -1;
      for (let j = 0; j < order.length; j++) {
        const k = order[j];
        if (totals[k] > best) break;
        const contiguous = units[k] + 1 === u;
        if (!contiguous && totals[k] + minCut > best) continue;
        const total = totals[k] + (contiguous ? 0 : pause ? 0.1 : joinCost(v, units[k], u, weight));
        if (total < best || (total === best && k < back)) {
          best = total;
          back = k;
        }
      }
      nextUnits.push(u);
      nextTotals.push(best + cost);
      from.push(back);
    }
    trace.push({ units: nextUnits, from });
    [units, totals] = [nextUnits, nextTotals];
  }

  let k = totals.indexOf(Math.min(...totals));
  const path: number[] = [];
  for (let i = trace.length - 1; i >= 0; i--) {
    path.push(trace[i].units[k]);
    k = trace[i].from[k];
  }
  return path.reverse();
}
