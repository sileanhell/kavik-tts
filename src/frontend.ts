/** Phone name -> articulatory features: vc, cvox, vheight, vfront, vrnd, ctype, cplace, csoft. */
export type PhoneFeatures = Record<string, Record<string, string>>;

interface Header {
  /** Function words by grammatical class; every other word is "content". */
  classes: Record<string, string[]>;
  /** First letter-tree node for every letter of LETTERS. */
  starts: number[];
  /** Leaves of the letter tree: phones, "a-b" for two, "epsilon" for a silent letter. */
  outputs: string[];
  /** Values and [anchor, distance, feature] tests of the syllable tree. */
  values: string[];
  tests: [number, number, string][];
  features: PhoneFeatures;
  syllableNodes: number;
}

const LETTERS = "абвгдеёжзийклмнопрстуфхцчшщъыьэюяabcdefghijklmnopqrstuvwxyz";
const CONTEXT = 4;
const NODE = 6;

/**
 * The voice's own reading rules: a letter-to-phone tree for words outside the dictionary and a tree
 * that splits consonants between syllables. Phones carry a trailing 1 when stressed.
 */
export class Frontend {
  readonly features: PhoneFeatures;
  private readonly header: Header;
  private readonly syllableTree: Buffer;
  private readonly letterTree: Buffer;
  private readonly classes = new Map<string, string>();

  constructor(data: Buffer) {
    const at = data.indexOf(10);
    this.header = JSON.parse(data.toString("utf8", 0, at));
    this.features = this.header.features;
    const split = at + 1 + this.header.syllableNodes * NODE;
    this.syllableTree = data.subarray(at + 1, split);
    this.letterTree = data.subarray(split);
    for (const [name, words] of Object.entries(this.header.classes)) {
      for (const word of words) if (!this.classes.has(word)) this.classes.set(word, name);
    }
  }

  wordClass(word: string): string {
    return this.classes.get(word) ?? "content";
  }

  /** Each letter is decided from four neighbours on both sides, compared as ISO 8859-5 bytes. */
  read(word: string): string[] {
    const padded = Buffer.alloc(word.length + 2 * CONTEXT, "0");
    padded[CONTEXT - 1] = padded[CONTEXT + word.length] = 0x23; // "#"
    for (let i = 0; i < word.length; i++) {
      padded[CONTEXT + i] = word[i] === "ё" ? 0xf1 : word[i] < "а" ? word.charCodeAt(i) : word.charCodeAt(i) - 0x430 + 0xd0;
    }
    const phones: string[] = [];
    for (let i = 0; i < word.length; i++) {
      const letter = LETTERS.indexOf(word[i]);
      if (letter < 0) continue;
      const base = this.header.starts[letter] * NODE;
      let at = base;
      while (this.letterTree[at] !== 255) {
        const test = this.letterTree[at];
        const neighbour = padded[i + test + (test < CONTEXT ? 0 : 1)];
        at = base + NODE * this.letterTree.readUInt16LE(at + (neighbour === this.letterTree[at + 1] ? 2 : 4));
      }
      const output = this.header.outputs[this.letterTree[at + 1]];
      if (output !== "epsilon") for (const phone of output.split("-")) phones.push(phone.replace(/0$/, ""));
    }
    return phones;
  }

  /** Ends of the syllables of one word. A word without vowels is one syllable. `breaks` are boundaries fixed by the dictionary. */
  syllabify(phones: string[], breaks: number[] = []): number[] {
    const ends = [...breaks];
    let vowel = phones.findIndex(p => this.isNucleus(p));
    while (vowel >= 0) {
      let next = vowel + 1;
      while (next < phones.length && !this.isNucleus(phones[next])) next++;
      if (next === phones.length) break;
      if (!breaks.some(at => at > vowel && at <= next)) ends.push(next - Math.min(this.onset(phones, vowel, next), next - vowel - 1));
      vowel = next;
    }
    ends.push(phones.length);
    return ends.sort((a, b) => a - b);
  }

  private isNucleus(phone: string): boolean {
    return this.features[phone.replace("1", "")]?.vc === "+";
  }

  /** Consonants between two vowels that start the second syllable. */
  private onset(phones: string[], vowel: number, next: number): number {
    if (next - vowel === 1) return 0;
    const tree = this.syllableTree, { tests, values } = this.header;
    let at = 0;
    for (;;) {
      const yes = tree.readUInt16LE(at + 2), no = tree.readUInt16LE(at + 4);
      if (!yes && !no) return tree[at + 1];
      const [anchor, distance, feature] = tests[tree[at]];
      const index = anchor === 0 ? vowel - distance : anchor === 1 ? next - distance
        : anchor === 2 ? next + distance : distance === 1 ? vowel : next;
      const phone = anchor === 1 && index < vowel ? "pau" : phones[index] ?? "pau";
      const known = this.features[phone.replace("1", "")];
      const value = feature !== "stress" ? known[feature] : phone.endsWith("1") ? "1" : known.vc === "+" ? "0" : "-";
      at = NODE * (value === values[tree[at + 1]] ? yes : no);
    }
  }
}
