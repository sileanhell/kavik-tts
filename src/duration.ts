import type { PhoneFeatures } from "./frontend.ts";

interface Tables {
  features: PhoneFeatures;
  values: string[];
  models: Record<string, [number, number]>;
}

export interface Segment {
  name: string;
  /** Length in seconds. */
  duration: number;
}

/** One syllable in the context of its word, phrase and utterance. All counters are 1-based. */
export interface Syllable {
  /** Phones [start, end) of the utterance; `vowel` is -1 in words without one. */
  start: number;
  end: number;
  vowel: number;
  stress: number;
  /** 0 inside a word, 1 between words, 3 before an inner pause, 4 at the end. */
  boundary: number;
  fromWord: number;
  wordLength: number;
  fromPhrase: number;
  toPhrase: number;
  /** Syllables to the previous and next stress of the utterance, 0 when there is none. */
  fromStress: number;
  toStress: number;
  /** Position of the word in the phrase, and of the phrase in the utterance. */
  word: number;
  words: number;
  phrase: number;
  phrases: number;
  gpos: string;
  tone: string;
}

/** A JSON table header followed by block10's four-byte decision nodes. */
export class DurationModel {
  private readonly tables: Tables;
  private readonly tree: Buffer;

  constructor(data: Buffer) {
    const at = data.indexOf(10);
    this.tables = JSON.parse(data.toString("utf8", 0, at));
    this.tree = data.subarray(at + 1);
    for (let i = 0; i < this.tree.length; i += 4) {
      if (this.tree[i] === 255) continue;
      const jump = this.tree.readUInt16LE(i + 2) * 4;
      if (jump <= i || jump >= this.tree.length) throw Error("Invalid duration tree branch");
    }
  }

  predict(phones: Segment[], syllables: Syllable[]): void {
    const { features, models, values } = this.tables;
    const tree = this.tree;
    for (let k = 0; k < syllables.length; k++) {
      const s = syllables[k], prev = syllables[k - 1], next = syllables[k + 1];
      for (let i = s.start; i < s.end; i++) {
        const p = phones[i], model = models[p.name];
        if (!model) continue;
        const left = phones[i - 1].name, right = phones[i + 1].name;
        const pp = features[phones[i - 2]?.name], nn = features[phones[i + 2]?.name];
        let at = 0;
        while (tree[at] !== 255) {
          const value = values[tree[at + 1]];
          let yes: boolean;
          // Feature IDs are offsets in the voice's block8 string table.
          switch (tree[at]) {
            case 0: yes = right === value; break;
            case 2: yes = s.stress === +value; break;
            case 4: yes = left === value; break;
            case 6: yes = p.name === value; break;
            case 8: yes = s.boundary === +value; break;
            case 10: yes = s.wordLength < +value; break;
            case 12: yes = (prev?.stress ?? 0) === +value; break;
            case 13: yes = s.toStress < +value; break;
            case 17: yes = (next?.stress ?? 0) === +value; break;
            case 18: yes = features[p.name].vfront === value; break;
            case 19: yes = features[left].ctype === value; break;
            case 22: yes = (pp?.vc ?? "0") === value; break;
            case 26: yes = (pp?.ctype ?? "0") === value; break;
            case 28: yes = (nn?.cplace ?? "0") === value; break;
            case 43: yes = features[p.name].ctype === value; break;
            case 45: yes = (nn?.ctype ?? "0") === value; break;
            case 47: yes = s.end - Math.max(s.start, s.vowel + 1) < +value; break;
            case 53: yes = i - s.start < +value; break;
            case 55: yes = (pp?.cplace ?? "0") === value; break;
            case 56: yes = s.gpos === value; break;
            case 58: yes = features[left].vheight === value; break;
            case 60: yes = features[p.name].cvox === value; break;
            case 62: yes = features[left].vfront === value; break;
            case 65: yes = (nn?.vheight ?? "0") === value; break;
            case 71: yes = (prev?.boundary ?? 0) === +value; break;
            case 76: yes = features[left].vrnd === value; break;
            case 77: yes = features[right].cvox === value; break;
            case 78: yes = features[right].ctype === value; break;
            case 79: yes = i + 1 < s.end ? i + 1 >= s.vowel : right === "pau" || next.vowel <= i + 1; break;
            case 87: yes = s.fromWord - 1 < +value; break;
            case 93: yes = (next?.boundary >= 3 ? next.tone : "0") === value; break;
            case 101: yes = Number(i + 1 === s.end) === +value; break;
            case 123: yes = i === s.start || i - 1 >= s.vowel; break;
            default: throw Error(`Unknown duration feature ${tree[at]}`);
          }
          at = yes ? at + 4 : tree.readUInt16LE(at + 2) * 4;
        }
        // Signed z-score in thousandths, with the engine's symmetric rounding.
        const z = tree.readInt16LE(at + 2);
        p.duration = f((model[0] + Math.trunc((z * model[1] + (z > 0 ? 500 : -500)) / 1000)) / 1000);
      }
    }
    // The engine keeps end times only, so every length carries the rounding of the running sum.
    let time = 0;
    for (const [i, p] of phones.entries()) {
      if (p.name === "pau") p.duration = i > 0 && i < phones.length - 1 ? INNER_PAUSE : EDGE_PAUSE;
      const end = f(time + p.duration);
      p.duration = f(end - time);
      time = end;
    }
  }
}

const f = Math.fround;
/** Seconds of silence at the edges of an utterance and at an inner pause. The odd digits decide rounding of all later times. */
const EDGE_PAUSE = f(0.050004002), INNER_PAUSE = f(0.2);

/**
 * Relative duration error of a recording of `ms` milliseconds; overlong recordings cost more.
 * Every step is truncated in single precision, as in the engine: one unit can change the choice.
 */
export function durationCost(ms: number, target: number): number {
  const actual = f(ms / 1000);
  const d = Math.abs(f(f(actual - target) / f(target + actual)));
  const part = (scale: number, offset: number) => Math.trunc(f(f(d * scale) - offset));
  if (actual < target) {
    return part(250, 0) + (d > f(0.2) ? part(120, 24) : 0) + (d > f(0.3) ? part(150, 45) : 0) + (d > f(0.4) ? part(300, 120) : 0);
  }
  return part(150, 0) + (d > f(0.15) ? part(150, 22.5) : 0) + (d > f(0.35) ? part(360, 126) : 0);
}
