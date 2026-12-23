import { readBytes, shouldYield, yieldTurn } from "./runtime.ts";

export interface LexiconRule {
  pattern: RegExp;
  replacement: string;
}

const POSIX: Record<string, string> = {
  punct: "\\p{P}$+<=>^`|~", space: "\\s", digit: "0-9", alpha: "\\p{L}", alnum: "\\p{L}\\p{N}", upper: "\\p{Lu}", lower: "\\p{Ll}",
};
const WORD_CHAR = "[\\p{L}\\p{N}_]";

/** Translate the PCRE dialect used in the supplied lexicon. */
function translatePattern(source: string): RegExp {
  const src = source
    .replace(/\(\?#[^)]*\)/g, "")
    .replace(/\[:(\w+):\]/g, (_, name: string) => POSIX[name])
    .replaceAll("\\p{Cyrillic}", "\\p{Script=Cyrillic}");
  let out = "", inClass = false;
  // One entry per open group: how many "(?-i:" scopes to close with it.
  const scopes = [0];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      const next = src[++i];
      const ref = !inClass && /^g(\d)/.exec(src.slice(i));
      if (ref) {
        out += `\\${ref[1]}`;
        i++;
      } else if (next === "b" && !inClass) {
        out += `(?:(?<=${WORD_CHAR})(?!${WORD_CHAR})|(?<!${WORD_CHAR})(?=${WORD_CHAR}))`;
      } else if (/[a-zA-Z\d]/.test(next) || "^$\\.*+?()[]{}|/".includes(next) || (inClass && next === "-")) {
        out += c + next;
      } else out += next;
    } else if (inClass) {
      inClass = c !== "]";
      out += c === "[" ? "\\[" : c;
    } else if (c === "[") {
      inClass = true;
      out += c;
      if (src[i + 1] === "^") out += src[++i];
      // PCRE treats a closing bracket at the start of a class as a literal.
      if (src[i + 1] === "]") {
        out += "\\]";
        i++;
      }
    } else if (src.startsWith("(?i)", i)) i += 3;
    else if (src.startsWith("(?-i)", i)) {
      i += 4;
      out += "(?-i:";
      scopes[scopes.length - 1]++;
    } else if (c === "(") {
      scopes.push(0);
      out += c;
    } else if (c === ")") out += ")".repeat(scopes.pop()!) + c;
    else if (c === "|" && scopes[scopes.length - 1]) {
      // The option also covers the remaining alternatives of its group.
      out += ")".repeat(scopes[scopes.length - 1]) + "|" + "(?-i:".repeat(scopes[scopes.length - 1]);
    } else out += c;
  }
  return new RegExp(out + ")".repeat(scopes[0]), "giu");
}

export async function loadLexicon(path: string): Promise<LexiconRule[]> {
  return parseLexicon((await readBytes(path)).toString());
}

export async function parseLexicon(text: string): Promise<LexiconRule[]> {
  const rules: LexiconRule[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (shouldYield()) await yieldTurn();
    if (!line.trim() || line.startsWith("#")) continue;
    const m = line.match(/^(?:"((?:[^"\\]|\\.)*)"|(\S+))\s+(?:"((?:[^"\\]|\\.)*)"|(\S+))\s*$/);
    if (!m) throw new Error(`Invalid lexicon rule: ${line}`);
    const pattern = translatePattern(m[1] ?? m[2]);
    const replacement = (m[3] ?? m[4])
      .replace(/\$/g, "$$$$")
      .replace(/\\(.)/g, (_, c: string) => (c === "0" ? "$&" : /\d/.test(c) ? `$${c}` : c));
    rules.push({ pattern, replacement });
  }
  return rules;
}

export async function applyLexiconRules(text: string, rules: LexiconRule[]): Promise<string> {
  let out = text;
  // The lexicon also cleans up literal angle brackets. Keep its generated
  // speech directives out of those rules and expand them only afterwards.
  const tags: string[] = [];
  for (const { pattern, replacement } of rules) {
    if (shouldYield()) await yieldTurn();
    const safe = replacement.includes("<")
      ? replacement.replace(/<[^>]+>/g, tag => String.fromCharCode(0xe000 + tags.push(tag)))
      : replacement;
    out = out.replace(pattern, safe);
  }
  if (tags.length) out = out.replace(/[\uE001-\uF8FF]/g, c => tags[c.charCodeAt(0) - 0xe001] ?? c);
  return out;
}
