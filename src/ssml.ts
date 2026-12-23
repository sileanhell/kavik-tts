import { wrapsSentence } from "./text-normalization.ts";

export interface Prosody {
  pitch: number;
  speed: number;
  intonation: number;
  volume: number;
}

export interface SpeechOptions {
  /** Preferred register of recorded takes (0.55–1.9), not a DSP shift. */
  pitch?: number;
  /** Speech rate multiplier, 0.5–2. Pauses keep their duration. */
  speed?: number;
  /** Prefer flatter (0) or more expressive (2) recorded contours. */
  intonation?: number;
  /** Defaults to auto-detecting a leading <speak>. */
  ssml?: boolean;
}

/** Text between two tags. */
export interface Span {
  text: string;
  settings: Prosody;
}
/** A sentence with its inline markup; `cut` means that it goes on in the next section. */
interface Sentence {
  spans: Span[];
  cut: boolean;
}
export type Section = Sentence | { silence: number };

const levels: Record<string, number> = { "x-low": 0.7, low: 0.85, medium: 1, default: 1, high: 1.2, "x-high": 1.5 };
const rates: Record<string, number> = { "x-slow": 0.6, slow: 0.8, medium: 1, default: 1, fast: 1.25, "x-fast": 1.6 };
const pauses: Record<string, number> = { none: 0, "x-weak": 60, weak: 120, medium: 250, strong: 420, "x-strong": 750 };

function validate(p: Prosody) {
  if (!(p.pitch >= 0.55 && p.pitch <= 1.9 && p.speed >= 0.5 && p.speed <= 2 && p.intonation >= 0 && p.intonation <= 2 && p.volume >= 0 && p.volume <= 10)) {
    throw new RangeError("Expected pitch 0.55–1.9, rate 0.5–2, range 0–2 and volume 0–10");
  }
}

function multiplier(value: string, name: string): number {
  const named = name === "rate" ? rates : levels;
  if (Object.hasOwn(named, value)) return named[value];
  const match = /^([+-]?\d+(?:\.\d+)?)(%|st|dB)$/.exec(value);
  if (match) {
    const n = Number(match[1]);
    if (match[2] === "%") return (/^[+-]/.test(value) ? 1 : 0) + n / 100;
    if (name === "pitch" && match[2] === "st") return 2 ** (n / 12);
    if (name === "volume" && match[2] === "dB") return 10 ** (n / 20);
  }
  throw new SyntaxError(`Invalid ${name}: ${value}`);
}

/** Text without sentence punctuation is cut at the next space after this many characters when streamed or marked up. */
const MAX_SENTENCE = 1000;

/** Stateful subset of SSML. Never resolves external entities or resources. */
export class SpeechReader {
  private settings: Prosody;
  private markup?: boolean;
  private stack: { name: string; parent: Prosody }[] = [];
  private pending = "";
  private closed = false;
  private spans: Span[] = [];
  private length = 0;
  private ready: Section[] = [];
  /** Text before a <break/>: the next letter tells whether the sentence goes on. */
  private undecided?: Sentence;

  constructor(options: SpeechOptions) {
    this.markup = options.ssml;
    this.settings = { pitch: options.pitch ?? 1, speed: options.speed ?? 1, intonation: options.intonation ?? 1, volume: 1 };
    validate(this.settings);
  }

  private tag(raw: string): Section | undefined {
    const close = /^<\/(\w+)\s*>$/.exec(raw);
    if (close) {
      const frame = this.stack.pop();
      if (!frame || frame.name !== close[1]) throw new SyntaxError(`Unexpected ${raw}`);
      this.settings = frame.parent;
      if (frame.name === "speak") this.closed = true;
      return;
    }
    const tag = /^<(speak|break|prosody|emphasis)\b([^<>]*?)(\/?)>$/.exec(raw);
    if (!tag || this.closed) throw new SyntaxError(`Unsupported SSML: ${raw}`);
    const [, name, attrs, empty] = tag;
    const values: Record<string, string> = Object.create(null);
    const rest = attrs.replace(/\s+([\w:-]+)\s*=\s*(["'])(.*?)\2/g, (_, key, _quote, value) => {
      if (key in values) throw new SyntaxError(`Duplicate ${key}`);
      values[key] = value;
      return "";
    });
    const allowed = name === "speak" ? ["version", "xml:lang", "xmlns"] : name === "break" ? ["time", "strength"] : name === "emphasis" ? ["level"] : ["pitch", "rate", "range", "volume"];
    if (rest.trim() || Object.keys(values).some(k => !allowed.includes(k))) throw new SyntaxError(`Invalid attributes: ${raw}`);
    if (name === "break") {
      if (!empty) throw new SyntaxError("Use a self-closing <break/> tag");
      let silence = pauses[values.strength ?? "medium"];
      if (values.time !== undefined) {
        const time = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(values.time);
        if (!time) throw new SyntaxError(`Invalid break: ${raw}`);
        silence = Number(time[1]) * (time[2] === "s" ? 1000 : 1);
      }
      if (!(silence >= 0 && silence <= 60000)) throw new RangeError(`Invalid break: ${raw}`);
      return { silence };
    }
    if (name === "speak" && this.stack.length) throw new SyntaxError("Nested <speak>");
    const next = { ...this.settings };
    if (name === "emphasis") {
      const level = values.level ?? "moderate";
      if (!["none", "moderate", "strong", "reduced"].includes(level)) throw new SyntaxError(`Invalid emphasis: ${level}`);
      const amount = level === "strong" ? 2 : level === "reduced" ? -1 : level === "none" ? 0 : 1;
      next.pitch *= 1.08 ** amount;
      next.speed *= 0.93 ** amount;
      next.volume *= 1.15 ** amount;
    } else if (name === "prosody") {
      for (const [key, value] of Object.entries(values)) {
        const field = key === "range" ? "intonation" : key === "rate" ? "speed" : key === "volume" ? "volume" : "pitch";
        next[field] *= multiplier(value, key);
      }
    }
    validate(next);
    if (!empty) {
      this.stack.push({ name, parent: this.settings });
      this.settings = next;
    }
  }

  *feed(piece: string, final = false, stream = false): Generator<Section> {
    this.pending += piece;
    if (this.markup === undefined) {
      const lead = this.pending.trimStart();
      if (!final && "<speak".startsWith(lead)) return;
      this.markup = /^<speak\b/.test(lead);
    }
    const s = this.pending, split = stream || this.markup;
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      const tag = this.markup && s[i] === "<";
      const cut = split && this.length + i - start >= MAX_SENTENCE && /\s/.test(s[i]);
      if (!tag && !cut) {
        if (!split || !/[.!?…\n]/.test(s[i])) continue;
        if (s[i] === "\n") {
          // Tags may follow the line break, so only the complete sentence can tell what it means.
          if (this.markup || wrapsSentence(s.slice(start, i), s.slice(i + 1))) continue;
        } else if (i + 1 < s.length && !/\s/.test(s[i + 1]) && !(this.markup && s[i + 1] === "<")) continue;
        if (s[i] === "." && i + 1 === s.length && /\d/.test(s[i - 1])) continue;
        if (s[i] === "." && /(?:^|\s)(?:[а-яё]|руб|тыс|млн|млрд|им|ул|просп|стр|др|гг|кв|тел)$/iu.test(s.slice(Math.max(start, i - 8), i))) continue;
      }
      const stop = tag ? i : i + 1;
      this.add(s.slice(start, stop));
      start = stop;
      if (!tag) this.close(cut);
      else {
        const end = s.indexOf(">", i + 1);
        if (end < 0) {
          if (final || s.length - i > 4096) throw new SyntaxError("Unterminated SSML tag");
          break;
        }
        const pause = this.tag(s.slice(i, end + 1));
        if (pause) {
          this.close(false);
          const last = this.ready.at(-1);
          if (last && "spans" in last && !/[.!?…,;:]\s*$/.test(last.spans.map(({ text }) => text).join(""))) this.undecided = last;
          this.ready.push(pause);
        }
        if (this.closed) this.close(false);
        i = end;
        start = end + 1;
      }
      yield* this.drain();
    }
    this.pending = s.slice(start);
    if (final) {
      if (this.stack.length) throw new SyntaxError(`Unclosed <${this.stack.at(-1)!.name}>`);
      this.add(this.pending);
      this.pending = "";
      this.close(false);
      this.undecided = undefined;
    }
    yield* this.drain();
  }

  private add(raw: string): void {
    let text = this.spans.length ? raw : raw.trimStart();
    if (!text || this.closed && !text.trim()) return;
    if (this.closed) throw new SyntaxError("Text after </speak>");
    if (this.markup) text = text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    if (this.undecided && text.trim()) {
      this.undecided.cut = /^[^\p{L}\d]*\p{Ll}/u.test(text);
      this.undecided = undefined;
    }
    // "<prosody>Заголовок</prosody><prosody>Текст</prosody>" are two lines.
    const previous = this.spans.at(-1);
    if (previous && /[\p{Ll}\d]$/u.test(previous.text) && /^\p{Lu}/u.test(text)) text = `\n${text}`;
    this.spans.push({ text, settings: this.settings });
    this.length += text.length;
  }

  private close(cut: boolean): void {
    if (this.spans.some(({ text }) => text.trim())) this.ready.push({ spans: this.spans, cut });
    this.spans = [];
    this.length = 0;
  }

  private *drain(): Generator<Section> {
    while (this.ready.length && !this.undecided) yield this.ready.shift()!;
  }
}
