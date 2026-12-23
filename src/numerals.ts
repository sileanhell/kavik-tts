export type Gender = "m" | "f" | "n";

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

function below1000(n: number, gender: Gender): string[] {
  const out: string[] = [];
  if (n >= 100) out.push(HUNDREDS[Math.floor(n / 100)]);
  let rest = n % 100;
  if (rest >= 20) {
    out.push(TENS[Math.floor(rest / 10)]);
    rest %= 10;
  }
  if (rest === 1) out.push(gender === "f" ? "одна" : gender === "n" ? "одно" : "один");
  else if (rest === 2) out.push(gender === "f" ? "две" : "два");
  else if (rest) out.push(UNITS[rest]);
  return out;
}

export function cardinal(n: number, gender: Gender = "m"): string {
  if (n === 0) return UNITS[0];
  if (n >= LIMIT) return digitByDigit(String(n));
  const out: string[] = [];
  for (let scale = SCALES.length - 1; scale >= 0; scale--) {
    const group = Math.floor(n / 1000 ** scale) % 1000;
    if (!group) continue;
    if (scale && group === 1 && !out.length) {
      out.push(SCALES[scale].forms[0]);
      continue;
    }
    out.push(...below1000(group, scale ? SCALES[scale].gender : gender));
    if (scale) out.push(plural(group, SCALES[scale].forms));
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
