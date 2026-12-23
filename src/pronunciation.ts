import { STRESS } from "./text-normalization.ts";
import { shouldYield, yieldTurn } from "./runtime.ts";
import type { Frontend } from "./frontend.ts";

export interface Pronunciation {
  phones: string[];
  /** Index of the last stressed vowel in `phones`, -1 for clitics. */
  stress: number;
  /** Consecutive syllables; `end` is the index after the last phone. */
  syllables?: { end: number; stressed: boolean }[];
}

const VOWEL_LETTERS = "аеёиоуыэюя";
const CONS: Record<string, string> = {
  б: "b", в: "v", г: "g", д: "d", ж: "zh", з: "z", й: "j", к: "k", л: "l", м: "m",
  н: "n", п: "p", р: "r", с: "s", т: "t", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
};
const SOFTENS = new Set([..."еёиюяь"]);
const SOFT_PAIRED = new Set(["b", "v", "g", "d", "z", "k", "l", "m", "n", "p", "r", "s", "t", "f", "h"]);
const TO_VOICELESS: Record<string, string> = { b: "p", bj: "pj", v: "f", vj: "fj", g: "k", gj: "kj", d: "t", dj: "tj", zh: "sh", zzh: "sch", z: "s", zj: "sj" };
const TO_VOICED: Record<string, string> = Object.fromEntries(Object.entries(TO_VOICELESS).map(([a, b]) => [b, a]));
const VOICELESS = new Set([...Object.values(TO_VOICELESS), "h", "hj", "ts", "ch", "sch"]);
/** в is devoiced like other obstruents but does not voice its neighbours. */
const VOICING = new Set(Object.keys(TO_VOICELESS).filter((p) => p !== "v" && p !== "vj"));
const PHONE_VOWELS = new Set(["a", "ax", "o", "e", "eh", "i", "y", "u"]);
const SOFT_DENTALS = new Set(["tj", "dj", "sj", "zj", "nj", "lj"]);
/** Words whose final consonant assimilates like the middle of a word. */
const OPEN_ENDINGS = new Set(["без", "в", "из", "из-под", "над", "об", "перед", "по-над", "под", "через", "чтоб"]);
/** Words that lose their stress before another word of the phrase. */
const CLITICS = new Set(["без", "безо", "во", "для", "до", "за", "из", "из-за", "из-под", "ко", "на", "над", "о", "об", "обо", "от",
  "перед", "по", "под", "при", "про", "со", "среди", "через", "у", "бы", "ведь", "же", "и", "ли", "не"]);
/** Set phrases where the clitic keeps the stress and the following word gives it up: "за́ город". */
const STRESSED_CLITICS: Record<string, string> = {
  без: "году вести толку четверти", до: "смерти", за: "уши сто три ухо два нос гору зиму ногу сеном слово город полночь",
  из: "виду дому лесу носу",
  на: "сто год два уши душу зиму небо день воду ноги ногу ночь печь поле руку угол берег весну спину шесть голову десять сторону озери сердце",
  не: "был дан", от: "роду", под: "нос воду гору ноги руки вечер носом", по: "два три уху цепи двое лесу морю полу полю трое",
  со: "сто", у: "моря",
};
/** Grammatical cases that a word asks of the next one: genitive, dative, accusative (l), prepositional (r). */
const GOVERNMENT = new Map<string, string>();
for (const [cases, words] of [
  ["g", "без близ более больше вдоль вместо вне внутри возле вокруг для до из из-за из-под конец конца конце концом концу кроме менее мимо"
    + " начала начале начало началом около от порядка после против ради рубеж рубежа рубеже рубежом рубежу свыше середина середине серединой"
    + " серединою середину середины среди у меж между"
    + " два две три четыре нет ни помощью кусок куска куску куском куске куски кусков кускам кусками кусках"],
  ["t", "благодаря вопреки к навстречу подобно согласно"],
  ["r", "во при в"],
  ["l", "за про сквозь через чрез"],
  ["lr", "на о об под"],
  ["", "над перед"],
  ["tl", "по"],
  ["gl", "с со"],
]) for (const word of words.split(" ")) GOVERNMENT.set(word, cases);

/** Which reading of a homograph fits between its neighbours; the dictionary holds it as "word:mark". */
function readingMarks(word: string, before = "", after = ""): string {
  if ("вксбж".includes(word)) return before === "буква" || !after && !"бж".includes(word) ? "n" : "";
  if (word === "часа" && before) return /^(?:два|три|четыре)$/.test(before) ? "o" : "g";
  return GOVERNMENT.get(before) ?? (/.(?:[ое]го|[ое]й)$/.test(before) || after === "нет" ? "g" : "");
}

/** Sonorants and в neither voice nor devoice their neighbours. */
const NEUTRAL = new Set(["l", "lj", "m", "mj", "n", "nj", "r", "rj", "v", "vj", "j"]);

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

  /** `dictionary`: sorted "word phone phone1 …" lines, decoded only for words used by the caller. */
  constructor(private readonly dictionary = "", readonly frontend?: Frontend) {}

  private lookup(word: string): string[] | undefined {
    const text = this.dictionary;
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const start = text.lastIndexOf("\n", ((lo + hi) >>> 1) - 1) + 1;
      const space = text.indexOf(" ", start);
      const key = text.slice(start, space);
      if (word < key) hi = start;
      else if (word > key) lo = text.indexOf("\n", space) + 1;
      else return text.slice(space + 1, text.indexOf("\n", space)).split(" ");
    }
  }

  /** Splits the stress digits off and marks the syllables; "-" is a fixed syllable boundary. */
  private spoken(transcription: string[]): Pronunciation {
    const breaks: number[] = [];
    const marked = transcription.filter((p, i) => p !== "-" || void breaks.push(i - breaks.length));
    const phones = marked.map(p => p.replace("1", ""));
    let start = 0;
    const syllables = this.frontend?.syllabify(marked, breaks).map(end => {
      const stressed = marked.slice(start, end).some(p => p.endsWith("1"));
      start = end;
      return { end, stressed };
    });
    return { phones, stress: marked.findLastIndex(p => p.endsWith("1")), syllables };
  }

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

  /** `marks`: acceptable readings of a homograph. The usual one is taken unless exactly one of them exists. */
  pronounce(word: string, marks = "", before?: string): Promise<Pronunciation> {
    const has = (mark: string) => this.lookup(`${word}:${mark}`) !== undefined;
    let known = [...marks].filter(has);
    // The imperative ("гони́те!") wins over the present tense ("вы го́ните").
    if (known.length !== 1 && has("m") && has("v")) known = [before === "вы" ? "v" : "m"];
    const key = known.length === 1 ? `${word}:${known[0]}` : word;
    let hit = this.cache.get(key);
    if (!hit) this.cache.set(key, (hit = this.resolve(key)));
    return hit;
  }

  private async resolve(raw: string): Promise<Pronunciation> {
    if (shouldYield()) await yieldTurn();
    // Rewrites can remove consonants. Track explicit stress by syllable.
    const mark = raw.indexOf(STRESS);
    if (mark < 0) {
      const entry = this.lookup(raw);
      if (entry) return this.spoken(entry);
    }
    if (raw.includes("-")) {
      const whole: Pronunciation = { phones: [], stress: -1, syllables: [] };
      for (const part of raw.split("-")) {
        const { phones, stress, syllables = [] } = await this.pronounce(part, "");
        const at = whole.phones.length;
        // In a spelled abbreviation only the marked letter is stressed, but the others keep their full vowels.
        if (mark >= 0 && !part.includes(STRESS)) {
          whole.phones.push(...phones.map((p, i) => i === stress && p === "e" ? "eh" : p));
          whole.syllables!.push(...syllables.map(s => ({ end: s.end + at, stressed: false })));
          continue;
        }
        whole.phones.push(...phones);
        if (stress >= 0) whole.stress = at + stress;
        whole.syllables!.push(...syllables.map(s => ({ ...s, end: s.end + at })));
      }
      return whole;
    }
    if (mark < 0 && this.frontend) return this.spoken(this.frontend.read(raw));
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

    let best: Pronunciation | undefined, bestScore = 0;
    for (const at of places) {
      if (shouldYield()) await yieldTurn();
      for (const options of [{}, { yo: true }, { hardE: true }] as Options[]) {
        if (options.yo && (mark >= 0 || word[at] !== "е")) continue;
        if (options.hardE && !/[бвдзлмнпрстф]е/.test(word)) continue;
        const t = transcribe(word, at, options);
        for (const p of expand(t.slots, t.stress)) {
          // A spelled е is ё only when the corpus clearly says so.
          const score = this.count(p) * (options.yo ? 0.25 : 1);
          if (!best || score > bestScore) [best, bestScore] = [p, score];
        }
      }
    }
    const { phones, stress } = best!;
    return this.spoken(phones.map((p, i) => i === stress ? p + "1" : p));
  }
}

function destress(p: Pronunciation): void {
  p.stress = -1;
  for (const s of p.syllables ?? []) s.stressed = false;
  for (let i = 0; i < p.phones.length; i++) p.phones[i] = p.phones[i] === "e" ? "i" : p.phones[i] === "o" ? "a" : p.phones[i];
}

/** Voicing assimilation from the end of the phrase, across word boundaries. */
function assimilate(words: string[], out: Pronunciation[]): void {
  let next = "pau";
  for (let k = out.length - 1; k >= 0; k--) {
    const { phones } = out[k], open = OPEN_ENDINGS.has(words[k]);
    for (let i = phones.length - 1; i >= 0; i--) {
      const phone = phones[i], final = i === phones.length - 1;
      const voiced = NEUTRAL.has(next) || TO_VOICELESS[next] !== undefined, vowel = PHONE_VOWELS.has(next);
      if (TO_VOICELESS[phone]) {
        const devoice = final && !open ? !voiced || NEUTRAL.has(next) : !voiced && !vowel && next !== "pau";
        if (devoice) phones[i] = TO_VOICELESS[phone];
      } else if (TO_VOICED[phone]) {
        if (final && open ? voiced || vowel : voiced && !NEUTRAL.has(next)) phones[i] = TO_VOICED[phone];
      }
      next = phones[i];
    }
  }
}

/** Pronunciation of the words of one phrase in context. */
export async function pronouncePhrase(words: string[], vocabulary: Vocabulary): Promise<Pronunciation[]> {
  const out: Pronunciation[] = [];
  for (const [i, word] of words.entries()) {
    if (shouldYield()) await yieldTurn();
    const { phones, stress, syllables } = await vocabulary.pronounce(word, readingMarks(word, words[i - 1], words[i + 1]), words[i - 1]);
    out.push({ phones: [...phones], stress, syllables: syllables?.map(s => ({ ...s })) });
  }
  assimilate(words, out);
  for (let i = 1; i < words.length; i++) {
    const before = words[i - 1];
    if (!CLITICS.has(before)) continue;
    if (STRESSED_CLITICS[before]?.split(" ").includes(words[i])) {
      destress(out[i]);
      i++;
    } else if (before === "на" && words[i] === "две" && words[i + 1] === "части") {
      destress(out[i]);
      i += 2;
    } else destress(out[i - 1]);
  }
  return out;
}
