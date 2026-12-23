import { applyLexiconRules, type LexiconRule } from "./lexicon.ts";
import { readNumbers } from "./number-reading.ts";
import { ordinal, parseRoman, readDigits } from "./numerals.ts";
import { shouldYield, yieldTurn } from "./runtime.ts";

/** How the phrase ends; "pause" is an inner break, the rest close a sentence. */
export type PhraseEnd = "pause" | "period" | "question" | "exclamation";
export interface TextPhrase {
  words: string[];
  end: PhraseEnd;
}

/** Marks the following vowel as stressed. Private use, so neither the lexicon nor \p{P} touches it. */
export const STRESS = "\uE000";

const PERIOD_ENDINGS: Record<string, string> = {
  "": "ый", а: "ого", у: "ом", е: "ом", ом: "ым", ы: "ые", и: "ые", ов: "ых", ам: "ым", ами: "ыми", ах: "ых",
};
const SUFFIX_ENDINGS: Record<string, string> = {
  й: "ый", ый: "ый", ой: "ый", я: "ая", ая: "ая", е: "ые", ое: "ое", ые: "ые", го: "ого", ого: "ого", му: "ому", ому: "ому",
  м: "ом", ом: "ом", ым: "ым", х: "ых", ых: "ых", ю: "ую", ую: "ую", ми: "ыми", ыми: "ыми",
};

/** Numbers that readNumbers() left as digits: codes, phones, centuries and what the voice's own rules marked. */
function expandNumbers(text: string): string {
  const number = "(?<!\\d)(\\d+)";
  const end = "(?![\\p{L}\\d])";
  return text
    .replace(/<break\s*\/>/g, ",")
    .replace(/<say-as interpret-as='cardinal'>([^<]*)<\/say-as>/g, (_, body: string) =>
      body.replace(/[ivxlcdm]+/gi, x => String(parseRoman(x.toUpperCase()))))
    .replace(/<say-as interpret-as='ordinal'>([^<]*)<\/say-as>/g, (_, body: string) =>
      body.replace(/(?<![\p{L}\d])(?:[IVXLCDM]+|\d+)(?![\p{L}\d-])/gu, (x) => `${/\d/.test(x) ? x : parseRoman(x)}-й`))
    .replace(/<[^>]*>/g, "")
    .replace(/__\w*?__|__/gu, " ")
    .replace(/№\s*/g, " номер ")
    // "век" decides the case of the ordinal before it.
    .replace(new RegExp(`${number}(?:-й)?\\s+(век|столети)(\\p{L}*)`, "giu"), (_, n, noun: string, tail: string) => {
      const neuter: Record<string, string> = { е: "ое", я: "ого", и: "ом", ю: "ому", ем: "ым" };
      const ending = noun.toLowerCase() === "век" ? (tail === "у" ? "ому" : PERIOD_ENDINGS[tail]) : neuter[tail];
      return `${ordinal(Number(n), ending ?? "ый")} ${noun}${tail}`;
    })
    .replace(new RegExp(`${number}-(${Object.keys(SUFFIX_ENDINGS).sort((a, b) => b.length - a.length).join("|")})${end}`, "giu"), (_, n, suffix: string) =>
      ordinal(Number(n), SUFFIX_ENDINGS[suffix.toLowerCase()]))
    .replace(/(?<=\d)([.,])(?=\d)/g, (_, mark) => mark === "." ? " точка " : " запятая ")
    .replace(/\d+/g, digits => ` ${readDigits(digits)} `)
    .replace(/(?<=\s|^)\+(?=\s)/g, "плюс")
    .replace(/(?<=\s|^)=(?=\s|$)/g, "равно");
}

const LETTERS: Record<string, string> = {
  а: "а", б: "бэ", в: "вэ", г: "гэ", д: "дэ", е: "е", ё: "ё", ж: "жэ", з: "зэ", и: "и", й: "ий", к: "ка", л: "эль", м: "эм", н: "эн", о: "о", п: "пэ",
  р: "эр", с: "эс", т: "тэ", у: "у", ф: "эф", х: "ха", ц: "цэ", ч: "че", ш: "ша", щ: "ща", ъ: "ер", ы: "ы", ь: "ерь", э: "э", ю: "ю", я: "я",
  a: "эй", b: "би", c: "си", d: "ди", e: "и", f: "эф", g: "джи", h: "эйч", i: "ай", j: "джей", k: "кей", l: "эл", m: "эм", n: "эн", o: "оу", p: "пи",
  q: "кью", r: "ар", s: "эс", t: "ти", u: "ю", v: "ви", w: "даблъю", x: "икс", y: "уай", z: "зет",
};

/** Letter names joined into one word with the stress on the last letter. */
function spell(letters: string): string {
  const names = [...letters.toLowerCase()].map((c) => LETTERS[c]);
  names.push(names.pop()!.replace(/[аеёиоуыэюя]/, (v) => STRESS + v));
  return names.join("-");
}

/** Latin words are read by the voice's own rules; abbreviations and words without vowels are spelled. */
function readLatin(word: string): string {
  return word.length === 1 || /^[A-Z]{2,4}$/.test(word) || !/[aeiouy]/i.test(word) ? spell(word) : word;
}

const PROCLITIC_LETTERS = new Set(["в", "к", "с", "б", "ж"]);

/**
 * Whether a line break falls inside a sentence: the sentence began with a capital letter and goes on with a small one.
 * Lists, headings and verse therefore stay separate. An unknown continuation counts as a possible one.
 */
export function wrapsSentence(before: string, after: string): boolean {
  if (/^[^\S\n]*(?:\n|[^\s\p{Ll}])/u.test(after)) return false;
  const sentence = before.split(/(?<=[.!?…])\s+|:\s*(?:\n|$)/).at(-1)!;
  return /^[^\p{L}\d]*\p{Lu}/u.test(sentence);
}

/** Closes every line that does not already end with punctuation, except where a sentence is only wrapped. */
function joinLines(text: string): string {
  const lines = text.split(/\r?\n/), closed: string[] = [];
  let current = lines[0];
  for (let i = 1; i < lines.length; i++) {
    if (wrapsSentence(current, i < lines.length - 1 ? `${lines[i]}\n` : lines[i])) current = `${current.trimEnd()} ${lines[i].trimStart()}`;
    else {
      if (current.trim()) closed.push(/[^\s.!?…,;:]\s*$/.test(current) ? `${current}.` : current);
      current = lines[i];
    }
  }
  closed.push(current);
  return closed.join("\n");
}

/** Turns raw text into phrases of Cyrillic words; STRESS marks are preserved. */
export async function normalizeText(text: string, lexicon: LexiconRule[]): Promise<TextPhrase[]> {
  if (shouldYield()) await yieldTurn();
  const marked = readNumbers(joinLines(text.normalize("NFC").replace(/[^\S\r\n]+/g, " ")))
    .replace(/(?<!\p{L})([А-ЯЁ][а-яё]+)\s+([IVX]+)(?!\p{L})(?!\s+(?:век|столети|в\.))/gu,
      (_, name, roman) => `${name} ${ordinal(parseRoman(roman), "ый")}`)
    .replace(/([аеёиоуыэюя])\u0301/gi, `${STRESS}$1`)
    .replace(/\+(?=[аеёиоуыэюя])/gi, STRESS)
    .replace(/\u00AD/g, "");
  // The voice's rules glue some parts together: "25 декабря-2024".
  const clean = expandNumbers((await applyLexiconRules(marked, lexicon)).replace(/(?<=\p{L})-(?=\d)/gu, " "))
    .replace(/(?:(?<!\p{L})[А-ЯЁ]\.\s?){2,}/gu, (s) => `${spell(s.replace(/[.\s]/g, ""))} `)
    .replace(/(?<!\p{L})([БВГДЖЗКЛМНПРСТФХЦЧШЩ])\.(?=\s*[А-ЯЁ])/gu, (_, c: string) => spell(c))
    .replace(/(?<!\p{L})[БВГДЖЗЙКЛМНПРСТФХЦЧШЩ]{2,}(?!\p{L})/gu, spell)
    .replace(/[a-z]+/gi, readLatin);

  const phrases: TextPhrase[] = [];
  let words: string[] = [];
  const close = (end: PhraseEnd) => {
    if (words.length) phrases.push({ words, end });
    // A break right after a break ("слово», —", "Да!)") only strengthens the previous one.
    else if (phrases.length && end !== "pause" && phrases[phrases.length - 1].end === "pause") phrases[phrases.length - 1].end = end;
    words = [];
  };
  for (const [token] of clean.matchAll(new RegExp(`[а-яёa-z${STRESS}]+(?:-[а-яёa-z${STRESS}]+)*|[.!?…]+|[,;:]`, "giu"))) {
    if (shouldYield()) await yieldTurn();
    if (/[а-яёa-z]/i.test(token)) {
      const w = token.toLowerCase();
      const lone = !/[аеёиоуыэюяaeiouy]/.test(w) && !(w.length === 1 && PROCLITIC_LETTERS.has(w));
      words.push(lone ? spell(w) : w);
    } else if (/[.!?…]/.test(token)) close(token.includes("?") ? "question" : token.includes("!") ? "exclamation" : "period");
    else close("pause");
  }
  close("period");
  return phrases;
}
