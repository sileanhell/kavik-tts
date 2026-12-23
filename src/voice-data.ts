import { DEFAULT_DATA_DIR, exists, readBytes, shouldYield, yieldTurn } from "./runtime.ts";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliDecompress } from "node:zlib";
import { openCorpus } from "./opus-corpus.ts";
import { Vocabulary } from "./pronunciation.ts";
import { loadLexicon, parseLexicon, type LexiconRule } from "./lexicon.ts";

const decompress = promisify(brotliDecompress);

/** block5: one record per unit. */
const UNIT_REC = 36;
const SPECTRUM_AT = 20;
const SPECTRUM_DIM = 12;

const VOWEL = new Set(["a", "ax", "o", "e", "eh", "i", "y", "u"]);
export const isVowel = (p: string) => VOWEL.has(p);

/** Unit `i` runs from the middle of phone L to the middle of phone R; unit `i + 1` continues the recording. */
export interface VoiceData {
  dir: string;
  rate: number;
  lexicon: LexiconRule[];
  vocabulary: Vocabulary;
  phoneNames: string[];
  /** Diphone name -> unit ids. */
  diphones: Map<string, Uint32Array>;
  /** 1 when the unit has audio and a label. */
  valid: Uint8Array;
  /** First sample in the corpus. */
  start: Uint32Array;
  /** Length in samples. */
  length: Uint16Array;
  /** Pitch period at the start of the unit, 0 when unvoiced. */
  period: Uint16Array;
  /** Pause-delimited takes grouped by vowel count. Indices refer to units. */
  takes: Map<number, { start: number; end: number; vowels: number[] }[]>;
  f0: Uint16Array;
  /** Pitch-mark spacing after the end of the unit, voiced or not. */
  tail: Uint16Array;
  /** 1 when the syllable of L / of R is stressed. */
  stressL: Uint8Array;
  stressR: Uint8Array;
  /** 1 when a word starts at R. */
  boundary: Uint8Array;
  /** Syllables from the phrase start / to the phrase end, 1-based. */
  fromStart: Uint8Array;
  toEnd: Uint8Array;
  /** 1 when the phrase closes a recorded utterance rather than stopping at an inner pause. */
  closing: Uint8Array;
  records: Uint8Array;
  /** Mean absolute spread of every spectral coefficient, for join distances. */
  spread: Float64Array;
  corpus: (start: number, count: number) => Promise<Int16Array>;
}

export const contextL = (v: VoiceData, unit: number) => v.records[unit * UNIT_REC + 3];
export const contextR = (v: VoiceData, unit: number) => v.records[unit * UNIT_REC + 6];

/** Spectral distance between the signals at the starts of two units, about 1 for unrelated frames. */
export function spectralDistance(v: VoiceData, a: number, b: number): number {
  const pa = a * UNIT_REC + SPECTRUM_AT,
    pb = b * UNIT_REC + SPECTRUM_AT;
  let sum = 0;
  for (let k = 0; k < SPECTRUM_DIM; k++) sum += Math.abs(v.records[pa + k] - v.records[pb + k]) / v.spread[k];
  return sum / SPECTRUM_DIM;
}

type Diphone = { name: string; count: number; offset: number };

/** Only the search index is resident. Opus files are opened on demand. */
async function readIndex(path: string, file: Buffer) {
  if (file.toString("ascii", 0, 4) !== "KVK1") throw Error(`Unknown voice format: ${path}`);
  let at = 4;
  const section = () => {
    const size = file.readUInt32LE(at);
    at += 4;
    const data = decompress(file.subarray(at, at + size));
    at += size;
    return data;
  };
  const [metadata, columns, syllables, durations, positions, periods, tails] = await Promise.all([
    section(), section(), section(), section(), section(), section(), section(),
  ]);
  const header: { samples: number; phonemes: string[]; diphones: Diphone[]; lexicon: string } = JSON.parse(metadata.toString());
  const records = Buffer.allocUnsafe(columns.length);
  const n = records.length / UNIT_REC;
  // Tile the transpose so writes stay in cache and each slice is short.
  for (let base = 0; base < n; base += 4096) {
    if (shouldYield()) await yieldTurn();
    const end = Math.min(n, base + 4096);
    for (let j = 0; j < UNIT_REC; j++) {
      const offset = j * n;
      for (let i = base; i < end; i++) records[i * UNIT_REC + j] = columns[offset + i];
    }
  }
  const length = new Uint16Array(durations.buffer, durations.byteOffset, n);
  const start = new Uint32Array(positions.buffer, positions.byteOffset, n);
  const period = new Uint16Array(periods.buffer, periods.byteOffset, n);
  const tail = new Uint16Array(tails.buffer, tails.byteOffset, n);
  // Rebuild the sorted diphone lists without storing a second copy of every unit id.
  const ids = new Map(header.phonemes.map((name, i) => [name, i + 1]));
  const cursor = new Uint32Array(65536);
  let count = 0;
  for (const d of header.diphones) {
    const [l, r] = d.name.split("-");
    cursor[ids.get(l)! * 256 + ids.get(r)!] = d.offset;
    count += d.count;
  }
  const lists = new Uint32Array(count);
  let syllable = 0, nextSample = 0;
  for (let i = 0; i < n; i++) {
    if (!(i & 8191) && shouldYield()) await yieldTurn();
    const p = i * UNIT_REC;
    syllable = (syllable + records.readUInt32LE(p + 32)) >>> 0;
    records.writeUInt32LE(syllable, p + 32);
    start[i] += nextSample;
    nextSample = start[i] + length[i];
    if (length[i]) lists[cursor[records[p + 4] * 256 + records[p + 5]]++] = i;
  }
  return { ...header, records, syllables, lists, start, length, period, tail };
}

let cached: VoiceData | undefined;
const loading = new Map<string, Promise<VoiceData>>();

export async function loadVoice(dataDir = DEFAULT_DATA_DIR): Promise<VoiceData> {
  if (cached?.dir === dataDir) return cached;
  const pending = loading.get(dataDir);
  if (pending) return pending;
  const voice = buildVoice(dataDir);
  loading.set(dataDir, voice);
  try {
    return (cached = await voice);
  } finally {
    loading.delete(dataDir);
  }
}

async function buildVoice(dataDir: string): Promise<VoiceData> {
  const index = join(dataDir, "index.kvk");
  const archive = await exists(index) ? await readIndex(index, await readBytes(index)) : undefined;
  if (!archive && !await exists(join(dataDir, "samples.json"))) {
    throw new Error(`Voice index not found in ${dataDir}: expected index.kvk or samples.json`);
  }
  const json = async (name: string) => JSON.parse((await readBytes(join(dataDir, name))).toString());
  const binary = async (name: string) => decompress(await readBytes(join(dataDir, name + ".br")));
  const listsFile = archive?.lists ?? await binary("diphone_units.bin");
  const lists = archive?.lists ?? new Uint32Array(listsFile.buffer, listsFile.byteOffset, listsFile.byteLength / 4);
  const records = archive?.records ?? await binary("block5.bin");
  const syllables = archive?.syllables ?? await binary("block6.bin");
  const table: Diphone[] = archive?.diphones ?? await json("diphones.json");
  const phoneNames = ["", ...(archive?.phonemes ?? (await json("phonemes.json")).phonemes)];

  const n = records.length / UNIT_REC;
  const field = async <T extends Uint16Array | Uint32Array>(name: string, Type: {
    new(buffer: ArrayBufferLike, offset: number, length: number): T;
  }) => {
    const bytes = await binary(name);
    return new Type(bytes.buffer, bytes.byteOffset, n);
  };
  const v: VoiceData = {
    dir: dataDir,
    rate: 22050,
    lexicon: archive ? await parseLexicon(archive.lexicon) : await loadLexicon(join(dataDir, "prm_lexicon.txt")),
    vocabulary: new Vocabulary(),
    phoneNames,
    diphones: new Map(),
    valid: new Uint8Array(n),
    start: archive?.start ?? await field("start", Uint32Array),
    length: archive?.length ?? await field("length", Uint16Array),
    period: archive?.period ?? await field("period", Uint16Array),
    takes: new Map(),
    f0: new Uint16Array(n),
    tail: archive?.tail ?? await field("tail", Uint16Array),
    stressL: new Uint8Array(n),
    stressR: new Uint8Array(n),
    boundary: new Uint8Array(n),
    fromStart: new Uint8Array(n),
    toEnd: new Uint8Array(n),
    closing: new Uint8Array(n),
    records,
    spread: new Float64Array(SPECTRUM_DIM),
    corpus: openCorpus(dataDir, archive?.samples ?? await json("samples.json")),
  };

  for (const d of table) {
    if (shouldYield()) await yieldTurn();
    if (!d.count) continue;
    const units = lists.subarray(d.offset, d.offset + d.count);
    v.diphones.set(d.name, units);
    for (const u of units) v.valid[u] = 1;
  }

  await labelUnits(v, syllables, !!archive);
  measureSpread(v);
  return v;
}

/** Expand syllable attributes from the per-unit columns or the original block6 records. */
async function labelUnits(v: VoiceData, syllables: Uint8Array, columns: boolean) {
  const n = v.valid.length;
  const view = new DataView(v.records.buffer, v.records.byteOffset, v.records.byteLength);
  const syl = (i: number) => view.getUint32(i * UNIT_REC + 32, true);
  let word: string[] = [],
    stress = -1,
    previous = -1;
  const flush = () => {
    if (word.length) v.vocabulary.add(word, stress);
    word = [];
    stress = -1;
  };
  let start = -1,
    vowels: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!(i & 1023) && shouldYield()) await yieldTurn();
    const L = v.phoneNames[v.records[i * UNIT_REC + 4]],
      R = v.phoneNames[v.records[i * UNIT_REC + 5]];
    if (!v.valid[i]) start = -1;
    else if (L === "pau") {
      start = i;
      vowels = [];
    } else if (isVowel(L)) {
      // The stored F0 estimate also covers vowels with irregular pitch marks.
      v.f0[i] = view.getUint16(i * UNIT_REC + 10, true);
      vowels.push(i);
    }
    if (start >= 0 && R === "pau") {
      const group = v.takes.get(vowels.length) ?? [];
      group.push({ start, end: i, vowels });
      v.takes.set(vowels.length, group);
      start = -1;
    }
    const s = syl(i);
    const right = v.valid[i] && i + 1 < n ? i + 1 : i;
    const next = right === i ? s : syl(right);
    const own = L === "pau" ? right : i;
    v.stressL[i] = syllables[columns ? i : s + 2];
    v.stressR[i] = syllables[columns ? right : next + 2];
    v.boundary[i] = L === "pau" || R === "pau" || (next !== s && syllables[columns ? n + right : next + 4] === 1) ? 1 : 0;
    const address = L === "pau" ? next : s;
    v.fromStart[i] = syllables[columns ? 2 * n + own : address + 6];
    v.toEnd[i] = syllables[columns ? 3 * n + own : address + 7];

    if (s !== previous && syllables[columns ? n + i : s + 4] <= 1) flush();
    previous = s;
    if (v.valid[i] && L !== "pau") {
      if (isVowel(L) && v.stressL[i] === 1) stress = word.length;
      word.push(L);
    }
  }
  flush();
  // An unlabelled unit separates utterances, so the phrase right before it is a sentence end.
  let closing = 1;
  for (let i = n - 1; i >= 0; i--) {
    if (!(i & 16383) && shouldYield()) await yieldTurn();
    const R = v.phoneNames[v.records[i * UNIT_REC + 5]];
    if (!v.valid[i]) closing = 1;
    else if (R === "pau" && i + 1 < n && v.valid[i + 1]) closing = 0;
    v.closing[i] = closing;
  }
}

function measureSpread(v: VoiceData): void {
  const step = 97,
    n = v.valid.length;
  for (let k = 0; k < SPECTRUM_DIM; k++) {
    let sum = 0,
      count = 0;
    for (let i = 0; i + step < n; i += step) {
      sum += Math.abs(v.records[i * UNIT_REC + SPECTRUM_AT + k] - v.records[(i + step) * UNIT_REC + SPECTRUM_AT + k]);
      count++;
    }
    v.spread[k] = sum / count;
  }
}
