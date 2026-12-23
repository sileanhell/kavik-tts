export type Gender = "m" | "f" | "n";
export type Case = "nom" | "gen" | "dat" | "acc" | "ins" | "pre";

const UNITS = ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять",
  "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"];
const TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"];
const HUNDREDS = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"];
const SCALES: { forms: [string, string, string]; gender: Gender }[] = [
  { forms: ["", "", ""], gender: "m" },
  { forms: ["тысяча", "тысячи", "тысяч"], gender: "f" },
  { forms: ["миллион", "миллиона", "миллионов"], gender: "m" },
  { forms: ["миллиард", "миллиарда", "миллиардов"], gender: "m" },
  { forms: ["триллион", "триллиона", "триллионов"], gender: "m" },
];
const LIMIT = 1e15;

const ORDINAL_UNITS = ["нулев", "перв", "втор", "трет", "четвёрт", "пят", "шест", "седьм", "восьм", "девят", "десят",
  "одиннадцат", "двенадцат", "тринадцат", "четырнадцат", "пятнадцат", "шестнадцат", "семнадцат", "восемнадцат", "девятнадцат"];
const ORDINAL_TENS = ["", "", "двадцат", "тридцат", "сороков", "пятидесят", "шестидесят", "семидесят", "восьмидесят", "девяност"];
const ORDINAL_HUNDREDS = ["", "сот", "двухсот", "трёхсот", "четырёхсот", "пятисот", "шестисот", "семисот", "восьмисот", "девятисот"];
const ORDINAL_SCALES = ["", "тысячн", "миллионн", "миллиардн", "триллионн"];
/** Genitive prefixes of "двухтысячный" and the like. */
const PREFIX_UNITS = ["", "одно", "двух", "трёх", "четырёх", "пяти", "шести", "семи", "восьми", "девяти", "десяти",
  "одиннадцати", "двенадцати", "тринадцати", "четырнадцати", "пятнадцати", "шестнадцати", "семнадцати", "восемнадцати", "девятнадцати"];
const PREFIX_TENS = ["", "", "двадцати", "тридцати", "сорока", "пятидесяти", "шестидесяти", "семидесяти", "восьмидесяти", "девяносто"];
const PREFIX_HUNDREDS = ["", "сто", "двухсот", "трёхсот", "четырёхсот", "пятисот", "шестисот", "семисот", "восьмисот", "девятисот"];

/** Picks "рубль / рубля / рублей". */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const h = n % 100, u = n % 10;
  if (h > 10 && h < 20) return forms[2];
  return u === 1 ? forms[0] : u > 1 && u < 5 ? forms[1] : forms[2];
}

/** 1, 21, 101, but not 11: takes a singular noun. */
export function isOne(n: number): boolean {
  return n % 10 === 1 && n % 100 !== 11;
}

const ONE: Record<Case, readonly [m: string, f: string, n: string]> = {
  nom: ["один", "одна", "одно"], gen: ["одного", "одной", "одного"], dat: ["одному", "одной", "одному"],
  acc: ["один", "одну", "одно"], ins: ["одним", "одной", "одним"], pre: ["одном", "одной", "одном"],
};
/** Oblique forms of 2, 3 and 4; the prepositional equals the genitive. */
const FEW: Record<"gen" | "dat" | "ins", readonly string[]> = {
  gen: ["двух", "трёх", "четырёх"], dat: ["двум", "трём", "четырём"], ins: ["двумя", "тремя", "четырьмя"],
};

function below1000(n: number, gender: Gender, form: Case): string[] {
  const out: string[] = [], plain = form === "nom" || form === "acc", ins = form === "ins";
  const few = form === "dat" || ins ? FEW[form] : FEW.gen;
  const hundreds = Math.floor(n / 100);
  let rest = n % 100;
  if (hundreds) {
    if (plain) out.push(HUNDREDS[hundreds]);
    else if (hundreds === 1) out.push("ста");
    else if (form === "gen") out.push(PREFIX_HUNDREDS[hundreds]);
    else {
      const stem = hundreds < 5 ? few[hundreds - 2] : ins ? instrumental(hundreds) : PREFIX_UNITS[hundreds];
      out.push(stem + { dat: "стам", ins: "стами", pre: "стах" }[form]);
    }
  }
  if (rest >= 20) {
    const tens = Math.floor(rest / 10);
    if (plain) out.push(TENS[tens]);
    else if (tens === 4) out.push("сорока");
    else if (tens === 9) out.push("девяноста");
    else if (ins) out.push(tens < 4 ? `${TENS[tens]}ю` : `${instrumental(tens)}десятью`);
    else out.push(PREFIX_TENS[tens]);
    rest %= 10;
  }
  if (rest === 1) out.push(ONE[form][gender === "f" ? 1 : gender === "n" ? 2 : 0]);
  else if (rest && plain) out.push(rest === 2 && gender === "f" ? "две" : UNITS[rest]);
  else if (rest && rest < 5) out.push(few[rest - 2]);
  else if (rest) out.push(ins ? instrumental(rest) : PREFIX_UNITS[rest]);
  return out;
}

/** Instrumental of 5-19: "пятью", "восемью". */
function instrumental(n: number): string {
  return `${UNITS[n]}ю`;
}

const ZERO: Record<Case, string> = { nom: "ноль", gen: "ноля", dat: "нолю", acc: "ноль", ins: "нолём", pre: "ноле" };

function scaleName(scale: number, group: number, form: Case): string {
  const { forms, gender } = SCALES[scale], one = isOne(group), feminine = gender === "f";
  if (form === "nom" || form === "acc") return one && feminine && form === "acc" ? "тысячу" : plural(group, forms);
  if (form === "gen") return forms[one ? 1 : 2];
  const stem = feminine ? "тысяч" : forms[0];
  if (!one) return stem + { dat: "ам", ins: "ами", pre: "ах" }[form];
  return stem + (feminine ? { dat: "е", ins: "ей", pre: "е" } : { dat: "у", ins: "ом", pre: "е" })[form];
}

export function cardinal(n: number, gender: Gender = "m", form: Case = "nom"): string {
  if (n === 0) return ZERO[form];
  if (n >= LIMIT) return digitByDigit(String(n));
  const out: string[] = [];
  for (let scale = SCALES.length - 1; scale >= 0; scale--) {
    const group = Math.floor(n / 1000 ** scale) % 1000;
    if (!group) continue;
    if (!scale || group !== 1 || out.length) out.push(...below1000(group, scale ? SCALES[scale].gender : gender, form));
    if (scale) out.push(scaleName(scale, group, form));
  }
  return out.join(" ");
}

function digitByDigit(digits: string): string {
  return [...digits].map((d) => UNITS[Number(d)]).join(" ");
}

/** Reads a digit string; long codes and leading zeros are spelled out. */
export function readDigits(digits: string, gender: Gender = "m"): string {
  const n = Number(digits);
  return (digits.length > 1 && digits[0] === "0") || n >= LIMIT ? digitByDigit(digits) : cardinal(n, gender);
}

/** `ending` is the adjective ending of a hard stem: "ый", "ого", "ом", "ая", ... */
export function ordinal(n: number, ending: string): string {
  if (n >= LIMIT) return cardinal(n);
  let scale = 0;
  while (n && n % 1000 ** (scale + 1) === 0) scale++;
  const group = Math.floor(n / 1000 ** scale) % 1000;
  const head = n - group * 1000 ** scale;
  if (scale) {
    const h = Math.floor(group / 100), r = group % 100;
    const prefix = group === 1 ? "" : PREFIX_HUNDREDS[h] + (r < 20 ? PREFIX_UNITS[r] : PREFIX_TENS[Math.floor(r / 10)] + PREFIX_UNITS[r % 10]);
    return (head ? cardinal(head) + " " : "") + prefix + ORDINAL_SCALES[scale] + ending;
  }
  const r = group % 100;
  let stem: string, last: number;
  if (r === 0 && group) [stem, last] = [ORDINAL_HUNDREDS[group / 100], group];
  else if (r < 20) [stem, last] = [ORDINAL_UNITS[r], r];
  else if (r % 10 === 0) [stem, last] = [ORDINAL_TENS[r / 10], r];
  else [stem, last] = [ORDINAL_UNITS[r % 10], r % 10];
  const lead = n - last;
  return (lead ? cardinal(lead) + " " : "") + stem + inflect(last, ending);
}

function inflect(last: number, ending: string): string {
  if (last === 3) {
    const soft: Record<string, string> = { ый: "ий", ая: "ья", ое: "ье", ые: "ьи", ого: "ьего", ому: "ьему", ом: "ьем", ым: "ьим", ой: "ьей", ую: "ью", ых: "ьих", ыми: "ьими" };
    return soft[ending];
  }
  // Stems with a stressed ending: нулевой, второй, шестой, седьмой, восьмой, сороковой.
  return ending === "ый" && [0, 2, 6, 7, 8, 40].includes(last) ? "ой" : ending;
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

export function parseRoman(s: string): number {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const value = ROMAN[s[i]];
    total += value < (ROMAN[s[i + 1]] ?? 0) ? -value : value;
  }
  return total;
}
