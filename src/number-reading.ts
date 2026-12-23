import { cardinal, isOne, ordinal, plural, type Case, type Gender } from "./numerals.ts";

const MONTH_NAMES = "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(" ");
const MONTH = `(${MONTH_NAMES.join("|")})(?!\\p{L})`;
const YEAR = "(?<![\\d.,:/-])([12]\\d{3})";

/** Case that a word asks of the number after it; the noun can still overrule в, на, с, за, под and по. */
const GOVERNMENT = new Map<string, Case>();
for (const [form, words] of [
  ["gen", "без близ более больше вместо возле вокруг для до из из-за из-под кроме менее меньше около от порядка после против ради"
    + " размере радиусе с свыше со среди старше младше течение у"],
  ["dat", "к ко благодаря согласно"],
  ["acc", "в во за на по под про сквозь через"],
  ["ins", "между меж над перед"],
  ["pre", "о об обо при"],
] satisfies [Case, string][]) for (const word of words.split(" ")) GOVERNMENT.set(word, form);

type Forms = readonly [one: string, few: string, many: string];
interface Unit {
  forms: Forms;
  /** "квадратн", "кубическ" */
  adjective?: string;
  after?: string;
  length?: boolean;
  /** Hundredths of a currency. */
  minor?: Forms;
}

const regular = (name: string): Forms => [name, `${name}а`, `${name}ов`];
/** "вольт": the genitive plural has no ending. */
const bare = (name: string): Forms => [name, `${name}а`, name];
const METRE = regular("метр"), KILOMETRE = regular("километр"), CENTIMETRE = regular("сантиметр"), MILLIMETRE = regular("миллиметр");
const RUBLE: Forms = ["рубль", "рубля", "рублей"], DOLLAR = regular("доллар"), EURO: Forms = ["евро", "евро", "евро"];
const POUND = regular("фунт"), HRYVNIA: Forms = ["гривна", "гривны", "гривен"];
const KOPECK: Forms = ["копейка", "копейки", "копеек"], CENT = regular("цент"), PENNY = regular("пенс");
const SCALES: Record<string, { value: number; forms: Forms }> = {
  тыс: { value: 1e3, forms: ["тысяча", "тысячи", "тысяч"] },
  млн: { value: 1e6, forms: regular("миллион") },
  млрд: { value: 1e9, forms: regular("миллиард") },
};

const UNITS: Record<string, Unit> = {
  "%": { forms: regular("процент") }, "°C": { forms: regular("градус"), after: "Цельсия" }, "°С": { forms: regular("градус"), after: "Цельсия" },
  "°F": { forms: regular("градус"), after: "Фаренгейта" }, "°": { forms: regular("градус") },
  "₽": { forms: RUBLE, minor: KOPECK }, руб: { forms: RUBLE, minor: KOPECK }, RUB: { forms: RUBLE, minor: KOPECK }, RUR: { forms: RUBLE, minor: KOPECK }, коп: { forms: KOPECK },
  $: { forms: DOLLAR, minor: CENT }, USD: { forms: DOLLAR, minor: CENT }, "€": { forms: EURO, minor: CENT }, EUR: { forms: EURO, minor: CENT }, "£": { forms: POUND, minor: PENNY }, GBP: { forms: POUND, minor: PENNY }, UAH: { forms: HRYVNIA, minor: KOPECK },
  "км/ч": { forms: KILOMETRE, after: "в час" }, "км/час": { forms: KILOMETRE, after: "в час" }, "км/с": { forms: KILOMETRE, after: "в секунду" },
  "м/с": { forms: METRE, after: "в секунду" }, "м/мин": { forms: METRE, after: "в минуту" },
  км: { forms: KILOMETRE, length: true }, м: { forms: METRE, length: true }, дм: { forms: regular("дециметр"), length: true },
  см: { forms: CENTIMETRE, length: true }, мм: { forms: MILLIMETRE, length: true },
  т: { forms: ["тонна", "тонны", "тонн"] }, кг: { forms: regular("килограмм") }, г: { forms: regular("грамм") }, мг: { forms: regular("миллиграмм") },
  л: { forms: regular("литр") }, мл: { forms: regular("миллилитр") }, га: { forms: regular("гектар") }, шт: { forms: ["штука", "штуки", "штук"] },
  ч: { forms: regular("час") }, мин: { forms: ["минута", "минуты", "минут"] }, сек: { forms: ["секунда", "секунды", "секунд"] },
  мс: { forms: ["миллисекунда", "миллисекунды", "миллисекунд"] },
  В: { forms: bare("вольт") }, кВ: { forms: bare("киловольт") }, А: { forms: bare("ампер") }, Вт: { forms: bare("ватт") }, кВт: { forms: bare("киловатт") }, МВт: { forms: bare("мегаватт") },
  "кВт·ч": { forms: regular("киловатт-час") }, "кВт*ч": { forms: regular("киловатт-час") },
  Гц: { forms: bare("герц") }, кГц: { forms: bare("килогерц") }, МГц: { forms: bare("мегагерц") }, ГГц: { forms: bare("гигагерц") },
  КБ: { forms: bare("килобайт") }, Кб: { forms: bare("килобайт") }, МБ: { forms: bare("мегабайт") }, Мб: { forms: bare("мегабайт") },
  ГБ: { forms: bare("гигабайт") }, Гб: { forms: bare("гигабайт") }, ТБ: { forms: bare("терабайт") }, Тб: { forms: bare("терабайт") },
  "Кбит/с": { forms: bare("килобит"), after: "в секунду" }, "Мбит/с": { forms: bare("мегабит"), after: "в секунду" }, "Гбит/с": { forms: bare("гигабит"), after: "в секунду" },
};
for (const [name, forms] of [["км", KILOMETRE], ["м", METRE], ["см", CENTIMETRE], ["мм", MILLIMETRE]] as const) {
  for (const [adjective, power, short] of [["квадратн", "2²", "кв"], ["кубическ", "3³", "куб"]]) {
    for (const spelling of [name + power[0], name + power[1], `${short}. ${name}`, `${short}.${name}`, `${short} ${name}`]) UNITS[spelling] = { forms, adjective };
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UNIT = Object.keys(UNITS).sort((a, b) => b.length - a.length).map(escape).join("|");
/** Not a part of a phone number, code, version, time or fraction. */
const NUMBER = new RegExp(
  "(?<![\\p{L}\\d+№]|\\d[.,:/)-]|[-/])(\\d+)(?:[.,](\\d{1,3})|\\s?[-–—]\\s?(\\d+))?"
  + "(?![.,:/-]?\\d|-\\p{L})(?:\\s*(тыс|млн|млрд)(?!\\p{L})\\.?)?"
  + `(?:\\s*(${UNIT})(?![\\p{L}\\d/]|\\.\\p{L})(\\.(?!\\s*[.,!?;:]))?)?`, "gu");
/** Endings that look like the dative plural but are not. */
const NOT_DATIVE = /^(?:там|нам|вам|сам|дам|реклам|драм|храм|прям)$/;

/** Endings of "первый" with a masculine and with a neuter ("число") noun. */
const MASCULINE: Record<Case, string> = { nom: "ый", gen: "ого", dat: "ому", acc: "ый", ins: "ым", pre: "ом" };
const NEUTER: Record<Case, string> = { ...MASCULINE, nom: "ое", acc: "ое" };
const PLURAL: Record<Case, string> = { nom: "ых", gen: "ых", dat: "ым", acc: "ых", ins: "ыми", pre: "ых" };
const FEMININE: Record<Case, string> = { nom: "ая", gen: "ой", dat: "ой", acc: "ую", ins: "ой", pre: "ой" };

/** The last word before `at`, skipping a sign. */
function wordBefore(text: string, at: number): string {
  return /(?:^|[^\p{L}\d-])([\p{L}-]+)\s+(?:(?:минус|плюс)\s+)?$/u.exec(text.slice(Math.max(0, at - 32), at))?.[1].toLowerCase() ?? "";
}

/** The form of a unit after the number n in the given case. */
function decline(forms: Forms, n: number, form: Case): string {
  const [name, few, many] = forms, one = isOne(n);
  if (name === few) return name;
  const feminine = name.endsWith("а"), soft = name.endsWith("ь"), stem = feminine || soft ? name.slice(0, -1) : name;
  if (form === "nom" || form === "acc") return one && feminine && form === "acc" ? `${stem}у` : plural(n, forms);
  if (form === "gen") return one ? few : many;
  if (!one) return stem + (soft ? "я" : "а") + { dat: "м", ins: "ми", pre: "х" }[form];
  if (feminine) return stem + (form === "ins" ? (/[чц]$/.test(stem) ? "ей" : "ой") : "е");
  return stem + { dat: soft ? "ю" : "у", ins: soft ? "ём" : "ом", pre: "е" }[form];
}

/** "квадратный", "квадратных" ... */
function unitName({ forms, adjective, after }: Unit, n: number, form: Case): string {
  const ending = adjective && (isOne(n) ? MASCULINE : PLURAL)[form];
  const described = adjective ? `${adjective}${adjective.endsWith("к") ? ending!.replace("ы", "и") : ending} ` : "";
  return `${described}${decline(forms, n, form)}${after ? ` ${after}` : ""}`;
}

/** Case of a number between a governing word and the counted noun. */
function numberCase(before: string, n: number, noun: string): Case {
  const governed = GOVERNMENT.get(before);
  if (/(?:[аяыи]ми|ьми)$/.test(noun)) return "ins";
  if (governed && governed !== "acc" && before !== "с" && before !== "со") return governed;
  if (governed && /[ая]х$/.test(noun)) return "pre";
  if (/[ая]м$/.test(noun) && !NOT_DATIVE.test(noun)) return "dat";
  if (isOne(n) && governed) {
    if (/^(?:во?|на)$/.test(before) && /[её]$/.test(noun)) return "pre";
    if (before === "по" && /[уюе]$/.test(noun)) return "dat";
    if (/^(?:со?|за|под)$/.test(before) && /(?:[оеё]м|[ое]й|ью)$/.test(noun)) return "ins";
  }
  // "купила 1 дыню"
  return governed ?? (isOne(n) && /[ую]$/.test(noun) ? "acc" : "nom");
}

/** Gender of the noun counted by a number ending in 1 or 2, guessed from its form. */
function countedGender(n: number, noun: string, form: Case): Gender {
  if (isOne(n)) {
    if (form === "gen") return /[иы]$/.test(noun) ? "f" : "m";
    if (form === "dat") return /[еи]$/.test(noun) ? "f" : "m";
    if (form === "ins") return /(?:[ое]й|ью)$/.test(noun) ? "f" : "m";
    if (form === "pre") return /и$/.test(noun) ? "f" : "m";
    if (form === "acc" && /[ую]$/.test(noun)) return "f";
    return /[ая]$/.test(noun) ? "f" : /[ое]$/.test(noun) ? "n" : "m";
  }
  return /[иы]$/.test(noun) ? "f" : "m";
}

const FRACTIONS = ["десят", "сот", "тысячн"];

function readDecimal(whole: string, fraction: string, form: Case = "nom"): string {
  const w = Number(whole), f = Number(fraction);
  const part = (n: number, stem: string) => `${cardinal(n, "f", form)} ${stem}${(isOne(n) ? FEMININE : PLURAL)[form]}`;
  return `${part(w, "цел")} ${part(f, FRACTIONS[fraction.length - 1])}`;
}

/** Nouns that are numbered rather than counted: "на 5 этаже". */
function readNumbered(text: string): string {
  const endings: Record<string, Case> = { "": "nom", а: "gen", у: "dat", ом: "ins", е: "pre" };
  return text.replace(/(?<![\p{L}\d.,:/-])(\d{1,3})\s+((?:этаж|класс|курс|том|подъезд|раунд|сезон|канал|квартал)(ом|[ауе])?)(?!\p{L})/giu,
    (match, digits: string, noun: string, ending = "", at: number) => {
      const n = Number(digits), few = plural(n, ["", "few", ""]) === "few";
      // "2 этажа" counts them, "до 2 этажа" names one.
      if (few && ending === "а" && GOVERNMENT.get(wordBefore(text, at)) !== "gen") return match;
      return `${ordinal(n, MASCULINE[endings[ending.toLowerCase()]])} ${noun}`;
    });
}

function readDates(text: string): string {
  const day = (digits: string, form: Case) => ordinal(Number(digits), NEUTER[form]);
  const DAY = "(?<![\\p{L}\\d.,:/-])(0?[1-9]|[12]\\d|3[01])";
  return text
    .replace(/(?<![\d.])(0?[1-9]|[12]\d|3[01])([./-])(0?[1-9]|1[0-2])\2([12]\d{3})(?!\d)(?:\s*(?:г\.|года?(?!\p{L})))?/gu,
      (_, d, _sep, month, year) => `${Number(d)} ${MONTH_NAMES[Number(month) - 1]} ${year} года`)
    .replace(new RegExp(`(?<=(?<!\\p{L})${MONTH}\\s+)([12]\\d{3})(?!\\d)(?:\\s*(?:г(?:\\.|(?!\\p{L}))|года(?!\\p{L})))?`, "giu"),
      (_, _month, year) => `${ordinal(Number(year), "ого")} года`)
    // "с 1 по 5 мая", "1-5 мая", "1 и 2 мая"
    .replace(new RegExp(`(?:(?<!\\p{L})(с|со)\\s+)?${DAY}(\\s*[-–—]\\s*|\\s+(?:по|до|и|или)\\s+)(0?[1-9]|[12]\\d|3[01])\\s+(?=${MONTH})`, "giu"),
      (_, from: string | undefined, first, link: string, second, _month, at: number) => {
        const word = link.trim();
        if (/[-–—]/.test(word) || word === "по") return `${from ?? "с"} ${day(first, "gen")} по ${day(second, "acc")} `;
        const form = from || word === "до" ? "gen" : GOVERNMENT.get(wordBefore(text, at)) ?? "gen";
        return `${from ? `${from} ` : ""}${day(first, form)} ${word} ${day(second, form)} `;
      })
    .replace(new RegExp(`${DAY}[\\s-]+(?=${MONTH}([^.!?…\\n]*))`, "giu"), (match, digits, _month, rest: string, at: number, whole: string) => {
      const before = wordBefore(whole, at);
      const opening = /(?:^|[.!?…\n])[\s"«(]*$/.test(whole.slice(0, at));
      const alone = /^\s*(?:(?!.*\s(?:по|до)\s)[\p{L}\s]*\sгода)?[\s"»)]*$/u.test(rest) || /^[\p{L}\s]*\s[-–—]\s/u.test(rest);
      const naming = opening && alone || /^(?:сегодня|завтра|вчера|послезавтра|позавчера|это|наступило|наступит)$/.test(before);
      return `${day(digits, GOVERNMENT.get(before) ?? (naming ? "nom" : "gen"))} `;
    });
}

function readYears(text: string): string {
  const year = (digits: string, form: Case) => ordinal(Number(digits), MASCULINE[form]);
  const NOUN = "(?:-\\p{L}{1,3})?\\s*(год(?:а|у|ом|е|ы|ов|ам|ами|ах)?(?!\\p{L})|гг?\\.)";
  const cases: Record<string, Case> = { год: "acc", года: "gen", годом: "ins", годе: "pre", годы: "nom", годов: "gen", годам: "dat", годами: "ins", годах: "pre" };
  const names: Record<Case, string> = { nom: "год", gen: "года", dat: "году", acc: "год", ins: "годом", pre: "году" };
  /** Abbreviated "г." takes the case of the preposition; "в 2024 г." is prepositional. */
  const resolve = (noun: string, before: string): [Case, string] => {
    const word = noun.toLowerCase(), governed = GOVERNMENT.get(before), inside = /^во?$/.test(before);
    if (word === "гг.") return inside ? ["pre", "годах"] : governed === "gen" ? ["gen", "годов"] : ["nom", "годы"];
    if (word === "г.") {
      const form = inside ? "pre" : governed ?? "gen";
      return [form, names[form]];
    }
    if (word === "году") return [/^(?:ко?|по)$/.test(before) ? "dat" : "pre", noun];
    return [cases[word], noun];
  };
  return text
    .replace(new RegExp(`${YEAR}(\\s*[-–—]\\s*|\\s+(?:по|до|и|или)\\s+)([12]\\d{3})(?!\\d)${NOUN}`, "giu"), (_, first, link: string, second, noun, at: number) => {
      const word = link.trim(), before = wordBefore(text, at), through = word === "по", dash = /[-–—]/.test(word);
      const [form, name] = resolve(noun, through ? "по" : before);
      const from = /^со?$/.test(before) || word === "до" ? "gen" : form;
      return `${year(first, from)} ${dash ? "—" : word} ${year(second, form)} ${name}`;
    })
    .replace(new RegExp(`${YEAR}(?!\\d)${NOUN}`, "giu"), (_, digits: string, noun: string, at: number) => {
      const [form, name] = resolve(noun, wordBefore(text, at));
      const decade = digits.endsWith("0") && /^год(?:ы|ов|ам|ами|ах)$/i.test(noun);
      return `${decade ? ordinal(Number(digits), form === "nom" ? "ые" : PLURAL[form]) : year(digits, form)} ${name}`;
    });
}

function readTimes(text: string): string {
  return text.replace(/(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![:\d])/g, (_, hours: string, minutes: string, at: number) => {
    const form = GOVERNMENT.get(wordBefore(text, at)) ?? "nom", m = Number(minutes);
    return `${cardinal(Number(hours), "m", form)} ${m ? `${m < 10 ? "ноль " : ""}${cardinal(m, "m", form)}` : "ноль ноль"}`;
  });
}

function readCounts(text: string): string {
  let last: { end: number; form: Case } | undefined;
  return text.replace(NUMBER, (match: string, whole: string, fraction: string | undefined, upper: string | undefined,
    scale: string | undefined, unitKey: string | undefined, dot: string | undefined, at: number) => {
    const end = at + match.length, rest = text.slice(end, end + 64);
    if (whole.length > 1 && whole[0] === "0" || upper && upper.length > 1 && upper[0] === "0" || whole.length > 15) return match;
    // "В" and "А" after a number may also start the next clause.
    if (unitKey && /^[ВА]$/.test(unitKey) && /^\s+\p{L}/u.test(rest)) return match;
    const value = scale && !fraction ? SCALES[scale].value : 1, n = Number(upper ?? whole) * value;
    const words = /^\s+(\p{L}+)(?:\s+(\p{L}+))?/u.exec(rest);
    if (!unitKey && !scale && /^\s+(?:вв?\.|гг?\.|век|столети)/iu.test(rest)) return match;
    const first = words?.[1].toLowerCase() ?? "";
    const noun = unitKey || scale ? "" : /[ыи]х$/.test(first) ? words?.[2]?.toLowerCase() ?? first : first;
    const before = wordBefore(text, at), unit = unitKey ? UNITS[unitKey] : undefined;
    let form = numberCase(before, n, noun);
    if (last && /^\s*(?:и|или|[-–—,])\s*$/.test(text.slice(last.end, at)) && form === "nom") form = last.form;
    // "в 5 км от города", but "длиной в 5 км"
    if (unit?.length && /^во?$/.test(before) && !/(?:ой|ом|ью)\s+во?\s+$/i.test(text.slice(0, at))) form = "pre";
    if (unitKey === "%" && /^во?$/.test(before) && words) form = "pre";
    // "на 2 человек"
    if (form === "acc" && n < 1000 && before !== "в" && plural(n, ["", "few", ""]) && /..(?:[её]к|[оеё]в|ей)$/.test(noun)) form = "gen";
    if (form !== "nom") last = { end, form };
    if (!unit && !scale && !noun && form === "nom" && !match.includes(",")) return match;
    // A full stop after an abbreviation also ends the sentence before a capital letter.
    const stop = dot && /^\s*(?:$|\n|[А-ЯЁA-Z])/.test(rest) ? "." : "";
    if (fraction) {
      if (unit?.minor && !scale && fraction.length === 2) {
        const feminine = (forms: Forms) => forms[0].endsWith("а") ? "f" : "m", cents = Number(fraction);
        const main = `${cardinal(n, feminine(unit.forms), form)} ${unitName(unit, n, form)}`;
        return `${main}${cents ? ` ${cardinal(cents, feminine(unit.minor), form)} ${decline(unit.minor, cents, form)}` : ""}${stop}`;
      }
      const name = scale ? ` ${SCALES[scale].forms[1]}${unit ? ` ${unitName(unit, 5, "gen")}` : ""}` : unit ? ` ${unitName(unit, 1, "gen")}` : "";
      return `${readDecimal(whole, fraction, form)}${name}${stop}`;
    }
    const gender = (count: number): Gender => unit ? (unit.forms[0].endsWith("а") ? "f" : "m") : countedGender(count, noun, form);
    // "на 1 человека"
    const animate = form === "acc" && isOne(n) && /[ая]$/.test(noun);
    const read = (count: number) => cardinal(count, animate ? "m" : gender(count), animate ? "gen" : form);
    const lower = upper ? `${read(Number(whole) * value)} ` : "";
    return `${lower}${read(n)}${unit ? ` ${unitName(unit, n, form)}` : ""}${stop}`;
  });
}

/** Reads dates, years, times, counted numbers and units as words in the case the sentence asks for. */
export function readNumbers(text: string): string {
  const grouped = text
    .replace(/(?<!\p{L})тел\.(?=\s*:?\s*[\d+(])/giu, "телефон")
    .replace(/(?<![\d+(-]|\d[ .,])\d{1,3}(?: \d{3})+(?![ -]?\d)/g, digits => digits.replaceAll(" ", ""))
    .replace(/([$€£₽])\s*(\d+(?:[.,]\d+)?)((?:\s*(?:тыс|млн|млрд)(?!\p{L})\.?)?)/gu, "$2$3 $1")
    .replace(/(?<=\d)\s*[-−–]\s*(?=\d+\s*=)/g, " минус ")
    .replace(/(^|[\s(])[-−–](?=\d)/g, "$1минус ")
    .replace(/(^|[\s(])\+(?=\d)/g, "$1плюс ")
    .replace(/(?<![\p{L}\d])(\d{1,2})\s+в\.(?=\s*(?:$|[,;)]|до\s|н\.))/gu, (_, digits: string, at: number, whole: string) => {
      const before = wordBefore(whole, at);
      return `${digits} век${/^во?$/.test(before) ? "е" : GOVERNMENT.get(before) === "gen" ? "а" : ""}`;
    })
    // "3/4 стакана", but not a house number
    .replace(/(?<![\p{L}\d.,/№-]|[,№]\s|(?:д|дом|корп|кв)\.?\s)([1-9])\/([2-9]|\d{2})(?![\d/])/giu, (match, top, bottom) =>
      Number(top) < Number(bottom) ? `${cardinal(Number(top), "f")} ${ordinal(Number(bottom), isOne(Number(top)) ? "ая" : "ых")}` : match);
  return readCounts(readTimes(readNumbered(readYears(readDates(grouped)))));
}
