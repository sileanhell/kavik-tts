import { STRESS } from "./text-normalization.ts";
import { shouldYield, yieldTurn } from "./runtime.ts";

export interface Pronunciation {
  phones: string[];
  /** Index of the stressed vowel in `phones`, -1 for clitics. */
  stress: number;
}

const VOWEL_LETTERS = "аеёиоуыэюя";
const CONS: Record<string, string> = {
  б: "b", в: "v", г: "g", д: "d", ж: "zh", з: "z", й: "j", к: "k", л: "l", м: "m",
  н: "n", п: "p", р: "r", с: "s", т: "t", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
};
const SOFTENS = new Set([..."еёиюяь"]);
const SOFT_PAIRED = new Set(["b", "v", "g", "d", "z", "k", "l", "m", "n", "p", "r", "s", "t", "f", "h"]);
const TO_VOICELESS: Record<string, string> = { b: "p", bj: "pj", v: "f", vj: "fj", g: "k", gj: "kj", d: "t", dj: "tj", zh: "sh", z: "s", zj: "sj" };
const TO_VOICED: Record<string, string> = Object.fromEntries(Object.entries(TO_VOICELESS).map(([a, b]) => [b, a]));
const VOICELESS = new Set([...Object.values(TO_VOICELESS), "h", "hj", "ts", "ch", "sch"]);
/** в is devoiced like other obstruents but does not voice its neighbours. */
const VOICING = new Set(Object.keys(TO_VOICELESS).filter((p) => p !== "v" && p !== "vj"));
const PHONE_VOWELS = new Set(["a", "ax", "o", "e", "eh", "i", "y", "u"]);
const SOFT_DENTALS = new Set(["tj", "dj", "sj", "zj", "nj", "lj"]);
/** Prepositions form one phonetic word with the next word, so they do not devoice on their own. */
const PREPOSITIONS = new Set(["в", "с", "к", "из", "без", "под", "над", "от", "об", "перед", "через"]);

const SPELLING: [RegExp, string][] = [
  [/ться$|тся$/, "ца"],
  [/^(.*)(?<!мн|стр|дор|уб|пол)([ое])го(ся)?$/, "$1$2во$3"],
  [/^сегодн/, "севодн"],
  [/^(ни)?что(?=$|бы$|либо$|нибудь$)/, "$1што"],
  [/^конечно$/, "конешно"],
  [/^скучно$/, "скушно"],
  [/солнц/, "сонц"],
  [/сердц/, "серц"],
  [/здн/, "зн"],
  [/стн/, "сн"],
  [/счастл/, "щасл"],
  [/вств/, "ств"],
  [/сч|зч|жч/, "щ"],
  [/[сз]ш/, "шш"],
  [/зж/, "жж"],
  [/[тд]ц/, "ц"],
  [/[тд]ч/, "чч"],
  [/(?<=л[её]|мя)гк/, "хк"],
];

/** One slot per sound: the default phone first, then forms the corpus may prefer; "" drops the sound. */
type Slot = string[];

function voice(phones: string[], next?: string): void {
  let mode: "voiced" | "voiceless" | null = next === undefined ? null : VOICELESS.has(next) ? "voiceless" : VOICING.has(next) ? "voiced" : null;
  for (let i = phones.length - 1; i >= 0; i--) {
    const p = phones[i];
    if (!TO_VOICELESS[p] && !VOICELESS.has(p)) mode = null;
    else if (mode === "voiceless") phones[i] = TO_VOICELESS[p] ?? p;
    else if (mode === "voiced") phones[i] = TO_VOICED[p] ?? p;
    else mode = VOICELESS.has(p) ? "voiceless" : VOICING.has(p) ? "voiced" : null;
  }
}

function reduced(letter: string, rest: string, before: string, distance: number): Slot {
  const afterVowel = before === "" || VOWEL_LETTERS.includes(before);
  const last = rest === "";
  switch (letter) {
    case "у": case "ю": return ["u"];
    case "ы": return ["y"];
    case "и": return "жшц".includes(before) && before ? ["y"] : ["i"];
    case "э": return ["eh", "i", "y"];
    case "а": case "о":
      // Post-tonic -ая starts with a reduced vowel, even before another vowel.
      if (distance === 0 && letter === "а" && rest === "я") return ["ax", "a"];
      if (before && "чщ".includes(before)) return distance > 0 ? ["i", "a", "ax"] : ["ax", "i"];
      return distance === 1 || afterVowel || VOWEL_LETTERS.includes(rest[0] ?? "-") ? ["a", "ax"] : ["ax", "a"];
    case "е":
      if (before && "жшц".includes(before)) return ["y", "eh", "ax"];
      return last && (afterVowel || before === "ь") ? ["ax", "i"] : ["i", "ax"];
    default: // я
      if (distance === 0 && before === "а" && last) return ["a", "ax"];
      return distance <= 0 && /^(?:[тмх]|ми|ца)?$/.test(rest) ? ["ax", "i"] : ["i", "ax", "a"];
  }
}

interface Options {
  /** Read the stressed е as ё. */
  yo?: boolean;
  /** Keep consonants before е hard, as in "интернет". */
  hardE?: boolean;
}

/** `stress` is a letter index, -1 for an unstressed clitic. */
function transcribe(word: string, stress: number, { yo, hardE }: Options): { slots: Slot[]; stress: number } {
  const phones: string[] = [];
  const alternatives = new Map<number, Slot>();
  let stressed = -1;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i], before = word[i - 1] ?? "", after = word[i + 1] ?? "";
    if (VOWEL_LETTERS.includes(ch)) {
      const iotated = "еёюя".includes(ch) && (!before || (VOWEL_LETTERS + "ьъ").includes(before));
      if (iotated || (before === "ь" && "ио".includes(ch))) phones.push("j");
      const hard = hardE && ch === "е" && CONS[before];
      if (i === stress) {
        stressed = phones.length;
        const sibilant = before !== "" && "жшц".includes(before);
        phones.push(ch === "е" ? (yo ? "o" : sibilant || hard ? "eh" : "e") : ch === "и" ? (sibilant ? "y" : "i")
          : ({ а: "a", о: "o", у: "u", ы: "y", э: "eh", ё: "o", ю: "u", я: "a" } as Record<string, string>)[ch]);
      } else {
        let distance = stress < 0 ? 1 : 0;
        if (i < stress) for (let k = i + 1; k <= stress; k++) if (VOWEL_LETTERS.includes(word[k])) distance++;
        const slot = hard ? ["eh", "y"] : ch === "ё" ? ["o"] : reduced(ch, word.slice(i + 1), before, distance);
        alternatives.set(phones.length, slot);
        phones.push(slot[0]);
      }
      continue;
    }
    const base = CONS[ch];
    if (!base) continue;
    const soft = SOFTENS.has(after) && !(hardE && after === "е");
    if (after === ch) alternatives.set(phones.length, ch === "н" ? [base, ""] : ["", base]);
    phones.push(SOFT_PAIRED.has(base) && soft ? base + "j" : base);
  }
  voice(phones);
  const final = phones.length - 1;
  if (TO_VOICELESS[phones[final]]) {
    phones[final] = TO_VOICELESS[phones[final]];
    voice(phones);
  }
  const slots = phones.map((p, i): Slot => {
    const alt = alternatives.get(i);
    const next = phones[i + 1];
    if (PHONE_VOWELS.has(p)) return alt ?? [p];
    if (alt) return alt.map((a) => a && p);
    if (p === "n" && (next === "ch" || next === "sch")) return ["nj", "n"];
    if (p === "h" && next === "kj") return ["hj", "h"];
    if (/^[szntd]$/.test(p) && SOFT_DENTALS.has(next)) return [p, p + "j"];
    return [p];
  });
  return { slots, stress: stressed };
}

const MAX_VARIANTS = 96;

function* expand(slots: Slot[], stress: number): Generator<Pronunciation> {
  const total = Math.min(MAX_VARIANTS, slots.reduce((n, s) => n * s.length, 1));
  for (let code = 0; code < total; code++) {
    let rest = code, at = -1;
    const phones: string[] = [];
    for (let i = 0; i < slots.length; i++) {
      const p = slots[i][rest % slots[i].length];
      rest = Math.floor(rest / slots[i].length);
      if (i === stress) at = phones.length;
      if (p) phones.push(p);
    }
    yield { phones, stress: at };
  }
}

/** Words spoken in the corpus. They supply stress and vowel reduction, which spelling does not show. */
export class Vocabulary {
  private readonly codes = new Map<string, number>();
  private readonly counts = new Map<string, number>();
  private readonly cache = new Map<string, Promise<Pronunciation>>();

  /** One character per phone, so affix comparison is plain string work. */
  private key(phones: string[], stress: number): string {
    let s = "";
    for (let i = 0; i < phones.length; i++) {
      const name = i === stress ? "'" + phones[i] : phones[i];
      let code = this.codes.get(name);
      if (code === undefined) this.codes.set(name, (code = 33 + this.codes.size));
      s += String.fromCharCode(code);
    }
    return s;
  }

  add(phones: string[], stress: number): void {
    const k = this.key(phones, stress);
    this.counts.set(k, (this.counts.get(k) ?? 0) + 1);
  }

  count(p: Pronunciation): number {
    return this.counts.get(this.key(p.phones, p.stress)) ?? 0;
  }

  pronounce(word: string): Promise<Pronunciation> {
    let hit = this.cache.get(word);
    if (!hit) this.cache.set(word, (hit = this.resolve(word)));
    return hit;
  }

  private async resolve(raw: string): Promise<Pronunciation> {
    if (shouldYield()) await yieldTurn();
    // Rewrites can remove consonants. Track explicit stress by syllable.
    const mark = raw.indexOf(STRESS);
    const syllable = mark < 0 ? -1 : (raw.slice(0, mark).match(/[аеёиоуыэюя]/g)?.length ?? 0);
    let word = raw.replaceAll(STRESS, "");
    for (const [rx, to] of SPELLING) word = word.replace(rx, to);
    const vowels = [...word].flatMap((c, i) => (VOWEL_LETTERS.includes(c) ? [i] : []));
    if (!vowels.length) {
      const { slots } = transcribe(word, -1, {});
      return expand(slots, -1).next().value!;
    }
    const yo = word.lastIndexOf("ё");
    const fixed = vowels[syllable] ?? yo;
    const places = fixed >= 0 ? [fixed] : vowels.length === 1 ? [vowels[0], -1] : vowels;

    let best: Pronunciation | null = null, bestScore = 0;
    for (const at of places) {
      if (shouldYield()) await yieldTurn();
      for (const options of [{}, { yo: true }, { hardE: true }] as Options[]) {
        if (options.yo && (mark >= 0 || word[at] !== "е")) continue;
        if (options.hardE && !/[бвдзлмнпрстф]е/.test(word)) continue;
        const t = transcribe(word, at, options);
        for (const p of expand(t.slots, t.stress)) {
          // A spelled е is ё only when the corpus clearly says so.
          const score = this.count(p) * (options.yo ? 0.25 : 1);
          if (score > bestScore) [best, bestScore] = [p, score];
        }
      }
    }
    return best ?? this.guess(word, places.filter((at) => at >= 0));
  }

  /** Unknown word: votes of corpus words sharing an ending or a beginning, weighted by the shared length. */
  async guess(word: string, places: number[]): Promise<Pronunciation> {
    const variants = places.map((at) => {
      const t = transcribe(word, at, {});
      const p: Pronunciation = expand(t.slots, t.stress).next().value!;
      const vowelsAfter = p.phones.slice(p.stress + 1).filter((x) => PHONE_VOWELS.has(x)).length;
      const vowelsBefore = p.phones.slice(0, p.stress).filter((x) => PHONE_VOWELS.has(x)).length;
      return { p, key: this.key(p.phones, p.stress), vowelsAfter, vowelsBefore, score: 0 };
    });
    if (variants.length === 1) return variants[0].p;
    const target = new Set(variants.map((x) => x.key));
    const shapes = await (this.shapeList ??= this.shapes());
    for (let i = 0; i < shapes.length; i++) {
      if (!(i & 511) && shouldYield()) await yieldTurn();
      const { key, before, after } = shapes[i];
      if (target.has(key)) continue;
      for (const v of variants) {
        const a = v.key, max = Math.min(a.length, key.length);
        if (after === v.vowelsAfter) {
          let n = 0;
          while (n < max && a[a.length - 1 - n] === key[key.length - 1 - n]) n++;
          if (n > 1) v.score += 5 ** Math.min(n, 9);
        }
        if (before === v.vowelsBefore) {
          let n = 0;
          while (n < max && a[n] === key[n]) n++;
          if (n > 2) v.score += 5 ** Math.min(n, 9);
        }
      }
    }
    return variants.reduce((a, b) => (b.score > a.score ? b : a)).p;
  }

  private shapeList?: Promise<{ key: string; before: number; after: number }[]>;

  /** Stressed corpus words with the number of vowels on each side of the stress. */
  private async shapes() {
    const vowels = new Set<string>(), stressed = new Set<string>();
    for (const [name, code] of this.codes) {
      if (name[0] === "'") stressed.add(String.fromCharCode(code));
      else if (PHONE_VOWELS.has(name)) vowels.add(String.fromCharCode(code));
    }
    const shapes = [];
    for (const key of this.counts.keys()) {
      if (!(shapes.length & 511) && shouldYield()) await yieldTurn();
      let before = 0, after = 0, seen = false;
      for (const c of key) {
        if (stressed.has(c)) seen = true;
        else if (vowels.has(c)) seen ? after++ : before++;
      }
      if (seen) shapes.push({ key, before, after });
    }
    return shapes;
  }
}

/** Pronounces a phrase, applying voicing assimilation across word boundaries. */
export async function pronouncePhrase(words: string[], vocabulary: Vocabulary): Promise<Pronunciation[]> {
  const out: Pronunciation[] = [];
  for (const word of words) {
    if (shouldYield()) await yieldTurn();
    const p = await vocabulary.pronounce(word);
    out.push({ phones: [...p.phones], stress: p.stress });
  }
  for (let i = out.length - 2; i >= 0; i--) {
    if (!(i & 511) && shouldYield()) await yieldTurn();
    const { phones } = out[i], next = out[i + 1].phones;
    const last = phones.length - 1;
    if (PREPOSITIONS.has(words[i])) {
      const written = CONS[words[i][words[i].length - 1]];
      if (written) phones[last] = written;
      if (words[i + 1][0] === "и" && words[i] !== "к" && next[0] === "i") next[0] = "y";
    }
    voice(phones, next[0]);
  }
  return out;
}
