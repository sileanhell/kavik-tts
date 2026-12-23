import { applyLexiconRules, type LexiconRule } from "./lexicon.ts";
import { cardinal, ordinal, parseRoman, plural, readDigits, type Gender } from "./numerals.ts";
import { shouldYield, yieldTurn } from "./runtime.ts";

/** How the phrase ends; "pause" is an inner break, the rest close a sentence. */
export type PhraseEnd = "pause" | "period" | "question" | "exclamation";
export interface TextPhrase {
  words: string[];
  end: PhraseEnd;
}

/** Marks the following vowel as stressed. Private use, so neither the lexicon nor \p{P} touches it. */
export const STRESS = "\uE000";

const MONTH_NAMES = "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(" ");
const MONTH = `(?:${MONTH_NAMES.join("|")})`;
const PERIOD_ENDINGS: Record<string, string> = {
  "": "ый", а: "ого", у: "ом", е: "ом", ом: "ым", ы: "ые", и: "ые", ов: "ых", ам: "ым", ами: "ыми", ах: "ых",
};
const SUFFIX_ENDINGS: Record<string, string> = {
  й: "ый", ый: "ый", ой: "ый", я: "ая", ая: "ая", е: "ые", ое: "ое", ые: "ые", го: "ого", ого: "ого", му: "ому", ому: "ому",
  м: "ом", ом: "ом", ым: "ым", х: "ых", ых: "ых", ю: "ую", ую: "ую", ми: "ыми", ыми: "ыми",
};
const CURRENCY: Record<string, { forms: [string, string, string]; gender: Gender }> = {
  RUR: { forms: ["рубль", "рубля", "рублей"], gender: "m" },
  USD: { forms: ["доллар", "доллара", "долларов"], gender: "m" },
  EUR: { forms: ["евро", "евро", "евро"], gender: "m" },
  GBP: { forms: ["фунт", "фунта", "фунтов"], gender: "m" },
  UAH: { forms: ["гривна", "гривны", "гривен"], gender: "f" },
};
const CURRENCY_ALIAS: Record<string, string> = { RUB: "RUR", "₽": "RUR", $: "USD", "€": "EUR", "£": "GBP" };
const FRACTIONS: [string, string][] = [["десятая", "десятых"], ["сотая", "сотых"], ["тысячная", "тысячных"]];
const MEASURES: Record<string, [string, string, string]> = {
  г: ["грамм", "грамма", "граммов"], кг: ["килограмм", "килограмма", "килограммов"],
  м: ["метр", "метра", "метров"], см: ["сантиметр", "сантиметра", "сантиметров"],
  мм: ["миллиметр", "миллиметра", "миллиметров"], км: ["километр", "километра", "километров"],
  л: ["литр", "литра", "литров"], deg: ["градус", "градуса", "градусов"],
};

function expandDecimal(whole: string, fraction: string): string {
  const scale = FRACTIONS[fraction.length - 1];
  if (!scale) return `${readDigits(whole)} запятая ${readDigits(fraction)}`;
  const w = Number(whole), f = Number(fraction);
  const one = (n: number) => plural(n, ["1", "", ""]) === "1";
  return `${cardinal(w, "f")} ${one(w) ? "целая" : "целых"} ${cardinal(f, "f")} ${scale[one(f) ? 0 : 1]}`;
}

/** Gender of the noun counted by a number ending in 1 or 2, guessed from the form the number governs. */
function countedGender(n: number, noun: string | undefined): Gender {
  const u = n % 10;
  if (!noun || (u !== 1 && u !== 2) || Math.floor(n / 10) % 10 === 1) return "m";
  if (u === 2) return /[иы]$/i.test(noun) ? "f" : "m";
  return /[ая]$/i.test(noun) ? "f" : /[ое]$/i.test(noun) ? "n" : "m";
}

function expandNumbers(text: string): string {
  const number = "(\\d+)";
  const end = "(?![\\p{L}\\d])";
  return text
    .replace(/<break\s*\/>/g, ",")
    .replace(/<say-as interpret-as='date' format='y'>(\d{4}) (\d{4}) (?:гг?\.|годы)<\/say-as>/g,
      (_, a, b) => `${ordinal(Number(a), "ый")} — ${ordinal(Number(b), "ый")} годы`)
    .replace(/<say-as interpret-as='cardinal'>([^<]*)<\/say-as>/g, (_, body: string) =>
      body.replace(/[ivxlcdm]+/gi, x => String(parseRoman(x.toUpperCase()))))
    .replace(/<say-as interpret-as='ordinal'>([^<]*)<\/say-as>/g, (_, body: string) =>
      body.replace(/(?<![\p{L}\d])(?:[IVXLCDM]+|\d+)(?![\p{L}\d-])/gu, (x) => `${/\d/.test(x) ? x : parseRoman(x)}-й`))
    .replace(/(^|\s)(во?\s+)?(<speak>)?<say-as interpret-as='date' format='y'>(\d+)<\/say-as>/gi, (_, lead: string, prep = "", _s, year) =>
      `${lead}${prep}${year} ${prep ? "году" : "года"}`)
    .replace(/<say-as interpret-as='unit'>([+-]?)(\d+)([.,]\d+)?([^\d<][^<]*)<\/say-as>/g,
      (_, sign, whole, fraction = "", unit: string) => {
        const suffix = unit === "км/ч" ? " в час" : unit === "degC" ? " Цельсия" : "";
        const forms = MEASURES[unit === "км/ч" ? "км" : unit === "degC" ? "deg" : unit];
        const name = forms ? (fraction ? forms[1] : plural(Number(whole), forms)) : unit;
        return `${sign}${whole}${fraction} ${name}${suffix}`;
      })
    .replace(/<[^>]*>/g, "")
    .replace(/__\w*?__|__/gu, " ")
    .replace(/№\s*/g, " номер ")
    // "век" and "год" decide the case of the ordinal before them.
    .replace(new RegExp(`${number}(?:-й)?\\s+(век|столети)(\\p{L}*)`, "giu"), (_, n, noun: string, tail: string) => {
      const neuter: Record<string, string> = { е: "ое", я: "ого", и: "ом", ю: "ому", ем: "ым" };
      const ending = noun.toLowerCase() === "век" ? (tail === "у" ? "ому" : PERIOD_ENDINGS[tail]) : neuter[tail];
      return `${ordinal(Number(n), ending ?? "ый")} ${noun}${tail}`;
    })
    .replace(new RegExp(`(?<!\\d)([12]\\d{3})(?:-й)?\\s+год(а|у|ом|ы|ов|ам|ами|ах)?(?!\\p{L})`, "giu"), (_, n, tail = "") =>
      `${ordinal(Number(n), PERIOD_ENDINGS[tail.toLowerCase()])} год${tail}`)
    .replace(new RegExp(`(?<!\\d)(\\d{1,2})[\\s-]+(${MONTH})(?:[\\s-]+([12]\\d{3})${end}(?!\\s+год))?`, "giu"), (_, day, month: string, year) =>
      `${ordinal(Number(day), "ого")} ${month}${year ? ` ${ordinal(Number(year), "ого")} года` : ""}`)
    .replace(new RegExp(`${number}-(${Object.keys(SUFFIX_ENDINGS).sort((a, b) => b.length - a.length).join("|")})${end}`, "giu"), (_, n, suffix: string) =>
      ordinal(Number(n), SUFFIX_ENDINGS[suffix.toLowerCase()]))
    .replace(new RegExp(`([$€£₽])\\s*(\\d+(?:[.,]\\d+)?)`, "g"), "$2 $1")
    .replace(new RegExp(`(\\d+)(?:[.,](\\d+))?((?:\\s*(?:тысяч|тыс|миллион|млн|миллиард|млрд)\\p{L}*\\.?)?)\\s*([$€£₽]|(?:RUR|RUB|USD|EUR|GBP|UAH)${end})`, "gu"),
      (_, whole, fraction, scale: string, code: string) => {
        const { forms, gender } = CURRENCY[CURRENCY_ALIAS[code] ?? code];
        if (fraction) return `${whole},${fraction}${scale} ${scale ? forms[2] : forms[1]} `;
        return scale ? `${whole}${scale} ${forms[2]} ` : `${readDigits(whole, gender)} ${plural(Number(whole), forms)} `;
      })
    .replace(/(\d+)((?:[.,]\d+)?)\s*%/g, (_, whole, fraction) =>
      `${whole}${fraction} ${fraction ? "процента" : plural(Number(whole), ["процент", "процента", "процентов"])}`)
    .replace(/(\d+(?:[.,]\d+)?)\s*(тыс|млн|млрд)(?![\p{L}])\.?/gu, (_, n: string, scale: string) => {
      const forms = { тыс: ["тысяча", "тысячи", "тысяч"], млн: ["миллион", "миллиона", "миллионов"], млрд: ["миллиард", "миллиарда", "миллиардов"] }[scale] as [string, string, string];
      return `${n} ${/[.,]/.test(n) ? forms[1] : plural(Number(n), forms)}`;
    })
    .replace(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g, (_, h, m: string) => ` ${cardinal(Number(h))} ${m === "00" ? "ноль ноль" : readDigits(m)} `)
    .replace(/(^|[\s(])[-−–](?=\d)/g, "$1минус ")
    .replace(/(?<![\d.,])(\d+)[.,](\d+)(?![.,]?\d)/g, (_, whole, fraction) => expandDecimal(whole, fraction))
    .replace(/(\d+)(?:(\s+)(\p{L}+))?/gu, (_, digits: string, gap = "", noun?: string) =>
      ` ${readDigits(digits, countedGender(Number(digits), noun))} ${gap}${noun ?? ""}`)
    .replace(/(?<=\s|^)\+(?=\s)/g, "плюс")
    .replace(/(?<=\s|^)=(?=\s|$)/g, "равно");
}

const LETTERS: Record<string, string> = {
  а: "а", б: "бэ", в: "вэ", г: "гэ", д: "дэ", е: "е", ё: "ё", ж: "жэ", з: "зэ", и: "и", й: "ий", к: "ка", л: "эль", м: "эм", н: "эн", о: "о", п: "пэ",
  р: "эр", с: "эс", т: "тэ", у: "у", ф: "эф", х: "ха", ц: "цэ", ч: "че", ш: "ша", щ: "ща", ъ: "ер", ы: "ы", ь: "ерь", э: "э", ю: "ю", я: "я",
  a: "эй", b: "би", c: "си", d: "ди", e: "и", f: "эф", g: "джи", h: "эйч", i: "ай", j: "джей", k: "кей", l: "эл", m: "эм", n: "эн", o: "оу", p: "пи",
  q: "кью", r: "ар", s: "эс", t: "ти", u: "ю", v: "ви", w: "даблъю", x: "икс", y: "уай", z: "зет",
};

/** Letter names read as one word with the stress on the last letter. */
function spell(letters: string): string {
  const names = [...letters.toLowerCase()].map((c) => LETTERS[c]);
  names.push(names.pop()!.replace(/[аеёиоуыэюя]/, (v) => STRESS + v));
  return names.join("");
}

const LATIN: [RegExp, string][] = [
  [/sch/g, "ш"], [/sh/g, "ш"], [/ch/g, "ч"], [/th/g, "т"], [/ph/g, "ф"], [/ck/g, "к"], [/qu/g, "кв"], [/oo/g, "у"], [/ee/g, "и"], [/ea/g, "и"],
  [/ou/g, "ау"], [/kh/g, "х"], [/zh/g, "ж"], [/ts/g, "ц"], [/ya/g, "я"], [/yu/g, "ю"], [/c(?=[eiy])/g, "с"], [/(?<=[bcdfgklmnprstvz])e$/g, ""],
  [/([a-z])\1/g, "$1"], [/x/g, "кс"], [/^e/g, "э"], [/^y(?=[aeiou])/g, "й"],
];
const LATIN_SINGLE: Record<string, string> = {
  a: "а", b: "б", c: "к", d: "д", e: "е", f: "ф", g: "г", h: "х", i: "и", j: "дж", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п",
  q: "к", r: "р", s: "с", t: "т", u: "у", v: "в", w: "в", y: "и", z: "з",
};

function transliterate(word: string): string {
  if (word.length === 1 || /^[A-Z]{2,4}$/.test(word) || !/[aeiouy]/i.test(word)) return spell(word);
  let s = word.toLowerCase();
  for (const [rx, to] of LATIN) s = s.replace(rx, to);
  return s.replace(/[a-z]/g, (c) => LATIN_SINGLE[c]);
}

const PROCLITIC_LETTERS = new Set(["в", "к", "с", "б", "ж"]);

/** Turns raw text into phrases of Cyrillic words; STRESS marks are preserved. */
export async function normalizeText(text: string, lexicon: LexiconRule[]): Promise<TextPhrase[]> {
  if (shouldYield()) await yieldTurn();
  const marked = text
    .normalize("NFC")
    .replace(/(?<!\d)(0?[1-9]|[12]\d|3[01])([./-])(0?[1-9]|1[0-2])\2([12]\d{3})(?!\d)(?:\s*г\.)?/gu,
      (_, day, _sep, month, year) => `${Number(day)} ${MONTH_NAMES[Number(month) - 1]} ${year} года`)
    .replace(/(?<!\p{L})([А-ЯЁ][а-яё]+)\s+([IVX]+)(?!\p{L})(?!\s+(?:век|столети|в\.))/gu,
      (_, name, roman) => `${name} ${ordinal(parseRoman(roman), "ый")}`)
    .replace(/([аеёиоуыэюя])\u0301/gi, `${STRESS}$1`)
    .replace(/\+(?=[аеёиоуыэюя])/gi, STRESS)
    .replace(/\u00AD/g, "")
    .replace(/[\u00A0\u202F\t]/g, " ")
    // Lines are separate utterances unless they already end with punctuation.
    .replace(/([^\s.!?…,;:])[ ]*\r?\n\s*/g, "$1. ");
  const clean = expandNumbers(await applyLexiconRules(marked, lexicon))
    .replace(/(?:(?<!\p{L})[А-ЯЁ]\.\s?){2,}/gu, (s) => `${spell(s.replace(/[.\s]/g, ""))} `)
    .replace(/(?<!\p{L})([БВГДЖЗКЛМНПРСТФХЦЧШЩ])\.(?=\s*[А-ЯЁ])/gu, (_, c: string) => spell(c))
    .replace(/(?<!\p{L})[БВГДЖЗЙКЛМНПРСТФХЦЧШЩ]{2,}(?!\p{L})/gu, spell)
    .replace(/[a-z]+/gi, transliterate);

  const phrases: TextPhrase[] = [];
  let words: string[] = [];
  const close = (end: PhraseEnd) => {
    if (words.length) phrases.push({ words, end });
    // A break right after a break ("слово», —", "Да!)") only strengthens the previous one.
    else if (phrases.length && end !== "pause" && phrases[phrases.length - 1].end === "pause") phrases[phrases.length - 1].end = end;
    words = [];
  };
  for (const [token] of clean.matchAll(new RegExp(`[а-яё${STRESS}]+|[.!?…]+|[,;:()\\[\\]—–]|\\s-\\s`, "giu"))) {
    if (shouldYield()) await yieldTurn();
    if (/[а-яё]/i.test(token)) {
      const w = token.toLowerCase();
      const lone = !/[аеёиоуыэюя]/.test(w) && !(w.length === 1 && PROCLITIC_LETTERS.has(w));
      words.push(lone ? spell(w) : w);
    } else if (/[.!?…]/.test(token)) close(token.includes("?") ? "question" : token.includes("!") ? "exclamation" : "period");
    else close("pause");
  }
  close("period");
  return phrases;
}
